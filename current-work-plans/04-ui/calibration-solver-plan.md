# Calibration solver: notes on an exploration

2026-12-25. Not built, and not part of the calibration UI. The code below ran in a throwaway copy only. Nothing here has been
tested against ground truth: the recordings have none, and the known answers are simulated. Test it on the Qualisys
validation recordings, in millimeters, before building it. Sub-pixel differences in the tables say nothing about accuracy;
1 px is about 2 mm at the board in the reference recordings.

**Goal:** the cameras come out right from every detected corner, also when the board is held still, is bent, or never
comes near the image edge.

**Architecture:** one new file, `rigid_board_solver.py`, replaces the solver that came from aniposelib. That one draws
corners at random, lets each corner drift off the board, and gives a lens one distortion term. The new one uses every
corner, keeps those of a frame on one rigid board, and gives a lens two terms. Board detection, the error that is saved,
the file format, the API and the UI stay as they are.

**Tech stack:** Python 3.12, NumPy, SciPy, OpenCV, pytest. Nothing new to install.

**Spec:** [calibration-mode.md](calibration-mode.md), "The solver bug" and build step 5.

## What it changes

The spec's 27 recordings, every corner, geometric means. Better and worse mean by more than 10%.

| | This branch | New | Better, worse |
|---|---|---|---|
| Median error | 0.46 px | 0.42 px | 8, 2 |
| One corner in ten is off by more than | 2.2 px | 1.6 px | 17, 0 |
| The same, in half-second blocks the solver never saw | 2.7 px | 2.0 px | 18, 0 |
| The board's 58 mm squares are measured wrong by | 1.0 mm | 0.5 mm | 25, 2 |
| Lenses that lose part of their image | 77 of 92, up to 52% of it | 12 of 92, up to 12% | |
| Time per calibration: middle, longest | 3.7 s, 12.8 s | 1.3 s, 3.0 s | 27, 0 |

The reference recordings as they are hardly change: 0.29 to 0.31 px on `freemocap_test_data`, 0.32 on
`freemocap_sample_data` before and after. With the board held still at the end of the sample recording, one corner in ten
is off by more than:

| Held still | This branch | New |
|---|---|---|
| 1 s | 1.4 to 1.7 px | 1.1 px |
| 3 s | 1.8 to 4.7 px | 1.1 px |
| 10 s | 3.8 to 7.6 px | 1.2 px |

Simulated scenes, where the right answer is known:

- Three cameras side by side, 400 mm apart, exact corners: this branch reports 0.012 px and puts them 446 mm apart. The
  new solver puts them 400 mm apart. The reprojection error does not show this mistake.
- Four cameras around a room: nine points in ten come out within 6.3 mm, new 1.0; near the image edge 30 mm, new 2.5.
  With fisheye lenses of 95, 120 and 153 degrees 8.3, 6.6 and 8.5 mm, new 1.8, 2.0 and 2.1.

**Worse.** Two medians: 0.27 to 0.37 px (Dec 19 16:36) and 0.34 to 0.39 (Dec 22 14:23). In the first the board mostly lies
still, and this branch fits that one place best: with every place of the board counted once, 1.5 px becomes 0.8. The
second is unexplained. One bad recording stays bad (Oct 30 17:18): its worst camera goes from 2.4 to 4.7 px, while
one corner in ten was off by more than 29 px and is now off by more than 6.

## Worth a look first

1. **Boards are not flat.** Those in the 27 recordings are 0.3 to 1.3 mm off their drawing, much the same way in every
   recording of the same board. So the solver also finds where each corner really is on the board, held to about a millimeter of
   the drawing. If it took the board as flat, a bulge of 1 mm would move the third of the simulated cameras by 9 mm.
2. **The second distortion term is expected near the square of the first,** `k2 = k1² ± 0.02`, unless the corners insist.
   Only 4 of the 92 cameras saw the board close enough to the image edge to measure `k2`; there it was 0.8 `k1²`. Solved
   from inner corners only, the outermost ones are predicted 8 to 17 px off, with `k2` free 10 to 30, with `k1` alone 17
   to 25.
3. **The same recording always gives the same calibration.** Nothing is random any more.
4. **The solver is still called `anipose`** in files and in the API, because the client refuses any other name. That can
   change together with the UI.

Tried and left out: counting a board that lies still only once (24 of 27 recordings worse: the still frames are the
accurate ones), trusting fast frames less (worse with a still board), other outlier limits and a coarse first pass
(nothing), OpenCV's guess of the focal length to start from (up to 3 times too long).

## Constraints

- Reprojection error in px is the measure of quality. Nothing is remembered per camera between calibrations.
- Test on the reference recordings. No live cameras.
- Calibration files keep their format. `k2`, always 0 until now, gets a value; every reader already handles it.
- Only `charuco_board_ops.py` is also in pull request #998. Git merges the two edits without a conflict (checked).
- Commit messages: one sentence, no agent or tool names.
- Run from the worktree root. `$PY` is `../../repos/freemocap/.venv/Scripts/python.exe`; `-m pytest` from here tests
  this worktree's code.

## Review focus

| Input | Expected | Test |
|---|---|---|
| Board held still for 1, 3 and 10 s | cameras as good as without | task 2, reference recording and simulated |
| Bent board | cameras stay in place | task 2, 5 mm bulge |
| Board never near the image edge | every pixel still has a direction, right to 1.5 degrees | task 2, fisheye |
| Wrong corners from the detector | cameras stay in place | task 2, 1 corner in 100 up to 60 px off |
| One camera sees the board, or a single row of it | the frame counts and does no harm | task 2 |

The solver was broken on purpose in 21 ways, such as a wrong sign in a derivative or a missing outlier limit. Each time at
least one test of task 2 failed.

**Known limits**

- The cameras do not expose at the same instant. With the board still the error is 0.25 px, when it moves 0.9. Only
  moving the board slowly helps against that.
- A board that stays in one place does not show the lens. The error then looks good, 0.1 px in one of the recordings, and
  says nothing about the rest of the image. That is so today too; the shared views in the UI are for this.
- A ten-minute recording takes 90 s against 47 today.

## Task 1: directions through a lens with two terms

Every live frame turns pixels into directions through each camera's lens. With `k1` alone there is a formula; with `k2` the
code solves for two unknowns per pixel. One is enough, because `k1` and `k2` only move a pixel along its own radius. No
result changes (160,000 pixels in 4,000 random lenses agree to 3e-15), so the tests in `test_lens_correction.py` cover it.

**Files**
- Modify: `freemocap/core/tasks/calibration/shared/camera_intrinsics.py:84-94`

**Interfaces**
- Produces: `CameraIntrinsics.directions(pixels)`, unchanged signature and result.

- [ ] **Time it as it is**

```bash
$PY -B -c '
import numpy as np, timeit
from freemocap.core.tasks.calibration.shared.camera_intrinsics import CameraIntrinsics
lens = CameraIntrinsics(fx=880, fy=880, cx=639.5, cy=359.5, k1=-0.38, k2=0.13)
pixels = np.random.default_rng(0).uniform([0, 0], [1279, 719], (225, 2))
print(round(min(timeit.repeat(lambda: lens.directions(pixels), number=100)) * 10, 3), "ms")
'
```

