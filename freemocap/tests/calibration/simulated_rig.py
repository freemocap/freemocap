"""Cameras on a ring around a board that lies on the ground and is then waved about, with every answer known exactly."""

from dataclasses import dataclass

import cv2
import numpy as np
from skellytracker.core.data_primitives.keypoints import Keypoints
from skellytracker.core.data_primitives.observation import Observation, StageObservation
from skellytracker.core.detectors.keypoint_detectors.charuco import CharucoBoardDefinition

BOARD = CharucoBoardDefinition(squares_x=7, squares_y=5, square_length_mm=58.0)
IMAGE_SIZE = (1280, 720)
FOCAL_LENGTH_PX = 900.0
K1 = -0.05
MOVING_NOISE_PX = 0.3
STILL_NOISE_PX = 0.1
CAMERA_HEIGHT_MM = 1500.0


@dataclass(frozen=True)
class SimulatedRecording:
    corners_px: np.ndarray
    """(cameras, frames, corners, 2), NaN where a camera does not see the board."""
    world_to_camera: np.ndarray
    """(cameras, 4, 4), with the ground at z = 0 and z up."""


def camera_ring(cameras: int, radius_mm: float = 2500.0) -> np.ndarray:
    poses = []
    for angle in np.linspace(0, 2 * np.pi, cameras, endpoint=False):
        centre = np.array([radius_mm * np.cos(angle), radius_mm * np.sin(angle), CAMERA_HEIGHT_MM])
        forward = np.array([0.0, 0.0, 800.0]) - centre
        forward /= np.linalg.norm(forward)
        right = np.cross(forward, [0.0, 0.0, 1.0])
        right /= np.linalg.norm(right)
        pose = np.eye(4)
        pose[:3, :3] = np.stack([right, np.cross(forward, right), forward])
        pose[:3, 3] = -pose[:3, :3] @ centre
        poses.append(pose)
    return np.stack(poses)


def simulated_recording(*, cameras: int = 4, on_the_ground: int = 0, waved: int = 300, seed: int = 4) -> SimulatedRecording:
    """The board lies at the origin for `on_the_ground` frames, then turns once past every camera in `waved` frames."""
    rng = np.random.default_rng(seed)
    world_to_camera = camera_ring(cameras)
    matrix = np.array([[FOCAL_LENGTH_PX, 0, (IMAGE_SIZE[0] - 1) / 2], [0, FOCAL_LENGTH_PX, (IMAGE_SIZE[1] - 1) / 2], [0, 0, 1.0]])
    distortion = np.array([K1, 0, 0, 0, 0])
    board = BOARD.corner_positions_board_frame
    corners = np.full((cameras, on_the_ground + waved, BOARD.n_corners, 2), np.nan)
    for frame in range(on_the_ground + waved):
        if frame < on_the_ground:
            world, normal, noise_px = board, np.array([0.0, 0.0, 1.0]), STILL_NOISE_PX
        else:
            step = frame - on_the_ground
            (world, normal), noise_px = _waved_board(board, turned=step / waved * 2 * np.pi, step=step), MOVING_NOISE_PX
        for camera in range(cameras):
            pose = world_to_camera[camera]
            to_camera = -pose[:3, :3].T @ pose[:3, 3] - world.mean(axis=0)
            if normal @ to_camera < np.cos(np.radians(65)) * np.linalg.norm(to_camera):
                continue
            pixels = cv2.projectPoints(world, cv2.Rodrigues(pose[:3, :3])[0], pose[:3, 3], matrix, distortion)[0].reshape(-1, 2)
            pixels += rng.normal(0, noise_px, pixels.shape)
            if (pixels > 0).all() and (pixels < IMAGE_SIZE).all():
                corners[camera, frame] = pixels
    return SimulatedRecording(corners_px=corners, world_to_camera=world_to_camera)


def board_observation(*, frame_number: int, corners_px: np.ndarray, board: CharucoBoardDefinition = BOARD) -> Observation:
    """What the board detector returns for these corners, without the corners of the markers."""
    names = board.all_point_names
    xyz = np.full((len(names), 3), np.nan)
    xyz[:len(corners_px)] = np.column_stack([corners_px, np.where(np.isfinite(corners_px[:, 0]), 0.0, np.nan)])
    keypoints = Keypoints(names=names, xyz=xyz, visibility=np.isfinite(xyz[:, 0]).astype(float))
    return Observation(
        frame_number=frame_number, image_size=IMAGE_SIZE[::-1],
        stages={"charuco": StageObservation(name="charuco", keypoints=keypoints)},
    )


def _waved_board(board: np.ndarray, *, turned: float, step: int) -> tuple[np.ndarray, np.ndarray]:
    yaw = turned + 0.4 * np.sin(step / 17)
    normal = np.array([np.cos(yaw), np.sin(yaw), 0.35 * np.sin(step / 11)])
    normal /= np.linalg.norm(normal)
    side = np.cross([0.0, 0.0, 1.0], normal)
    side /= np.linalg.norm(side)
    rotation = np.stack([side, np.cross(normal, side), normal], axis=1) @ cv2.Rodrigues(np.array([0, 0, 0.5 * np.sin(step / 23)]))[0]
    centre = np.array([300 * np.sin(step / 13), 300 * np.cos(step / 17), 1000 + 250 * np.sin(step / 7)])
    return (board - board.mean(axis=0)) @ rotation.T + centre, normal
