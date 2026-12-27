# -*- mode: python ; coding: utf-8 -*-

import sys
sys.setrecursionlimit(sys.getrecursionlimit() * 5)

from PyInstaller.utils.hooks import (
    collect_dynamic_libs,
    collect_submodules,
    copy_metadata,
)
import cv2
import importlib.util
import os
from pathlib import Path

from PyInstaller.building.datastruct import Tree
from PyInstaller.config import CONF
from freemocap.core.blender.expected_build import write_bundled_build, addon_source
from freemocap.core.recording.result_processing.provenance import RECORDED_PACKAGES

datas = []
binaries = []
hiddenimports = ["encodings.idna"]

# ── package versions that each processed recording stores ──
for package in RECORDED_PACKAGES:
    datas.extend(copy_metadata(package))

# ── OpenCV ──
binaries.extend(collect_dynamic_libs('cv2'))
hiddenimports.extend(collect_submodules('cv2'))

# ── scipy (targeted: only submodules actually imported at runtime) ──
binaries.extend(collect_dynamic_libs('scipy'))
hiddenimports.extend([
    'scipy.optimize',
    'scipy.sparse',
    'scipy.linalg',
    'scipy.spatial.transform',
    'scipy.interpolate',
    'scipy.cluster.hierarchy',
    'scipy.cluster.vq',
    'scipy.signal',
])

# ── Polars and the native runtime installed for this build ──
hiddenimports.append('polars')
for runtime_package in ('_polars_runtime_32', '_polars_runtime_64', '_polars_runtime_compat'):
    if importlib.util.find_spec(runtime_package) is not None:
        binaries.extend(collect_dynamic_libs(runtime_package))
        hiddenimports.extend(collect_submodules(runtime_package))

# ── mediapipe (needs .tflite model files at runtime; only the tasks vision API) ──
if importlib.util.find_spec('mediapipe') is not None:
    import mediapipe
    mp_path = os.path.dirname(mediapipe.__file__)
    datas.append((os.path.join(mp_path, 'modules'), 'mediapipe/modules'))
    hiddenimports.extend([
        'mediapipe',
        'mediapipe.tasks.python',
        'mediapipe.tasks.python.vision',
    ])

    # `mediapipe.tasks.python.core.mediapipe_c_bindings` loads a native shared
    # library (libmediapipe.dll/.dylib/.so) out of the `mediapipe.tasks.c`
    # package directory via `importlib.resources.files('mediapipe.tasks.c')` at
    # runtime. PyInstaller won't discover that binary on its own since it's
    # never `import`ed as a normal module — it must be bundled as data so it
    # lands next to `tasks/c/__init__.py` in the frozen app, and `tasks.c` must
    # be a hiddenimport so the package (and thus its resource location) exists.
    mp_tasks_c_path = os.path.join(mp_path, 'tasks', 'c')
    if os.path.isdir(mp_tasks_c_path):
        for lib_name in ('libmediapipe.dll', 'libmediapipe.dylib', 'libmediapipe.so'):
            lib_file = os.path.join(mp_tasks_c_path, lib_name)
            if os.path.isfile(lib_file):
                binaries.append((lib_file, 'mediapipe/tasks/c'))
    hiddenimports.append('mediapipe.tasks.c')

# ── skellyforge (yaml definition files needed at runtime) ──
import skellyforge
sf_path = os.path.dirname(skellyforge.__file__)
# The skeleton/anthropometry/COM/coordinate-system definitions load at
# construction (SkeletonDefinition.from_default_yaml etc.), so the whole
# definitions tree must ship with the frozen build.
datas.append((os.path.join(sf_path, 'definitions'), 'skellyforge/definitions'))

# ── skellytracker: its PyInstaller hooks (entry point pyinstaller40) collect its data files and ONNX Runtime ──
# GPU execution providers are EP packs that skellytracker downloads at run time; none is bundled.

# ── setuptools (_vendor only — jaraco, packaging, etc. needed by vendored deps) ──
hiddenimports.extend(collect_submodules('setuptools._vendor'))
jaraco_text_path = os.path.join(
    os.path.dirname(__import__('setuptools', fromlist=['_vendor']).__file__),
    '_vendor', 'jaraco', 'text'
)
datas.append((os.path.join(jaraco_text_path, '*.txt'), 'setuptools/_vendor/jaraco/text/'))

