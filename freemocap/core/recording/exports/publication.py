"""Locked, recoverable multi-file export publication. Does not lock Parquet."""

import hashlib
import json
import os
from pathlib import Path
import shutil
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from freemocap.core.recording.parquet_storage.shared_file import retry_while_in_use


class ExportArtifact(BaseModel):
    model_config = ConfigDict(extra='forbid')
    filename: str
    location: Literal['exports', 'recording'] = 'exports'
    sha256: str
    rows: int = Field(ge=0)
    columns: tuple[str, ...]
    source_sha256: str
    source_revision: str
    run_id: int = Field(ge=0)
    format: Literal['tall_csv', 'static_tall_csv', 'wide_csv', 'static_wide_csv', 'npy', 'npz', 'notebook', 'metadata']
    details: dict = Field(default_factory=dict)

    @field_validator('filename')
    @classmethod
    def safe_filename(cls, value):
        parts = value.split('/')
        if (len(parts) > 2 or (len(parts) == 2 and parts[0] not in ('csv', 'npy', 'CSV', 'NPY'))
                or any(p in ('', '.', '..') or p.endswith((' ', '.')) for p in parts)
                or any(c in value for c in '\\:')):
            raise ValueError('Export path must be a filename or a file inside csv/npy')
        return value


class ExportManifest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    version: Literal[1, 2, 3, 4] = 1
    status: Literal['complete'] = 'complete'
    artifacts: dict[str, ExportArtifact]
    snapshots: dict[str, dict]
    csv: dict = Field(default_factory=lambda: dict(encoding='utf-8-sig', delimiter=',',
        null='empty field', float_precision='round-trip float64',
        text='Literal recorded identities; import text columns as text in spreadsheet software.'))


def digest(path: Path) -> str:
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def artifact_path(directory: Path, name: str) -> Path:
    """Resolve only supported artifact paths, refusing links and Windows junctions."""
    ExportArtifact.safe_filename(name)
    target = directory
    for part in (None, *name.split('/')):
        if part is not None:
            target = target / part
        if target.is_symlink() or getattr(target, 'is_junction', lambda: False)():
            raise ValueError('Export paths must not contain links or junctions')
    if not target.resolve().is_relative_to(directory.resolve()):
        raise ValueError('Export path escapes its directory')
    return target


def published_artifact_path(directory: Path, name: str, location: str = 'exports') -> Path:
    """Resolve root notebooks without allowing arbitrary parent-relative paths."""
    if location == 'exports':
        return artifact_path(directory, name)
    if location != 'recording' or '/' in name or not name.endswith('.ipynb'):
        raise ValueError('Only notebook files can be published in the recording folder')
    artifact_path(directory, name)  # Validate the export directory and filename too.
    root = directory
    if root.name.startswith('run-') and root.name[4:].isdigit():
        root = root.parent
    if root.name != 'exports':
        raise ValueError('Recording notebooks must be published from an exports directory')
    artifact_path(root, name)
    return artifact_path(root.parent, name)


def write_json(path: Path, value: dict) -> None:
    with path.open('w', encoding='utf-8', newline='\n') as stream:
        json.dump(value, stream, ensure_ascii=False, allow_nan=False, indent=2)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())


def remove_staging(directory: Path, staging: Path) -> None:
    if (staging.is_symlink() or not staging.name.startswith('.staging-')
            or staging.resolve().parent != directory.resolve()):
        raise ValueError('Refusing to remove a directory outside export staging')
    shutil.rmtree(staging)


def verified_manifest(path: Path) -> ExportManifest:
    """A manifest is usable only when no publication is pending and all hashes match."""
    if (path.parent / '.publication.json').exists():
        raise ValueError('Export publication is incomplete; recover it before reading or exporting')
    manifest = ExportManifest.model_validate_json(path.read_text(encoding='utf-8'))
    for artifact in manifest.artifacts.values():
        target = published_artifact_path(path.parent, artifact.filename, artifact.location)
        if target.is_symlink() or not target.is_file() or digest(target) != artifact.sha256:
            raise ValueError(f'Export file missing or changed: {artifact.filename}')
        if artifact.source_sha256 not in manifest.snapshots:
            raise ValueError('Export artifact has no source snapshot')
    return manifest


