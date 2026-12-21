<p align="center">
  <img src="https://github.com/freemocap/freemocap/assets/15314521/da1af7fe-f808-43dc-8f59-c579715d6593" width="120" alt="FreeMoCap Logo">
</p>

<h1 align="center">FreeMoCap</h1>

<p align="center">
  Free, open source, markerless 3D motion capture using standard USB webcams.
</p>

<p align="center">
  <a href="https://freemocap.org/download"><img src="https://img.shields.io/badge/Download-freemocap.org-2ea44f?style=flat" height="20" alt="Download FreeMoCap"></a>&nbsp;
  <a href="https://docs.freemocap.org/"><img src="https://img.shields.io/badge/Docs-docs.freemocap.org-0969da?style=flat" height="20" alt="Documentation"></a>&nbsp;
  <a href="https://discord.gg/SgdnzbHDTG"><img src="https://img.shields.io/badge/Discord-Join%20Community-5865F2?style=flat&logo=discord&logoColor=white" height="20" alt="Discord Community Server"></a>
  <br>
  <a href="https://github.com/freemocap/freemocap/releases/latest"><img src="https://img.shields.io/github/release/freemocap/freemocap?style=flat" height="20" alt="Latest Release"></a>&nbsp;
  <a href="https://doi.org/10.5281/zenodo.7233713"><img src="https://zenodo.org/badge/DOI/10.5281/zenodo.7233713.svg" height="20" alt="DOI via Zenodo"></a>&nbsp;
  <a href="https://github.com/freemocap/freemocap/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-AGPLv3-blue?style=flat" height="20" alt="AGPLv3"></a>&nbsp;
  <a href="https://github.com/freemocap/freemocap/issues"><img src="https://img.shields.io/badge/contributions-welcome-ff69b4?style=flat" height="20" alt="Contributions Welcome"></a>
</p>

FreeMoCap records synchronized video from consumer USB cameras and produces 3D skeleton trajectories locally on your machine. No markers, suits, or accounts are required. After tracking models download on first use, the app runs offline.

<p align="center">
  <img src="shared/screenshots/freemocap-v2-playback.png" alt="FreeMoCap v2 playback showing three synchronized annotated camera views alongside a 3D skeleton and ChArUco board" width="100%">
</p>

---

## Get FreeMoCap

If you just want to use FreeMoCap, install the desktop app. You do not need Python or Git.

