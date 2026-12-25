# Calibration mode

2026-12-25. Design for review; nothing here is built. Branch `jon/calibration-ui-redesign`.

Mock-up: [prototypes/calibration-mode](../../freemocap-ui/prototypes/calibration-mode/index.html).
It replays two real calibrations: the corner traces, view counts, camera estimates and solved
positions are measured, not drawn by hand.

## Goal

Press **Real-time processing**. The app says whether the calibration still fits. If it does not,
one button turns the same videos and 3D view into a guided calibration, and turns them back when it is
done. No button can end a calibration recording the wrong way.

## Agreed

Owner decisions, 2026-12-25:

1. Check first, then guided capture. A switch on the record button and background calibration were the
   alternatives.
2. The videos and 3D view stay in place. The left sidebar changes.
3. Capture runs with real-time on, tracking only the board.
4. Live board detections are kept and reused. Only frames real-time skipped are detected afterwards.
5. Corner traces are drawn on the videos. Old ones are dim but visible.
6. Shared views are counted per camera and per pair of cameras.
7. Camera positions are estimated live and shown in 3D. Bundle adjustment refines them after recording.
8. The existing message stream and overlay path carry all of it.

## Proposed

These change behaviour and need a yes:

1. **Count a view only when the board has moved.** Raw frame counts mislead: one recording had 236
   shared frames for a camera and only 9 different views.
2. **Remember each camera's lens** between calibrations. This makes the live 3D estimate usable and the
   final result about 2.6 times more repeatable (see below).
3. **Stop by itself** when every camera has enough views and the floor is set.
4. **Show how far camera positions could be off**, not reprojection error. The recording with the lowest
   reprojection error (0.12 px) had lens values 10 to 25% away from the best estimate.

## What real recordings showed

Four saved calibrations from this machine, one 5×3 board with 58 mm squares, 3 or 4 webcams placed 0.4
to 1.7 m apart. Reference rigs are solved, not measured with a ruler, so these numbers compare methods;
they are not absolute accuracy.

**Is the fast estimate good enough to show live?** Distance from the solved camera positions, three
December recordings:

| Start | Off by | When |
|---|---|---|
| Today's (`cv2.initCameraMatrix2D`) | 84 to 1736 mm | still true at the end of the recording |
| Lens remembered from other recordings | 21 to 122 mm | from the first shared views on |

The math itself is cheap: about 1 ms per board view, and 16 to 126 ms to place all cameras. The lens is
what makes it good or bad.

**Does the final result repeat?** Each recording was split into two interleaved halves and solved twice.
Cameras cannot move between halves, so any difference is error:

| Solver | Largest camera difference | Median |
|---|---|---|
| Today | 153 mm | 76 mm |
| Each half solves its own lenses first, then holds them | 136 mm | 44 mm |
| Lens remembered from the other recordings, held | 53 mm | 29 mm |

**Why the lens matters.** The same physical camera got focal lengths from 763 to 1070 px across saved
calibrations at one image size. Solved alone from varied views of the board, it stays within 906 to 945 px.

**Where the wait goes** between Stop and Calibrated, six runs, 21 to 48 s each:

| Reading, drawing and writing annotated videos | Finding the board | Starting workers | Solving | Saving |
|---|---|---|---|---|
| 39% | 22% | 21% | 15% | 3% |

Real-time runs at 27 to 30 fps when it tracks only the board, against 30 fps recorded, so few frames are
skipped after the first second.

## The screen

| Part | Normally | During calibration |
|---|---|---|
| Sidebar | Cameras, calibration status, Start Recording | Board, views per camera, views per pair, floor, Finish, Cancel |
| Top bar | Tabs and real-time buttons | One instruction, readable from across the room, and the time |
| Videos | Video and tracking | Video, corner traces, that camera's progress. The two cameras being asked for are outlined |
| 3D | Person | Estimated cameras, a dot for every single estimate, lines between cameras that share views, the board, the floor |

Traces are teal where another camera saw the board too, and grey where only this camera did.

| State | Sidebar buttons | Instruction |
|---|---|---|
| Capture | Finish, Cancel | what to do next |
| Solving | Cancel | Solving |
| Result | Done, Redo | Calibrated |
| Result, a camera is short | Redo, Use anyway | Cam 4 needs more views |
| Failed | Redo, Cancel | the reason |

- The mode is on exactly while the server reports a calibration capture. A refresh or reconnect returns
  to it.
