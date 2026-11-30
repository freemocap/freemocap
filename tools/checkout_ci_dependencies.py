"""Prepare Core's declared editable dependencies in a clean CI workspace."""
from pathlib import Path
import subprocess
import tomllib


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    tool = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8"))["tool"]
    sources = tool["freemocap"]["workspace"]["sources"]
    for name, dependency in tool["uv"]["sources"].items():
        if not dependency.get("editable"):
            continue
        target = (root / dependency["path"]).resolve()
        target.relative_to(root.parent)
        source = sources[name]
        # This script runs in clean hosted jobs. Git refuses a nonempty target.
        args = ["git", "clone", "--depth", "1"]
        if branch := source.get("branch"):
            args.extend(["--branch", branch])
        subprocess.run([*args, "--", source["git"], str(target)], check=True)
        subprocess.run(["git", "-C", str(target), "rev-parse", "HEAD"], check=True)


if __name__ == "__main__":
    main()
