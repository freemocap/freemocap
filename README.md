
# SPECIAL INSTRUCTIONS FOR THE `/development` BRANCH 

Recording storage and processing work starts with the maintained
[Recording contract](RECORDING_CONTRACT.md): folder ownership, per-run settings,
retention, compatibility, and reproducible validation.

## Installation
### Python server
0. Install `uv` 
   - https://github.com/astral-sh/uv?tab=readme-ov-file#installation
1. clone the repo 
   - `git clone https://github.com/freemocap/freemocap`
2. Change directory to the repo: 
   - `cd freemocap`
3. **Change to the `development` branch:**
   - `git switch development`
4. Create virtual environment: 
   - `uv venv` 
5. Activate virtual environment
   - Windows: `.venv\Scripts\activate`
   - Mac/Linux: `source .venv/bin/activate`
6. Install dependencies
  - `uv sync` — installs skellytracker with TensorRT and CUDA on Windows/Linux, or CPU-only on macOS, automatically
  - No supported GPU on Windows/Linux? Force the CPU-only build instead: `uv sync --no-default-groups --group cpu`
### React GUI
0. Install Node.js
   - https://nodejs.org/en/download/
1. Change directory to the `freemocap-ui` folder
   - `cd freemocap-ui`
2. Install dependencies
   - `npm install`
   - This also installs and builds the local `@freemocap/client` package in
     `packages/freemocap-client`. `npm run dev`, `npm run build` and the UI test
     scripts rebuild it first when its sources change, so no separate client
     step is needed.

## Run the FreeMoCap application in development mode 
1. Start the Python Server:
   - `python -m freemocap`
   - The server should start on `http://localhost:53117`
2. Start the React GUI:
   - `npm run dev`
   - An Electron window should pop up with the FreeMoCap GUI


### Intel Mac development and local builds

Intel Macs use the CPU tracker and platform-specific native dependency versions.
Use Python 3.11 or 3.12 and a current uv executable:

```sh
uv sync --python 3.11 --no-default-groups --group cpu --group dev
.venv/bin/python -m freemocap
```

The backend's default address is `http://localhost:53117`. For UI development,
use Node 22.12 or newer, enter `freemocap-ui`, run `npm ci`, then `npm run dev`.
Run these commands from Core in the FreeMoCap polyrepo workspace. The editable
paths in Core’s pyproject.toml must point to the sibling checkouts. Before installing
the UI, build its shared client in packages/freemocap-client with npm ci and npm run build.

Use RTMPose with the CPU execution provider. MediaPipe remains visible but
is disabled on Intel, with an explanation supplied by the connected backend.
MediaPipe 0.10.21 has Intel wheels and the pose Tasks API used here, but its
NumPy <2 and protobuf <5 requirements conflict with the current dependency set
[@mediapipe01021Intel; @mediapipe01021Requirements; @mediapipe01021Pose].
Intel uses ONNX Runtime 1.23.2, Numba 0.62.1, and NumPy 2.2.6; the typing package
matches that NumPy minor version [@numba062IntelMac; @numpyTypingCompat].
Other platforms retain their existing constraints.

For a local Intel app, from this repository root with the CPU environment and
UI dependencies installed, use a fresh generated output directory:

```sh
FREEMOCAP_BUILD_VARIANT=cpu .venv/bin/python -m PyInstaller freemocap.spec
# Preserve framework symlinks; do not flatten the Python framework when copying.
# The destination freemocap-ui/freemocap_server must not already exist.
cp -a dist/freemocap_server freemocap-ui/freemocap_server
cd freemocap-ui
npm run build -- --mac --x64 --dir --publish never --config.mac.identity=null --config.mac.notarize=false
cd ..
node tools/sign_local_macos_app.cjs /absolute/path/to/the/generated/FreeMoCap.app
```

The final signing command applies the existing camera/microphone entitlements
and verifies the resulting signature. An unsigned app can start and enumerate
cameras yet be denied camera capture. Launch the signed app through Finder and
allow camera access when macOS prompts. This ad-hoc signature is for local
testing; release CI uses Developer ID signing and notarization.

The release matrix builds Apple Silicon and Intel separately, using
`macos-15-intel` for native x86_64 builds [@githubHostedIntelRunner]. Each app must
contain a server built for its own architecture.

The earlier development-streaming build at c27fc299 was tested on macOS
14.3.1 x86_64 for backend startup, health/OpenAPI endpoints, CPU inference, log
decoding, and camera access in a locally signed app. The SFN26 build still needs
native validation. Full multi-camera recording/processing, clean-machine installation,
and the new hosted Intel release job remain to be validated. The local native
build reported an unresolved Numba OpenMP library; audio synchronization and
other Numba workloads still need explicit packaged testing.

## Build the FreeMoCap application 
(NOTE - This is not necessary for development, and does not handle the Python server yet)
1. Change directory to the `freemocap/freemocap-ui` folder
   - `npm run build`
   - The build will be in the `freemocap/freemocap-ui/releases` folder
---
---
# STANDARD README CONTINUES BELOW
___
___
___
<p align="center">
    <img src="https://github.com/freemocap/freemocap/assets/15314521/da1af7fe-f808-43dc-8f59-c579715d6593" height="240" alt="Project Logo">
</p> 


<h3 align="center">The FreeMoCap Project</h3>
<h4 align="center"> A free-and-open-source, hardware-and-software-agnostic, minimal-cost, research-grade, motion capture
system and platform for decentralized scientific research, education, and training</h2>


<p align="center">