Expected: about 0.32 ms, for one camera and one frame.

- [ ] **In `directions`, replace the first three statements**

```python
        seen = (pixels - np.array([self.cx, self.cy])) / np.array([self.fx, self.fy])
        if self.p1 or self.p2:
            return self._solve_directions(seen)
        if self.k2:
            return seen * self._solve_stretch(np.linalg.norm(seen, axis=1))[:, None]
```

- [ ] **Add above `_solve_directions`,** whose docstring now ends "for lenses with p1 or p2.":

```python
    def _solve_stretch(self, seen: NDArray[np.float64]) -> NDArray[np.float64]:
        """How much farther out each direction is than its distance in the image, by Newton's method, for k1 and k2.

        These two only move a pixel along its own radius, so there is one unknown per pixel. _solve_directions has two
        and takes three times as long, for every camera in every live frame.
        """
        k1, k2, reach = self.k1, self.k2, self.reach
        edge = np.inf if np.isinf(reach) else reach * (1.0 + k1 * reach ** 2 + k2 * reach ** 4)
        r = np.where(seen <= edge, seen, np.nan)
        for _ in range(30):
            r2 = r * r
            step = (r * (1.0 + r2 * (k1 + k2 * r2)) - seen) / (1.0 + r2 * (3.0 * k1 + 5.0 * k2 * r2))
            r = r - step
            if not (np.abs(step) > 1e-12).any():
                break
        return np.divide(r, seen, out=np.ones_like(seen), where=seen > 0)
```

- [ ] **Time it again and run the tests.** Expected: about 0.10 ms; 20 passed.

```bash
$PY -B -m pytest freemocap/tests/triangulation -q
```

- [ ] **Commit**

```bash
git add freemocap/core/tasks/calibration/shared/camera_intrinsics.py
git commit -m "Solve one unknown per pixel for lenses with two distortion terms"
```

## Task 2: the new solver

**Files**
- Create: `freemocap/core/tasks/calibration/anipose_calibration/helpers/rigid_board_solver.py`
- Modify: `freemocap/core/tasks/calibration/anipose_calibration/helpers/bundle_adjust.py:49-58,555-627`
- Modify: `freemocap/core/tasks/calibration/anipose_calibration/run_anipose_calibration.py:130`
- Modify: `freemocap/core/tasks/calibration/shared/camera_intrinsics.py`, `from_image_size`
- Modify: `freemocap/core/tasks/calibration/shared/calibration_metadata.py:38-39,47`
- Test: `freemocap/tests/calibration/test_solver_corners.py`, `freemocap/tests/calibration/test_calibration_diagnostics.py`,
  `freemocap/tests/reference_recordings/test_calibration_accuracy.py`, `freemocap/tests/pipelines/real_data_numeric_bounds.py`

**Interfaces**
- Produces: `solve_rigid_board(*, cameras, pixels, board_poses, board_corners) -> RigidBoardSolution`, which changes the
  cameras in place. `RigidBoardSolution` has `detections_used`, `detections_left_out`, `steps`, `converged`.
- `SolvedCalibration` gains `iterations: int`, saved as `n_iterations`, which was always 0.
- `n_observations_rejected` keeps its name and now counts corners in frames where no camera saw 6 of them.
- A camera needs a frame with 6 corners instead of 7. Six are enough for `cv2.solvePnP`.

- [ ] **Write the tests that go through the app's own entry point.** `test_solver_corners.py` now begins with "What the
  solver makes of the corners, and which error it reports, on a three-camera rig whose exact answer is known." Replace
  `rig` and `corner_pixels`:

```python
def rig(*, right_camera_tilted_deg: float = 0.0, k1: float = 0.0, k2: float = 0.0) -> list[CameraModel]:
    """Three cameras side by side, 400 mm apart, looking the same way."""
    tilts = {"left": 0.0, "middle": 0.0, "right": right_camera_tilted_deg}
    return [
        CameraModel(
            id=name, index=index, image_size=(1280, 720),
            intrinsics=CameraIntrinsics(fx=900.0, fy=900.0, cx=639.5, cy=359.5, k1=k1, k2=k2),
            extrinsics=CameraExtrinsics.from_rodrigues(
                rvec=np.array([np.radians(tilt), 0.0, 0.0]), tvec=np.array([400.0 * (1 - index), 0.0, 0.0]),
            ),
        )
        for index, (name, tilt) in enumerate(tilts.items())
    ]


def board_corners(frames: int = 12, sway_mm: float = 0.0, bulge_mm: float = 0.0) -> np.ndarray:
    """(frames, corners, 3): the board tilted differently in every frame, about 1.8 m away."""
    board = get_object_points(BOARD).reshape(-1, 3)
    board = board - board.mean(axis=0)
    board[:, 2] = bulge_mm * (1.0 - (board[:, 0] / board[:, 0].max()) ** 2)
    return np.stack([
        board @ cv2.Rodrigues(np.array([0.5 * np.sin(f), 0.5 * np.cos(2 * f), 0.3 * np.sin(3 * f)]))[0].T
        + [sway_mm * np.sin(1.3 * f), 0.4 * sway_mm * np.cos(0.7 * f), 1800.0 + 20 * (f % 12)]
        for f in range(frames)
    ])


def corner_pixels(cameras: list[CameraModel], frames: int = 12, **board: float) -> np.ndarray:
    """(cameras, frames, corners, 2)."""
    world = board_corners(frames, **board).reshape(-1, 3)
    return Triangulator(cameras=cameras).project(world).reshape(len(cameras), frames, -1, 2)
```

  Add below `solver_rows`:

