# Calibration step 1: build plan

2026-12-25. Built the same day in 6a26c714, 33b85854 and f89b21c2, each test failing first. A review then added an
error that names a camera sharing no corner with any other, fast tests that pull requests run, and a reported-error
test that no longer depends on the random seed.

**Goal:** the solver gets the corners of every camera pair, and the error saved with a calibration is the error of the
whole recording, per camera.

**Architecture:** `resample_points` draws from the corners a camera pair shares, each with the same chance. After the
solve, every corner two or more cameras saw is triangulated once and its error kept per camera. The board distances in
the log go through the same `Triangulator` as everything else.

**Tech stack:** Python 3.12, NumPy, SciPy, OpenCV, Pydantic, pytest.

**Spec:** [calibration-mode.md](calibration-mode.md), "The solver bug" and build step 1.

## Constraints

- Reprojection error in px is the measure of quality. Nothing is remembered per camera between calibrations.
- Test on the reference recordings. No live cameras.
- Calibration files saved before this change still load.
- Python only. The API snapshot and the client type change in step 4, with the screen that shows the numbers; until
  then the client ignores the new field. So no file here is in pull request #998.
- Commit messages: one sentence, no agent or tool names.
- Run from the worktree root. `$PY` is `../../repos/freemocap/.venv/Scripts/python.exe`; `-m pytest` from here tests
  this worktree's code.

## Review focus

| Input | Expected | Test |
|---|---|---|
| Board held still for a second in view of every camera | every camera under 1 px | task 1 |
| Calibration file from before the change | loads, per-camera errors empty | task 2 |
| One camera disagrees with the others | its own number is high; nothing is averaged away | task 2: outlier rejection off, per camera |
| A camera sees fewer than 6 corners in a frame | that view gives no board pose and is in neither the solve nor the error | task 2: `corner_pixels` drops it as the solver does |
| Wide lens | board distances in the log do not depend on it | task 3 |

Known limit: the longer the board is held still, the less this helps. At 3 s one corner in ten can still be off by 2 to
6 px, and the saved 90th percentile shows it. Step 5 in the design removes the cause and extends the test to 3 and 10 s.

## Task 1: give the solver the corners only some cameras saw

**Files**
- Modify: `freemocap/core/tasks/calibration/anipose_calibration/helpers/freemocap_anipose.py:81-120`
- Create: `freemocap/tests/reference_recordings/test_calibration_accuracy.py`

**Interfaces**
- Produces: `resample_points(image_points, board_observations, num_samples)`, unchanged signature and return type; in the
  test module `recording`, `frames_ending_with_a_still_board`, `solved_with_still_board`, `calibrate`, `corner_pixels`,
  `errors_px`.

- [x] **Write the failing test**

