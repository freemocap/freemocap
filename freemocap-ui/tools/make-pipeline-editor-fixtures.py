"""Record the pipeline editor's test fixtures from skellytracker.

Writes the node catalog, the facts of the file format and each example pipeline (its YAML text and Tracker's minimal export).

Run in an environment where skellytracker imports, for example:
    uv run python freemocap-ui/tools/make-pipeline-editor-fixtures.py \
        ../skellyspecs freemocap-ui/src/pipeline-editor/fixtures

The first argument is a checkout of https://github.com/domisjustanumber/skellyspecs, which holds the example pipelines.
"""
import dataclasses
import json
import sys
from pathlib import Path

from skellytracker.core.pipelines import export_pipeline, list_node_types, load_pipeline, pipeline_format
from skellytracker.core.pipelines.catalog import PACKAGE_PIPELINE_ROOT


def main(skellyspecs: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    nodes = [dataclasses.asdict(info) for info in list_node_types()]
    (out / "node-types.json").write_text(json.dumps(nodes, indent=1) + "\n", encoding="utf-8")
    (out / "format.json").write_text(json.dumps(dataclasses.asdict(pipeline_format()), indent=1) + "\n", encoding="utf-8")
    files = sorted((skellyspecs / "tracker-pipelines/examples").glob("*.pipeline.yaml"))
    files += sorted(PACKAGE_PIPELINE_ROOT.glob("*.pipeline.yaml"))
    examples = {}
    for path in files:
        name = f"{path.parent.name}/{path.name}"
        examples[name] = {"yaml": path.read_text(encoding="utf-8"), "export": None}
        try:
            examples[name]["export"] = export_pipeline(load_pipeline(path))
        except ValueError as exc:  # the load resolves sidecars; this machine may lack an example's models
            print(f"no export of {name}: {exc}", file=sys.stderr)
    (out / "examples.json").write_text(json.dumps(examples, indent=1) + "\n", encoding="utf-8")
    print(f"{len(nodes)} node types, {len(examples)} examples")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
