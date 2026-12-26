"""Calibrating changes what the live view tracks, never the settings the user chose."""

from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.pipeline.realtime.live_tracking import LiveTracking
from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.reconstruction.reference_transform import ReferenceTransform
from freemocap.core.tasks.calibration.calibration_task_config import PosthocCalibrationPipelineConfig
from freemocap.core.tasks.mocap.realtime_filtering.realtime_filter_config import RealtimeFilterConfig
from freemocap.core.tracking.board_selection import CharucoBoardMode

FIVE_BY_THREE = CharucoBoardDefinition(squares_x=5, squares_y=3, square_length_mm=60.5)
SEVEN_BY_FIVE = CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=58.0)


def settings(*, board: CharucoBoardDefinition = FIVE_BY_THREE, mode: str = "explicit") -> RealtimePipelineConfig:
    config = RealtimePipelineConfig(camera_node_config={"charuco_board": board, "charuco_board_mode": mode})
    config.aggregator_config.reference_transform = ReferenceTransform(
        matrix=(1., 0., 0., 10., 0., 1., 0., 20., 0., 0., 1., 30., 0., 0., 0., 1.))
    return config


def tracked_board(config: RealtimePipelineConfig) -> CharucoBoardDefinition:
    return config.camera_node_config.charuco_tracker_config.stages[0].keypoint_detectors[0].board


def test_without_a_calibration_the_settings_run_as_they_are() -> None:
    chosen = settings()
    assert LiveTracking(settings=chosen).config() == chosen


def test_the_calibration_view_tracks_only_the_board_against_the_loaded_calibration() -> None:
    chosen = settings()
    config = LiveTracking(settings=chosen, board_only=True).config()
    camera, aggregator = config.camera_node_config, config.aggregator_config
    assert camera.charuco_tracking_enabled and camera.charuco_every_frame and not camera.skeleton_tracking_enabled
    assert aggregator.triangulation_enabled and aggregator.skeleton_fitting_enabled
    assert not aggregator.center_of_mass_enabled
    # A camera that was moved has to show in the error instead of being dropped from the triangulation.
    assert not aggregator.triangulation_config.use_outlier_rejection
    assert not aggregator.calibration_required, "a damaged old calibration must not keep anyone from making a new one"
    assert aggregator.reference_transform == chosen.aggregator_config.reference_transform
    assert chosen.camera_node_config.skeleton_tracking_enabled, "the user's settings were changed"


def test_a_calibration_recording_brings_its_own_board_and_no_offset() -> None:
    recording = PosthocCalibrationPipelineConfig(charuco_board=SEVEN_BY_FIVE, board_mode="explicit")
    config = LiveTracking(settings=settings(), calibration=recording).config()
    assert config.camera_node_config.charuco_board == tracked_board(config) == SEVEN_BY_FIVE
    assert not config.camera_node_config.skeleton_tracking_enabled
    assert config.aggregator_config.reference_transform is None


def test_a_recognized_board_ends_the_search_and_keeps_the_measured_square() -> None:
    tracking = LiveTracking(settings=settings(mode="auto"), recognized_board=SEVEN_BY_FIVE)
    camera = tracking.config().camera_node_config
    assert camera.charuco_board_mode is CharucoBoardMode.EXPLICIT
    assert (camera.charuco_board.squares_x, camera.charuco_board.square_length_mm) == (7, 60.5)
    explicit = LiveTracking(settings=settings(), recognized_board=SEVEN_BY_FIVE)
    assert explicit.config().camera_node_config.charuco_board == FIVE_BY_THREE, "an entered board is never replaced"


def test_new_settings_restart_the_search_only_when_they_say_something_about_the_board() -> None:
    tracking = LiveTracking(settings=settings(mode="auto"), board_only=True, recognized_board=SEVEN_BY_FIVE)
    smoother = settings(mode="auto")
    smoother.aggregator_config.realtime_filter_config = RealtimeFilterConfig(gap_duration_s=0.6)
    assert tracking.with_settings(smoother).recognized_board == SEVEN_BY_FIVE
    assert tracking.with_settings(smoother).board_only
    assert not tracking.with_settings(smoother, board_only=False).board_only
    other = settings(board=FIVE_BY_THREE.model_copy(update={"square_length_mm": 54.0}), mode="auto")
    assert tracking.with_settings(other).recognized_board is None


def test_new_settings_during_a_recording_do_not_lose_its_board() -> None:
    recording = PosthocCalibrationPipelineConfig(charuco_board=FIVE_BY_THREE, board_mode="auto")
    tracking = LiveTracking(settings=settings(), calibration=recording, recognized_board=SEVEN_BY_FIVE)
    changed = tracking.with_settings(settings(board=FIVE_BY_THREE.model_copy(update={"square_length_mm": 54.0})))
    assert changed.config().camera_node_config.charuco_board.squares_x == 7