```python
"""The solver must fit the whole recording, and the error it reports must be the whole recording's."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

import cv2
import numpy as np
import pytest
from skellycam.core.recorders.videos.recording_info import RecordingInfo
from skellytracker.core.data_primitives.observation import Observation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition
from skellytracker.core.tracker.tracker_state import TrackerState

from freemocap.core.pipeline.posthoc.video_group_helper import VideoGroupHelper, VideoMetadata
from freemocap.core.tasks.calibration.anipose_calibration.run_anipose_calibration import run_anipose_calibration
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
from freemocap.core.tasks.triangulation.triangulator import Triangulator
from freemocap.core.tracking.tracker_factory import build_charuco_tracker
from freemocap.tests.reference_paths import recordings_root
from freemocap.tools.datasets.catalog import SAMPLE_DATA, acquire_recording, synchronized_video_directory

BOARD = CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=58.0)
BOARD_FRAMES = 340  # The board is visible in frames 34 to 336; body movement follows.
MINIMUM_POSE_CORNERS = 6  # Fewer corners in one camera give no board pose, and the solver skips that view.
Frames = list[dict[str, Observation]]

pytestmark = [pytest.mark.e2e, pytest.mark.slow]


def detect_board(video_path: Path) -> list[Observation]:
    tracker, _ = build_charuco_tracker(BOARD)
    state, video, observations = TrackerState(), cv2.VideoCapture(str(video_path)), []
    for number in range(BOARD_FRAMES):
        read, image = video.read()
        assert read, f"{video_path.name} ends at frame {number}"
        observation, state = tracker.process_image(image, number, state)
        observations.append(observation)
    video.release()
    tracker.close()
    return observations


def corner_pixels(frames: Frames) -> np.ndarray:
    """(cameras, frames, corners, 2) in px, NaN where a camera did not see the corner."""
    pixels = np.full((len(frames[0]), len(frames), BOARD.n_corners, 2), np.nan)
    for f, frame in enumerate(frames):
        for c, observation in enumerate(frame.values()):
            keypoints = observation.stages["charuco"].keypoints
            rows = [keypoints.index_of(f"CharucoCorner-{corner}") for corner in range(BOARD.n_corners)]
            pixels[c, f] = np.where(keypoints.visibility[rows, None] > 0, keypoints.xyz[rows, :2], np.nan)
    pixels[np.isfinite(pixels[..., 0]).sum(axis=2) < MINIMUM_POSE_CORNERS] = np.nan
    return pixels


def errors_px(calibration: CalibrationResult, pixels: np.ndarray) -> np.ndarray:
    """(cameras, corners) distance from each detected corner to the one triangulated from every camera that saw it."""
    corners = pixels.reshape(len(pixels), -1, 2)
    shared = corners[:, np.isfinite(corners[..., 0]).sum(axis=0) >= 2]
    return Triangulator(cameras=calibration.cameras).triangulate(
        data2d=shared, config=TriangulationConfig(use_outlier_rejection=False),
    ).reprojection_error


@pytest.fixture(scope="module")
def recording() -> tuple[Frames, dict[str, VideoMetadata]]:
    folder = synchronized_video_directory(acquire_recording(SAMPLE_DATA, recordings_root=recordings_root()))
    group = VideoGroupHelper.from_video_folder_path(folder)
    metadata, paths = group.video_metadata_by_id, [video.video_path for video in group.videos.values()]
    group.close()
    with ThreadPoolExecutor(len(paths)) as pool:
        per_camera = list(pool.map(detect_board, paths))
    return [dict(zip(metadata, frame, strict=True)) for frame in zip(*per_camera, strict=True)], metadata


@pytest.fixture(scope="module")
def frames_ending_with_a_still_board(recording) -> Frames:
    """The recording, then one second in which the board lies still in view of all three cameras."""
    frames, _ = recording
    seen_by_all = np.isfinite(corner_pixels(frames)[..., 0]).all(axis=0).sum(axis=1)
    still = frames[int(seen_by_all.argmax())]
    return frames + [
        {camera: replace(observation, frame_number=BOARD_FRAMES + repeat) for camera, observation in still.items()}
        for repeat in range(30)
    ]


def calibrate(frames: Frames, metadata: dict[str, VideoMetadata], folder: Path) -> CalibrationResult:
    np.random.seed(0)
    result, _ = run_anipose_calibration(
        charuco_observations_by_frame=frames, board=BOARD, video_metadata=metadata,
        recording_info=RecordingInfo(recording_name="accuracy", recording_directory=str(folder)),
        use_charuco_as_groundplane=False,
    )
    return result


def test_the_recording_itself_calibrates_every_camera(recording, tmp_path) -> None:
    frames, metadata = recording
    errors = errors_px(calibrate(frames, metadata, tmp_path), corner_pixels(frames))
    assert np.nanmedian(errors, axis=1).max() < 1.0


@pytest.fixture(scope="module")
def solved_with_still_board(recording, frames_ending_with_a_still_board, tmp_path_factory) -> CalibrationResult:
    return calibrate(frames_ending_with_a_still_board, recording[1], tmp_path_factory.mktemp("still"))


def test_holding_the_board_still_does_not_spoil_the_cameras(recording, solved_with_still_board) -> None:
    errors = errors_px(solved_with_still_board, corner_pixels(recording[0]))
    assert np.nanmedian(errors, axis=1).max() < 1.0
```

- [x] **Run it**

```bash
$PY -B -m pytest freemocap/tests/reference_recordings/test_calibration_accuracy.py -q
```

Expected: `test_the_recording_itself_calibrates_every_camera` passes; `test_holding_the_board_still_does_not_spoil_the_cameras`
fails with `2.499... < 1.0`.

- [x] **Replace `resample_points`**