```python
def solve(pixels: np.ndarray) -> tuple[list[CameraModel], bundle_adjust.SolvedCalibration]:
    """Calibrate as the app does: every camera starts with the same ordinary lens at the origin."""
    cameras = [
        CameraModel(
            id=camera.id, index=camera.index, image_size=camera.image_size,
            intrinsics=CameraIntrinsics.from_image_size(width=1280, height=720), extrinsics=CameraExtrinsics.identity(),
        )
        for camera in rig()
    ]
    return cameras, bundle_adjust.calibrate_cameras_from_rows(cameras=cameras, all_rows=solver_rows(pixels), board=BOARD)


def places(cameras: list[CameraModel]) -> np.ndarray:
    """(cameras, 3) mm, where each camera stands as seen from the first, so the origin does not matter."""
    first = cameras[0].extrinsics
    centres = np.array([-camera.extrinsics.rotation_matrix.T @ camera.extrinsics.translation for camera in cameras])
    return centres @ first.rotation_matrix.T + first.translation


def test_cameras_and_lenses_come_out_as_they_are() -> None:
    truth = rig(k1=-0.3, k2=0.09)
    cameras, solved = solve(corner_pixels(truth, frames=60, sway_mm=500.0))
    np.testing.assert_allclose(places(cameras), places(truth), atol=0.5)
    lenses = [[camera.intrinsics.fx, camera.intrinsics.k1, camera.intrinsics.k2] for camera in cameras]
    np.testing.assert_allclose(lenses, [[900.0, -0.3, 0.09]] * 3, rtol=1e-3)
    assert solved.iterations < 30  # a wrong derivative still gets there, but slowly


def test_holding_the_board_still_does_not_move_the_cameras() -> None:
    truth = rig(k1=-0.3, k2=0.09)
    pixels = corner_pixels(truth, frames=60, sway_mm=500.0)
    pixels = np.concatenate([pixels, np.repeat(pixels[:, :1], 300, axis=1)], axis=1)
    cameras, _ = solve(pixels + np.random.default_rng(0).normal(0.0, 0.2, pixels.shape))
    np.testing.assert_allclose(places(cameras), places(truth), atol=5.0)


def test_wrong_corners_do_not_move_the_cameras() -> None:
    truth = rig(k1=-0.3, k2=0.09)
    pixels = corner_pixels(truth, frames=60, sway_mm=500.0)
    rng = np.random.default_rng(0)
    wrong = rng.random(pixels.shape[:3]) < 0.01
    pixels[wrong] += rng.uniform(-60.0, 60.0, (wrong.sum(), 2))
    cameras, _ = solve(pixels)
    np.testing.assert_allclose(places(cameras), places(truth), atol=5.0)


def test_a_bent_board_does_not_move_the_cameras() -> None:
    truth = rig(k1=-0.3, k2=0.09)
    cameras, _ = solve(corner_pixels(truth, frames=60, sway_mm=500.0, bulge_mm=5.0))
    np.testing.assert_allclose(places(cameras), places(truth), atol=5.0)


def test_a_single_row_of_corners_does_no_harm() -> None:
    truth = rig(k1=-0.3, k2=0.09)
    pixels = corner_pixels(truth, frames=60, sway_mm=500.0)
    pixels[1:, :5] = np.nan  # five frames in which one camera sees one row, which does not show the board's tilt around it
    pixels[0, :5, 6:] = np.nan
    cameras, _ = solve(pixels)
    np.testing.assert_allclose(places(cameras), places(truth), atol=0.5)


def test_the_same_corners_always_give_the_same_cameras() -> None:
    pixels = corner_pixels(rig(k1=-0.3, k2=0.09), frames=60, sway_mm=500.0)
    pixels += np.random.default_rng(0).normal(0.0, 0.2, pixels.shape)
    np.testing.assert_allclose(places(solve(pixels)[0]), places(solve(pixels)[0]), atol=1e-6)


def test_every_corner_counts_if_some_camera_can_place_the_board() -> None:
    pixels = corner_pixels(rig(), frames=80)
    pixels[1:, 5] = np.nan  # only the left camera sees the board
    pixels[1:, 6] = np.nan  # only the left camera sees it, and too little of it
    pixels[0, 6, 5:] = np.nan
    _, solved = solve(pixels)
    assert solved.observations_rejected == 5
    assert solved.observations_used == np.isfinite(pixels[..., 0]).sum() - 5


def test_the_lens_covers_the_image_edge_although_the_board_stayed_away_from_it() -> None:
    # A fisheye: pixels grow with the angle, not as k1 and k2 say. No corner is more than 400 px from the image centre.
    seen = board_corners(frames=60, sway_mm=150.0) + np.array([400.0, 0.0, -400.0])[:, None, None, None] * [1.0, 0.0, 0.0]
    across = np.linalg.norm(seen[..., :2], axis=-1, keepdims=True)
    pixels = 900.0 * np.arctan2(across, seen[..., 2:]) * seen[..., :2] / across + [639.5, 359.5]
    assert np.linalg.norm(pixels - [639.5, 359.5], axis=-1).max() < 400.0
    cameras, _ = solve(pixels)
    for camera in cameras:
        corner = camera.intrinsics.directions(np.array([[0.0, 0.0]]))
        degrees_off_axis = np.degrees(np.arctan(np.linalg.norm(corner)))
        assert degrees_off_axis == pytest.approx(np.degrees(np.hypot(639.5, 359.5) / 900.0), abs=1.5)
```

  In `test_calibration_diagnostics.py` use `(0, 3, 5)` corners and expect "maximum corners in a frame: 5", and delete
  `test_sparse_frames_do_not_prevent_intrinsic_initialization` with its `patch` import: the call it replaces goes away.

- [ ] **Run them**

```bash
$PY -B -m pytest freemocap/tests/calibration/test_solver_corners.py freemocap/tests/calibration/test_calibration_diagnostics.py -q
```

Expected: 8 failed, 5 passed. Five put a camera 100 to 130 mm from its place; the same corners twice give cameras 4 to 6 mm
apart; no corner is reported as left out; the image corner has no direction (`nan == 46.7`).

- [ ] **Same on the reference recording.** In `test_calibration_accuracy.py` delete `MINIMUM_POSE_CORNERS`, the line in
  `corner_pixels` that uses it, and the imports of `patch` and `bundle_adjust`. Replace everything below the `recording`
  fixture:

```python
def with_a_still_board(frames: Frames, seconds: int) -> Frames:
    """The recording, then the board lying still in view of all three cameras."""
    seen_by_all = np.isfinite(corner_pixels(frames)[..., 0]).all(axis=0).sum(axis=1)
    still = frames[int(seen_by_all.argmax())]
    return frames + [
        {camera: replace(observation, frame_number=BOARD_FRAMES + repeat) for camera, observation in still.items()}
        for repeat in range(30 * seconds)
    ]


def calibrate(frames: Frames, metadata: dict[str, VideoMetadata], folder: Path) -> CalibrationResult:
    result, _ = run_anipose_calibration(
        charuco_observations_by_frame=frames, board=BOARD, video_metadata=metadata,
        recording_info=RecordingInfo(recording_name="accuracy", recording_directory=str(folder)),
        # Triangulation shifts by thousandths of a pixel with the origin, so leave the cameras where their error was measured.
        use_charuco_as_groundplane=False, pin_camera_0_to_origin=False,
    )
    return result


@pytest.mark.parametrize("seconds", [0, 1, 3, 10])
def test_holding_the_board_still_does_not_spoil_the_cameras(recording, tmp_path, seconds: int) -> None:
    frames, metadata = recording
    errors = errors_px(calibrate(with_a_still_board(frames, seconds), metadata, tmp_path), corner_pixels(frames))
    assert np.nanmedian(errors, axis=1).max() < 0.6
    assert np.nanpercentile(errors, 90) < 1.5


def test_the_saved_numbers_are_those_of_every_corner(recording, tmp_path) -> None:
    frames, metadata = recording
    calibration, pixels = calibrate(frames, metadata, tmp_path), corner_pixels(frames)
    errors = errors_px(calibration, pixels)
    assert calibration.reprojection_error_px == pytest.approx(np.nanmedian(errors), abs=1e-3)
    saved = calibration.camera_reprojection_errors
    assert [camera.camera_id for camera in saved] == list(metadata)
    assert [camera.corners for camera in saved] == np.isfinite(errors).sum(axis=1).tolist()
    assert [camera.median_px for camera in saved] == pytest.approx(np.nanmedian(errors, axis=1), abs=1e-3)
    assert [camera.p90_px for camera in saved] == pytest.approx(np.nanpercentile(errors, 90, axis=1), abs=1e-3)
    detected = np.isfinite(pixels[..., 0]).sum()
    assert calibration.n_observations_used + calibration.n_observations_rejected == detected
    assert calibration.n_observations_rejected < 0.01 * detected
```

