"""Tests for real-schema narrative-skeleton deduplication, official-story corpus inclusion, and red-team audit."""

from __future__ import annotations

import copy
import importlib.util
import json
from pathlib import Path
from typing import Any

from twindream_subnet.canonical import compute_payload_commitment
from twindream_subnet.checker_bridge import run_story_checker
from twindream_subnet.dedup import (
    analyze_duplicate_worlds,
    build_story_fingerprint,
    detect_duplicate_worlds,
    jaccard_basis_points,
)
from twindream_subnet.scoring import U16_MAX, score_daily_log
from twindream_subnet.validator import verify_stories_for_log

REPO_ROOT = Path(__file__).resolve().parent.parent
SAMPLE_STORY_PATH = REPO_ROOT / "fixtures" / "sample_story.story.json"
PROSE_FIELDS = {
    "title",
    "tagline",
    "synopsis",
    "persona",
    "publicBio",
    "exampleDialogue",
    "greeting",
    "content",
    "narration",
    "text",
    "goal",
    "keyEvent",
    "chapterHook",
    "openingProse",
    "chapterHookProse",
    "nextChapterTeaser",
    "evasionRules",
    "keyChoiceHint",
    "prose",
    "note",
    "recapLine",
    "summary",
    "requiredQuote",
    "description",
    "warningLine",
    "fact",
    "hint",
    "cgCaption",
    "backstageTruth",
}


def _load_sample_story() -> dict[str, Any]:
    return json.loads(SAMPLE_STORY_PATH.read_text(encoding="utf-8"))


def _replace_all_prose(obj: Any, counter: list[int] | None = None) -> Any:
    if counter is None:
        counter = [0]
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for k, v in obj.items():
            if k in PROSE_FIELDS and isinstance(v, str):
                counter[0] += 1
                out[k] = (
                    f"Unrelated orbital telemetry log gamma sector {counter[0]} "
                    f"regarding cryogenic shuttle docking procedures."
                )
            elif k == "safeTruths" and isinstance(v, list):
                out[k] = [f"Unrelated telemetry note {i}." for i in range(len(v))]
            else:
                out[k] = _replace_all_prose(v, counter)
        return out
    if isinstance(obj, list):
        return [_replace_all_prose(x, counter) for x in obj]
    return obj


def _paraphrase_and_add_dummy_event(story: dict[str, Any]) -> dict[str, Any]:
    raw = json.dumps(story)
    for old, new in [
        ("Marcus Vance", "Julian Mercer-Hayes"),
        ("marcus", "julian"),
        ("Marcus", "Julian"),
        ("Clara Mercer", "Evelyn Ward"),
        ("clara", "evelyn"),
        ("Clara", "Evelyn"),
        ("North Pier", "South Quay"),
        ("manifest", "waybill"),
        ("Manifest", "Waybill"),
        ("syndicate", "consortium"),
        ("Syndicate", "Consortium"),
        ("canister", "cylinder"),
        ("Canister", "Cylinder"),
        ("harbor", "estuary"),
        ("Harbor", "Estuary"),
        ("breakwater", "seawall"),
        ("Breakwater", "Seawall"),
        ("lighthouse", "watchtower"),
        ("Lighthouse", "Watchtower"),
        ("inspected_manifest", "checked_waybill"),
        ("found_canister", "located_cylinder"),
        ("pact_made", "vow_sealed"),
        ("acted_alone", "went_solo"),
        ("syndicate_exposed", "consortium_unmasked"),
        ("ch1_stance", "night1_choice"),
    ]:
        raw = raw.replace(old, new)
    clone = json.loads(raw)
    clone["title"] = "The South Quay Watchtower Vow"
    clone["tagline"] = "Three misty evenings to prove who altered the estuary waybill."
    clone["config"]["chapters"][0]["events"].insert(
        0,
        {
            "id": "ch1_irrelevant_gull",
            "description": "Pause briefly to watch a white gull settle on the rain-slick railing.",
            "setFlags": {"noticed_stray_gull": True},
            "oneTime": True,
        },
    )
    return clone