```python
def resample_points(
        image_points: np.ndarray,
        board_observations: BoardObservations,
        num_samples: int = 25,
) -> tuple[np.ndarray, BoardObservations]:
    """Draw up to ``num_samples`` of the points each camera pair shares, every point equally likely.

    aniposelib takes the points that most cameras saw first. A board held still in view of every
    camera then fills every pair's quota, and the views only some cameras share never reach the solver.

    Args:
        image_points: (num_cameras, N, 2) array; NaN where a camera has no observation.
        board_observations: Optional board data to subset in parallel with points.
        num_samples: Maximum points to sample per camera pair.

    Returns:
        Tuple of (subsetted image_points, subsetted board_observations).
    """
    num_cameras = image_points.shape[0]
    good = ~np.isnan(image_points[:, :, 0])
    include = np.zeros(image_points.shape[1], dtype=bool)

    for i in range(num_cameras):
        for j in range(i + 1, num_cameras):
            shared = np.flatnonzero(good[i] & good[j])
            include[np.random.permutation(shared)[:num_samples]] = True

    picked = np.flatnonzero(include)
    return image_points[:, picked], subset_extra(board_observations, picked)
```

- [x] **Run it again.** Expected: 2 passed, in about 25 s.

- [x] **Commit**

```bash
git add freemocap/core/tasks/calibration/anipose_calibration/helpers/freemocap_anipose.py freemocap/tests/reference_recordings/test_calibration_accuracy.py
git commit -m "Give the calibration solver the corners that only some cameras saw"
```

## Task 2: save the error of every corner, per camera

**Files**
- Modify: `freemocap/core/tasks/calibration/anipose_calibration/helpers/bundle_adjust.py` (new dataclass and function; `:153-157`, `:243`, `:496-505`, `:555`, `:576-579`)
- Modify: `freemocap/core/tasks/calibration/anipose_calibration/run_anipose_calibration.py:83-89,118-127`
- Modify: `freemocap/core/tasks/calibration/shared/calibration_metadata.py`
- Modify: `freemocap/core/tasks/calibration/posthoc_calibration_task.py:156-159`
- Modify: `freemocap/tests/pipelines/real_data_numeric_bounds.py:13-17`, `freemocap/tools/datasets/README.md`
- Test: `freemocap/tests/reference_recordings/test_calibration_accuracy.py`, `freemocap/tests/calibration/test_calibration_metadata.py`

**Interfaces**
- Produces: `CalibrationMetadata.camera_reprojection_errors: list[CameraReprojectionError]` with `camera_id: str`,
  `corners: int`, `median_px: float`, `p90_px: float`; `calibrate_cameras_from_rows(...) -> SolvedCalibration`.
- `reprojection_error_px` keeps its name and unit and becomes the median over every corner.
- `n_observations_used` and `n_observations_rejected` keep their names and become counts of corner detections.

- [x] **Add the failing tests** to `test_calibration_accuracy.py`, with `from unittest.mock import patch` and
  `from freemocap.core.tasks.calibration.anipose_calibration.helpers import bundle_adjust` among its imports:

```python
def test_reported_error_is_the_error_of_every_corner(
        recording, frames_ending_with_a_still_board, solved_with_still_board,
) -> None:
    errors = errors_px(solved_with_still_board, corner_pixels(frames_ending_with_a_still_board))
    assert solved_with_still_board.reprojection_error_px == pytest.approx(np.nanmedian(errors), abs=1e-3)
    saved = solved_with_still_board.camera_reprojection_errors
    assert [camera.camera_id for camera in saved] == list(recording[1])
    assert [camera.corners for camera in saved] == np.isfinite(errors).sum(axis=1).tolist()
    assert [camera.median_px for camera in saved] == pytest.approx(np.nanmedian(errors, axis=1), abs=1e-3)
    assert [camera.p90_px for camera in saved] == pytest.approx(np.nanpercentile(errors, 90, axis=1), abs=1e-3)


def test_observation_counts_are_corners_not_frames(recording, tmp_path, monkeypatch) -> None:
    frames, metadata = recording
    draws, draw = [], bundle_adjust.resample_points

    def recorded_draw(*args, **kwargs):
        draws.append(draw(*args, **kwargs))
        return draws[-1]

    monkeypatch.setattr(bundle_adjust, "resample_points", recorded_draw)
    with patch.object(bundle_adjust, "bundle_adjust", wraps=bundle_adjust.bundle_adjust) as solve:
        result = calibrate(frames, metadata, tmp_path)
    solved, drawn = solve.call_args.args[1], draws[-1][0]
    assert result.n_observations_used == np.isfinite(solved[..., 0]).sum()
    assert result.n_observations_used + result.n_observations_rejected == np.isfinite(drawn[..., 0]).sum()
```