- **Download:** get the installer for your OS from the [FreeMoCap download page](https://freemocap.org/download) (or browse [GitHub Releases](https://github.com/freemocap/freemocap/releases/latest)).
- **Docs:** read setup guides, calibration instructions, and tutorials at the [FreeMoCap documentation site](https://docs.freemocap.org/).
- **Help:** ask questions in the [FreeMoCap Discord](https://discord.gg/SgdnzbHDTG) or report bugs on [GitHub Issues](https://github.com/freemocap/freemocap/issues).

| Platform | Installer | Notes |
| --- | --- | --- |
| Windows (x64) | `.exe` | Use the **CUDA** build if you have an NVIDIA GPU, otherwise **CPU**. |
| macOS (Apple Silicon) | `.dmg` | M1 or newer. |
| macOS (Intel) | `.dmg` | Separate native x86\_64 build. |
| Linux (x64) | `.deb` / `.AppImage` | Use **CUDA** for NVIDIA GPUs (hosted on the [FreeMoCap download page](https://freemocap.org/download)), otherwise **CPU**. |

> **Note on `pip install freemocap`:** FreeMoCap v2 ships as a desktop app (Electron frontend plus bundled Python server). The `freemocap` package on PyPI is still v1.

### What it does

- Records synchronized video from two or more USB cameras (single camera preview also works).
- Calibrates camera positions and lenses with a printed ChArUco board.
- Runs live 2D tracking, 3D triangulation, filtering, skeleton reconstruction, and live streaming outputs (VMC and LSL).
- Reprocesses saved recordings offline with higher accuracy settings and plays them back in 2D and 3D inside the app.
- Stores recordings in parquet and exports to NumPy (`.npy`/`.npz`), wide or tall CSV, and Blender (`.blend`).

---

## For developers

FreeMoCap v2 is an Electron and React frontend talking to a local Python backend over HTTP and websocket. Core coordinates several standalone repositories ("sub-skellies"):

| Repository | Role |
| --- | --- |
| [`freemocap`](https://github.com/freemocap/freemocap) (this repo) | Core app: realtime and posthoc pipelines, recording storage, CBOR/HTTP/websocket API, and Electron UI (`freemocap-ui/`). |
| [`skellycam`](https://github.com/freemocap/skellycam) | Standalone camera capture, sync, recording, and streaming (Python and Rust). |
| [`skellytracker`](https://github.com/freemocap/skellytracker) | Standalone 2D detection (RTMPose, MediaPipe, ChArUco, DLC) and keypoint-to-landmark mappings. |
| [`skellyforge`](https://github.com/freemocap/skellyforge) | Standalone 3D math, generic skeleton definitions, reconstruction, biomechanics, and `DataTensor` / `TimeSeries`. |
| [`freemocap_blender_addon`](https://github.com/freemocap/freemocap_blender_addon) | Blender import, visualization, animation, and VRM export. |
| [`freemocap.github.io`](https://github.com/freemocap/freemocap.github.io) | Public docs site ([docs](https://docs.freemocap.org/)). |

### Prerequisites

- Git
- Python 3.11+ and [`uv`](https://docs.astral.sh/uv/getting-started/installation/)
- Node.js 22.12+ (for `freemocap-ui` and `@freemocap/client`)
- Rust (`rustup`, which installs SkellyCam's pinned Rust version on first build, or Rust 1.88+)
- On Windows, install Visual Studio 2022 Build Tools 17.14 with the "Desktop development with C++" workload

### 1. Set up the polyrepo workspace

On `development`, `pyproject.toml` points to editable sibling checkouts managed by [`freemocap/project`](https://github.com/freemocap/project). Use `project` to clone and align all repos:

```bash
git clone https://github.com/freemocap/project.git
cd project
uv tool install --python 3.12 'poethepoet==0.46.0'
poe setup
poe align
poe status
```

Then install dev dependencies for Core and frontend packages:

```bash
cd repos/freemocap
uv sync --group dev

cd freemocap-ui
npm install
```

Plain `uv sync` installs `skellytracker` with CUDA on Windows and Linux and CPU on macOS through the default `tracker-default` group. On Windows or Linux without an NVIDIA GPU, install the CPU group instead:

```bash
uv sync --no-default-groups --group cpu --group dev
```

Do not combine `cpu` and `cuda` groups because they ship conflicting ONNX Runtime backends.

Running `npm install` in `freemocap-ui` also builds the local `@freemocap/client` package (`packages/freemocap-client`). `npm run dev`, `npm run build`, and `npm test` rebuild it automatically when its sources change.

### 2. Run in development mode

Start the Python backend and the Electron UI in separate terminals from `repos/freemocap`.

Terminal 1 (Python backend on `http://localhost:53117`):

```bash
uv run --no-sync python -m freemocap
# Or restart automatically on Python edits:
uv run --no-sync poe dev-backend
```

Terminal 2 (Electron and React UI):

```bash
cd freemocap-ui
npm run dev
```

An Electron window opens and connects to `http://localhost:53117`.

Camera streams appear as soon as capture starts. The **Real-time processing** toolbar button starts and stops live tracking and reconstruction, and **Processing settings** configures 2D tracking, triangulation, filtering, skeleton reconstruction, and streaming outputs. Processing delays or errors show in the error banner and drop back to raw camera preview without restarting capture or turning off controls.

### 3. Run tests and linters

See [TESTING.md](TESTING.md) for the full test matrix.

```bash
# Backend (from repos/freemocap)
uv run --no-sync poe test                # Full backend pytest suite
uv run --no-sync poe test-contracts      # HTTP, API contract, and websocket transport tests
uv run --no-sync poe test-pipelines-fast # Posthoc and realtime E2E against test_data (minus slow RTMPose)
uv run --no-sync poe lint                # Ruff lint checks

# Frontend (from repos/freemocap/freemocap-ui)
npm test                                 # TypeScript check and SDK/unit tests
npm run test:styles                      # CSS variable and style checks
npm run e2e                              # Playwright E2E suite
```

Reference datasets and opt-in physical camera checks:

```bash
# Reference datasets (from repos/freemocap; see freemocap/tools/datasets/README.md)
uv run --no-sync poe process-test-data
uv run --no-sync poe process-sample-data

# Physical camera checks (from repos/freemocap)
uv run --no-sync python -B -m freemocap.tools.hardware_validation server-smoke --output .test-artifacts/smoke
```

### 4. Architecture and contracts

- [AGENTS.md](AGENTS.md): repository ownership, boundaries, and invariants
- [RECORDING_CONTRACT.md](RECORDING_CONTRACT.md): recording folder layout, retained runs, provenance, and exports
- [CONTEXT.md](CONTEXT.md): domain vocabulary and naming conventions
- [current-work-plans/01-data-model/ontology.md](current-work-plans/01-data-model/ontology.md): seven-layer kinematic ontology
- [current-work-plans/00-foundation/conventions.md](current-work-plans/00-foundation/conventions.md): coordinate frames, units, rotations, and design principles
- [current-work-plans/03-transport/message-protocol.md](current-work-plans/03-transport/message-protocol.md): self-describing CBOR protocol and client recovery contract
- [freemocap-docs/docs/architecture/api-boundary.mdx](freemocap-docs/docs/architecture/api-boundary.mdx): server and client API boundary
- [TESTING.md](TESTING.md): backend, frontend, pipeline, and contract test suites

<details>
<summary><strong>Local packaging and Intel Mac build notes</strong></summary>

#### Local UI build

Building the UI bundle alone (without freezing the Python server) writes output under `freemocap-ui/releases`:

```bash
cd freemocap-ui
npm run build
```

#### Intel Mac development and local packaging

Intel Macs use the CPU tracker and platform-specific native dependency versions (Python 3.11 or 3.12):

```bash
uv sync --python 3.11 --no-default-groups --group cpu --group dev
.venv/bin/python -m freemocap
```

Use RTMPose with the CPU execution provider. MediaPipe stays visible in the UI but is turned off on Intel Macs with an explanation from the backend: MediaPipe 0.10.21 has Intel wheels and the pose Tasks API used here, but its NumPy `<2` and protobuf `<5` requirements conflict with the current dependency set [@mediapipe01021Intel; @mediapipe01021Requirements; @mediapipe01021Pose]. Intel macOS uses ONNX Runtime 1.23.2, numba 0.62.1, and NumPy 2.2.6, with a matching `numpy-typing-compat` pin [@numba062IntelMac; @numpyTypingCompat].

To package a local Intel macOS app from `repos/freemocap`:

```bash
FREEMOCAP_BUILD_VARIANT=cpu .venv/bin/python -m PyInstaller freemocap.spec
# Preserve framework symlinks; freemocap-ui/freemocap_server must not already exist.
cp -a dist/freemocap_server freemocap-ui/freemocap_server
cd freemocap-ui
npm run build -- --mac --x64 --dir --publish never --config.mac.identity=null --config.mac.notarize=false
cd ..
node tools/sign_local_macos_app.cjs /absolute/path/to/the/generated/FreeMoCap.app
```

`sign_local_macos_app.cjs` applies camera and microphone entitlements with an ad-hoc signature for local testing (an unsigned app can enumerate cameras yet be denied capture; release CI uses Developer ID signing and notarization on `macos-15-intel` [@githubHostedIntelRunner]). Launch the signed app through Finder to trigger the macOS camera permission prompt.

</details>

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on reporting bugs and submitting pull requests.

## Citing FreeMoCap

If you use FreeMoCap in academic work, cite the Zenodo DOI ([`10.5281/zenodo.7233713`](https://doi.org/10.5281/zenodo.7233713)) or use GitHub's "Cite this repository" button (backed by [CITATION.cff](CITATION.cff)).

## Maintainers

- [Jon Matthis](https://github.com/jonmatthis)
- [Endurance Idehen](https://github.com/endurance)

## License

This project is licensed under the AGPLv3 License. See [LICENSE](LICENSE) for details.

<!-- vale Google.We = NO -->
If the AGPL does not work for your needs, we are happy to discuss terms to license this software to you with a different agreement at a price point that increases exponentially as you move [spiritually](https://www.gnu.org/philosophy/open-source-misses-the-point.en.html) away from the `AGPL`.
<!-- vale Google.We = YES -->