def finish_publication(directory: Path) -> None:
    """Caller holds export lock. Retry completes only the exact journaled files."""
    journal = directory / '.publication.json'
    data = json.loads(journal.read_text(encoding='utf-8'))
    stage_name = data['staging']
    if not stage_name.startswith('.staging-') or Path(stage_name).name != stage_name or any(c in stage_name for c in '/\\:'):
        raise ValueError('Invalid export staging directory')
    staging = directory / stage_name
    if staging.is_symlink():
        raise ValueError('Export staging must not be a link')
    for entry in data['files']:
        name = ExportArtifact.safe_filename(entry['filename'])
        target = published_artifact_path(directory, name, entry.get('location', 'exports'))
        pending = artifact_path(staging, name)
        if target.is_symlink() or pending.is_symlink():
            raise ValueError('Export files must not be links')
        if not pending.exists():
            if target.is_file() and digest(target) == entry['sha256']:
                continue  # A previous publication step completed before interruption.
            raise ValueError(f'Cannot recover missing export: {name}')
        if digest(pending) != entry['sha256']:
            raise ValueError(f'Staged export changed: {name}')
        target.parent.mkdir(parents=True, exist_ok=True)
        if entry['no_clobber']:
            if target.exists():
                if digest(target) != entry['sha256']:
                    raise FileExistsError(f'Retained export already exists: {target}')
            else:
                os.link(pending, target)
            pending.unlink()
        else:
            retry_while_in_use(lambda: os.replace(pending, target), path=target)
    # Same-run NumPy replacement removes only previously managed, unchanged
    # payloads explicitly named in the new journal. Older generic remove lists
    # remain non-authoritative; CSV and unrelated user files remain untouched.
    if data.get('version') == 2:
        published_names = {entry['filename'] for entry in data['files']}
        for entry in data.get('obsolete_numpy', []):
            name = ExportArtifact.safe_filename(entry['filename'])
            if not name.startswith('npy/') or name == 'npy/README.md' or name in published_names:
                raise ValueError('Invalid obsolete NumPy publication member')
            target = artifact_path(directory, name)
            if target.exists():
                if not target.is_file() or digest(target) != entry['sha256']:
                    raise ValueError(f'Obsolete NumPy export was edited; preserving it: {name}')
                target.unlink()
    journal.unlink()
    remove_staging(directory, staging)


def publish(directory: Path, staging: Path, manifest_name: str,
            manifest: ExportManifest, filenames: tuple[str, ...], keep: bool,
            *, obsolete_numpy: tuple[ExportArtifact, ...] = ()) -> None:
    removals = []
    for artifact in obsolete_numpy:
        name = artifact.filename
        if (keep or artifact.format != 'npy' or artifact.location != 'exports'
                or not name.startswith('npy/') or name == 'npy/README.md'
                or name in manifest.artifacts or name in filenames):
            raise ValueError('Only obsolete managed NumPy files can be replaced')
        target = artifact_path(directory, name)
        if not target.is_file() or digest(target) != artifact.sha256:
            raise ValueError(f'Obsolete NumPy export was edited; preserving it: {name}')
        removals.append(dict(filename=name, sha256=artifact.sha256))
    for name in (*filenames, manifest_name):
        artifact = manifest.artifacts.get(name)
        published_artifact_path(directory, name, artifact.location if artifact else 'exports')
        artifact_path(staging, name)
    write_json(staging / manifest_name, manifest.model_dump(mode='json'))
    # Managed payloads already have a validated content hash. Preserve that
    # expectation; finish_publication independently rereads each pending file.
    files = [dict(filename=name, sha256=manifest.artifacts[name].sha256 if name in manifest.artifacts else digest(staging / name), no_clobber=keep,
                  location=manifest.artifacts[name].location if name in manifest.artifacts else 'exports')
             for name in filenames]
    files.append(dict(filename=manifest_name, sha256=digest(staging / manifest_name), no_clobber=False))
    write_json(staging / 'journal.json', dict(version=2, staging=staging.name, files=files, obsolete_numpy=removals))
    journal = directory / '.publication.json'
    retry_while_in_use(lambda: os.replace(staging / 'journal.json', journal), path=journal)
    finish_publication(directory)