<a href="https://doi.org/10.5281/zenodo.7233713">
    <img src="https://zenodo.org/badge/DOI/10.5281/zenodo.7233713.svg" alt=DOI-via-Zenodo.org>
  </a>

<a href="https://github.com/psf/black">
    <img alt="https://img.shields.io/badge/code%20style-black-000000.svg" src="https://img.shields.io/badge/code%20style-black-000000.svg">
  </a>

<a href="https://github.com/freemocap/freemocap/releases/latest">
        <img src="https://img.shields.io/github/release/freemocap/freemocap.svg" alt="Latest Release">
    </a>

<a href="https://github.com/freemocap/freemocap/blob/main/LICENSE">
        <img src="https://img.shields.io/badge/license-AGPL-blue.svg" alt="AGPLv3">
    </a>

<a href="https://github.com/freemocap/freemocap/issues">
        <img src="https://img.shields.io/badge/contributions-welcome-ff69b4.svg" alt="Contributions Welcome">
    </a>

<a href="https://github.com/psf/black">
    <img alt="https://img.shields.io/badge/code%20style-black-000000.svg" src="https://img.shields.io/badge/code%20style-black-000000.svg">
  </a>

<a href="https://discord.gg/SgdnzbHDTG">
    <img alt="Discord Community Server" src="https://dcbadge.vercel.app/api/server/SgdnzbHDTG?style=flat">
  </a>


</p>


https://user-images.githubusercontent.com/15314521/192062522-2a8d9305-f181-4869-a4b9-1aa068e094c9.mp4





--
## QUICKSTART

#### 0. Create a a Python 3.9 through 3.11 environment (python3.11 recommended)¶
#### 1. Install software via [pip](https://pypi.org/project/freemocap/#description):

`freemocap` requires the `cuda` or `cpu` extra to be specified — plain `pip install freemocap` will install without its tracker. Pick one:

```
pip install freemocap[cuda]   # Windows/Linux with an NVIDIA GPU
```

```
pip install freemocap[cpu]    # macOS, or Windows/Linux without a supported GPU
```

#### 2. Launch the GUI by entering the command:

```
freemocap
``` 

####  3. A GUI should pop up that looks like this: 

   <img width="1457" alt="image" src="https://github.com/freemocap/freemocap/assets/15314521/90ef7e7b-48f3-4f46-8d4a-5b5bcc3254b3">

#### 4. Have fun! It might break!  Work in Progress lol

#### 5. [Join the Discord and let us know how it went!](https://discord.gg/nxv5dNTfKT)



___
## Install/run from source code (i.e. the code in this repo)

This repo's dependencies (`skellytracker`, `skellycam`, etc.) are pulled from
private git repos via [`uv`](https://github.com/astral-sh/uv), so `conda` +
`pip install -e .` will not work here — use `uv` instead:

1) Install `uv`
   - https://github.com/astral-sh/uv?tab=readme-ov-file#installation

2) Clone the repository

```bash
git clone https://github.com/freemocap/freemocap
```

3) Navigate into the newly cloned/downloaded `freemocap` folder

```bash
cd freemocap
```

4) Create a virtual environment

```bash
uv venv
```

5) Install dependencies

```bash
uv sync
```

This installs `skellytracker` with CUDA on Windows/Linux and CPU-only on macOS.
The default is declared in `pyproject.toml` and locked in `uv.lock`.
Auto and older saved TensorRT selections use CUDA when available, with the
existing platform fallback otherwise. Explicit CPU selections remain CPU.
There is no background TensorRT preparation or automatic provider switching.

The **Realtime processing** toolbar button starts and stops processing. During
startup it shows the current stage and a spinner; click it to cancel startup.
The button turns green when processing is ready and offers retry after a failure.
Errors appear in the application's error banner. Startup updates use the existing
WebSocket progress subscription, with no recurring HTTP status polling.
Camera images stream as soon as capture produces them. The same stream adds
matched processing results when available; a processing delay or failure returns
to raw preview, clearing old overlays without restarting capture.

If you're on Windows/Linux without a
supported GPU, force the CPU-only build instead:

```bash
uv sync --no-default-groups --group cpu
```

6) Launch the Python server

```bash
uv run python freemocap/__main__.py
```

The server starts on `http://localhost:8005`.

7) In a separate terminal, launch the React/Electron GUI (requires
   [Node.js](https://nodejs.org/en/download/)):

```bash
cd freemocap-ui
npm install
npm run dev
```

An Electron window should pop up with the FreeMoCap GUI!

___

## Documentation 

Our documentation is hosted at: https://docs.freemocap.org/

The public Docusaurus site lives in https://github.com/freemocap/freemocap.github.io.
Core architecture documentation lives in `freemocap-docs/docs/` in this repository.
The integrated server contract is documented in `freemocap-docs/docs/architecture/api-boundary.mdx`.

___



### Contribution Guidelines

Please read our contribution doc: [CONTRIBUTING.md](CONTRIBUTING.md)


## Related

[//]: # (* [project-name]&#40;#&#41; - Project description)

## Maintainers

* [Jon Matthis](https://github.com/jonmatthis)
* [Endurance Idehen](https://github.com/endurance)

## License

This project is licensed under the APGL License - see the [LICENSE](LICENSE) file for details.

If the AGPL does not work for your needs, we are happy to discuss terms to license this software to you with a different
agreement at a price point that increases exponentially as you
move [spiritually](https://www.gnu.org/philosophy/open-source-misses-the-point.en.html) away from the `AGPL`
