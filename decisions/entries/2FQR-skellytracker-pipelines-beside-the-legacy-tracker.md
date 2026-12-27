# 2FQR — The SkellyTracker pipelines run beside the legacy tracker

**Status:** accepted, 2026-12-21 (user). Item 2, and the default pipeline in item 1, are superseded by
[7Q4M](7Q4M-skellytracker-tells-core-what-it-offers.md).

## Decision

1. **Two engines.** `tracking_pipeline` (realtime) and `trackingPipeline` (posthoc) hold a `PipelineSelection`. With none,
   the legacy `Tracker` runs. The server default is none. The UI default is the pipeline `standard` (YOLOX+RTMW), and the UI
   offers the legacy tracker.
2. **Pipeline names.** The settings and the API use the names of `PIPELINES` in `freemocap/core/tracking/pipeline_tracker.py`,
   not the pipeline keys of SkellyTracker. SkellyTracker sets the models and their sizes.
3. **Same output.** A pipeline gives the point names and the layout of the legacy preset. Mappings, streaming and saved
   recordings do not depend on the engine.
4. **Execution provider.** With no choice, SkellyTracker selects the best one, and a provider that cannot start falls back to
   the CPU with a message. A provider that the user chose never changes without a message: the start fails.
5. **Board.** The ChArUco detector stays a legacy tracker stage on the CPU.
6. **Frames.** SkellyCam gives uncompressed frames, and each preprocess runs on the CPU.
7. **Exit notice.** The backend calls `note_exit_requested()` of SkellyTracker before a requested exit, and never on a crash or
   a hang. SkellyTracker blocks a provider after two exits with an open GPU session and no notice.
8. **Pipeline metrics window.** The tab "Timeline" hides bars under 0.5 ms. The tab "All stages" shows each stage. The timing
   texts say that they are about the display, because "incomplete frame" reads like a lost camera frame.
9. **Python and packages.** Core uses the Python pin of SkellyTracker. There are no CPU and CUDA dependency groups: GPU
   providers are packs outside the environment. Intel Macs are not supported.

## Reason

- Items 1 and 3: the team can compare the two engines, and can go back to the old one in the settings.
- Item 2: a renamed pipeline key changes one line of Core, and each saved setting stays valid.
- Item 6: FreeMoCap `development` uses the SkellyCam ring buffers as they are. JPEG frames are a separate change.
- Item 9: one environment holds one ONNX Runtime, and SkellyTracker's packages have no Intel Mac wheels.

## Consequences

- There is one installer for each system, with no CPU and CUDA variants. The app downloads the GPU providers.
- The first run of a pipeline needs a download of its model files, which the user starts in the settings or in
  the pop-up that opens at the start of tracking.

## Alternatives rejected

- Replacement of the legacy tracker: a fault in the new engine would then stop all work of the team.
- The full decision log of the working branch: most of its entries are about certify, JPEG and camera screens that
  this branch does not have. Items 2, 7 and 8 come from its entries [77EQ](https://github.com/domisjustanumber/freemocap/blob/76baa8e8fb6eeea23d08608dff02074363ee312c/decisions/entries/77EQ-rtmpose-pipeline-choice-and-the-quick-check-runs-default.md),
  [FS1H](https://github.com/domisjustanumber/freemocap/blob/76baa8e8fb6eeea23d08608dff02074363ee312c/decisions/entries/FS1H-exit-notice-and-shutdown.md) and
  [WX6N](https://github.com/domisjustanumber/freemocap/blob/76baa8e8fb6eeea23d08608dff02074363ee312c/freemocap-ui/decisions/entries/WX6N-pipeline-metrics-window-tabs-and-timing-words.md).