- [x] **Extend the metadata tests** in `test_calibration_metadata.py`. Import `CameraReprojectionError` beside
  `CalibrationMetadata`. In `make_result`, after `reprojection_error_px=0.4,`:

```python
            camera_reprojection_errors=[
                CameraReprojectionError(camera_id="camera", corners=1200, median_px=0.4, p90_px=1.1),
            ],
```

  In `test_legacy_marker_size_and_unknown_provenance`, after the `pop("transformation_history")` line and after the
  `transformation_history` assertion:

```python
            document["metadata"].pop("camera_reprojection_errors")
```

```python
        self.assertEqual(loaded.camera_reprojection_errors, [])
```

- [x] **Run them**

```bash
$PY -B -m pytest freemocap/tests/reference_recordings/test_calibration_accuracy.py freemocap/tests/calibration/test_calibration_metadata.py -q
```

Expected: the metadata tests stop at the import of `CameraReprojectionError`; the reported error fails with
`0.395... == 0.433...`; the counts fail with `1020 == 4493`.

- [x] **Metadata.** In `calibration_metadata.py` import `numpy as np` and `NDArray` from `numpy.typing`, and add above
  `CalibrationMetadata`:

```python
class CameraReprojectionError(BaseModel):
    """How far one camera's detected board corners are from the triangulated ones, over the whole recording."""

    model_config = ConfigDict(extra="forbid")

    camera_id: str
    corners: int
    median_px: float
    p90_px: float

    @classmethod
    def from_corner_errors(cls, *, camera_id: str, errors_px: NDArray[np.float64]) -> "CameraReprojectionError":
        seen = errors_px[np.isfinite(errors_px)]
        return cls(camera_id=camera_id, corners=len(seen),
                   median_px=float(np.median(seen)), p90_px=float(np.percentile(seen, 90)))
```

  In `CalibrationMetadata`, replace the `reprojection_error_px` line with:

```python
    # Median over every corner that two or more cameras saw, not only the corners the solver sampled.
    reprojection_error_px: float
    # Empty in files saved before the error was measured per camera.
    camera_reprojection_errors: list[CameraReprojectionError] = Field(default_factory=list)
```

- [x] **Solver.** In `bundle_adjust.py` import `dataclass` from `dataclasses`, and add below `logger`:

```python
@dataclass(frozen=True)
class SolvedCalibration:
    """What the solver can say about the cameras it left in the caller's list.

    An observation is one corner detected by one camera.
    """

    corner_errors_px: NDArray[np.float64]  # (cameras, corners two or more cameras saw); NaN where a camera did not see it
    observations_used: int                 # in the final solve
    observations_rejected: int             # drawn for the final solve, then dropped as outliers
```

  Above `iterative_bundle_adjustment`:

```python
def corner_errors(
        cameras: list[CameraModel],
        points_2d: NDArray[np.float64],
) -> NDArray[np.float64]:
    """(cameras, points) distance in px from each detected corner to the one triangulated from every camera that saw it."""
    from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
    # Outlier rejection would hide a camera that disagrees with the others, which is what this number is for.
    return _make_triangulator(cameras).triangulate(
        data2d=points_2d, config=TriangulationConfig(use_outlier_rejection=False),
    ).reprojection_error
```

  `iterative_bundle_adjustment` returns `tuple[int, int]`; the last line of its docstring becomes "Mutates `cameras` in
  place. Returns how many observations the final solve used and how many it dropped.", and its last statement:

```python
    observed = ~np.isnan(points_2d[:, :, 0])
    return int(observed[:, good].sum()), int(observed[:, ~good].sum())
```

  `calibrate_cameras_from_rows` returns `SolvedCalibration`, its docstring becomes "Calibrate cameras from charuco board
  observation rows. Mutates `cameras` in place.", the `charuco_frames = ...` line goes, and it ends with:

