"""Subprocess bridge invoking the canonical TypeScript story checker via `node`.

Instead of porting 100k+ bytes of TypeScript story-checker logic into Python (which would risk
drift between the platform and validators), validators invoke the bundled TypeScript checker
directly (`node checker/dist/cli.mjs -`).
"""

from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any


DEFAULT_CHECKER_CLI = Path(__file__).resolve().parent.parent / "checker" / "dist" / "cli.mjs"


@dataclass(frozen=True)
class CheckerResult:
    ok: bool
    qualified_chapters: int
    total_chapters: int
    total_endings: int
    reachable_endings: int
    has_required_art: bool
    errors: tuple[dict[str, str], ...]
    warnings: tuple[dict[str, str], ...]


def run_story_checker(
    story_payload: dict[str, Any] | Path,
    checker_cli: Path = DEFAULT_CHECKER_CLI,
    node_bin: str = "node",
    timeout_sec: int = 30,
) -> CheckerResult:
    """Run the bundled TypeScript checker on either a file path or a parsed story JSON dict."""
    if not checker_cli.exists():
        raise FileNotFoundError(
            f"Bundled story checker not found at {checker_cli}. Run `cd checker && npm install && npm run build`."
        )

    if isinstance(story_payload, Path):
        cmd = [node_bin, str(checker_cli), str(story_payload)]
        stdin_bytes = None
    else:
        cmd = [node_bin, str(checker_cli), "-"]
        stdin_bytes = json.dumps(story_payload, ensure_ascii=False).encode("utf-8")

    proc = subprocess.run(
        cmd,
        input=stdin_bytes,
        capture_output=True,
        timeout=timeout_sec,
        check=False,
    )
    stdout = proc.stdout.decode("utf-8", errors="replace").strip()
    if not stdout:
        stderr = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"Story checker produced no output (rc={proc.returncode}): {stderr}")

    data = json.loads(stdout)
    return CheckerResult(
        ok=bool(data.get("ok", False)),
        qualified_chapters=int(data.get("qualified_chapters", 0)),
        total_chapters=int(data.get("total_chapters", 0)),
        total_endings=int(data.get("total_endings", 0)),
        reachable_endings=int(data.get("reachable_endings", 0)),
        has_required_art=bool(data.get("has_required_art", False)),
        errors=tuple(data.get("errors") or ()),
        warnings=tuple(data.get("warnings") or ()),
    )
