# Live calibration capture

2026-12-25. Step 1 is built; the rest is design. Branch `jon/calibration-ui-redesign`, line numbers at 4c0a8bbb.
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

The camera with the highest error is not always the wrong one: turning the third camera of `freemocap_sample_data` by
0.5° leaves it at 3.8 px and puts the second at 4.6. Show the numbers; do not name a bad camera.

## Start to finish

1. Calibrate: start real-time if needed, `capture/calibration/start`.
2. Every frame: camera nodes, aggregator, `frame` with `calibration_capture`.
3. Stop: SkellyCam finishes the videos. The aggregator writes the detections, drops the estimate and reloads the
   calibration file. Body tracking resumes.
4. Job: detect the missed frames, start from the live cameras, bundle adjust, score, save.
5. The aggregator's one-second file check loads the result, as today.

## The solver bug

Fixed on this branch by step 1. It was in the code, not in old files: shown on the reference recordings with
`run_anipose_calibration` unchanged. "Today" below is the code before step 1.

- `resample_points` (`freemocap_anipose.py:81`) hands the solver up to 1000 corners per camera pair and takes the
  corners most cameras saw first. Once all cameras together have seen about 1000, corners that only some cameras
  saw are never used, and the cameras come out wrong. The rule came with aniposelib.
- `iterative_bundle_adjustment` returns the error of that sample (`bundle_adjust.py:243`), so the number stays low.
- `n_observations_used` is frames times cameras and `n_observations_rejected` is always 0
  (`run_anipose_calibration.py:126`).
- The board distances in the calibration log ignore lens distortion (`compare_calibrations.py:77`): on
  `freemocap_sample_data` it says 24% are within 1 mm. With the distortion removed it is 77%.

`freemocap_sample_data`, then the same recording with one of its frames repeated, as when the board lies still in
view of all three cameras. Error in px over every corner of the original recording: median / median of the worst
camera / 90th percentile. Ranges are two or three runs.

| Held still | Today says | Today | Step 1 | Step 5, tested, not built |
|---|---|---|---|---|
| no | 0.38 | 0.36 / 0.4 / 1.1 | 0.32 / 0.4 / 1.1 | 0.32 / 0.4 / 1.0 |
| 1 s | 0.32 | 2.3 / 2.6 / 5.7 | 0.5 / 0.7 / 1.4 to 1.7 | 0.34 / 0.4 / 1.1 |
| 3 s | 0.28 | 1.5 / 4.1 / 8 to 9 | 0.6 to 1.1 / 0.7 to 1.5 / 2 to 6 | 0.35 / 0.4 / 1.1 |
| 10 s | 0.24 | 5.7 / 13.4 / 21 | 1.3 to 1.5 / 1.6 to 2.2 / 4 to 8 | 0.39 / 0.5 / 1.2 |

**Step 1** gives every corner a camera pair shares the same chance to be drawn: `resample_points` alone changes. The
reference recordings as they are hold 123 and 671 corners that all three cameras saw. That is why no test failed.

The owner's 25 saved calibrations and the two reference recordings, geometric means in px:

| | Recordings | Median, today to step 1 | Worst camera | 90th percentile |
|---|---|---|---|---|
| Final solve got almost only corners every camera saw | 12 | 0.60 to 0.47 | 0.96 to 0.64 | 3.5 to 2.3 |
| The others | 15 | 0.47 to 0.46 | 0.58 to 0.55 | 2.0 to 2.1 |

- Dec 18 16:14 says 0.24 px while its worst camera is at 12.4. With step 1 it says 0.56 px, and its worst camera is at 0.8.
- Dec 19 16:36 says 0.12 px and its median is 0.24, but one corner in ten is off by more than 7.5 px; with
  step 1, 2.8. A still board hides this from the median, so the 90th percentile is saved with it.
- On half-second blocks the solver never saw, step 1 is also ahead: median 0.59 to 0.56, worst camera 0.85 to 0.77.

**What step 1 leaves.** The final solve drops corners above the 75th percentile of the worst pair, or 1 px if that is
larger. When a still board makes up more than three quarters of what the camera pairs share, the rest is dropped.

**Step 5** has no sample and no such cut: every detection counts, and outliers weigh less. The corners of a frame sit on
one rigid board, whose real shape is found too, because boards bend by about a millimeter. Over the 27 recordings the
90th percentile is better than with step 1 in 17 and worse in none, the median better in 8 and worse in 2, and it settles
in all of them in a third of the time. The [notes](calibration-solver-plan.md) have the numbers and the code.

It gives every lens a second distortion term. With `k1` alone the lens model ends inside the frame in 76 of the 96
different lenses saved on this machine. Of those, the middle case loses 8% of the image and the worst 36%. Points there
cannot be placed; triangulation counts them as not seen. With two terms it is 12 of the 92 lenses in the 27 recordings
instead of 77, and the worst loses 12%.

Part of the leftover error is motion, most likely because the cameras do not expose at the same instant: 0.3 px with
the board still, 3 px when it moves more than 16 px per frame.

## Measured

`freemocap_sample_data` (three 720×1280 cameras, 1,108 frames at 30 fps: 11 s of board, then a person) played from a
separate process into shared memory, through the real camera workers, aggregator and WebSocket server, to a client
process on a real socket. This includes the JPEG of every camera image. Two or more runs each, on a desktop in use.