```bash
$PY -B -m pytest freemocap/tests/reference_recordings/test_calibration_accuracy.py -q
```

Expected, about 50 s: the still board fails at 3 and 10 s (0.7 to 5 px, limit 0.6), at 1 s usually too (0.66, 0.72), and the
saved numbers leave out the corners of views with fewer than 6. The recording as it is passes.

- [ ] **Write the tests on the solver itself.** They need `from dataclasses import replace`,
  `from scipy.spatial.transform import Rotation`, `rigid_board_solver` beside `bundle_adjust` and `estimate_pose_points` beside
  `get_object_points`:

```python
def test_a_long_recording_is_added_up_in_parts(monkeypatch: pytest.MonkeyPatch) -> None:
    pixels = corner_pixels(rig(k1=-0.3, k2=0.09), frames=60, sway_mm=500.0)
    pixels += np.random.default_rng(0).normal(0.0, 0.2, pixels.shape)
    at_once, _ = solve(pixels)
    monkeypatch.setattr(rigid_board_solver, "FRAMES_AT_ONCE", 7)
    in_parts, _ = solve(pixels)
    np.testing.assert_allclose(places(in_parts), places(at_once), atol=1e-6)


def test_the_derivatives_are_those_of_the_cost() -> None:
    rng = np.random.default_rng(0)
    cameras, frames, corners = 3, 4, BOARD.n_corners
    flat = get_object_points(BOARD).reshape(-1, 3)
    guess = rigid_board_solver._Guess(
        camera_rotations=Rotation.from_rotvec(rng.normal(0.0, 0.1, (cameras, 3))).as_matrix(),
        camera_translations=rng.normal(0.0, 200.0, (cameras, 3)),
        lenses=np.array([[900.0, -0.3, 0.05], [800.0, -0.2, 0.1], [1000.0, 0.1, -0.02]]),
        corners=flat + rng.normal(0.0, 2.0, flat.shape),
        board_rotations=Rotation.from_rotvec(rng.normal(0.0, 0.4, (frames, 3))).as_matrix(),
        board_translations=np.array([0.0, 0.0, 3600.0]) + rng.normal(0.0, 200.0, (frames, 3)),
    )
    seen = rng.random((cameras, frames, corners)) < 0.7
    # In the first frame the board stands right beside the first camera, which does not see it: a corner at depth 0.
    guess.camera_rotations[0] = guess.board_rotations[0] = np.eye(3)
    guess.camera_translations[0, 2], guess.board_translations[0, 2], guess.corners[0] = -1800.0, 1800.0, 0.0
    seen[0, 0] = False
    given = rigid_board_solver._Given(
        pixels=np.zeros((cameras, frames, corners, 2)), seen=seen, flat_corners=flat,
        centres=np.full((cameras, 2), 500.0), starting_focals=np.full(cameras, 1200.0),
    )
    # Detections a few pixels from where the guess has them, where the weight of a detection changes fastest.
    projected = rigid_board_solver._project(guess, given, slice(None)).pixels
    given = replace(given, pixels=projected + rng.normal(0.0, 3.0, projected.shape))
    equations = rigid_board_solver._equations(guess, given)

    usual_step = np.concatenate([np.tile([0.01] * 3 + [10.0] * 3 + [10.0, 0.01, 0.01], cameras), np.full(3 * corners, 1.0)])
    for _ in range(5):
        step, board_step = rng.normal(size=len(usual_step)) * usual_step, rng.normal(size=(frames, 6)) * usual_step[:6]
        up, down = (
            rigid_board_solver._cost(rigid_board_solver._moved(guess, size * step, size * board_step), given)
            for size in (1e-5, -1e-5)
        )
        slope = -2.0 * (equations.lasting_pull @ step + (equations.board_pull * board_step).sum())
        assert (up - down) / 2e-5 == pytest.approx(slope, rel=1e-5)


def test_a_board_that_starts_behind_a_camera_is_left_out() -> None:
    truth = rig(k1=-0.3, k2=0.09)
    pixels = corner_pixels(truth, frames=60, sway_mm=500.0)
    poses = np.array([
        [np.concatenate(estimate_pose_points(BOARD, camera, seen, np.arange(24))).ravel() for seen in views]
        for camera, views in zip(truth, pixels, strict=True)
    ])
    poses[:, 3, 3:] *= -1.0
    solution = rigid_board_solver.solve_rigid_board(
        cameras=truth, pixels=pixels, board_poses=poses, board_corners=get_object_points(BOARD),
    )
    assert solution.detections_left_out == 3 * 24
    np.testing.assert_allclose(places(truth), places(rig()), atol=0.5)
```

Expected when run: `ImportError: cannot import name 'rigid_board_solver'`.

- [ ] **Write `rigid_board_solver.py`**

