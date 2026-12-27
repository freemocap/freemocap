# Pipeline editor (checkpoint)

Status: **v1 implemented on `dom/sidecars-pipelines`** (owner approved every decision below on 2026-11-16).
The sections below keep the history of the work on `pipeline-gui`; [Update of December 2026](#update-of-december-2026) tells what changed since.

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
20. Cards, wires and the zoom toolbar reuse `processing-graph.css`; the window frame reuses `mocap-processing.css`.

## Reading list

- `skellytracker/skellytracker/core/pipelines/config.py`: the config model, port types, `check_structure` rule IDs.
- `skellytracker/skellytracker/core/pipelines/nodes/catalog.py`: `list_node_types()`.
- `skellytracker/skellytracker/core/pipelines/loading.py`: `export_pipeline` canonical form.
- `packages/freemocap-client/contracts/README.md`: how a new operation enters the ledger.
- `freemocap-ui/src/components/processing-graph/`: house node look and test pattern.
- `current-work-plans/03-transport/message-protocol.md`: client recovery and stable controls.

## Owner corrections after approval (2026-11-16)

- Node-type rules (`V-node.first_of-1`, `V-pipeline.graph-8`, `V-node.boxes_from_points-6` (was `roi_from_points`),
  `V-node.redetect_trigger-2`) stay in Tracker, not TS: `POST /tracker/pipelines/check` runs
  `load_pipeline` + `check_pipeline` on the edited config (debounced) and returns refusals as data.
  This replaces "no check endpoint" (Q13) and the node-rule part of Q12.
- `NodeTypeInfo.any_from` joined `params_schema` in the same amended ADR-4WR9 commit, so TS can type
  `any` outputs from the catalog.

## Implementation notes

- skellytracker `pipeline-gui` @ `65a14e2c`. Its worktree was removed (skellytracker ADR-BH7C: one
  worktree); a second short-lived worktree did the amend and was removed too.
- The palette is a searchable flat list: every `section` is `node.<type>`, so grouping by it groups nothing.
- Fixtures: `freemocap-ui/tools/make-pipeline-editor-fixtures.py`. 3 of 5 spec examples have no export
  on this machine (their models are not installed); their YAML still round-trips.
- skellytracker ADR-2RWC (`pipeline-gui` @ `df56e386`): port types `roi` and `detections` became `boxes`
  (`InstanceBoxes`); `roi_from_points`/`roi_hold`/`smooth_roi` became `boxes_from_points`/`hold_boxes`/
  `smooth_boxes`; the built-in's outputs are `detector_box` and `crop_box`. Fixtures re-recorded (every
  broken variant keeps its rule ID); Core reads `crop_box` in `pipeline_runs.py`.
- A Tracker refusal without a rule ID is labelled `Tracker` in the problems strip (`Problem.tracker` holds
  the whole refusal for its tooltip); `refusalLine` falls back to pydantic's first `loc: message`.
- Viewing without the full app: serve `tracker_router` alone on port 53117 and the page with Vite
  minus the Electron plugin; Playwright drove it in system Edge (`channel: 'msedge'`).
- Pop-up window: `electron/main/services/pipeline-editor-window.ts` owns the window; the only shared
  Electron edit is one Data-menu entry in `menu-builder.ts` (label `menuPipelineEditor`). It stays out
  of `window-manager.ts` and `api.ts`, where the pipeline-metrics window lands, so the merge stays
  mechanical. It is a child of the main window (closes with it, so the app still quits), has no
  preload, refuses navigation, and a second menu click focuses the open one. The page reads the
  main window's saved server host and port from shared `localStorage` and follows changes.
- Driving it in Electron: run `VSCODE_DEBUG=1 NODE_ENV=development npx vite` (renderer on :7777, no
  Electron start), then Playwright `_electron.launch` on `dist-electron/main/index.js` with
  `NODE_ENV=development`, `VITE_DEV_SERVER_URL=http://127.0.0.1:7777/` and `ELECTRON_RUN_AS_NODE`
  removed (VS Code sets it). Dev mode matters: a production launch auto-starts the installed server.

## Node and port redesign (skellytracker ADR-9HTX, 2026-11-17)

The owner settled the redesign in the skellytracker session; its design file is
`skellytracker/specs/pipeline/proposals/node-and-port-redesign.md`. The editor follows the catalogue:

