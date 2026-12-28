# FreeMoCap Core — Agent Guidance

Follow the containing workspace's `AGENTS.md` for Git policy, code comments policy, and continuity/skills.

## Ownership

Core owns **only** multi-repository coordination: composing cameras, Tracker, Forge, recording storage, transport, and the Electron/React UI. Put single-component logic, schemas, detector recipes, and unit tests in the owning sub-repository.

- **Tracker** owns detector recipes, crop rules, keypoint schemas/connections, output assembly, and preset-specific mapping selection—import its public interfaces; never reconstruct detector trees or keypoint-selection rules in Core.
- **Vocabulary:** distinguish detector *keypoints* (Tracker), *mapping* rules (Tracker), and anatomical *landmarks* (Forge).

## Key contracts

- Data meaning: [ontology](current-work-plans/01-data-model/ontology.md)
- Geometry boundaries: [conventions](current-work-plans/00-foundation/conventions.md)
- Dense arrays & identity ordering: [tensor contract](current-work-plans/01-data-model/tensor-contract.md)
- Tracking integration: [composition integration](TRACKER_COMPOSITION_INTEGRATION.md)
- Recording & provenance: [recording contract](RECORDING_CONTRACT.md)
- Active strategy: [plan index](current-work-plans/README.md) (distinguish proposals from implemented behavior)

## Self-describing transport and stable controls

Every message must remain independently interpretable; repeated wire metadata is an accepted tradeoff to prevent server/client state mismatch. Do not propose delta-only or state-dependent decoding during unrelated work.

Before modifying UI actions, errors, startup, reconnects, or transport/visualization cost, read [message-protocol.md](current-work-plans/03-transport/message-protocol.md) ("Client recovery and stable controls") and trace:
- `freemocap/core/streaming/message_composer.py` & `message_model.py` (composition and encoding)
- `freemocap/api/websocket/frame_relay.py` (delivery)
- `freemocap-ui/src/services/server/transport/cbor-codec.ts`, `TransportService.ts`, `snapshot-equality.ts` (validation, reconciliation, identity reuse; tested in `receive-reuse.test.ts` & `snapshot-reconciliation.test.ts`)
- `freemocap-ui/src/components/viewport3d/ThreeJsCanvas.tsx` & `viewport-frame-transfer.ts` (static subscriptions and buffer reuse)

Keep action labels stable ("Real-time processing" stays "Real-time processing" through failure/reconnect; never turn errors into "Retry" labels, disabled controls, or gates). Server restart must recover through fresh observations without a page refresh. Test failure → normal click with current settings, server restart, reconnect, and late responses against the actual control path.

## Test data, citations and benchmarks

- **Test on the reference recordings first**, not on live cameras or other recordings: `freemocap_test_data` (222 frames) and `freemocap_sample_data` (1,108 frames at 30 fps) in `~/freemocap_data/recordings/`. `freemocap.tools.datasets.catalog.acquire_recording` finds or downloads them; [REAL_DATA.md](freemocap/tests/REAL_DATA.md) describes them and their tests.
- External research or source-backed claims follow [CITATIONS.md](CITATIONS.md) and root `references.bib`; run the bibliography validator when citations change.
- For human-requested tests or benchmarks, follow [benchmarks/README.md](benchmarks/README.md#human-facing-run-report): report measured results directly in chat in processing order, pair ms/frame with FPS, separate startup from per-frame costs, and persist JSON + readable report.