```python
"""Bundle adjustment on a rigid calibration board, from every corner every camera detected.

What holds for the whole recording: a lens and a pose per camera, and where each corner really is on the board, because
boards bend. What changes per frame: the pose of the board. The first decides the second, so each step solves for the
cameras and the board's shape alone (the Schur complement) and then places the board in every frame. Nothing is sampled
and nothing is cut, so a long recording only takes longer.
"""
from __future__ import annotations

from collections.abc import Iterator  # noqa: TC003 - evaluated by beartype
from dataclasses import dataclass, replace

import numpy as np
from numpy.typing import NDArray  # noqa: TC002 - evaluated by beartype
from scipy.linalg import block_diag
from scipy.spatial.transform import Rotation

from freemocap.core.tasks.calibration.shared.camera_extrinsics import CameraExtrinsics
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel  # noqa: TC001 - evaluated by beartype

# A detection's pull stops growing at about this distance, so a wrong corner cannot drag a camera along.
OUTLIER_PX = 1.0
# Priors, for what the corners of a recording do not show.
FOCAL_SPREAD = 0.5  # of log(focal length), around the starting one
K1_SPREAD = 0.5  # around 0
# Around k1^2, and tight: a board that stays away from the image edge does not show k2, and with k1 alone the modelled
# image folds back inside the frame. Lenses whose corners do reach the edge come out with k2 near k1^2.
K2_SPREAD = 0.02
# Of a corner around its place on a flat board. This also keeps the size of the board, and with it of everything.
SHAPE_SPREAD_MM = 1.0

MAX_STEPS = 200
SETTLED = 1e-7  # done when a step lowers the cost by less than this fraction
FRAMES_AT_ONCE = 500  # keeps the derivatives of a ten minute recording from filling the memory
PER_CAMERA = 9  # rotation, translation, focal length, k1, k2


@dataclass(frozen=True)
class RigidBoardSolution:
    """How the solve went. A detection is one corner seen by one camera."""

    detections_used: int
    detections_left_out: int  # in frames where no camera saw enough of the board to place it
    steps: int
    converged: bool


@dataclass(frozen=True)
class _Guess:
    camera_rotations: NDArray[np.float64]  # (cameras, 3, 3), world to camera
    camera_translations: NDArray[np.float64]  # (cameras, 3)
    lenses: NDArray[np.float64]  # (cameras, 3): focal length in px, k1, k2
    corners: NDArray[np.float64]  # (corners, 3) on the real board, mm
    board_rotations: NDArray[np.float64]  # (frames, 3, 3), board to world
    board_translations: NDArray[np.float64]  # (frames, 3)


@dataclass(frozen=True)
class _Given:
    pixels: NDArray[np.float64]  # (cameras, frames, corners, 2), 0 where not seen
    seen: NDArray[np.bool_]  # (cameras, frames, corners)
    flat_corners: NDArray[np.float64]  # (corners, 3) as the board was drawn, mm
    centres: NDArray[np.float64]  # (cameras, 2) px
    starting_focals: NDArray[np.float64]  # (cameras,) px

    def chunks(self) -> Iterator[slice]:
        return (slice(start, start + FRAMES_AT_ONCE) for start in range(0, self.seen.shape[1], FRAMES_AT_ONCE))


@dataclass(frozen=True)
class _Projection:
    arms: NDArray[np.float64]  # (frames, corners, 3): board origin to corner, along the world axes
    turned: NDArray[np.float64]  # (cameras, frames, corners, 3): corner along the camera axes, before the translation
    depths: NDArray[np.float64]  # (cameras, frames, corners, 1) mm in front of the camera
    directions: NDArray[np.float64]  # (cameras, frames, corners, 2): x/z, y/z
    r2: NDArray[np.float64]  # (cameras, frames, corners, 1): squared length of the direction
    growth: NDArray[np.float64]  # (cameras, frames, corners, 1): 1 + k1 r^2 + k2 r^4
    pixels: NDArray[np.float64]  # (cameras, frames, corners, 2)


@dataclass(frozen=True)
class _Equations:
    """The Gauss-Newton Hessian in blocks, and the negative gradient."""

    lasting: NDArray[np.float64]  # (n, n) for 9 numbers per camera, then 3 per corner
    boards: NDArray[np.float64]  # (frames, 6, 6)
    between: NDArray[np.float64]  # (frames, n, 6)
    lasting_pull: NDArray[np.float64]  # (n,)
    board_pull: NDArray[np.float64]  # (frames, 6)


def solve_rigid_board(
    *,
    cameras: list[CameraModel],
    pixels: NDArray[np.float64],
    board_poses: NDArray[np.float64],
    board_corners: NDArray[np.float64],
) -> RigidBoardSolution:
    """Give every camera in place the focal length, k1, k2 and pose that fit all detections best.

    The cameras bring the focal lengths and poses to start from. Their image centres stay as they are.

    Args:
        pixels: (cameras, frames, corners, 2), NaN where a camera did not see the corner.
        board_poses: (cameras, frames, 6) rotation vector and translation, board to camera; NaN where a camera has none.
        board_corners: (corners, 3) positions on the flat board, mm.
    """
    seen = np.isfinite(pixels).all(axis=-1)
    given = _Given(
        pixels=np.where(seen[..., None], pixels, 0.0), seen=seen, flat_corners=board_corners,
        centres=np.array([[camera.intrinsics.cx, camera.intrinsics.cy] for camera in cameras]),
        starting_focals=np.array([(camera.intrinsics.fx + camera.intrinsics.fy) / 2 for camera in cameras]),
    )
    guess, placed = _place_boards(cameras, given, board_poses)
    given = replace(given, pixels=given.pixels[:, placed], seen=seen[:, placed])
    guess = replace(
        guess, board_rotations=guess.board_rotations[placed], board_translations=guess.board_translations[placed],
    )

    cost, damping, steps, converged = _cost(guess, given), 1e-3, 0, False
    while not converged and steps < MAX_STEPS:
        steps += 1
        equations = _equations(guess, given)
        while True:
            candidate = _moved(guess, *_step(equations, damping))
            candidate_cost = _cost(candidate, given)
            if candidate_cost < cost or damping > 1e10:
                break
            damping *= 4
        converged = not candidate_cost < cost * (1 - SETTLED)
        if candidate_cost < cost:
            guess, cost, damping = candidate, candidate_cost, max(damping / 5, 1e-9)

    for camera, rotation, translation, (focal, k1, k2) in zip(
        cameras, guess.camera_rotations, guess.camera_translations, guess.lenses.tolist(), strict=True,
    ):
        lens = camera.intrinsics
        lens.fx, lens.fy, lens.k1, lens.k2, lens.p1, lens.p2 = focal, focal, k1, k2, 0.0, 0.0
        camera.extrinsics = CameraExtrinsics.from_rodrigues(
            rvec=Rotation.from_matrix(rotation).as_rotvec(), tvec=translation,
        )
    used = int(given.seen.sum())
    return RigidBoardSolution(
        detections_used=used, detections_left_out=int(seen.sum()) - used, steps=steps, converged=converged,
    )


def _place_boards(
    cameras: list[CameraModel], given: _Given, board_poses: NDArray[np.float64],
) -> tuple[_Guess, NDArray[np.bool_]]:
    """The guess to start from, and which frames have a board. The camera that sees most of the board places it.

    A camera alone often has the board tilted the wrong way round. The other cameras straighten it during the solve.
    """
    rotations = np.array([camera.extrinsics.rotation_matrix for camera in cameras])
    translations = np.array([camera.extrinsics.translation for camera in cameras], dtype=np.float64)
    proposed = np.isfinite(board_poses).all(axis=-1)
    source = np.where(proposed, given.seen.sum(axis=-1), 0).argmax(axis=0)
    placed = proposed.any(axis=0)
    poses = np.where(placed[:, None], board_poses[source, np.arange(len(source))], 0.0)
    guess = _Guess(
        camera_rotations=rotations,
        camera_translations=translations,
        lenses=np.column_stack([given.starting_focals, np.zeros((len(cameras), 2))]),
        corners=given.flat_corners,
        board_rotations=rotations[source].mT @ Rotation.from_rotvec(poses[:, :3]).as_matrix(),
        board_translations=np.einsum("fji,fj->fi", rotations[source], poses[:, 3:] - translations[source]),
    )
    return guess, placed & np.isfinite(_frame_costs(guess, given))


def _project(guess: _Guess, given: _Given, frames: slice) -> _Projection:
    arms = np.einsum("fij,pj->fpi", guess.board_rotations[frames], guess.corners)
    world = arms + guess.board_translations[frames, None]
    turned = np.einsum("cij,fpj->cfpi", guess.camera_rotations, world)
    local = turned + guess.camera_translations[:, None, None]
    # A corner the camera did not see may be anywhere, also at depth 0. It has no weight, but it must stay a number.
    depths = np.where(given.seen[:, frames, :, None], local[..., 2:], 1.0)
    directions = local[..., :2] / depths
    r2 = (directions ** 2).sum(axis=-1, keepdims=True)
    focal, k1, k2 = guess.lenses.T[..., None, None, None]
    growth = 1.0 + r2 * (k1 + k2 * r2)
    pixels = focal * growth * directions + given.centres[:, None, None]
    return _Projection(arms, turned, depths, directions, r2, growth, pixels)


def _frame_costs(guess: _Guess, given: _Given) -> NDArray[np.float64]:
    """(frames,) soft-L1 cost of the detections; inf in a frame with a detected corner behind its camera."""
    costs = np.empty(given.seen.shape[1])
    for frames in given.chunks():
        with np.errstate(all="ignore"):
            projection = _project(guess, given, frames)
            squared = ((projection.pixels - given.pixels[:, frames]) ** 2).sum(axis=-1) / OUTLIER_PX ** 2
            cost = np.where(projection.depths[..., 0] > 0, 2.0 * (np.sqrt(1.0 + squared) - 1.0), np.inf)
        costs[frames] = np.where(given.seen[:, frames], cost, 0.0).sum(axis=(0, 2))
    return costs


def _prior_residuals(guess: _Guess, given: _Given) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """How many spreads each lens (cameras, 3) and each corner (corners, 3) is from its prior."""
    focal, k1, k2 = guess.lenses.T
    lenses = [np.log(focal / given.starting_focals) / FOCAL_SPREAD, k1 / K1_SPREAD, (k2 - k1 ** 2) / K2_SPREAD]
    return np.stack(lenses, axis=1), (guess.corners - given.flat_corners) / SHAPE_SPREAD_MM


def _cost(guess: _Guess, given: _Given) -> float:
    if (guess.lenses[:, 0] <= 0).any():
        return np.inf
    lenses, corners = _prior_residuals(guess, given)
    return float(_frame_costs(guess, given).sum() + (lenses ** 2).sum() + (corners ** 2).sum())


def _products(a: NDArray[np.float64], b: NDArray[np.float64], *, per: str) -> NDArray[np.float64]:
    """Every column of a times every column of b, added up over all axes but the ones named in per.

    The axes are c camera, f frame, p corner, x pixel coordinate, and then the columns. einsum says this in one line, but
    without BLAS, and the solve would take twice as long.
    """
    kept = ["cfpx".index(axis) for axis in per]
    order = [*kept, *(axis for axis in range(4) if axis not in kept), 4]
    rows = [a.shape[axis] for axis in kept]
    a, b = (part.transpose(order).reshape(*rows, -1, part.shape[-1]) for part in (a, b))
    return a.mT @ b


def _equations(guess: _Guess, given: _Given) -> _Equations:
    """Exact derivatives of every detection, added up. A rotation changes by a small rotation applied after it."""
    camera_count, frame_count, corner_count = given.seen.shape
    of_cameras = PER_CAMERA * camera_count
    n = of_cameras + 3 * corner_count
    cameras, camera_pull = np.zeros((camera_count, PER_CAMERA, PER_CAMERA)), np.zeros((camera_count, PER_CAMERA))
    corners, corner_pull = np.zeros((corner_count, 3, 3)), np.zeros((corner_count, 3))
    mixed = np.zeros((camera_count, corner_count, PER_CAMERA, 3))
    boards, board_pull = np.empty((frame_count, 6, 6)), np.empty((frame_count, 6))
    between = np.empty((frame_count, n, 6))

    focal, k1, k2 = guess.lenses.T[..., None, None, None]
    for frames in given.chunks():
        at = _project(guess, given, frames)
        off = given.pixels[:, frames] - at.pixels
        q, bend = at.directions, 2.0 * k1 + 4.0 * k2 * at.r2
        by_direction = at.growth[..., None] * np.eye(2) + bend[..., None] * q[..., None] * q[..., None, :]
        by_direction *= focal[..., None]
        by_point = np.concatenate([by_direction, -by_direction @ q[..., None]], axis=-1) / at.depths[..., None]
        by_lens = np.stack([at.growth * q, focal * at.r2 * q, focal * at.r2 ** 2 * q], axis=-1)
        by_camera = np.concatenate([np.cross(at.turned[..., None, :], by_point), by_point, by_lens], axis=-1)
        by_world_point = by_point @ guess.camera_rotations[:, None, None]
        by_corner = by_world_point @ guess.board_rotations[None, frames, None]
        by_board = np.concatenate([np.cross(at.arms[None, :, :, None], by_world_point), by_world_point], axis=-1)

        # The square root of each soft-L1 weight, so that a product of two of these carries the weight once.
        root = np.sqrt(given.seen[:, frames] / np.sqrt(1.0 + (off ** 2).sum(axis=-1) / OUTLIER_PX ** 2)) / OUTLIER_PX
        by_camera, by_corner, by_board, off = (
            part * root[..., None, None] for part in (by_camera, by_corner, by_board, off[..., None])
        )
        cameras += _products(by_camera, by_camera, per="c")
        corners += _products(by_corner, by_corner, per="p")
        mixed += _products(by_camera, by_corner, per="cp")
        boards[frames] = _products(by_board, by_board, per="f")
        between[frames, :of_cameras] = _products(by_camera, by_board, per="fc").reshape(-1, of_cameras, 6)
        between[frames, of_cameras:] = _products(by_corner, by_board, per="fp").reshape(-1, 3 * corner_count, 6)
        camera_pull += _products(by_camera, off, per="c")[..., 0]
        corner_pull += _products(by_corner, off, per="p")[..., 0]
        board_pull[frames] = _products(by_board, off, per="f")[..., 0]

    lens_residuals, corner_residuals = _prior_residuals(guess, given)
    by_lens = np.zeros((camera_count, 3, 3))
    by_lens[:, 0, 0] = 1.0 / (guess.lenses[:, 0] * FOCAL_SPREAD)
    by_lens[:, 1, 1] = 1.0 / K1_SPREAD
    by_lens[:, 2, 1] = -2.0 * guess.lenses[:, 1] / K2_SPREAD
    by_lens[:, 2, 2] = 1.0 / K2_SPREAD
    cameras[:, 6:, 6:] += by_lens.mT @ by_lens
    camera_pull[:, 6:] -= np.einsum("cki,ck->ci", by_lens, lens_residuals)
    corners += np.eye(3) / SHAPE_SPREAD_MM ** 2
    corner_pull -= corner_residuals / SHAPE_SPREAD_MM

    lasting = block_diag(*cameras, *corners)
    lasting[:of_cameras, of_cameras:] = mixed.swapaxes(1, 2).reshape(of_cameras, -1)
    lasting[of_cameras:, :of_cameras] = lasting[:of_cameras, of_cameras:].T
    return _Equations(lasting, boards, between, np.concatenate([camera_pull.ravel(), corner_pull.ravel()]), board_pull)


def _step(equations: _Equations, damping: float) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """How to change what lasts (n,) and every board (frames, 6). More damping makes a shorter step."""
    n = len(equations.lasting)
    board_answers = np.linalg.inv(equations.boards * (1.0 + damping * np.eye(6)))
    through_boards = equations.between @ board_answers
    system = equations.lasting * (1.0 + damping * np.eye(n))
    system -= np.tensordot(through_boards, equations.between, axes=([0, 2], [0, 2]))
    pull = equations.lasting_pull - np.einsum("fij,fj->i", through_boards, equations.board_pull)
    # Moving all cameras and boards together changes no pixel, so the first camera stays where it is.
    step = np.zeros(n)
    step[6:] = np.linalg.solve(system[6:, 6:], pull[6:])
    board_pull = equations.board_pull - np.einsum("fij,i->fj", equations.between, step)
    return step, np.einsum("fij,fj->fi", board_answers, board_pull)


def _moved(guess: _Guess, step: NDArray[np.float64], board_step: NDArray[np.float64]) -> _Guess:
    of_cameras = PER_CAMERA * len(guess.lenses)
    camera_step = step[:of_cameras].reshape(-1, PER_CAMERA)
    return _Guess(
        camera_rotations=Rotation.from_rotvec(camera_step[:, :3]).as_matrix() @ guess.camera_rotations,
        camera_translations=guess.camera_translations + camera_step[:, 3:6],
        lenses=guess.lenses + camera_step[:, 6:],
        corners=guess.corners + step[of_cameras:].reshape(-1, 3),
        board_rotations=Rotation.from_rotvec(board_step[:, :3]).as_matrix() @ guess.board_rotations,
        board_translations=guess.board_translations + board_step[:, 3:],
    )
```

