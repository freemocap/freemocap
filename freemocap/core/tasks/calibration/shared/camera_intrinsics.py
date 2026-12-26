import numpy as np
from freemocap.utilities.toml_mixin import TomlMixin
from numpy._typing import NDArray
from pydantic import BaseModel, ConfigDict


class CameraIntrinsics(BaseModel, TomlMixin):
    """Camera intrinsic parameters: focal length, principal point, distortion."""

    model_config = ConfigDict(extra="forbid")

    fx: float
    fy: float
    cx: float
    cy: float
    k1: float = 0.0
    k2: float = 0.0
    p1: float = 0.0
    p2: float = 0.0

    def to_param_array(self) -> NDArray[np.float64]:
        """Pack into 8-element array: [fx, fy, cx, cy, k1, k2, p1, p2]."""
        return np.array(
            [self.fx, self.fy, self.cx, self.cy, self.k1, self.k2, self.p1, self.p2],
            dtype=np.float64,
        )

    @classmethod
    def from_param_array(cls, params: NDArray[np.float64]) -> "CameraIntrinsics":
        """Unpack from 8-element array."""
        if params.shape != (8,):
            raise ValueError(f"Expected shape (8,), got {params.shape}")
        return cls(
            fx=float(params[0]),
            fy=float(params[1]),
            cx=float(params[2]),
            cy=float(params[3]),
            k1=float(params[4]),
            k2=float(params[5]),
            p1=float(params[6]),
            p2=float(params[7]),
        )

    def to_camera_matrix(self) -> NDArray[np.float64]:
        """3x3 camera matrix K."""
        return np.array(
            [[self.fx, 0.0, self.cx],
             [0.0, self.fy, self.cy],
             [0.0, 0.0, 1.0]],
            dtype=np.float64,
        )

    def to_dist_coeffs(self) -> NDArray[np.float64]:
        """OpenCV distortion coefficients (4-element): [k1, k2, p1, p2]."""
        return np.array([self.k1, self.k2, self.p1, self.p2], dtype=np.float64)

    def to_dist_coeffs_5(self) -> NDArray[np.float64]:
        """5-element distortion vector for anipose-compatible TOML: [k1, k2, p1, p2, 0]."""
        return np.array([self.k1, self.k2, self.p1, self.p2, 0.0], dtype=np.float64)

    @property
    def reach(self) -> float:
        """Distance from the image centre, as x/z, at which the modelled image stops growing; inf if it never does.

        A negative k1 with nothing to offset it always does, often inside the frame. The sensor records pixels past it,
        but this model has no direction for them.
        """
        turns = np.roots([5.0 * self.k2, 3.0 * self.k1, 1.0])
        return min((float(np.sqrt(turn.real)) for turn in turns if abs(turn.imag) < 1e-9 and turn.real > 0), default=np.inf)

    @property
    def reach_px(self) -> float:
        """The same distance in the image, in pixels."""
        if np.isinf(self.reach):
            return np.inf
        return self.fx * self.reach * (1.0 + self.k1 * self.reach ** 2 + self.k2 * self.reach ** 4)

    def directions(self, pixels: NDArray[np.float64]) -> NDArray[np.float64]:
        """(N, 2) pixels to the (N, 2) directions (x/z, y/z) they look along, without the lens distortion.

        NaN past the reach of the lens. cv2.undistortPoints stops after 5 iterations, pixels short of the answer near
        the image edge, and makes up a direction past the reach.
        """
        seen = (pixels - np.array([self.cx, self.cy])) / np.array([self.fx, self.fy])
        if self.k2 or self.p1 or self.p2:
            return self._solve_directions(seen)
        # r (1 + k1 r^2) = |seen| is the triple-angle formula, sin 3a = 3 sin a - 4 sin^3 a. arcsin is NaN past the reach.
        angle = 1.5 * np.sqrt(3.0 * abs(self.k1)) * np.linalg.norm(seen, axis=1, keepdims=True)
        with np.errstate(invalid="ignore", divide="ignore"):
            third = np.sin(np.arcsin(angle) / 3.0) if self.k1 < 0 else np.sinh(np.arcsinh(angle) / 3.0)
            return seen * np.where(angle == 0, 1.0, 3.0 * third / angle)

    def _solve_directions(self, seen: NDArray[np.float64]) -> NDArray[np.float64]:
        """Newton's method on the full distortion model, for lenses with more than k1."""
        k1, k2, p1, p2 = self.k1, self.k2, self.p1, self.p2
        x, y = seen[:, 0].copy(), seen[:, 1].copy()
        with np.errstate(all="ignore"):
            for _ in range(30):
                r2 = x * x + y * y
                scale = 1.0 + r2 * (k1 + k2 * r2)
                growth = 2.0 * (k1 + 2.0 * k2 * r2)
                off_x = x * scale + 2.0 * p1 * x * y + p2 * (r2 + 2.0 * x * x) - seen[:, 0]
                off_y = y * scale + p1 * (r2 + 2.0 * y * y) + 2.0 * p2 * x * y - seen[:, 1]
                xx = scale + growth * x * x + 2.0 * p1 * y + 6.0 * p2 * x
                xy = growth * x * y + 2.0 * p1 * x + 2.0 * p2 * y
                yy = scale + growth * y * y + 6.0 * p1 * y + 2.0 * p2 * x
                determinant = xx * yy - xy * xy
                step_x = (yy * off_x - xy * off_y) / determinant
                step_y = (xx * off_y - xy * off_x) / determinant
                x -= step_x
                y -= step_y
                step = np.abs(step_x) + np.abs(step_y)
                if not (step > 1e-12).any():
                    break
            unsolved = ~(step < 1e-9) | (np.hypot(x, y) > self.reach)
        return np.where(unsolved[:, None], np.nan, np.column_stack([x, y]))

    @classmethod
    def from_image_size(cls, *, width: int, height: int) -> "CameraIntrinsics":
        """Naive initial guess: focal length = image width, principal point = center."""
        return cls(
            fx=float(width),
            fy=float(width),
            cx=float(width) / 2.0,
            cy=float(height) / 2.0,
        )

    @classmethod
    def from_camera_matrix_and_dist(
            cls,
            *,
            camera_matrix: NDArray[np.float64],
            dist_coeffs: NDArray[np.float64],
    ) -> "CameraIntrinsics":
        """Construct from a 3x3 camera matrix and distortion coefficients."""
        if camera_matrix.shape != (3, 3):
            raise ValueError(f"camera_matrix shape {camera_matrix.shape}, expected (3, 3)")
        dist = dist_coeffs.ravel()
        return cls(
            fx=float(camera_matrix[0, 0]),
            fy=float(camera_matrix[1, 1]),
            cx=float(camera_matrix[0, 2]),
            cy=float(camera_matrix[1, 2]),
            k1=float(dist[0]) if len(dist) > 0 else 0.0,
            k2=float(dist[1]) if len(dist) > 1 else 0.0,
            p1=float(dist[2]) if len(dist) > 2 else 0.0,
            p2=float(dist[3]) if len(dist) > 3 else 0.0,
        )