def test_sample_fixture_passes_canonical_story_checker():
    """Guarantees dedup/red-team fixture matches the real strict `.story.json` schema."""
    story = _load_sample_story()
    res = run_story_checker(story)
    assert res.ok, f"Fixture failed checker: {res.errors}"
    assert res.qualified_chapters == 3
    assert res.reachable_endings == 4
    assert res.has_required_art is True


def test_honest_same_scale_different_story_not_flagged_as_duplicate():
    """An honest story with completely different text & same scale (same cast/chapters/endings) must NOT be zeroed."""
    orig = _load_sample_story()

    # Case A: Same scale (2 chars, 3 chapters, 4 endings) + completely different text AND different plot graph
    same_scale_original = _replace_all_prose(copy.deepcopy(orig))
    for idx, ch in enumerate(same_scale_original["config"]["chapters"]):
        ch["beats"] = [{"id": f"space_b_{idx}_{j}", "summary": f"Orbital check {idx} step {j}."} for j in range(3)]
        ch["events"] = [
            {
                "id": f"space_ev_{idx}_1",
                "description": f"Activate docking thrusters in bay {idx}.",
                "setFlags": {f"bay_ready_{idx}": True},
                "deltas": {"trust": 6},
            },
            {
                "id": f"space_ev_{idx}_2",
                "description": f"Seal bulkhead airlock in bay {idx}.",
                "whenFlags": {f"bay_ready_{idx}": True},
                "deltas": {"tension": 4},
            },
        ]
    same_scale_original["config"]["globalEvents"] = []
    same_scale_original["config"]["secrets"] = []
    for i, end in enumerate(same_scale_original["config"]["endings"]):
        end["trigger"] = {"minChapter": 3, "minTurn": 2, "whenFlags": {f"bay_ready_{i % 3}": True}}

    fp_orig = build_story_fingerprint("w_orig", orig)
    fp_honest = build_story_fingerprint("w_honest", same_scale_original)
    dedup_a = analyze_duplicate_worlds([fp_orig, fp_honest], priority_order=["w_orig", "w_honest"])
    assert "w_honest" not in dedup_a.duplicates
    assert "w_honest" not in dedup_a.review_flags

    # Case B: Completely different text keeping the EXACT same skeleton -> NOT auto-zeroed, only queued for human review
    exact_skel_diff_text = _replace_all_prose(copy.deepcopy(orig))
    fp_diff_text = build_story_fingerprint("w_diff_text", exact_skel_diff_text)
    assert fp_orig.skeleton_sha256 == fp_diff_text.skeleton_sha256
    dedup_b = analyze_duplicate_worlds([fp_orig, fp_diff_text], priority_order=["w_orig", "w_diff_text"])
    assert "w_diff_text" not in dedup_b.duplicates
    assert "w_diff_text" in dedup_b.review_flags
    assert dedup_b.review_flags["w_diff_text"].startswith("skeleton_match_")


def test_paraphrased_clone_plus_irrelevant_event_is_caught():
    """Paraphrasing wording + renaming IDs + adding 1 irrelevant event must still be caught as a clone."""
    orig = _load_sample_story()
    clone = _paraphrase_and_add_dummy_event(orig)

    fp_orig = build_story_fingerprint("w_orig", orig)
    fp_clone = build_story_fingerprint("w_clone", clone)

    # Confirm 5-gram alone is below 70% AND exact skeleton hash differs due to extra event
    assert jaccard_basis_points(fp_orig.shingles, fp_clone.shingles) < 7000
    assert fp_orig.skeleton_sha256 != fp_clone.skeleton_sha256
    # Structural feature graph still matches >= 85% and 3-gram prose corroborates >= 10%
    assert jaccard_basis_points(fp_orig.skeleton_features, fp_clone.skeleton_features) >= 8500
    assert jaccard_basis_points(fp_orig.short_shingles, fp_clone.short_shingles) >= 1000

    dedup = analyze_duplicate_worlds([fp_orig, fp_clone], priority_order=["w_orig", "w_clone"])
    assert "w_clone" in dedup.duplicates
    assert dedup.duplicates["w_clone"].startswith("duplicate_skeleton_")