- [ ] **Use it.** In `bundle_adjust.py` import it below the `freemocap_anipose` import,

```python
from freemocap.core.tasks.calibration.anipose_calibration.helpers.rigid_board_solver import solve_rigid_board
```

  let the last fields of `SolvedCalibration` be

```python
    observations_used: int
    observations_rejected: int             # in frames where no camera saw enough of the board to place it
    iterations: int
```

  and replace `calibrate_cameras_from_rows` from "Initializing camera intrinsics..." to its end:

```python
    logger.info("Estimating board poses...")
    for cam_idx, (rows, camera) in enumerate(zip(all_rows, cameras)):
        charuco_board_ops.fill_points_rows(board, rows)
        charuco_board_ops.estimate_pose_rows(board, camera, rows)
        valid_poses = sum(row["rvec"] is not None for row in rows)
        if valid_poses == 0:
            corners = [np.isfinite(row["filled"]).all(axis=-1).sum() for row in rows]
            raise ValueError(
                f"Calibration cannot place camera {cam_idx} ('{camera.id}'): "
                f"0 of {len(rows)} observation frames show where the board is, which takes 6 detected Charuco corners. "
                f"{np.count_nonzero(corners)} frames contain corners; maximum corners in a frame: {max(corners, default=0)}. "
                "Frames with fewer corners are skipped normally. "
                "Open this recording in Playback and select annotated videos to inspect detection. "
                "Check board visibility and the configured board dimensions and dictionary."
            )
        logger.info(f"  Camera {cam_idx} ({camera.id}): {valid_poses}/{len(rows)} frames have valid board pose")

    logger.info("Merging observations across cameras...")
    cam_ids = camera_ids_from_camera_models(cameras)
    merged = merge_rows(all_rows=all_rows, camera_ids=cam_ids)

    unseen = charuco_board_ops.get_empty_detection(board)
    pixels = np.array([
        [frame[camera_id]["filled"] if camera_id in frame else unseen for frame in merged] for camera_id in cam_ids
    ])[..., 0, :]
    shared_pixels = pixels[:, np.isfinite(pixels[..., 0]).sum(axis=0) >= 2]
    alone = [camera.id for camera, corners in zip(cameras, shared_pixels) if not np.isfinite(corners).any()]
    if alone:
        raise ValueError(
            f"No other camera ever saw the same corner of the board as {', '.join(map(repr, alone))}, "
            "so there is nothing to place it by. Hold the whole board where it and another camera both see it."
        )

    logger.info("Initializing camera extrinsics...")
    board_poses = extract_roration_translation_vectors(merged, camera_ids=cam_ids, min_cameras=0)

    connections = get_connections(board_poses, cam_ids)
    for (cam_a, cam_b), count in sorted(connections.items()):
        if cam_a < cam_b:
            logger.info(f"  {cam_a} <-> {cam_b}: {count} shared frames")

    rvecs, tvecs = get_initial_extrinsics(board_poses, camera_ids=cam_ids)
    apply_extrinsics(cameras, rvecs, tvecs)

    logger.info("Starting bundle adjustment...")
    solution = solve_rigid_board(
        cameras=cameras, pixels=pixels, board_poses=board_poses, board_corners=charuco_board_ops.get_object_points(board),
    )
    logger.info(
        f"Solved in {solution.steps} steps from {solution.detections_used} detected corners; "
        f"{solution.detections_left_out} are in frames where no camera saw enough of the board"
    )
    if not solution.converged:
        logger.warning("The solver was still improving when it ran out of steps")
    errors = corner_errors(cameras, shared_pixels)
    unplaced = [camera.id for camera, camera_errors in zip(cameras, errors) if not np.isfinite(camera_errors).any()]
    if unplaced:
        raise ValueError(
            f"The other cameras saw the corners they share with {', '.join(map(repr, unplaced))} only past the end of "
            "their lens model, so none could be placed. Hold the board nearer the middle of their images."
        )
    logger.info(f"Calibration complete — median error over every corner: {np.nanmedian(errors):.4f} px")

    return SolvedCalibration(
        corner_errors_px=errors, observations_used=solution.detections_used,
        observations_rejected=solution.detections_left_out, iterations=solution.steps,
    )
```

