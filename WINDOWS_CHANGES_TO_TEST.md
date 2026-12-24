# Changes to try on Windows

These camera changes were made and tested on a Mac only. They are switched off on Windows and Linux, which keep
their previous behavior. Turn one on there only after someone has tried it with real cameras on that system.

## Switched off outside macOS

| Change | What it does on macOS | Where it is switched | What to try on Windows |
|---|---|---|---|
| Carry on without a lost camera | The other cameras keep streaming, and a recording continues with black frames for the lost one. Elsewhere, losing a camera ends its group. | SkellyCam `lost_camera_policy.py` (Python) and `losses.rs` (Rust) | Unplug one of several cameras while streaming and while recording, with each backend. Stop the recording and check that every video has the same number of frames. Unplug every camera. Plug one back in. |
| Longer stall limits | A camera may go 10 seconds without a frame before it counts as lost. Elsewhere, 30 failed reads in a row (Python) or 6 seconds (Rust) end the group. | The same switch, used in SkellyCam `opencv_camera_loop.py` and `camera_thread.rs` | Load the USB bus with several cameras and watch for false losses. |
| Manual exposure up to -4 | The limit is -5 elsewhere. | SkellyCam `camera_config.py`; FreeMoCap `cameras-types.ts` | Set -4 on each camera; check brightness and measured frame rate. |
| Recommend tries up to -4, brightest first, and ignores differences under 1 in brightness | Elsewhere it tries -12 up to -5 and counts every difference. | SkellyCam `camera_config.py` and `recommend_exposure.py` | Run Recommend several times on each camera; compare the choices with the current order. |
| Detect cameras when one is plugged in or unplugged | Elsewhere, use the Detect button. | FreeMoCap `CameraConfigTreeView.tsx` | Plug in and unplug cameras while idle, streaming and recording. |
| Connect button while some cameras are connected | Adds a newly plugged-in camera to the running ones. | FreeMoCap `CameraHeaderActions.tsx`; Rust regrouping in `rust_camera_group.py` | Add a camera while others stream, with each backend. |
| Refresh reconnects the cameras | Elsewhere it only updates the list. | FreeMoCap `cameras-thunks.ts`, `refreshCameras` | Refresh while streaming, with each backend; every camera should come back with its settings. |
| Number of grid columns follows the shapes of the videos | The usual grid of equal tiles, with another number of columns when that shows the videos clearly larger. More than 12 videos go in a square grid. Playback orders videos by camera number, and more than four at once load over extra local host names (`videos-1.localhost`) so that none freeze. Camera settings open outside their tile. Elsewhere, columns depend on the number of videos only. | FreeMoCap `CameraViewsGrid.tsx`, `SyncedVideoPlayer.tsx`, `CameraView.tsx`, `CameraViewWithOverlay.tsx`, `ZoomableVideoTile.tsx`, `ServerContextProvider.tsx`, `canvas-manager.ts`, `usePlaybackController.ts` and the two grid settings menus. The shared `useGridLayout.ts` gained an optional setting that is not passed elsewhere. | Rotate, unplug and add cameras while streaming; open a camera's settings from a narrow tile; play back portrait and landscape recordings. |
| Keep settings of unplugged cameras | Elsewhere, detection forgets them. | FreeMoCap `cameras-slice.ts` and `cameras-thunks.ts` | Unplug a camera, detect, plug it back in, detect; check its settings. |

Exposure over USB, the default gain and greying out Manual exist only on macOS and have no Windows version.

## Shared by every system

These also change Windows. They were tested on a Mac only.

- The Stop button stops calibration and mocap tasks.
- A stopped task no longer counts as running or failed in Pipeline Progress, and leaves by itself after 10 seconds.
- New layout of the calibration panel and its rows in Mocap settings: choose a calibration under Change, create one with Record or From videos. Check it at several widths, and choose a file with a Windows path.
- The calibration file picker opens in the `calibrations` folder of the data folder.
- Help buttons show a question mark, and the recordings folder is shown without the date and time.
- Button hints disappear when the mouse leaves after a click.
- Playback shows why the recordings list could not load, instead of `[object Object]`. Open Playback with the server
  stopped, then start it and refresh; the message should go away.
- New refresh and reset icons for cameras, and an `E:A` label for automatic exposure. Display only.
- Reset changes only the open camera, and only the changed setting is sent.
- Camera settings requests wait for each other, with a 15 second limit for connected cameras instead of 3.
- The code that saves a recording and keeps cameras in step was reorganized to allow for lost cameras. With none
  lost it is meant to behave as before. Record with several cameras, with each backend, and check the videos.