```python
    logger.info("Starting iterative bundle adjustment...")
    used, rejected = iterative_bundle_adjustment(cameras, image_points, board_observations, error_threshold=1.0)
    errors = corner_errors(cameras, image_points)
    logger.info(f"Calibration complete — median error over every corner: {np.nanmedian(errors):.4f} px")

    return SolvedCalibration(corner_errors_px=errors, observations_used=used, observations_rejected=rejected)
```

- [x] **Entry point.** In `run_anipose_calibration.py` import `numpy as np` and `CameraReprojectionError`. Replace the
  solver call and the log line after it with:

```python
    solved = calibrate_cameras_from_rows(
        cameras=cameras,
        all_rows=all_camera_rows,
        board=board,
    )
    error = float(np.nanmedian(solved.corner_errors_px))
    camera_errors = [
        CameraReprojectionError.from_corner_errors(camera_id=camera.id, errors_px=errors)
        for camera, errors in zip(cameras, solved.corner_errors_px)
    ]
```

  and in the `CalibrationResult(...)` call replace `reprojection_error_px`, `final_cost` and the two counts with:

```python
        reprojection_error_px=error,
        camera_reprojection_errors=camera_errors,
        initial_cost=0.0,
        final_cost=error,
        n_iterations=0,
        time_seconds=elapsed,
        n_observations_used=solved.observations_used,
        n_observations_rejected=solved.observations_rejected,
```

- [x] **Log.** In `posthoc_calibration_task.py` the completion message becomes:

```python
    logger.info(
        f"Anipose calibration complete — reprojection error over every corner: {result.reprojection_error_px:.2f} px; "
        + ", ".join(f"{e.camera_id} {e.median_px:.2f} (90%: {e.p90_px:.2f})" for e in result.camera_reprojection_errors)
    )
```

- [x] **Bounds and docs.** In `real_data_numeric_bounds.py`:

```python
# Measured over six seeds: reprojection_error_px = 0.28 to 0.30, used = 1905 to 1930 corner detections, rejected = 215 to 240.
MAX_REPROJECTION_ERROR_PX = 1.0
MIN_OBSERVATIONS_USED = 1500
MAX_REJECTED_OBSERVATION_FRACTION = 0.2
```

  In `freemocap/tools/datasets/README.md`, "Calibration reports its scalar reprojection error in pixels and solver wall
  time; the available scalar does not support inventing a residual distribution." becomes "Calibration reports the median
  reprojection error over every corner in pixels and solver wall time; its log line adds the median and 90th percentile
  per camera."

- [x] **Run them again,** with `freemocap/tests/calibration` added. Expected: all pass, in about a minute.

- [x] **Commit**

```bash
git add freemocap/core/tasks/calibration freemocap/tests freemocap/tools/datasets/README.md
git commit -m "Save the calibration error of every corner, per camera, and count the observations the solver used"
```

## Task 3: measure the board distances in the log without the lens

`compute_calibration_health` triangulates raw pixels and ignores lens distortion. On `freemocap_sample_data` the log says
half the neighbouring corners are off by more than 2.4 mm and 24% are within 1 mm. With the distortion removed it is
0.5 mm and 77%.

**Files**
- Modify: `freemocap/core/tasks/calibration/shared/compare_calibrations.py:25-48,77-108,111-150`
- Create: `freemocap/tests/calibration/test_calibration_health.py`

**Interfaces**
- `_compute_board_distance_errors(*, cameras, board, all_observations) -> NDArray[np.float64]`, unchanged signature.

- [x] **Write the failing test**

