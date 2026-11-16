# Pipeline editor (checkpoint)

Status: **approved plan, in implementation** (owner approved every decision below on 2026-11-16).

## Objective

A node-based editor that views, edits and creates skellytracker pipeline configs
(`*.pipeline.yaml`) from the node types skellytracker provides. It runs as TS in the UI.
It starts as a stand-alone page that matches the FreeMoCap UI. A later step opens it as a
pop-up window of FreeMoCap.

## Checkouts

| Repo | Branch | Worktree | Base |
|---|---|---|---|
| freemocap | `pipeline-gui` | `../freemocap-pipeline-gui` | `sidecar-implementation` @ `827d71bb` |
| skellytracker | `pipeline-gui` | `../skellytracker-pipeline-gui` | `dom/sidecar-implementation` @ `c4b51dde` |

The main checkouts carry other sessions' uncommitted work; do not touch them.
This machine lacks `skellyforge`, `freemocap_blender_addon` and `utils/`, so the full Core
environment cannot sync. Python tests of the tracker router run in a temporary uv environment
(`fastapi`, `httpx`, `pytest`, `beartype`) with the skellytracker worktree first on `PYTHONPATH`.

## Decisions (owner-approved)

1. Audience: power users who write pipelines. Full graph.
2. As much as possible in TS. Available nodes come from skellytracker through new Core API
   endpoints; the editor redefines no node types.
3. Tracker owns node definitions. Skellytracker adds `params_schema` (Pydantic JSON Schema of each
   node's `Params`) to `NodeTypeInfo` (skellytracker ADR-4WR9).
4. Branches and worktrees above. No pushes or PRs unless asked.
5. Stand-alone I/O: open by file picker or drag and drop; save with the File System Access API,
   with download as the fallback. Local files only.
6. v1 done: open every example, auto layout, typed param editing in an inspector, palette
   add/remove, connect/disconnect with invalid connections refused, undo/redo, and saved output
   equal to `export_pipeline(resolved=False)` for each example. No running, preview or embedding.
7. Libraries: `@xyflow/react@12.12.1` (exact), `@dagrejs/dagre`, `zundo` (+ zustand from xyflow).
   Param fields use the house settings components; no form library.
8. Positions are not saved (`PipelineConfig` is `extra="forbid"`); dagre lays out each load.
9. Save writes canonical minimal YAML; comments are lost, and the UI warns when the opened file had them.
10. `@prev` edges are dashed back-edges, excluded from layout and from the cycle check.
11/13. Endpoints in `freemocap/api/http/tracker/tracker_router.py`, pass-through only:
    `GET /tracker/nodes`, `GET /tracker/pipelines`, `GET /tracker/pipelines/{key}`,
    `GET /tracker/detectors`. Added to `openapi.json` and the SDK ledger.
12. TS runs the structural checks only, with Tracker's rule IDs. Model-file checks stay in Python.
15. The app is a second Vite page: `freemocap-ui/pipeline-editor.html`, code in
    `src/pipeline-editor/`. A later pop-up opens that page in a `BrowserWindow`.
16. Nodes show id, type, typed ports and a set-during-run mark. Params edit in the right
    inspector. The left palette groups nodes by `section`.
17. Transport invariant: works offline for files; retries the catalogue; refetches and
    revalidates after a server restart without refresh; no stale disabled controls; unknown types
    render as broken nodes.
19. Tests: `node:test` with fixtures recorded by `tools/make-pipeline-editor-fixtures.py`; pytest for
    the router and for `params_schema`. No Playwright in v1.
20. Nodes reuse the `processing-graph.css` card look.

## Reading list

- `skellytracker/skellytracker/core/pipelines/config.py`: the config model, port types, `check_structure` rule IDs.
- `skellytracker/skellytracker/core/pipelines/nodes.py`: `list_node_types()`.
- `skellytracker/skellytracker/core/pipelines/loading.py`: `export_pipeline` canonical form.
- `packages/freemocap-client/contracts/README.md`: how a new operation enters the ledger.
- `freemocap-ui/src/components/processing-graph/`: house node look and test pattern.
- `current-work-plans/03-transport/message-protocol.md`: client recovery and stable controls.

## Progress

- [x] skellytracker `params_schema` + test + ADR-4WR9 (skellytracker `pipeline-gui` @ `429e78f6`; its worktree was removed per ADR-BH7C)
- [x] tracker router + tests + OpenAPI/ledger/client regeneration
- [ ] graph model, serializer, structural checks + `node:test` tests
- [ ] editor UI