- [ ] **Start from an ordinary lens.** In `camera_intrinsics.py`:

```python
    @classmethod
    def from_image_size(cls, *, width: int, height: int) -> "CameraIntrinsics":
        """Naive initial guess: focal length = longest side, principal point = center."""
        return cls(
            fx=float(max(width, height)),
            fy=float(max(width, height)),
            cx=(width - 1) / 2.0,
            cy=(height - 1) / 2.0,
        )
```

- [ ] **Bring the saved numbers and their descriptions in line.** `run_anipose_calibration.py`:
  `n_iterations=solved.iterations`. `calibration_metadata.py`, the comments of `reprojection_error_px` and
  `n_observations_used`:

```python
    # Median over every corner two or more cameras saw.
```

```python
    # One observation is one corner seen by one camera. Rejected are those of frames in which no camera saw 6 corners,
    # the least that shows where the board is.
```

  `real_data_numeric_bounds.py`:

```python
# Measured: reprojection_error_px = 0.31, used = 2365 corner detections, rejected = 8.
MAX_REPROJECTION_ERROR_PX = 1.0
MIN_OBSERVATIONS_USED = 2200
MAX_REJECTED_OBSERVATION_FRACTION = 0.02
```

- [ ] **Run all of them**

```bash
$PY -B -m pytest freemocap/tests/calibration freemocap/tests/triangulation freemocap/tests/reference_recordings/test_calibration_accuracy.py -q
```