# PyInstaller cannot follow the import hook of a setuptools editable install, so it needs the folders.
# Without them the build passes, and the server fails at its first import.
editable_folders = [
    os.path.dirname(os.path.dirname(importlib.util.find_spec(name).origin)) for name in ('skellycam', 'skellylogs')
]

a = Analysis(
    ['freemocap/__main__.py'],
    pathex=editable_folders,
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        # ── Test frameworks ──
        'pytest',
        'pytest_asyncio',
        '_pytest',

        # ── Dev/build tools ──
        'nuitka',
        'ruff',
        'bumpver',
        'pip_tools',
        'poethepoet',
        'pyinstaller',

        # ── Heavy unused modules ──
        'tkinter',
        '_tkinter',
        'IPython',
        'notebook',
        'sphinx',
        'docutils',

        # ── Debug/profile tools ──
        'pdb',
        'cProfile',
        'profile',

        # ── Dependencies in pyproject.toml but never imported ──
        'libsass',
        'sass',
        'sklearn',
        'numpydantic',

        # ── mediapipe dev/bundled tools ──
        'mediapipe.tasks.python.test',
        'mediapipe.tasks.python.metadata',
        'mediapipe.tasks.python.benchmark',

        # ── skellytracker tests ──
        'skellytracker.tests',

        # ── setuptools cruft ──
        'setuptools.tests',
        'setuptools.command',
        'setuptools._distutils.command',
        'setuptools._distutils.tests',
    ],
    noarchive=False,
)

# ── Blender export resources ──
# Blender executes this script using Blender's own Python interpreter. It must
# therefore exist as a real source file outside PyInstaller's embedded archive.
blender_export_script = os.path.join(
    SPECPATH,
    "freemocap",
    "core",
    "blender",
    "helpers",
    "run_blender_export.py",
)

if not os.path.isfile(blender_export_script):
    raise FileNotFoundError(
        f"Blender export script not found: {blender_export_script}"
    )

a.datas.append(
    (
        "freemocap/core/blender/helpers/run_blender_export.py",
        blender_export_script,
        "DATA",
    )
)

# The helper imports this loose source inside Blender. The host reads the pinned
# package catalog without importing the add-on (which would require bpy).
for relative in (
    'freemocap/core/blender/helpers/addon_identity.py',
):
    source = os.path.join(SPECPATH, *relative.split('/'))
    if not os.path.isfile(source):
        raise FileNotFoundError(source)
    a.datas.append((relative, source, 'DATA'))

# Capture the exact dependency identity at build time. Electron ships this file
# with its frozen backend; installed users need neither Git nor add-on source.
blender_identity = Path(CONF['workpath']) / 'bundled-build.json'
write_bundled_build(blender_identity)
a.datas.append(('freemocap/core/blender/bundled-build.json', str(blender_identity), 'DATA'))
# Host-only builder and source assets are loose resources, never imported into core.
source = addon_source()
if not (source / '_host_tools/build_addon.py').is_file():
    raise RuntimeError('Update the Blender add-on dependency before building Electron')
a.datas += Tree(str(source), prefix='freemocap/core/blender/addon_source/freemocap_blender_addon', excludes=['__pycache__', '*.pyc'])

pyz = PYZ(a.pure, a.zipped_data)

exe = EXE(
    pyz,
    a.scripts,
    # The frozen app ignores PYTHONUTF8, so UTF-8 mode is set here. Without it, output
    # such as "•" or an emoji raises UnicodeEncodeError on Windows (cp932, cp1252).
    [('X utf8=1', None, 'OPTION')],
    exclude_binaries=True,
    name='freemocap_server',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=['nvcuda', 'nvrtc', 'cudnn', 'cublas', 'cufft', 'cudart'],
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=True,
    upx_exclude=['nvcuda', 'nvrtc', 'cudnn', 'cublas', 'cufft', 'cudart'],
    name='freemocap_server',
)