def test_text_shingle_clone_detection_pure_integer():
    base_prose = (
        "The candle flickers beside the rain soaked window while the regent signs the debt ledger "
        "and slides the crimson wax seal across the mahogany table."
    )
    s1 = {"title": "Story A", "tagline": base_prose, "synopsis": base_prose, "config": {"characters": [{"id": "a"}]}}
    s2 = {"title": "Story B", "tagline": base_prose, "synopsis": base_prose, "config": {"characters": [{"id": "a"}, {"id": "b"}]}}
    fp1 = build_story_fingerprint("w1", s1)
    fp2 = build_story_fingerprint("w2", s2)
    assert fp1.skeleton_sha256 != fp2.skeleton_sha256
    sim_bp = jaccard_basis_points(fp1.shingles, fp2.shingles)
    assert isinstance(sim_bp, int)
    assert sim_bp >= 7000
    dups = detect_duplicate_worlds([fp1, fp2], priority_order=["w1", "w2"])
    assert "w2" in dups and dups["w2"].startswith("duplicate_text_")


def test_official_story_enters_validator_dedup_corpus(tmp_path: Path):
    """Cloning an official benchmark story must be caught even though official stories earn 0 emissions."""
    official_story = _load_sample_story()
    cloner_story = _paraphrase_and_add_dummy_event(official_story)
    # Create an unrelated honest story with its own structure + prose that passes checker
    honest_story = copy.deepcopy(official_story)
    honest_story = _replace_all_prose(honest_story)
    honest_story["title"] = "Orbital Relay Nine"
    honest_story["tagline"] = "Three shifts aboard an ice-ring communications station."

    (tmp_path / "official-bench.story.json").write_text(json.dumps(official_story), encoding="utf-8")
    (tmp_path / "miner-clone.story.json").write_text(json.dumps(cloner_story), encoding="utf-8")
    (tmp_path / "miner-honest.story.json").write_text(json.dumps(honest_story), encoding="utf-8")

    payload = {
        "protocol": "twindream-daily-log-v1",
        "network": "testnet",
        "date": "2026-12-14",
        "owner_hotkey": "5Owner",
        "burn_rate_pct": 0,
        "refund_window_days": 14,
        "is_simulated_paid_data": False,
        "stories": [
            {
                "world_id": "w_official",
                "slug": "official-bench",
                "miner_hotkey": None,
                "is_official": True,
                "from_platform_draft": False,
                "approved_at": None,
                "quality_weight_pct": 0,
                "has_required_art": True,
                "content_hash": compute_payload_commitment(official_story),
                "story_file_path": "/api/subnet/stories/official-bench",
            },
            {
                "world_id": "w_clone",
                "slug": "miner-clone",
                "miner_hotkey": "5Cloner",
                "is_official": False,
                "from_platform_draft": False,
                "approved_at": "2026-12-10T00:00:00.000Z",
                "quality_weight_pct": 120,
                "has_required_art": True,
                "content_hash": compute_payload_commitment(cloner_story),
                "story_file_path": "/api/subnet/stories/miner-clone",
            },
            {
                "world_id": "w_honest",
                "slug": "miner-honest",
                "miner_hotkey": "5Honest",
                "is_official": False,
                "from_platform_draft": False,
                "approved_at": "2026-12-12T00:00:00.000Z",
                "quality_weight_pct": 100,
                "has_required_art": True,
                "content_hash": compute_payload_commitment(honest_story),
                "story_file_path": "/api/subnet/stories/miner-honest",
            },
        ],
        "play_records": [],
        "paid_spend_records": [],
    }

    verified = verify_stories_for_log(payload, stories_dir=tmp_path)
    assert verified["w_clone"].duplicate_reason is not None
    assert "w_official" in verified["w_clone"].duplicate_reason
    # w_honest has the exact same skeleton as official-bench but completely different text -> NOT auto-zeroed, only review_flag
    assert verified["w_honest"].duplicate_reason is None
    assert verified["w_honest"].review_flag is not None

    res = score_daily_log(payload, verified, commitment_sha256="official-dedup-test")
    assert res.weights_u16 == {"5Honest": U16_MAX}