Expected: 156 passed, about 30 s.

- [ ] **Commit**

```bash
git add freemocap/core/tasks/calibration freemocap/tests/calibration freemocap/tests/reference_recordings/test_calibration_accuracy.py freemocap/tests/pipelines/real_data_numeric_bounds.py
git commit -m "Calibrate from every detected corner on one rigid board, with two distortion terms per lens"
```

## Task 3: remove the old solver

**Files**
- Modify: `helpers/bundle_adjust.py`, `helpers/freemocap_anipose.py`, `helpers/camera_model_solver_ops.py` (all in
  `freemocap/core/tasks/calibration/anipose_calibration/`), `freemocap/core/tasks/calibration/charuco_board/charuco_board_ops.py`
- Test: `freemocap/tests/calibration/test_solver_corners.py`, `freemocap/tests/triangulation/test_lens_correction.py`

- [ ] **Check that only the old solver and its two tests use what goes**

```bash
grep -rnE "iterative_bundle_adjustment|bundle_adjust\(|average_error|\b_median_error|(^|[^_.])reprojection_error\(|_error_fun_bundle|_jac_sparsity_bundle|_initialize_params_bundle|BoardObservations|get_error_dict|subset_extra|resample_points|transform_points|remap_ids|extract_points|PARAMS_PER_CAMERA|(pack|apply)_camera_params|get_all_calibration_points" --include=*.py freemocap | cut -d: -f1 | sort | uniq -c
```

Expected: `bundle_adjust.py`, `freemocap_anipose.py`, `camera_model_solver_ops.py`, `charuco_board_ops.py`,
`test_solver_corners.py`, `test_lens_correction.py`, nothing else.

- [ ] **Delete, 764 lines in all**
  - `bundle_adjust.py`: `reprojection_error`, `_median_error`, `average_error`, `iterative_bundle_adjustment`, `bundle_adjust`,
    `_error_fun_bundle`, `_jac_sparsity_bundle`, `_initialize_params_bundle`, and the docstring of `_make_triangulator`, which
    describes the old solver
  - `freemocap_anipose.py`: `BoardObservations`, `get_error_dict`, `subset_extra`, `resample_points`, `transform_points`,
    `remap_ids`, `extract_points`, and the imports only they use
  - `camera_model_solver_ops.py`: `PARAMS_PER_CAMERA`, `pack_camera_params`, `apply_camera_params`
  - `charuco_board_ops.py`: `get_all_calibration_points`
  - `test_solver_corners.py`: `test_corners_two_cameras_share_are_drawn_as_often_as_corners_all_cameras_share` and its
    import
  - `test_lens_correction.py`: `test_the_solver_does_not_stop_on_the_corners_it_can_place` and its two imports

- [ ] **The top of `bundle_adjust.py` becomes**

```python
"""Calibrate cameras from board detections: starting lenses and poses, the solve, and the error of every corner."""
from __future__ import annotations

import logging
import multiprocessing.synchronize  # noqa: TC003
from dataclasses import dataclass
from typing import Any

import numpy as np
from numpy.typing import NDArray  # noqa: TC002
from skellycam.core.types.type_overloads import CameraIdString

from freemocap.core.tasks.calibration.charuco_board import charuco_board_ops
from freemocap.core.tasks.calibration.anipose_calibration.helpers.camera_model_solver_ops import apply_extrinsics
from freemocap.core.tasks.calibration.anipose_calibration.helpers.freemocap_anipose import (
    extract_roration_translation_vectors,
    get_connections,
    get_initial_extrinsics,
    merge_rows,
)
from freemocap.core.tasks.calibration.anipose_calibration.helpers.rigid_board_solver import solve_rigid_board
from freemocap.core.tasks.calibration.shared.camera_model import CameraModel  # noqa: TC001
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition  # noqa: TC002
```

- [ ] **Run the grep again.** Expected: no output. Then the tests of task 2. Expected: 154 passed.

- [ ] **Commit**

```bash
git add freemocap/core/tasks/calibration freemocap/tests/calibration/test_solver_corners.py freemocap/tests/triangulation/test_lens_correction.py
git commit -m "Remove the calibration solver that drew corners at random"
```

## Task 4: documentation

**Files**
- Modify: `freemocap-docs/docs/architecture/backend-calibration.mdx:15-22`, `calibration-mode.md`, `../README.md`, this file

- [ ] **Replace the section "Anipose Bundle Adjustment"** up to the paragraph about `charuco_board_ops.py`:

```mdx
## Solver (`core/tasks/calibration/anipose_calibration/`)

The solver is called `anipose` in settings and files, after [aniposelib](https://github.com/lambdaloop/aniposelib). How the cameras are first placed relative to each other still comes from there; the bundle adjustment does not.

- `run_anipose_calibration.py`: from detections to a `CalibrationResult`
- `helpers/bundle_adjust.py`: gives every camera an ordinary lens to start with, finds the board in each view, places the cameras, runs the solver and measures the reprojection error of every corner
- `helpers/freemocap_anipose.py`: where cameras stand relative to each other, from the frames in which both see the board
- `helpers/rigid_board_solver.py`: the bundle adjustment

The bundle adjustment solves for the focal length, `k1`, `k2` and pose of every camera, the pose of the board in every frame, and the real shape of the board, which may be about a millimeter off the drawing. It uses every detected corner of every frame in which some camera saw at least 6. Corners more than a pixel off count less. Nothing is random, so the same recording always gives the same calibration. `k2` stays close to the square of `k1` unless the corners show otherwise, because a board that never comes near the image edge does not determine it.
```

- [ ] **Mark build step 5 as built** in `calibration-mode.md`, in `current-work-plans/README.md` and at the top of this plan.

- [ ] **Commit**

```bash
git add freemocap-docs/docs/architecture/backend-calibration.mdx current-work-plans
git commit -m "Describe the new calibration solver"
```

## Check the whole

- [ ] The end-to-end run on `freemocap_test_data`, which reads the new bounds, about 95 s; Blender opens briefly. Expected:
  1 passed.

```bash
$PY -B -m pytest freemocap/tests/reference_recordings/test_fresh_posthoc.py -q
```

- [ ] The fast suite, 5 min, or 2 in four parts. Expected: the 26 failures this branch has today, all about SkellyForge's anchor
  `weighted`, in `test_saved_spatial_graph.py`, `test_recording_batch_reconstruction.py`, `test_trajectory_products.py`,
  `test_processing_plan.py` and `test_reconstruction_state.py`, and no other.

```bash
$PY -B -m pytest freemocap/tests -q -m "not e2e and not slow"
```

- [ ] The 27 recordings again, to compare with the table above, under a minute:

```bash
WORKERS=8 $PY -B -W ignore .test-artifacts/calibration-ui/solver_eval.py built.json now all
```

- [ ] The owner's calibration files and recordings are unchanged (`sha256sum` before and after).