- Tabs, processing settings and Start Recording are not shown, so there is one way to stop.
- Each video keeps its camera-settings gear, so exposure can be fixed on the spot.
- Cancel keeps the videos. They appear in Playback as not calibrated. Nothing is deleted.
- The board's square size can be corrected at any time. It only scales distances.
- The server sends codes and camera IDs. The UI turns them into translated text.

The viewer then has three modes. Only the first and last exist today:

| Mode | On when | Videos | 3D | Data |
|---|---|---|---|---|
| Live | real-time runs | tracking overlay | tracked models, calibrated cameras | `frame` |
| Calibration | a calibration capture is running, or a saved one is open in Playback | corner traces, current board | estimated cameras, dots, links, board, floor | `frame` and `calibration_capture` |
| Playback | a recording is open | recorded overlay | saved reconstruction | saved files |

Calibration mode has its own 3D layers. The layer choices made for the other modes come back afterwards.

Calibration status, in the sidebar and as a strip over the 3D view when something is wrong: OK,
Checking, Cameras moved, Cam 5 not calibrated, No calibration.

## Counting

- **View:** a synchronized frame in which a camera finds at least 6 board corners, the minimum for a pose.
- **Shared:** at least one other camera has a view in the same frame.
- **Counted:** shared, and the corners are on average more than 2% of the image diagonal away from every
  view already counted for that camera. Holding still adds nothing.
