# Mac camera hands-on checklist

Automated tests cannot pull a cable. Run this by hand on Apple silicon before a release, and after any change
to camera detection, capture or recording. Write the result next to each step: **pass**, or what you saw instead.

- Date, Mac model, macOS version:
- Cameras, adaptors and hubs:
- `skellycam` and `freemocap` commits:

**What should always be true**

- Unplugging one camera never freezes or stops the others. They may pause for a few seconds.
- The app names the camera that left, in a notice at the top of the window.
- Every button works on the next click. You never need to restart FreeMoCap.
- An unplugged camera leaves the camera list, and a plugged-in one appears, without pressing Detect.

Use at least three cameras. "Camera end" means the webcam's plug pulled out of its adaptor.
"Adaptor end" means the adaptor pulled out of the Mac. They can behave differently, so do both where asked.

## 1. Starting with no cameras

1. Unplug every camera, then start FreeMoCap. It opens normally and lists no cameras.
2. Plug in the first camera. It appears within about 5 seconds, without pressing Detect.
3. Plug in the others one at a time. Each appears.
4. Press **Connect Cameras**. All stream.

## 2. Unplugging and replugging while streaming

1. Unplug one camera at the camera end. The others keep streaming, and the notice names the right camera.
2. Plug it back in. It appears in the list. Press **Connect Cameras**. All stream again.
3. Repeat steps 1 and 2 at the adaptor end.
4. Unplug and replug the same camera within 1 second. It either carries on or is reported as disconnected.
   Nothing freezes.
5. Unplug two cameras at the same moment. The remaining one keeps streaming.
6. Unplug every camera. The app says so. Plug them in and press **Connect Cameras**. All stream.
7. If you have a hub: put two cameras on it and unplug the hub.

## 3. Hotswapping

1. While streaming, move one camera to a different port. It appears in the list and can be connected.
   macOS identifies a camera by its port, so its settings start from the defaults there.
2. While streaming, swap two cameras between their ports, then connect. Each picture matches its name.
3. Replace a camera with a different model on the same adaptor, then connect.

## 4. Starting with cameras plugged in

1. Start FreeMoCap with every camera plugged in. All are listed. Do not connect yet.
2. Unplug one at the camera end. It leaves the list within about 5 seconds.
3. Plug it back in. It returns with the settings it had.
4. Repeat steps 2 and 3 at the adaptor end.

## 5. During other work

1. Press **Connect Cameras** and unplug a camera while it is connecting. You get a clear message, and connecting the
   remaining cameras works.
2. Start Real-time, then unplug a camera. Tracking restarts by itself on the remaining cameras.
3. Plug it back in and press **Connect Cameras**. Real-time carries on with the cameras it had. Stop and start
   Real-time to include the returned camera.
4. Change a camera setting right after another camera was unplugged. The setting applies.
5. Unplug a camera while streaming is paused, then resume.
6. Set one camera's exposure to **Manual** and try -5, -8 and -11. The image gets darker each time and the number stays
   as set. **Auto** brightens it again. **Recommend** picks a usable level, and changing another setting afterwards
   keeps that level. The highest value is -4, where a hint about motion blur shows while the mouse is on the control.

## 6. During a recording

A recording goes on until you stop it.

1. Record for 20 seconds and unplug one camera halfway. The notice says recording continues. Stop after 20 seconds.
   - Every video has the same number of frames, and the lost camera's video turns black from the unplug.
   - `<recording name>_info.json` lists the camera under `lost_cameras`.
2. Repeat, and plug the camera back in before you stop. Recording continues; its video stays black to the end.
3. Process the first recording. It completes, using the remaining cameras after the unplug.
4. Repeat with a calibration recording.
5. Unplug every camera during a recording. With no camera left there is nothing to record: the recording is saved up to
   that point, and the app says so.
6. Record again straight afterwards. It works normally.
7. Cover a lens or work in the dark, so the camera slows down, while recording for a minute. The recording is not cut short.

## 7. Sleep

1. While streaming, let the Mac sleep for a minute, then wake it. Cameras resume, or can be connected again.
2. Unplug a camera while the Mac sleeps, then wake it.

## 8. Rust backend

Close the cameras, choose **Rust / OpenPNP**, and repeat sections 1, 2, 3, 5 and 6. It should behave the same.