def test_real_flagship_stories_when_sibling_repo_present():
    """When run alongside private `../twindream/db/stories`, verify real flagship stories directly."""
    stories_dir = REPO_ROOT.parent / "twindream" / "db" / "stories"
    leifeng_path = stories_dir / "after-leifeng-pagoda.story.json"
    dead_air_path = stories_dir / "dead-air-on-the-lantern.story.json"
    if not (leifeng_path.exists() and dead_air_path.exists()):
        return

    leifeng = json.loads(leifeng_path.read_text(encoding="utf-8"))
    dead_air = json.loads(dead_air_path.read_text(encoding="utf-8"))

    fp_lf = build_story_fingerprint("leifeng", leifeng)
    fp_da = build_story_fingerprint("dead_air", dead_air)
    assert len(fp_lf.skeleton_features) >= 50
    assert len(fp_da.skeleton_features) >= 30
    res_pair = analyze_duplicate_worlds([fp_lf, fp_da], priority_order=["leifeng", "dead_air"])
    assert not res_pair.duplicates and not res_pair.review_flags

    # Paraphrased Dead Air + 1 dummy event must be caught
    da_clone = copy.deepcopy(dead_air)
    raw = json.dumps(da_clone)
    for old, new in [
        ("Idris", "Callum"),
        ("idris", "callum"),
        ("Lantern", "Beacon"),
        ("lantern", "beacon"),
        ("Riverbend", "Ashford"),
        ("Studio B", "Booth Two"),
        ("record", "vinyl"),
        ("broadcast", "transmission"),
    ]:
        raw = raw.replace(old, new)
    da_clone = json.loads(raw)
    da_clone["config"]["chapters"][0]["events"].insert(
        0,
        {
            "id": "ch1_dummy_static",
            "description": "Tap the glass meter briefly while the static settles.",
            "setFlags": {"tapped_dummy_meter": True},
            "oneTime": True,
        },
    )
    fp_da_clone = build_story_fingerprint("da_clone", da_clone)
    res_clone = analyze_duplicate_worlds([fp_da, fp_da_clone], priority_order=["dead_air", "da_clone"])
    assert "da_clone" in res_clone.duplicates

    # Same-scale completely different prose on Dead Air must NOT be auto-zeroed
    da_diff_text = _replace_all_prose(copy.deepcopy(dead_air))
    fp_da_diff = build_story_fingerprint("da_diff", da_diff_text)
    res_diff = analyze_duplicate_worlds([fp_da, fp_da_diff], priority_order=["dead_air", "da_diff"])
    assert "da_diff" not in res_diff.duplicates
    assert "da_diff" in res_diff.review_flags


def test_all_7_redteam_attacks_defeated():
    import sys

    script_path = REPO_ROOT / "scripts" / "redteam_audit.py"
    spec = importlib.util.spec_from_file_location("redteam_audit", script_path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    sys.modules["redteam_audit"] = mod
    spec.loader.exec_module(mod)
    reports = mod.run_all_attacks()
    assert len(reports) == 7
    for r in reports:
        assert r.passed, f"Red-team attack failed: {r.name} — {r.summary}"


def test_validator_continuous_loop_mode(capsys):
    """Verify `--loop --max-iterations 2` executes deterministically and stays resilient."""
    from twindream_subnet.validator import main as validator_main

    fixture_log = REPO_ROOT / "fixtures" / "sample_daily_log.json"
    rc = validator_main(
        [
            "--offline-log",
            str(fixture_log),
            "--trust-fixture-chapters",
            "--loop",
            "--interval-seconds",
            "0",
            "--max-iterations",
            "2",
        ]
    )
    assert rc == 0
    captured = capsys.readouterr()
    assert captured.out.count("sr25519 signature: VERIFIED") == 2
    assert captured.out.count("Scoring Version  : v2") == 2
