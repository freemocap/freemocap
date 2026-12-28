# Calibration view

2026-12-26. Built on `jon/calibration-ui-redesign`, which starts at 4c0a8bbb. "Enter Calibration Mode" opens it. It
takes the whole window, with a blue frame around it, until the calibration is done. [How the calibration shows from the
outside](#from-the-outside) is described below.

## Owner decisions

- Guided capture in the live view. The videos and the 3D view stay; a blue frame around the window, with the title
  "Calibration mode", and the sidebar say that this is calibration and nothing else.
- Everything that has to do with calibrating is in here: the board, the ground plane, the reference frame, loading a
  calibration. Outside there is only how the calibration is, where it comes from and the way in.
- A record button is plain with a red dot. Only what is recording is filled red, with a square that stops it.
- Every camera has one color, around its image, in the tables and in 3D, in the normal view too: MATLAB's `lines`
  ([orderedcolors](https://www.mathworks.com/help/matlab/ref/orderedcolors.html), R2025a values; the older purple and dark
  red have too little contrast on black). It goes by the camera's index, so it stays when other cameras come and go
  (`camera-colors.ts`). The frame hugs the image, never the black around it: `CanvasManager` gives the view the shape of
  the images that arrive.
- In 3D a camera is about as large as it is, without a number; its color says which one it is.
- Live detections are reused. After Stop, only frames that live tracking missed are detected.
- **Reprojection error is the measure of quality.** Camera positions are for looking at.
- **A calibration does not get bad with age.** The age is one of its details and nothing follows from it.
- **Nothing is remembered per camera between calibrations.** `camera_id` is 16 bits of a hash of the USB device
  path (SkellyCam `detect_cameras_devices.py:64`), so it names the port. Two swapped cameras keep their IDs.
- **Only the user stops a capture.** Automatic stopping is a separate design, to be worked out together.
- The solver starts from the detections. The videos are annotated afterwards.
- In this view, show the numbers and do not name a bad camera. Turning the third camera of `freemocap_sample_data` by
  0.5° leaves it at 3.8 px and puts the second at 4.6. From the outside a camera is named, by the turn that would fix it.

## The four states

| | Sidebar | Videos | 3D |
|---|---|---|---|
| Ready | Record Calibration; the loaded calibration with its recording, Load; which camera sees the board, reprojection error of the loaded calibration on it; ground plane; board settings | corners found now; the frame of a camera that does not see the board is dimmed | cameras of the loaded calibration, board |
| Recording | time, Stop Recording & Calibrate; ground plane; shared views and error per camera; shared views per pair | also a dim trace of every corner so far, shared views | estimated cameras with one point per estimate, board |
| Calibrating | time, Close, Cancel Calibration; the steps of the job: frames per camera, then the reprojection error as it falls; ground plane; shared views per pair | live | the last estimate |
| Calibrated | Record Again, Done; ground plane; shared views and error per camera; shared views per pair | live | the finished cameras |

What the server says decides the state (`calibration-mode-slice.ts`), so a reload, another window or a restarted server
end up in the right one. Only whether the view is open belongs to the window. It also opens by itself in a window that
finds a calibration being recorded.

- **The view can be closed while it calibrates, and says so.** The job goes on in the progress panel. Opening the view again
  goes on with it.
- The progress panel shows in this view, too. It starts collapsed, because the sidebar has the details.
- The table of shared views has every camera on both sides, in the same order.

## From opening to the result

1. **Open.** `POST /freemocap/realtime/apply` with `boardOnly: true` and every camera. The settings go along unchanged:
   `LiveTracking` keeps what the user chose apart from what the workers run, so closing brings it back. Without connected
   cameras nothing is sent: the view opens with the camera picker (see below). As soon as cameras are connected, the
   board is tracked.
2. **Record.** `POST /freemocap/capture/calibration/start`. `CalibrationRecording` (`app/calibration_recording.py`) lets
   the live pipeline follow the recording, then starts it. A pipeline that is still starting joins later.
3. **Every frame.** Camera workers detect the board. The aggregator's `LiveCapture` counts, estimates the cameras and keeps
   every detection. The `frame` message carries `calibration_capture`.
4. **Stop**, from whichever button or by closing the cameras. SkellyCam finishes the videos, the aggregator writes the
   detections, the job starts. Then live tracking goes on with the calibration from before.
5. **Job.** The video workers publish the kept detections at once, detect the missed frames, and wait. The solver has the
   processor to itself; drawing beside it made it three times as slow. Then the videos are annotated. If that fails, the
   calibration stands and the job says why there is no video. `calibration_progress.py` puts how far it is into every
   message of the job.
6. **Result.** The client loads the file as soon as the job is complete, through `GET /freemocap/calibration/files` and
   `/content`, which answer while the recording is still busy with its videos. The file can be edited from then on, too.

## Which process does what

Each row is its own process, so each has its own 33.3 ms per frame. None was added.

| Process | Work per frame | Code |
|---|---|---|
| `RealtimeCameraNode`, one per camera | detect the board in every frame; recognize 5×3 or 7×5 when set to Auto | `camera_node.py` |
| `AggregationNode` | join cameras, count views, estimate cameras, triangulate, reprojection error | `core/tasks/calibration/live_capture/` |
| Main (FastAPI) | JPEG, compose, encode, send | `websocket_server.py`, `frame_relay.py` |
| Browser: camera worker, one per camera | image, trace, corners | `offscreen-renderer.worker.ts`, `board-overlay-renderer.ts` |
| Browser: 3D worker | cameras, estimates, board | `CalibrationCameraRenderer.tsx`, `CalibrationFraming.tsx` |

`live_capture/` is arrays in, numbers out: no clock, and no file but the detections at the end.

- A camera sees the board with 6 corners or more. A **shared view** is a frame in which another camera sees it too. The
  finished calibration counts the same way (`shared/shared_views.py`) and saves the counts with the errors.
- Frames whose corners moved at least 2% of the image diagonal since every frame kept before are kept for the estimate:
  `cv2.solvePnP` per camera, a robust average per pair, strongest pairs first. Same math as `get_initial_extrinsics`.
- The lens comes from this capture only: `cv2.calibrateCamera` in a background thread, from 4 kept frames on and again
  each time there are 1.5 times as many, up to 40. A single row of corners is left out: it says nothing about the lens.
- The ground plane is set once the board has lain still for 10 frames, by the rule the finished calibration uses, and
  only from a board that comes out about as large as it is.
- If the estimate throws, the message says so in `problem`. Counting, recording and the finished calibration go on.

## The ground plane

**Set Ground Plane** takes the board where the cameras see it at that moment. It works before a recording, during it and
after it: `POST /freemocap/calibration/ground-plane`.

- `BoardNow` in the aggregator keeps the last second. The click takes the mean since the board has been lying still, and of
  a board in a hand the last frame alone. It needs two cameras that see the board. When it fails, the reason stands under
  the button.
- It is kept as pixels (`BoardOnGround`), since there may be no calibration yet. The calibration in use is put on it at once,
  in its file and in the copies the next start reads. So are the live estimate and the finished calibration of the next
  recording. `output_data/ground_plane_board.json` keeps it with that recording, so calibrating it again gives the same ground.
- Cameras that disagree on the corners by more than 5 px were moved in between. The calibration in use then stays where it is
  and the sidebar says why; a finished calibration goes back to the automatic way.
- It is forgotten when the view is closed or an image is turned. By the next time the cameras may have been moved.

**Automatic while recording** is the way without a click: where the board lay still the longest, for 10 frames or more. A
click counts more. **Reference frame offset** turns and moves the calibration in use against its ground plane, and belongs to
the settings of live tracking until it is saved to the calibration.

The solver does not get to see the clicked board. In simulated recordings of four cameras 2.5 m from the ground that costs
a little: their heights were off by 8 to 23 mm (0.1 to 0.3°), against 2 to 11 mm when the board lay still in the recording
itself. But when a camera had been moved after the click, a single such frame in the solver bent the whole calibration by 0.2
to 1.9 m, and the reprojection error stayed below 0.5 px.

## From the outside

The section "Capture volume" of the sidebar has one word for the calibration. A click on it opens the rest, with **Enter
Calibration Mode** at the end. That button stands there by itself only while there is no calibration that fits. The notice
over the 3D view tells why Real-time processing cannot reconstruct, and comes only while that runs
(`components/capture-volume/`). The 3D view itself is never replaced. The first line that applies counts:

| What is known | Section | Notice |
|---|---|---|
| no calibration | Not calibrated | No calibration |
| a connected camera is not in it | Cameras don't match | Not in this calibration: Camera 5 |
| live tracking measures a high error | High reprojection error | Reprojection error is high: 5.7 px, Camera 1 bumped or moved? |
| otherwise, however old it is | Calibrated | none |

- The details: the recording it was made from, with its folder and its videos in Playback one click away, age, cameras,
  reprojection error and, while live tracking measures it, the live reprojection error. The first error is of the board
  corners the calibration was made from, the live one of what is tracked now. The points of a person are never as exact:
  3 px beside 0.3 is normal.
- Age is the time since the recording it was made from, however late that was calibrated. The time of the file changes when
  its ground plane is saved. A recording that does not say when it was made, such as imported videos, counts from now.
- The live error stays while the cameras are paused.
- Cameras go by the index and the color they have now. One that is gone keeps its old index, or shows as – without a color
  if another camera has that index now. Until live tracking says which cameras are in the calibration, the section expects
  what the server will do (`matchesByIndex`): go by the IDs or, if it does not know all of them, by the indices.
- Hovering "Bumped or moved?" gives the nudge: "1.2° right and 0.6° down, seen from behind the camera", and the error
  after it. A click keeps it open, and it follows the camera about once a second.
- Until there are images, the camera view shows every camera that was found, in the place and the color its image will have,
  to check on or off, and a large **Connect** below (`camera-views/CameraPicker.tsx`). It is the same choice as in the camera
  list. **Start Real-time processing** is checked at first and starts it as soon as the cameras are connected. The
  calibration view has the picker without that box, since it tracks the board anyway.
- What comes next stands out: Connect Cameras and Enter Calibration Mode are filled then, Start Mocap Recording gets lighter.
  None is ever blocked. A single camera needs no calibration, so nothing asks for one.

### The live check

`core/tasks/calibration/live_check/`, in the aggregator. It keeps the last 3 s of detections, 15 samples 0.2 s apart. Once
a second a thread of its own measures them; the last word stays until there is a newer one or the cameras stand to each
other in another way. Another ground plane does not start it over.

- The samples go by the time of capture. Taken by the clock on a slow computer they covered half a second, and someone
  moving one way past cameras that are milliseconds apart looked like a turned camera (1 to 2 of 106 windows, none of 102
  with 3 s). They are the points as detected, before smoothing, which lets every camera lag by its own amount.
- Measured on the board if as many cameras see it as see the person, otherwise on the person, on up to 40 points that lie
  far apart in the images. The 64 surest points, which the camera matcher uses, are mostly face and hands: one small spot, drawn
  differently from each side, that asks for turns of 0.4 to 2.6° where there is nothing to turn.
- A board counts only while its corners move less than 2% of the image diagonal from one sample to the next, about 150 px/s.
  Carried faster, it gave up to 4.5 px with calibrations that fit; slower, at most 1.6 px in 165 windows of 23 recordings.
- For each camera, the turn on the spot that lowers the error of all cameras most (`camera_turns.py`: Gauss-Newton,
  Cauchy loss, points placed anew at every step). The error per camera would name the wrong one, since cameras share it.
- **High** means that the best turn is 0.6° or more, takes away at least 20% of the error, and the error is above 0.2% of
  the image diagonal, 3 px at 1280×720. Or, whatever the turn, that the error is above 1% on a person, 15 px, or 0.3% on a
  board, 4 px. Two checks in a row must agree. It ends at two thirds of these limits, on the cameras that were named, so a
  small bump does not switch it on and off.
- With two cameras only the limits without a turn count, and there is no nudge: some turn lowers their error whatever is the
  matter with it, and in 4 of 6 pairs of one recording that raised alarms where nothing was turned.
- Before an alarm, the cameras must follow the same person (`same_person.py`): each needs another camera with which some
  position of the two to each other makes their points agree, whatever the calibration says. If not, nothing is measured.
- Points that no turn makes agree are left out. A pose detector is just as sure of legs behind a desk, but puts them
  somewhere else in every image; with them the error read 16 px instead of 8. So are points past the reach of a lens model.
  A camera that is left without enough points counts as not seen, so it cannot end an alarm that names it.
- Only points that three cameras see at once count, or both if there are two. Turning one camera towards or away from the
  only other one that sees a point does not change its reprojection error at all.

Saved 2D keypoints of two recordings, played through the check at 5 samples per second. The other calibration is the same
one with a camera turned. For three or more cameras, in every combination:

| | `freemocap_sample_data`, 3 cameras, someone walking | One of the owner's recordings, 4 cameras, someone at a desk |
|---|---|---|
| nothing turned | no alarm; 2.1 to 5.6 px | no alarm; 5.3 to 10.3 px |
| 1° | alarm every time, after 3 s; that camera named first in 97% of it | every time, after 3 to 14 s; 73 to 93% |
| 2° | every time, after 3 s; 100% | every time, after 3 s; 89 to 100% |
| turned back after an alarm | ends after 3 s | ends after 3 s |
| all cameras elsewhere | after 3 s, no camera named | after 3 s |
| nudge off by, median and 95% | 0.4°, 0.6° | 0.5°, 1.6° |

A third recording raised an alarm: three cameras, one named with 0.6 to 0.7°, 5.7 to 6.4 px. Its calibration was made an hour
before from a small board and has 1.6 px of its own. Solved again three times from the same video, it puts that camera 0.4,
0.5 and 0.7° from where the person has it, so at least part of this is the calibration and not a bump. The check cannot tell
the two apart, and calibrating again helps with both.

On the board, 23 recordings with the calibrations made from them raised no alarm in any of 155 sets of two to four cameras.
Where three cameras saw it held still, 1° raised one in 153 of 154 cases, with the right camera first.

With two cameras an alarm needs about 2° up or down; turned towards or away from each other they do not show it.
`test_realtime_pipeline.py` replays both reference recordings through the live pipeline and expects no alarm.

In the browser, with 1.4° right and 0.5° up put into the calibration of the middle camera, the hint asked for 1.1 to 1.2°
right and 0.6 to 0.7° down. A camera whose images come a whole frame late raises no alarm.

It takes 16 ms for three cameras, 29 for five, 51 for eight, once a second; while the error is high 27, 54 and 90. With three
cameras 29.4 to 29.8 of 30 fps reach the client, with and without it.

## Messages

- `frame.calibration_check`: error, whether it is high, the cameras seen to fit, the nudges. Absent until enough was seen,
  and while a calibration is recorded. It and `frame.cameras` stay in the images that come without a result, while the
  cameras are paused or processing takes more than half a second.
- `frame.calibration_capture`: board, cameras (sees the board, shared views, errors, trace as one bit per cell, estimated
  positions), pairs, ground plane and whether the user has set it, problem. Complete in every message while a calibration is
  recorded, absent otherwise.
- `progress.tasks[].operations` of a calibration: detect points, calibrate cameras, save results. The first has the frames
  done per camera (`items`), empty until the workers have loaded. The second has the reprojection error after every step of the
  solver (`measure`): the median over the corners it works with, so not exactly what the finished calibration says. Every
  message has all values so far.
- `app_state.capture`: `{kind, recording_name, recording_path, started_at}` while one is recorded.
  `app_state.realtime_pipelines[].board_only` and `.ground_plane_set`, for the next recording.
- Saved calibrations gain `camera_shared_views` and `camera_pair_shared_views`; empty in older files.

## When something goes wrong

| | What happens |
|---|---|
| Live tracking fails or was never started | the recording is calibrated from its videos; the sidebar shows – instead of counts |
| The loaded calibration cannot be read | live tracking goes on without it, because a new one is being made |
| There was an unsaved manual offset | it is dropped with the calibration it was made for |
| The server refuses to start or stop | its reason above the videos; the same button works again |
| Fewer than two cameras see the board when the ground plane is set | the reason under the button; the ground plane stays as it was |
| The recording cannot be calibrated | every window says why; the view is ready again |
| The server is gone | the title bar says so; after 5 s the view is ready again |
| The server is restarted | the camera view offers to connect the cameras again; then the board is tracked |
| Cancel Calibration | the job ends and leaves the progress panel, the videos stay |

## Measured

`freemocap_sample_data` (three 720×1280 cameras, 1,108 frames at 30 fps: 10 s of board, then a person) played from a
separate process into shared memory, through the real camera workers, aggregator and WebSocket server, to a client
process on a real socket (`bench_app.py`, not in the repository). This includes the JPEG of every camera image. i9-12900KF,
24 threads, a desktop in use.

| | 4c0a8bbb | View open | Recording a calibration |
|---|---|---|---|
| Frames that reach the client | 24.3 to 24.5 fps, 81 to 82% | 29.9 fps, 99.5% | 29.7 fps, 99.1% |
| Frame written to decoded in the client, median | 58 ms | 36 ms | 38 ms |

Most of the gain is one fix: the event that announces a result came before the result itself, the main process found
nothing and slept, and the aggregator waited for it. Skeleton tracking with a calibration gains little by it: 29.5 to
29.9 fps instead of 28.5 to 29.3, three runs each through SkellyCam's camera processes.

Milliseconds per frame while recording. Each block runs in its own process. The first two blocks were measured on the
prototype of this code.

| | Median | 99% | Max |
|---|---|---|---|
| Camera: board detection, board visible | 12.6 | 18 | 19 |
| Camera: board detection, no board | 9.7 | 21 | 37 |
| Aggregator: live calibration, all of it | 0.2 | 7 to 9 | 21 |
| Aggregator: everything | 2 to 4 | 14 to 21 | 24 |
| Main: JPEG of all three images | 4.3 | 6 | 15 |
| Main: compose, encode and send the message | 1.8 | 3 | 14 |

- A message is 115 KiB while recording, 91 KiB with the view open.
- All cameras are placed 2.3 s after the board first appears.
- Stop to result: 11 s for a recording of 10 s, 22 s before the solver went first. 1.6 s of it is starting four processes,
  5 s their imports, 3.5 s the solver.
- With four real cameras (the owner's, 35 s at 30 fps) it was 46 s: 3 s to finish the videos, 16 to 19 s until the workers had
  loaded, 4 to 7 s for the frames that live tracking had missed, 19 s the solver. The annotated videos took another 58 s.
- The live errors are rough: 1 to 2 px median, where the finished calibration has 0.3 to 0.4.
- With 8 and 12 synthetic cameras, a frame that is kept for the estimate takes 11 and 18 ms at 99%.

Walked through in a browser with `freemocap_sample_data` standing in for three live cameras: all four states, a reload
in each of them, a lost and a restarted server, refused requests, cancelling, closing the view while it calibrates, no
cameras, no board, a damaged old calibration, closing the view and recording before live tracking is up, and a board held
still for the ground plane (one frame repeated; neither reference recording has a still board). Also with one of the owner's recordings of four cameras,
one of them upright, and with those four twice to see eight in the window. Twice also through SkellyCam's own camera
processes, settings and recorder, where only `cv2.VideoCapture` gave the recording instead of a camera: with two cameras
turned by 90° and a second calibration after the first. Not tried: real cameras, a slower computer.

## The solver bug

Fixed by the change called step 1 below ([its plan](calibration-step-1-plan.md)). It was in the code, not in old
files: shown on the reference recordings with `run_anipose_calibration` unchanged. "Today" below is the code before it.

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

## Known limits

- DeepLabCut chosen as detector without a model: the server refuses the settings, so the view has no live tracking until a
  model or another detector is chosen.
- A board that lies still for long is in many frames. The solver takes its frames by chance, so it sees the other
  positions less. See the table above and the [notes on a solver that uses every corner](calibration-solver-plan.md).
- After Done, the 3D view goes back to where it was before the calibration.
- The live check knows turns only. A camera pushed 100 mm sideways is answered with the turn that helps most, which
  leaves 2 to 7 px; pushed 10 mm it goes unnoticed. A camera turned about its own line of sight barely raises the error: 3°
  gave 2.5 px in a simulation. With several cameras bumped it says so without a nudge.
- It needs Real-time processing and a person or the board in view of three cameras at once. Hands alone are not measured.
  A camera that was knocked so far that it sees nobody any more is not measured either, and nothing says so.
- SkellyTracker passes on only the first person it finds, so nothing says that there are two. Cameras that follow different
  people are found out by their points, mostly: in 6 of 76 trials of 24 to 40 s an alarm was raised all the same.
- Videos in Playback have no colored frame yet: the server does not say which camera a video is from.
- Without a ground plane a calibration stands in the frame of its first camera, and which one is first changes: SkellyCam
  lists the cameras in the order in which their processes answer (`await_extracted_configs`). The 3D view of this mode
  does not depend on it.

## Not covered

- Automatic stopping, and a playback view for calibrations.
- `freemocap-ui/prototypes/calibration-mode` predates these decisions: it stops by itself and shows position
  numbers.
