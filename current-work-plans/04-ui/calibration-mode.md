# Live calibration capture

2026-12-25. Design; nothing here is built. Branch `jon/calibration-ui-redesign`, line numbers at 4c0a8bbb.
Timings come from throwaway spikes on this machine (i9-12900KF, 24 threads); see "Measured".

## Owner decisions

- Check first, then guided capture. The videos and 3D view stay; the left sidebar changes.
- Capture runs with real-time on, tracking only the board. Live detections are kept. After Stop, only frames
  live tracking missed are detected.
- Dim traces of every tracked corner, drawn through the existing overlay path.
- Shared views counted per camera and per pair.
- Camera positions estimated live and shown in 3D, then refined by bundle adjustment after Stop.
- **Reprojection error is the measure of quality.** Camera positions are for looking at.
- **Nothing is remembered per camera between calibrations.** `camera_id` is 16 bits of a hash of the USB device
  path (SkellyCam `detect_cameras_devices.py:64`), so it names the port. Two swapped cameras keep their IDs.
- **Only the user stops a capture.** Automatic stopping is a separate design, to be worked out together.

## Which process does what

Each row is its own process, so each has its own 33.3 ms per frame.

| Process | Work per frame | Code | State |
|---|---|---|---|
| `RealtimeCameraNode`, one per camera | detect the board | `camera_node.py:302` | exists; today skips 10 frames after a miss |
| `AggregationNode` | join cameras, count views, estimate cameras, triangulate, reprojection error | `realtime_aggregator_node.py:877` | join, triangulate and error exist; count and estimate are new |
| Main (FastAPI) | JPEG, compose, encode, send | `websocket_server.py`, `frame_relay.py` | exists; one new optional field |
| Browser: camera worker, one per camera | draw image, traces, corners | `offscreen-renderer.worker.ts` | exists; traces are new |
| Browser: 3D worker | draw cameras and board | `viewport3d.worker.tsx` | exists; streamed cameras are new |

No process is added. `LiveGeometryMatcher` is the pattern: an object the aggregator owns, called once per frame,
with one background thread for slow work and results taken over between frames.

## In the aggregator, every frame

New package `core/tasks/calibration/live_capture/`: arrays in, numbers out, no I/O, no clock.
`LiveCalibration.update()` replaces the `geometry_matcher.update()` call at line 877 while a capture is active.

1. Copy corners into a `(cameras, corners, 2)` array. Set their cells in each camera's trace bitmap.
2. Camera sees the board: 6 or more corners, the `solvePnP` minimum used by `estimate_pose_points`.
   Shared frame: 2 or more cameras see it.
3. Counted view: a shared frame whose corners are on average more than 2% of the image diagonal from every view
   already counted for that camera. Most frames end here.
4. For a counted frame: `cv2.solvePnP` per camera that sees the board, keep the poses.
5. Place cameras: relative pose per pair and frame, robust average per pair, strongest pairs first from the
   best-connected camera. Same math as `get_initial_extrinsics`, on arrays.
6. Hand the result to `CalibrationStateTracker` (next section).

**Lens.** `solvePnP` needs one, and it can only come from this capture. On the background thread,
`cv2.calibrateCamera` runs on up to 25 counted views of one camera, first at 4 views and then each time that
camera has 1.5 times as many. The thread also recomputes that camera's poses. OpenCV releases the GIL during the
solve (longest pause seen in the other thread: 6 ms), and the new lens is taken over at the next frame.

**If the estimate throws,** log it, put the text in the message's `problem`, and keep storing detections.
Recording and final calibration do not depend on it.

## Into the existing triangulation, error and camera messages

New `CalibrationStateTracker.install_estimate(cameras)`, next to `apply_matching` (`calibration_state.py:195`).
It sets the triangulator and a binding in which unplaced cameras stay unmatched. Everything downstream then
works unchanged:

- `try_angulate` triangulates the board and returns error per camera and corner.
- `AggregationNodeOutputMessage.calibration_bindings` becomes `frame.cameras`.
- `reprojection_diagnostics` becomes `frame.diagnostics.reprojection`.
- The board is already streamed as the `charuco_board` model.

Needed around it:

- `estimated` in `CalibrationMatchKind`, `CameraCalibrationMatch` and `CameraCalibrationMatchSchema`. The client
  rejects frames with an unknown value, so all three change together.
- At capture start, drop the loaded calibration. Until Stop, do not poll the calibration file and do not run
  the geometry matcher.
- Reset the keypoint filter and board fit when the cameras change.
- Outlier rejection off. On a calibration from before the cameras moved it takes 5 ms per frame and up to 15,
  against 1.2 ms without it.

