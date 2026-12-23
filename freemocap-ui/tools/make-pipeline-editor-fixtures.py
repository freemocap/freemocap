"""Record the pipeline editor's test fixtures from skellytracker.

Writes the node catalog, each example pipeline (its YAML text and Tracker's minimal export) and
broken variants of one built-in with the rule ID Tracker's load raises. The TS tests compare the
editor's general graph checks with those rule IDs, so a drift from Tracker fails a test.

Run in an environment where skellytracker imports, for example:
    uv run python freemocap-ui/tools/make-pipeline-editor-fixtures.py \
        ../skellyspecs freemocap-ui/src/pipeline-editor/fixtures

The first argument is a checkout of https://github.com/domisjustanumber/skellyspecs, which holds the example pipelines.
"""
import copy
import dataclasses
import json
import re
import sys
from pathlib import Path

from skellytracker.core.pipelines import export_pipeline, list_node_types, load_pipeline
from skellytracker.core.pipelines.catalog import PACKAGE_PIPELINE_ROOT

BUILT_IN = "yolox-rtmw-wholebody@skellytracker"
RULE_ID = re.compile(r"V-[a-z_.]+-\d+")


def node(config: dict, node_id: str) -> dict:
    return next(item for item in config["nodes"] if item["id"] == node_id)


def variants(base: dict) -> dict:
    """Each broken variant: one edit of `base` that one general graph rule refuses."""
    def edit(change):
        config = copy.deepcopy(base)
        change(config)
        return config

    return {
        "duplicate_id": edit(lambda c: node(c, "crop").update(id="box")),
        "reserved_id": edit(lambda c: c["nodes"].append({"id": "frame", "type": "smooth_boxes", "inputs": {"boxes": "crop.boxes"}})),
        "reference_names_no_node": edit(lambda c: node(c, "crop")["inputs"].update(boxes="nothing.boxes")),
        "reference_names_no_port": edit(lambda c: node(c, "crop")["inputs"].update(boxes="box.nothing")),
        "unknown_input": edit(lambda c: node(c, "crop")["inputs"].update(extra="box.value")),
        "missing_input": edit(lambda c: node(c, "crop")["inputs"].clear()),
        "same_frame_cycle": edit(lambda c: node(c, "crop")["inputs"].update(boxes="wholebody.boxes")),
        "port_type_mismatch": edit(lambda c: node(c, "crop")["inputs"].update(boxes="frame.image")),
        "any_from_only_prev": edit(lambda c: node(c, "carried_box")["inputs"].update(value="points_box.boxes@prev")),
        "prev_on_flag": edit(lambda c: node(c, "carried_box")["inputs"].update(condition="trigger.redetect@prev")),
        "output_is_prev": edit(lambda c: c["outputs"].update(wholebody="wholebody.keypoints@prev")),
        "output_key_unknown": edit(lambda c: c["outputs"].update(detector_box="crop.boxes")),
        "output_port_type": edit(lambda c: c["outputs"].update(boxes="wholebody.keypoints")),
    }


def rule_of(config: dict) -> str:
    try:
        load_pipeline(config)
    except ValueError as exc:
        match = RULE_ID.search(str(exc))
        if match is None:
            raise SystemExit(f"no rule ID in {exc}") from exc
        return match.group()
    raise SystemExit("a broken variant loaded")


def main(skellyspecs: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    nodes = [dataclasses.asdict(info) for info in list_node_types()]
    (out / "node-types.json").write_text(json.dumps(nodes, indent=1) + "\n", encoding="utf-8")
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
    base = export_pipeline(load_pipeline(BUILT_IN))
    broken = {name: {"rule": rule_of(config), "config": config} for name, config in variants(base).items()}
    (out / "broken.json").write_text(json.dumps(broken, indent=1) + "\n", encoding="utf-8")
    print(f"{len(nodes)} node types, {len(examples)} examples, {len(broken)} broken variants")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