```python
"""The board distances in the calibration log measure the calibration, not the lens."""

import numpy as np
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.tasks.calibration.charuco_board.charuco_board_ops import get_object_points
from freemocap.core.tasks.calibration.charuco_board.charuco_corners import (
    CharucoCornersObservation,
    CornerObservation,
)
from freemocap.core.tasks.calibration.shared.calibration_result import CalibrationResult
from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel
from freemocap.core.tasks.calibration.shared.compare_calibrations import compute_calibration_health
from freemocap.core.tasks.triangulation.triangulator import Triangulator


def test_exact_corners_seen_through_a_wide_lens_give_exact_distances() -> None:
    board = CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=58.0)
    cameras = [
        CameraModel(
            id=name, index=index, image_size=(1280, 720),
            intrinsics=CameraIntrinsics(fx=900.0, fy=900.0, cx=640.0, cy=360.0, k1=-0.3),
            extrinsics=CameraExtrinsics.from_rodrigues(rvec=np.zeros(3), tvec=np.array([-position_mm, 0.0, 0.0])),
        )
        for index, (name, position_mm) in enumerate({"left": -300.0, "right": 300.0}.items())
    ]
    corners_3d = get_object_points(board).reshape(-1, 3) + np.array([100.0, 100.0, 1500.0])
    observations = [
        CharucoCornersObservation(camera_name=camera.id, frame_index=0, corners=[
            CornerObservation(corner_id=corner, pixel_xy=pixel) for corner, pixel in enumerate(pixels)
        ])
        for camera, pixels in zip(cameras, Triangulator(cameras=cameras).project(corners_3d))
    ]
    result = CalibrationResult(
        cameras=cameras, board=board, reprojection_error_px=0.0, initial_cost=0.0, final_cost=0.0, n_iterations=0,
        time_seconds=0.0, n_observations_used=0, n_observations_rejected=0,
    )
    health = compute_calibration_health(result=result, label="exact", all_observations=observations)
    assert health.board_reconstruction is not None
    assert health.board_reconstruction.n_distance_measurements == 38
    assert health.board_reconstruction.max_abs_error_mm < 0.001
```

- [x] **Run it**

```bash
$PY -B -m pytest freemocap/tests/calibration/test_calibration_health.py -q
```

Expected: fails on `max_abs_error_mm`; exact corners come out 3.3 mm off on average.

- [x] **Delete `_triangulate_point_dlt` and `_triangulate_board_frame`,** import `Triangulator` and `TriangulationConfig`,
  and replace `_compute_board_distance_errors`:

```python
from freemocap.core.tasks.triangulation.helpers.triangulation_config import TriangulationConfig
from freemocap.core.tasks.triangulation.triangulator import Triangulator
```

```python
def _compute_board_distance_errors(
    *,
    cameras: list[CameraModel],
    board: CharucoBoardDefinition,
    all_observations: list[CharucoCornersObservation],
) -> NDArray[np.float64]:
    """Measured minus expected distance (mm) between neighbouring corners, over every frame."""
    camera_rows = {camera.id: row for row, camera in enumerate(cameras)}
    frame_rows = {frame: row for row, frame in enumerate(sorted({obs.frame_index for obs in all_observations}))}
    pixels = np.full((len(cameras), len(frame_rows), board.n_corners, 2), np.nan)
    for obs in all_observations:
        for corner in obs.corners:
            pixels[camera_rows[obs.camera_name], frame_rows[obs.frame_index], corner.corner_id] = corner.pixel_xy

    points = Triangulator(cameras=cameras).triangulate(
        data2d=pixels, config=TriangulationConfig(use_outlier_rejection=False),
    ).points_3d
    horizontal_pairs, vertical_pairs = _get_adjacent_corner_pairs(board=board)
    first, second = np.array(horizontal_pairs + vertical_pairs).T
    errors = np.linalg.norm(points[:, first] - points[:, second], axis=-1) - board.square_length_mm
    return errors[np.isfinite(errors)]
```

- [x] **Run it again.** Expected: 1 passed.

- [x] **Commit**

```bash
git add freemocap/core/tasks/calibration/shared/compare_calibrations.py freemocap/tests/calibration/test_calibration_health.py
git commit -m "Remove lens distortion before measuring board distances in the calibration log"
```

## Check the whole

- [x] The surrounding tests, about 25 s:

```bash
$PY -B -m pytest freemocap/tests/calibration freemocap/tests/test_calibration_exports.py freemocap/tests/test_mocap_alignment.py freemocap/tests/test_recording_pipeline.py freemocap/tests/test_pipeline_diagnostics.py -q
```

- [x] The fresh end-to-end run on `freemocap_test_data`, which reads the new bounds (needs Blender):

```bash
$PY -B -m pytest freemocap/tests/reference_recordings/test_fresh_posthoc.py -q
```