- **Pair count:** frames both cameras share where at least one of them counted a view.
- **Linked:** a chain of pairs, each with at least 3 counted views, connects the camera to all the others.
- **Enough:** 15 counted views per camera, and every camera linked.
- **Floor:** the board lay still for one second. The latest time wins, so it can be laid again. Stillness
  is judged from pixels in each camera, not from triangulated points, which are too noisy (#963). A floor
  that puts any camera underground is refused (#862).
- **Instruction:** floor first, then the camera with the fewest views together with the camera it already
  shares most with. It changes only when that camera is done or another falls three behind.
- **Finish:** automatic one second after everything is enough and the floor is set. By hand as soon as every
  camera is linked. Without a floor, the calibration is saved without one and the result says so.

The numbers 3, 2%, 15 and one second are starting values. Step 1 below fixes them on recorded data.

## Live cameras in 3D

1. **Lens:** remembered if known, otherwise solved in the background from the varied views so far, using
   at most 25 views.
2. **Board pose** per view: the existing `estimate_pose_points`.
3. **Rig:** the existing `get_initial_extrinsics`, over counted views, at most four times a second. A
   camera appears when it is linked.
4. **Dots:** one position per camera per counted shared view.
5. The estimate goes to the aggregator as a provisional calibration. Frames then carry `cameras` with
   `match_kind: "estimated"`, and the board as its existing `charuco_board` model at full frame rate. The
   calibration file is not touched.
6. Until the floor is set, the scene is levelled by the cameras' average up direction.
7. When solving finishes, cameras move to their solved positions, typically 2 to 10 cm, and turn green.

**Remembered lens:** one record per camera ID and unrotated image size, holding focal length, distortion,
up to 60 varied views, their recordings and dates. Each accepted calibration adds its views and solves
again. If new views disagree by more than 5%, the app says the lens changed and starts that camera over.
Camera IDs come from the USB path, so a camera on another port also starts over.

## After the last view

1. Stop recording. The capture worker writes its detections to the existing cache file.
2. Detect the board in skipped frames only. During capture the camera nodes check every frame they get;
   today they skip ten after losing the board. `video_node.py` already matches cached detections to recorded
   frames; it has had nothing to read since #941 stopped creating the recorder.
3. Solve lenses, then solve the rig with lenses held.
4. Solve two halves to get the position spread.
5. Save, switch the live calibration, show the result.
6. Draw annotated videos afterwards, as their own task.

Target: result within 10 s of a 15 s capture on this machine.

## One recording, one stop

- Core holds one `CaptureRecord`: kind, recording, start time, phase. `app_state` carries it, so every
  window agrees on what is being recorded.
- `POST /freemocap/capture/start` takes the kind. `POST /freemocap/capture/stop` finishes according to the
  record, whichever button or route sent it. The four existing capture routes call the same functions.
- Start Recording moves from SkellyCam's route to this one. The stop response must include the timing
  summary that the completion dialog shows.
- SkellyCam gains a generic "recording stopped" callback, so Core also finishes correctly when SkellyCam's
  own route stops the cameras. SkellyCam learns nothing about calibration.
- Board-only tracking belongs to the record. It ends when the record ends, including on errors. Real-time
  settings changed during capture apply afterwards.
- Calibrate opens the cameras and starts real-time when they are not running.

## Message

A new replace kind, `calibration_capture`. Sent on connect, four times a second while capturing, and on
change afterwards. Every message is complete on its own.

```
kind: "calibration_capture", version: 0
capture: null, or
  recording_name, recording_path, started_at
  phase: capturing | solving | complete | failed | cancelled
  board: {squares_x, squares_y, square_length_mm, chosen_by: auto | user}
  views_needed
  cameras: [{id, index, image_size, views, lens: remembered | solving | changed, placed,
             trace:     {columns: [x, y, shared], dtype, data}, oldest first
             estimates: {columns: [x, y, z], dtype, data}}]
  pairs: [{camera_ids, views}]
  floor: missing | set
  next_action: {code: lay_floor | show_pair | done, camera_ids}
  result: null, or {calibration_path, position_spread_mm, short_camera_ids, floor_problem}
  problem: null, or text
```

Trace points within 3 px of each other are merged. The recordings above then need 19 to 30 KB per message,
about 0.1 MB/s, under 2% of the frame stream.

## Where the code goes

| Piece | Place |
|---|---|
| Board detection and board choice | SkellyTracker, unchanged |
| Recording-stopped callback | SkellyCam |
| Counting, floor, instruction, lens, rig | `core/tasks/calibration/live_capture/`: pure, no I/O, no clock |
| Remembered lenses | `core/tasks/calibration/shared/lens_memory.py` |
| Capture worker | `core/pipeline/realtime/calibration_capture_node.py`, replaces `charuco_recorder_node.py` |
| Capture record and routes | `app/freemocap_application.py`, `api/http/capture/` |
| Message | `core/streaming/message_model.py`, `packages/freemocap-client` |
| Sidebar, instruction, traces, 3D layers | `freemocap-ui/src/components/calibration-mode/` |

Traces use the existing per-camera overlay worker (`offscreen-renderer.worker.ts`, `OverlayManager`). It
keeps one trace picture per camera, redraws it only when a message arrives, and lays it under the current
frame's points. The capture worker starts with the pipeline and idles, because starting a process takes
several seconds on Windows.

## Build order

Each step lands on its own.

| Step | What | Done when |
|---|---|---|
| 0. Stop the crashes | Capture record and single stop. Blank window in Playback. Calibrating in Playback no longer replaces the live calibration | Every stop path finishes a calibration correctly, including after a refresh and a server restart |
| 1. Engine on saved recordings | Counting, floor, instruction, lens memory, live rig, lens-held solve, position spread, and a replay command | Two halves agree better than with today's solver on every reference recording, and the starting numbers above are fixed |
| 2. Live capture | Capture worker, reused detections, faster finish | Result within 10 s. No recorded frame lacks a detection result, and live corners agree with the same frames detected from video to a fraction of a pixel |
| 3. Calibration mode | Message, sidebar, instruction, traces, 3D layers | The mock-up's flow works with real cameras, and survives refresh, reconnect and restart mid-capture |
| 4. Fit check | Status and strip | No false "Cameras moved" on fresh calibrations; catches a moved and a rotated camera |
| 5. Playback | The same view from a saved capture, a calibration card per recording, calibrations listed as calibrations | An old recording can be reviewed and recalibrated without touching the live calibration |

Step 1 is the one that decides quality, and it needs no cameras or UI. Step 4 needs step 1's replay:
today's check failed 5 of 6 brand-new calibrations.

Open pull requests #991 and #992 change the same UI files as steps 0 and 3.

## Tests

- **Replay:** the engine runs on recorded corner detections with fixed expected counts, floor frame and
  camera positions. Same input, same output, no clock.
- **Contract:** message round trip in Python and TypeScript, and an unknown phase or code is ignored safely.
- **Control path:** wrong stop, double start, refresh, server restart and late responses during capture,
  following "Client recovery and stable controls" in [message-protocol.md](../03-transport/message-protocol.md).
- **By hand:** one person, real cameras, reading the instruction from where they stand.

## Left out

Background calibration, adding views to a finished capture, new board presets, other solvers.

## Open

- Autofocus cameras change their lens. Turn autofocus off during capture, or only warn?
- Was the live recorder turned off on purpose in #941? No reason is recorded.