| | Unchanged app | With live calibration |
|---|---|---|
| Frames that reach the client | 24.3 to 24.5 fps, 81 to 82% | 23.4 to 26.3 fps, 78 to 88% |
| Same, once the main process waits for the result (next section) | 29.6 to 29.8 fps, 99% | 29.6 fps, 99% |
| Frame written to decoded in the client, median, once it waits | 29 to 31 ms | 39 to 41 ms |

Milliseconds per frame with live calibration, in processing order. Each block runs in its own process.

| | Median | 99% | Max |
|---|---|---|---|
| Camera: board detection, board visible | 12.6 | 18 | 19 |
| Camera: board detection, no board | 9.7 | 21 | 37 |
| Aggregator: live calibration, all of it | 0.2 | 7 to 9 | 21 |
| Aggregator: everything | 2 to 4 | 14 to 21 | 24 |
| Main: JPEG of all three images | 5 to 6 | 9 to 12 | 26 |
| Main: compose the message | 0.8 | 2 | 6 |
| Main: encode it | 1.2 | 3 | |
| Main: send it | 0.2 | 0.6 | 4 |
| Lens solve, background thread, not per frame | 60 to 190 | 1500 | 1530 |

- The table leaves out two pauses that both versions have once per run: about 0.2 s at the first board triangulation,
  and one message that takes 130 to 170 ms to encode.
- All three cameras are placed 2.5 s after the board first appears. The live error per camera ends at 0.6 to 1.9 px,
  from 21, 35 and 50 counted views. The solver afterwards reaches 0.3 to 0.4.
- Two of the owner's recordings with four 1280×720 cameras, without the main process: 29.3 to 29.7 fps with and
  without live calibration; the aggregator needs 6 to 7 ms, 16 to 19 at 99%.
- With 8 and 12 synthetic cameras, a counted frame takes 11 and 18 ms at 99%.
- Array placement equals `robust_average_transforms` to 1e-15.
- Detecting ten missed frames per camera after Stop: 0.8 s for four cameras.

Not measured: drawing the traces, a slower computer.

## Found on the way: the live view loses one frame in five

This is in the app today, with or without calibration. The aggregator sets `result_ready_event`
(`realtime_aggregator_node.py:1110`) before the queue has carried its result to the main process.
`wait_for_result_ready` (`realtime_pipeline.py:496`) wakes, finds nothing, and `FrameRelay.run` sleeps 10 ms
(`frame_relay.py:63`; 16 on Windows). Until the result is picked up, the aggregator does not request the next frame
(`:661`).

Waiting for the result instead of the event gives the second row of the table above, and halves the delay from frame to
client, from 58 to 30 ms. The owner's own logs of Dec 22 and 23 show 16 to 23 fps delivered with tracking on and 30
with the cameras alone. A fix of its own; step 3 needs it to hold 30 fps.

## Build order

| Step | Done when |
|---|---|
| 1. Solver gets every pair's corners; error on every corner, per camera. [Plan](calibration-step-1-plan.md) | built: the still-board test passes and saved calibrations carry the errors |
| 2. Server knows what is recording; detections kept and reused | any stop ends a calibration as a calibration, also after a refresh; no recorded frame lacks a detection |
| 3. Live estimate in the aggregator, `calibration_capture` in the frame | 29 fps or more on `freemocap_sample_data`, measured as above |
| 4. Sidebar, traces, cameras and cloud in 3D | works through refresh, reconnect and server restart |
| 5. Solver without a sample. [Notes](calibration-solver-plan.md); needs a test against ground truth first | error lower on the saved recordings, worse on none, still board or not. Tested: true of the 90th percentile; the median gets worse in two |

No step needs live cameras. The engine is tested by replaying saved corner arrays with fixed expected counts and
errors; steps 2 and 3 with `MockCameraGroup` playing the reference recordings through the real pipeline.

**Overlap with pull request #998** (open, 254 files): 17 of the files this design touches.

- Step 1: none.
- Step 2: `camera_node.py`, `camera_node_config.py`, `realtime_pipeline.py`, `pubsub_topics.py`,
  `freemocap_application.py`, `message_model.py`, `message-contract.ts`, `recording-slice.ts`, `calibration-slice.ts`,
  `RecordingControlPanel.tsx`, `useMenuActions.ts`.
- Step 3: `TransportService.ts`, `websocket_server.py`, `charuco_board_ops.py`.
- Step 4: `en-english.json`; and `openapi.json` and `schema.ts`, both generated.
- Step 5: `charuco_board_ops.py`, where it deletes a function 35 lines below the edit there. Git merges both.

Most of its edits there add lines. Two meet ours: the stop button (it hides the main button per window, we let the
server say what is recording) and the detection block in `camera_node.py`. It also moves to OpenCV 5.1, which its author
says corrects ChArUco corners by half a pixel. Steps 2 to 4 start after it, or it rebases onto them.

## Not covered

- The check that a loaded calibration still fits. It is the existing geometry matcher and needs its own tuning.
- Automatic stopping.
- `freemocap-ui/prototypes/calibration-mode` predates these decisions: it stops by itself and shows position
  numbers.
