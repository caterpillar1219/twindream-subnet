"""Tests for deterministic narrative-skeleton deduplication and the 7-attack red-team audit suite."""

from __future__ import annotations

import importlib.util
from pathlib import Path

from twindream_subnet.dedup import (
    build_story_fingerprint,
    detect_duplicate_worlds,
    jaccard_basis_points,
)


def test_text_shingle_clone_detection_pure_integer():
    base_prose = (
        "The candle flickers beside the rain soaked window while the regent signs the debt ledger "
        "and slides the crimson wax seal across the mahogany table."
    )
    s1 = {"title": "Story A", "tagline": base_prose, "synopsis": base_prose, "config": {"characters": [{"id": "a"}]}}
    s2 = {"title": "Story B", "tagline": base_prose, "synopsis": base_prose, "config": {"characters": [{"id": "a"}, {"id": "b"}]}}
    fp1 = build_story_fingerprint("w1", s1)
    fp2 = build_story_fingerprint("w2", s2)
    # Different skeletons (1 vs 2 characters), but identical prose shingles -> caught by text Jaccard >= 7000 bp
    assert fp1.skeleton_sha256 != fp2.skeleton_sha256
    sim_bp = jaccard_basis_points(fp1.shingles, fp2.shingles)
    assert isinstance(sim_bp, int)
    assert sim_bp >= 7000
    dups = detect_duplicate_worlds([fp1, fp2], priority_order=["w1", "w2"])
    assert "w2" in dups and dups["w2"].startswith("duplicate_text_")


def test_all_7_redteam_attacks_defeated():
    import sys

    script_path = Path(__file__).resolve().parent.parent / "scripts" / "redteam_audit.py"
    spec = importlib.util.spec_from_file_location("redteam_audit", script_path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["redteam_audit"] = mod
    spec.loader.exec_module(mod)
    reports = mod.run_all_attacks()
    assert len(reports) == 7
    for r in reports:
        assert r.passed, f"Red-team attack failed: {r.name} — {r.summary}"