- Port types are `image`, `boxes`, `keypoints` and `flag`. A catalogue port has `port_types`, a list.
  An output with two or more types (`gate`, `first_of`) takes the type of its `any_from` inputs that
  are not `@prev`; `refType` gives `undefined` while that is not known, and the card then shows the list.
- `@prev` names only boxes and keypoints (`V-pipeline.graph-12`). The canvas refuses a flag or image
  wire that would close a same-frame loop, because it could only be `@prev`.
- The `outputs` block is closed: the outputs card has the three sockets `wholebody`, `holistic` and
  `boxes` (`OUTPUT_TYPES` in `pipeline-model.ts`, a copy of Tracker's; `broken.json` catches drift).
  TS checks `V-pipeline.outputs-1` and the port types of `-4`; the groups of `-4`, and `-5` (a rotated
  box), come from Tracker's check endpoint.
- `merge` (inputs body, left_hand, right_hand, face; param `format`), `assign_keypoints` (the old
  `merge`), `flag_when` and the `run_if` inputs need no editor code: they come from the catalogue.

## Update of December 2026

The editor moved from `pipeline-gui` to `dom/sidecars-pipelines` and follows skellytracker @ `06a1817a`:

- A param group (`filter`) is one object in the file. The catalogue lists its fields as `filter.<field>`; `paramRows` in
  `pipeline-model.ts` shows the fields of the chosen `method` and writes the nested object. A new `method` starts from its defaults.
- `associate` needs no editor code. The output `hands` and the optional pipeline `name` are new; new files have the format `2.0.0-alpha.2`.
- "Open from Tracker" shows pipeline names and opens `<key>==<version>`: Tracker opens an experimental pipeline only by a version pin.
- The pipeline examples moved to the `tracker-pipelines/` folder of https://github.com/domisjustanumber/skellyspecs, so the
  fixture tool takes that checkout as its first argument.
- Checked in Electron from the Data menu: each of the five catalogue pipelines opens, takes an edit and saves a file that
  `load_pipeline` accepts; an unedited save equals `export_pipeline`; the page recovers from a server restart; the
  page loads from the packaged `app.asar`.

## Save and choose (ADR-7Q4M)

This section replaces decisions 5, 9 (file handles) and 12, and the endpoint list in 11/13.

- Endpoints: `GET /tracker/nodes`, `/format`, `/models`, `/pipelines` (the offers), `/pipelines/{key}` (a file of the user, or a copy);
  `POST /tracker/pipelines/check` (each problem) and `POST /tracker/pipelines` (save).
- `Save` sends the config and the hash of the file that this window opened or wrote. The server answers with problems, with
  "exists" (the page then asks), or with the new hash. `Export…` writes a file at any place, with no checks.
- All checks run in Tracker. `pipeline-model.ts` keeps only `refType` and `wouldCycle`, which the canvas needs while a wire is drawn.
- Unsaved work: `config !== kept` in `editor-store.ts`. New, Open and a drop ask in the page. The window asks through
  `will-prevent-unload`, also when the main window closes or the app quits.

## Progress

- [x] skellytracker `params_schema` + `any_from` + test + ADR-4WR9
- [x] tracker router (5 routes) + tests + OpenAPI/ledger/client regeneration
- [x] graph model, serializer, general checks + `node:test` tests against Tracker-recorded fixtures
- [x] editor UI: open/drop/catalog pipeline, palette, connect with type refusal and auto `@prev`,
  inspector, undo/redo, save via File System Access API or download, server-restart recovery

- [x] rebased onto `sidecar-implementation` d3516435; fixtures regenerated on skellytracker 19b1bf88
- [x] pop-up window: Data → Pipeline Editor… opens the page in a child `BrowserWindow` (verified in
  Electron dev mode; the packaged `loadFile` path is checked only by the build output)

- [x] rebased onto `sidecar-implementation` a8459fc1; fixtures regenerated on skellytracker e85c2472;
  editor updated for the redesign (checked in Electron dev mode on the built-in: 12 node types,
  10 cards, 18 wires, Tracker accepts)

- [x] Save in the user's pipelines, Export…, and the choice of a saved pipeline in the settings (ADR-7Q4M)

Next (needs the owner's go-ahead): running and preview; delete and rename of a saved pipeline.
