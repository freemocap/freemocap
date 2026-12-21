# Testing

## Quick start

```bash
# Backend (from repos/freemocap)
uv run --no-sync poe test

# Frontend (from repos/freemocap/freemocap-ui)
npm test
npm run test:styles
```

## Setup (one time)

```bash
# Backend (from repos/freemocap)
uv sync --group dev

# Frontend (from repos/freemocap/freemocap-ui)
npm install
```

## Python backend test tasks

Run `uv run --no-sync poe --help` for the full task list.

| Task | What runs |
| --- | --- |
| `poe test` | Full backend pytest suite (`freemocap/tests/`) |
| `poe test-http` | HTTP routers, API contract, and control routes (`freemocap/tests/http/`, `test_api_contract.py`, `test_control_routes.py`) |
| `poe test-ws` | CBOR message model, frame relay, log relay, and websocket disconnect/framerate suites |
| `poe test-contracts` | Runs `test-http` followed by `test-ws` |
| `poe test-calibration` | Calibration solver, diagnostics, graph, metadata, and ChArUco pose-guard tests |
| `poe test-pipelines` | Runs posthoc and realtime pipeline E2E tests against `FREEMOCAP_TEST_DATA_PATH` (including slow full-skeleton RTMPose) |
| `poe test-pipelines-fast` | Pipeline E2E tests excluding `@pytest.mark.slow` |
| `poe test-reference` | Fresh posthoc and prepared reference-recording consumers |
| `poe lint` | Ruff lint checks across `freemocap/` |
| `poe tc-check` | Ruff `TYPE_CHECKING` import checks across `freemocap/` |

## UI frontend test scripts

Run these from `repos/freemocap/freemocap-ui/`:

| Script | What runs |
| --- | --- |
| `npm test` | Builds `@freemocap/client`, runs `tsc --noEmit`, and executes SDK and UI unit tests (`tools/test-sdk-integration.mjs`) |
| `npm run test:styles` | Source style guard (`tools/check-ui-styles.mjs`): checks CSS custom property declarations, new raw hex literals, and exact icon filename case |
| `npm run test:standard` | Functional Playwright E2E suite (`playwright.standard.config.ts`) covering playback, exports, task snapshots, error dismissal, and Electron startup |
| `npm run test:playback` | Native playback Electron test (`e2e/app-playback.spec.ts`) |
| `npm run test:harness` | Visual baseline and surface harness (`playwright.harness.config.ts`) |
| `npm run e2e` | Full Playwright suite |

Note: `e2e/app-playback.spec.ts` and `e2e/browser-stream.spec.ts` automatically generate `.test-artifacts/decoder-fixtures/numbered-bframes.mp4` via `e2e/fixtures/create_decoder_fixture.py` on a clean checkout.

## Pipeline E2E tests (posthoc and realtime mocap)

End-to-end tests in `freemocap/tests/pipelines/` run the real pipelines against the shared test recording (3 synchronized videos, 222 frames: a 7x5 ChArUco calibration sequence followed by mocap movement) at `FREEMOCAP_TEST_DATA_PATH` (`~/freemocap_data/recordings/freemocap_test_data`). Tests skip if the recording is absent.

```bash
uv run --no-sync poe test-pipelines
uv run --no-sync poe test-pipelines-fast
```

There is also a longer realtime test against `freemocap_sample_data/` (about 1,100 frames), capped by `--realtime-max-frames` (default 250; set `0` for the entire clip):

```bash
uv run --no-sync pytest freemocap/tests/reference_recordings/test_realtime_pipeline.py -k sample_data
uv run --no-sync pytest freemocap/tests/reference_recordings/test_realtime_pipeline.py -k sample_data --realtime-max-frames=0
```

What pipeline E2E tests cover:

- **Offline calibration (posthoc):** runs the calibration pipeline with `CharucoBoardDefinition.create_test_data_7x5()` and verifies written TOML files and annotated videos.
- **Offline mocap (posthoc):** runs the mocap pipeline and checks `output_data/` and parquet outputs have valid 3D body data for both `most_recent` and `specified` calibration sources.
- **Anthropometry:** checks limb-segment lengths (upper arm, forearm, thigh, shank) for consistent implied standing height, temporal rigidity, and left/right symmetry.
- **Live lockstep (realtime):** uses `MockCameraGroup` over real shared memory and feeds frames in lockstep to verify IPC, triangulation, filtering, and reconstruction.

## Multi-Python runs with `nox`

```bash
nox -s test            # Backend on Python 3.11 and 3.12
nox -s test_contracts  # HTTP, API contract, and websocket suites on Python 3.12
nox -s test_ui         # Frontend TypeScript and SDK tests
nox -s test_all        # Backend and frontend tests
nox -s lint            # Ruff lint checks
```
