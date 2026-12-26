"""What the live view tracks: what the user's settings say, or only the board while calibrating."""

from dataclasses import dataclass, replace

from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

from freemocap.core.pipeline.realtime.realtime_pipeline_config import RealtimePipelineConfig
from freemocap.core.tasks.calibration.calibration_task_config import PosthocCalibrationPipelineConfig
from freemocap.core.tracking.board_selection import CharucoBoardMode


@dataclass(frozen=True, slots=True)
class LiveTracking:
    settings: RealtimePipelineConfig
    """The user's own. They run again, unchanged, when calibrating is over."""
    board_only: bool = False
    """The calibration view is open."""
    calibration: PosthocCalibrationPipelineConfig | None = None
    """Set while a calibration is recorded."""
    recognized_board: CharucoBoardDefinition | None = None
    """What AUTO found. Its squares have a default size, never a measured one."""

    def with_settings(self, settings: RealtimePipelineConfig, *, board_only: bool | None = None) -> "LiveTracking":
        def board(config: RealtimePipelineConfig) -> tuple[CharucoBoardDefinition, CharucoBoardMode]:
            return config.camera_node_config.charuco_board, config.camera_node_config.charuco_board_mode

        search_again = self.calibration is None and board(settings) != board(self.settings)
        return replace(
            self, settings=settings, board_only=self.board_only if board_only is None else board_only,
            recognized_board=None if search_again else self.recognized_board,
        )

    def config(self) -> RealtimePipelineConfig:
        """What the workers run."""
        camera, aggregator = self.settings.camera_node_config, self.settings.aggregator_config
        board, mode = camera.charuco_board, camera.charuco_board_mode
        if self.calibration is not None:
            board, mode = self.calibration.charuco_board, self.calibration.board_mode
        if mode is CharucoBoardMode.AUTO and self.recognized_board is not None:
            board = self.recognized_board.model_copy(update={"square_length_mm": board.square_length_mm})
            mode = CharucoBoardMode.EXPLICIT
        if (board, mode) != (camera.charuco_board, camera.charuco_board_mode):
            camera = camera.with_board(board, mode=mode)
        if self.board_only or self.calibration is not None:
            camera = camera.model_copy(update={
                "skeleton_tracking_enabled": False, "charuco_tracking_enabled": True, "charuco_every_frame": True,
            })
            aggregator = aggregator.model_copy(update={
                "triangulation_enabled": True, "skeleton_fitting_enabled": True, "center_of_mass_enabled": False,
                # The one from before is only there to compare with, and may be the reason to make another.
                "calibration_required": False,
                # A camera that fits badly has to show in the error, not be dropped from the triangulation.
                "triangulation_config": aggregator.triangulation_config.model_copy(update={"use_outlier_rejection": False}),
            })
        if self.calibration is not None:
            # The offset belongs to the loaded calibration, not to the one being recorded.
            aggregator = aggregator.model_copy(update={"reference_transform": None})
        return self.settings.model_copy(update={"camera_node_config": camera, "aggregator_config": aggregator})
