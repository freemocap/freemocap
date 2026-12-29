# Splash screen and camera view

2026-12-29. What the app opens with, and what the camera view shows until there are images.

## Owner decisions

- The splash screen follows Blender's: a picture, what can be started, the recordings worked on last. Esc or a click beside it
  closes it. "Don't show again" is taken back in Settings; the house button and Help > Splash Screen open it at any time.
- One button in the window is highlighted, in the middle of the camera view. The sidebar keeps a small plain one.
- The notice reads: "For research, education, and art. Not cleared by the FDA for clinical diagnosis or treatment. Join our
  journey to FDA 510(k) clearance." The link goes to
  [the issue](https://github.com/freemocap/freemocap_foundation/issues/32) for now. The FDA *clears* devices through 510(k);
  it does not certify them.
- No pictures from the cameras in the tiles: a camera has to be connected to give one.
- Later: a part of the splash that expands (health check, roadmap, releases). Until then Roadmap and Releases are in the Help menu.

## Splash screen

`freemocap-ui/src/components/splash/`. A native `<dialog>`, so nothing behind it can be reached, and its backdrop takes the
color out of the window. Reloading the window does not open it again (`sessionStorage`).

- **Connect Cameras** does what the button in the camera view does. Enter stands for it. The installed app starts the server
  itself, which takes 5 to 10 s: until then the entry says "Connecting…" and goes on once the server is there. Closing the
  splash takes that back. If the server does not start, the splash closes, so that the reason can be read. With cameras
  connected the entry is not highlighted and only leads to them.
- Whatever is chosen in the menu closes it too, since it would lie over it.
- **Recent** has the five recordings whose folders changed last. Listing them takes the server 2 to 3 s more, so the app
  remembers them (`recentRecordings` in the local storage) and replaces them when the list arrives. It is not asked for
  while recording.
- As long as there are no recordings, **Quick Setup** is in their place: language and usage pings. Both are in Settings too.
- "Up to date" is said only after a check that went through. Run from source, the app cannot check.
- The picture: the app's own skeleton artwork (`viewport3d/renderers/skelly`) in six poses of `freemocap_sample_data`, frames
  630 to 720, 0.6 s apart.

## Camera view

`freemocap-ui/src/components/camera-views/CameraPicker.tsx`. A dark tile per camera that was found, with a camera in the color
that its image and its place in 3D will have. One that is left out is only an outline.

- Every button that connects goes by the same box, **Start Real-time processing** (`realtime.startsWithCameras`, not
  remembered): the one here, the one in the sidebar, the one on the splash and Camera > Connect / Apply Settings in the menu
  (`connectChosenCameras`).
- In low windows the tiles get lower, so that the button stays in view.
- The calibration view has it without the box, since it tracks the board anyway.