## Keeping and reusing detections

This worked from June 30 (#807) until f7580ee8, merged Dec 1 in #941, deleted the eight lines that create
`CharucoRecorderNode`. Still there: the start and stop signals (`calibration_router.py:236,285`, no subscriber
today), board-only mode (`realtime_pipeline.py:441`), and the reader that detects only uncached frames
(`video_node.py:369`).

- The aggregator keeps the detections, since it already receives every one. `charuco_recorder_node.py` goes; its
  writer and file format stay. `test_calibration_cache_e2e.py:55` asserts there is no recorder and must change.
- Check every frame during capture instead of skipping 10 after a miss. There is time for it (see "Measured").
- Enter board-only mode before recording starts. Today it is after, so the first frames still run the body tracker.
- After Stop, wait for the aggregator to confirm the file is written, then start the job. Today they would race.
- The solver starts from the detections. Annotated videos are drawn afterwards.

## HTTP

No new endpoint.

| Route | Change |
|---|---|
| `POST /freemocap/capture/calibration/start` | 409 without a live pipeline. Order: board-only mode, start signal, record |
| `POST /freemocap/capture/calibration/stop` | waits for the detections file before launching the job |
| `POST /freemocap/realtime/apply` | 409 during a capture, so settings cannot turn body tracking back on |
| `GET /freemocap/calibration/content`, `/most-recent` | metadata gains reprojection error per camera |
| `POST /skellycam/camera/group/all/record/stop` | unchanged, but the main record button calls it and Core never hears |

The last row is the two-stop-button crash. The server does not know what kind of recording is running:
`FreemocapApplication` gets `capture: {kind, recording, started_at} | None`, set in `start_recording_all`.
To also catch SkellyCam's own route, `CameraBackendManager.stop_recording_all_groups` calls an optional
"recording stopped" callback. That is a SkellyCam change of a few lines and needs its own yes.

## WebSocket

**`frame`** gains one optional field, complete in every message, present only during a capture:

```
calibration_capture:
  cameras: [{id, shared_frames, views, placed, error_px,        median over all counted views
             trace: {cell_px: 6, columns, rows, bits},          one bit per cell, 3.2 KB at 1280x720
             positions: float32 xyz}]                           one per counted view: the cloud
  pairs:   [{camera_ids, views}]
  problem: text or null
```

About 16 KB per frame for four cameras, constant except for the cloud. A board-only frame is 58 to 93 KB now.
It goes in the frame rather than a new message kind because it describes that frame, needs no second sender or
retained copy, and a refresh recovers from the next frame.

**`app_state`** gains `capture: {kind, recording_name, recording_path, started_at} | null`.

**`progress`** is unchanged and already reports the calibration job.

## Client

| File | Change |
|---|---|
| `message-contract.ts:235,281`, `TransportService.ts:216` | the two fields; `subscribeToCalibrationCapture`, like diagnostics |
| `recording-slice.ts:210`, `calibration-slice.ts:161` | what is recording comes from `app_state.capture`, not from which button this window pressed |
| `SidePanelContent.tsx:190` | during a capture, one panel: views and error per camera, views per pair, Stop |
| `canvas-manager.ts`, `offscreen-renderer.worker.ts:69` | new `trace` message per camera; the worker keeps it as one small bitmap under the current corners |
| `ThreeJsCanvas.tsx`, `MocapCameraRenderer.tsx:105` | draw `frame.cameras` when `estimated`. Today 3D draws only the calibration file: `camerasReceived` fills a Redux slice nothing reads |
| 3D cloud | points from `positions` |

`frame.diagnostics.reprojection` already reaches the client every frame (`ServerContextProvider.tsx:110`) and no
screen reads it.

## Start to finish

1. Calibrate: start real-time if needed, `capture/calibration/start`.
2. Every frame: camera nodes, aggregator, `frame` with `calibration_capture`.
3. Stop: SkellyCam finishes the videos. The aggregator writes the detections, drops the estimate and reloads the
   calibration file. Body tracking resumes.
4. Job: detect the missed frames, start from the live cameras, bundle adjust, score, save.
5. The aggregator's one-second file check loads the result, as today.

## The reprojection error the app reports

`iterative_bundle_adjustment` returns the error of the corners it sampled, not of the recording
(`bundle_adjust.py:216,243`). `resample_points` (`freemocap_anipose.py:81`) fills that sample with the corners
seen by the most cameras first. Over the 25 saved 5×3 calibrations on this machine:

- Reported error: median 0.49 px. Same solver, every corner two or more cameras saw: 90th percentile 2.2 px
  (median recording), above 5 px in 7 recordings, 6 of which report under 1 px.
- In 12, at least 95% of the corners in the final solve were seen by every camera. Views between only some
  cameras, which pair counts would ask the user for, were left out.
- Dec 18 16:14: the file says 0.24 px. Scored on its whole recording, the four cameras are at 4.6, 14.0, 7.0 and
  0.7 px. On the counted views, a fresh run of the solver is at 14.7 px and the live estimate at 1.4.
- Part of the leftover is motion, most likely because the cameras do not expose at the same instant. Error rises
  from 0.3 px with the board still to 3 px when it moves more than 16 px per frame.

Change now: compute the reported error on every corner, per camera, and save it with the calibration.

Not solved: which corners the solver should get. Spreading the sample evenly over board positions was better in
8 of 25 recordings, worse in 3 (held-out 90th percentile, 10% margin). Dropping fast frames did not help in the 7
tried. This needs work on saved recordings before live counts mean what they say.

## Measured

The real `RealtimePipeline`, with its worker processes, shared memory and pub/sub, fed two recordings (Dec 18 and
Dec 22, four 1280×720 cameras) at 30 fps: two runs unchanged, five with the live calibration in the aggregator.
Detection was timed separately, four trackers in parallel. Milliseconds per frame, in processing order:

| | Median | 99% | Max |
|---|---|---|---|
| Board detection per image, board visible | 10 to 13 | 15 to 18 | 24 |
| Board detection per image, no board | 9 to 13 | 14 to 17 | 23 |
| Live calibration, all of it | 0.4 | 9 | 13.5 |
| counting and poses | 0.2 | 3 | 6 |
| placing cameras, only on counted frames (1 in 5) | 2.8 | 8 | 9 |
| Everything the aggregator does, live calibration included | 6 to 7 | 16 to 19 | 22 |
| Rebuilding the static half of the message when cameras move | 1.4 | | 2.5 |
| Lens solve, background thread, not per frame | 60 to 190 | 1500 | 1530 |

| | Unchanged | With live calibration |
|---|---|---|
| Output rate | 29.3 to 29.5 fps | 29.3 to 29.7 fps |
| Frames processed | 97.5 to 98.0% | 97.5 to 98.6% |
| Frames with the board checked, per camera | 65 to 96% | 98 to 99% |
| Frame written to result received, median | 35 to 36 ms | 36 to 38 ms |

- Both versions pause once, for 0.2 to 0.4 s, around the first board triangulation. The table leaves it out.
- All four cameras were placed 5 to 6 s into both recordings.
- Live error per camera at the end: 0.6 to 3.5 px (Dec 18), 0.8 to 1.3 px (Dec 22), over five runs. Replayed on four recordings,
  `calibrateCamera` ends at 1.2 to 1.5 px and today's `initCameraMatrix2D` at 1.8 to 2.6.
- Array placement equals `robust_average_transforms` to 1e-15. With 8 and 12 synthetic cameras, a counted frame
  takes 11 and 18 ms at 99%.
- Detecting ten missed frames per camera after Stop: 0.8 s for all four.
- An earlier note said 16 to 126 ms to place cameras. That was `get_initial_extrinsics` run from scratch over every
  frame of a finished recording, in Python loops. It is not a per-frame cost.

Not measured: real cameras, JPEG encoding in the same run, drawing traces, a slower computer.

## Build order

| Step | Done when |
|---|---|
| 1. Report error on every corner, per camera | saved calibrations carry it; the Dec 18 file no longer reads 0.24 px |
| 2. Server knows what is recording; detections kept and reused | any stop ends a calibration as a calibration, also after a refresh; no recorded frame lacks a detection |
| 3. Live estimate in the aggregator, `calibration_capture` in the frame | same rates as above with real cameras |
| 4. Sidebar, traces, cameras and cloud in 3D | works through refresh, reconnect and server restart |
| 5. Which corners the solver uses | held-out error lower on the saved recordings, worse on none |

Steps 1 and 5 need no cameras. The engine is tested by replaying saved corner arrays with fixed expected counts
and errors; steps 2 and 3 with `MockCameraGroup` driving the real pipeline.

Open pull request #998 (254 files) edits `camera_node.py`, `realtime_pipeline.py`, `message_model.py` and
`TransportService.ts`, includes #992's button fix and a blank-window fix, and moves to OpenCV 5.1, which its author
says corrects ChArUco corners by half a pixel. Steps 2 to 4 start after it, or it rebases onto them.

## Not covered

- The check that a loaded calibration still fits. It is the existing geometry matcher and needs its own tuning.
- Automatic stopping.
- `freemocap-ui/prototypes/calibration-mode` predates these decisions: it stops by itself and shows position
  numbers.
