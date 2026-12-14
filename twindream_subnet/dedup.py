"""Deterministic narrative-skeleton and textual clone deduplication for TwinDream Subnet.

Catches reworded clones (e.g., exporting a story or platform draft, paraphrasing prose/names,
and re-submitting under another miner hotkey) by extracting a canonical structural fingerprint:
- Chapter count, finale markers, and beat counts per chapter
- Choice card counts, prerequisite-flag structure, and route-lock positions
- Event trigger graph structure (normalized placeholder IDs preserving graph topology)
- Ending count, rarity tiers, and condition-operator topology

Two stories with an identical skeleton hash OR high normalized-shingle Jaccard similarity
(>= 70% integer threshold, zero floats) are flagged as clones: the earliest approved/submitted
story keeps priority and later clones are excluded from the Work Pool.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from .canonical import canonical_json, sha256_hex

# Integer Jaccard similarity threshold: 70% = 7000 basis points (0..10000), zero floats
CLONE_TEXT_JACCARD_BP = 7000
SHINGLE_WORDS = 5


@dataclass(frozen=True)
class StoryFingerprint:
    world_id: str
    skeleton_sha256: str
    shingles: frozenset[str]


def _normalize_text_words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def _extract_story_text(story_payload: dict[str, Any]) -> str:
    parts: list[str] = []
    for k in ("title", "tagline", "synopsis"):
        v = story_payload.get(k)
        if isinstance(v, str):
            parts.append(v)
    cfg = story_payload.get("config")
    if isinstance(cfg, dict):
        for ch in cfg.get("chapters") or []:
            if not isinstance(ch, dict):
                continue
            for k in ("title", "summary", "openingBeat", "chapterHook", "chapterHookProse"):
                v = ch.get(k)
                if isinstance(v, str):
                    parts.append(v)
            for b in ch.get("requiredBeats") or []:
                if isinstance(b, dict) and isinstance(b.get("goal"), str):
                    parts.append(b["goal"])
        for ev in cfg.get("events") or []:
            if isinstance(ev, dict):
                for k in ("title", "promptNote", "recapLine"):
                    v = ev.get(k)
                    if isinstance(v, str):
                        parts.append(v)
        for end in cfg.get("endings") or []:
            if isinstance(end, dict):
                for k in ("title", "epilogueHook"):
                    v = end.get(k)
                    if isinstance(v, str):
                        parts.append(v)
    return " ".join(parts)


def compute_word_shingles(story_payload: dict[str, Any], k: int = SHINGLE_WORDS) -> frozenset[str]:
    words = _normalize_text_words(_extract_story_text(story_payload))
    if len(words) < k:
        return frozenset()
    return frozenset(" ".join(words[i : i + k]) for i in range(len(words) - k + 1))


def jaccard_basis_points(a: frozenset[str], b: frozenset[str]) -> int:
    """Pure-integer Jaccard similarity in basis points (0..10000). Zero floats."""
    if not a or not b:
        return 0
    inter = len(a & b)
    union = len(a | b)
    if union == 0:
        return 0
    return (inter * 10_000) // union


def compute_narrative_skeleton_sha256(story_payload: dict[str, Any]) -> str:
    """Compute a structural SHA-256 fingerprint invariant to cosmetic text/name rewording.

    Maps character IDs, flag names, and event IDs into canonical first-seen ordinal slots
    (F0, F1, ..., E0, E1, ...) so renaming variables or paraphrasing dialogue produces the
    EXACT same skeleton hash.
    """
    cfg = story_payload.get("config")
    if not isinstance(cfg, dict):
        return sha256_hex("{}")

    flag_slots: dict[str, str] = {}
    char_slots: dict[str, str] = {}

    def slot_flag(name: Any) -> str:
        s = str(name or "").strip()
        if not s:
            return ""
        if s not in flag_slots:
            flag_slots[s] = f"F{len(flag_slots)}"
        return flag_slots[s]

    def slot_char(name: Any) -> str:
        s = str(name or "").strip()
        if not s:
            return ""
        if s not in char_slots:
            char_slots[s] = f"C{len(char_slots)}"
        return char_slots[s]

    for ch in cfg.get("characters") or []:
        if isinstance(ch, dict):
            slot_char(ch.get("id"))

    chapters_sig: list[dict[str, Any]] = []
    for ch in cfg.get("chapters") or []:
        if not isinstance(ch, dict):
            continue
        kc = ch.get("keyChoice")
        kc_opts = kc.get("options") if isinstance(kc, dict) and isinstance(kc.get("options"), list) else []
        chapters_sig.append(
            {
                "number": int(ch.get("number") or 0),
                "isFinale": bool(ch.get("isFinale", False)),
                "beatCount": len(ch.get("requiredBeats") or []),
                "keyChoiceOptionCount": len(kc_opts),
                "entryFlags": sorted(slot_flag(f) for f in (ch.get("requireFlags") or [])),
                "routeLock": bool(ch.get("routeLock", False)),
            }
        )

    events_sig: list[dict[str, Any]] = []
    for ev in cfg.get("events") or []:
        if not isinstance(ev, dict):
            continue
        events_sig.append(
            {
                "chapter": int(ev.get("chapterNumber") or ev.get("chapter") or 0),
                "reqFlags": sorted(slot_flag(f) for f in (ev.get("requireFlags") or [])),
                "forbidFlags": sorted(slot_flag(f) for f in (ev.get("forbidFlags") or [])),
                "setFlags": sorted(slot_flag(f) for f in (ev.get("setFlags") or [])),
                "locksRoute": bool(ev.get("lockRouteToCharacterId")),
                "statDeltas": sorted(
                    (slot_char(k), int(v))
                    for k, v in (ev.get("statDeltas") or {}).items()
                    if isinstance(v, (int, float))
                ),
            }
        )

    endings_sig: list[dict[str, Any]] = []
    for end in cfg.get("endings") or []:
        if not isinstance(end, dict):
            continue
        cond = end.get("condition") if isinstance(end.get("condition"), dict) else {}
        endings_sig.append(
            {
                "rarity": str(end.get("rarity") or ""),
                "category": str(end.get("category") or ""),
                "terminal": bool(end.get("terminal", True)),
                "reqFlags": sorted(slot_flag(f) for f in (cond.get("requireFlags") or [])),
                "forbidFlags": sorted(slot_flag(f) for f in (cond.get("forbidFlags") or [])),
                "statKeys": sorted(slot_char(k) for k in (cond.get("minStats") or {}).keys()),
            }
        )

    skeleton = {
        "castCount": len(cfg.get("characters") or []),
        "chapters": chapters_sig,
        "events": events_sig,
        "endings": sorted(endings_sig, key=lambda e: canonical_json(e)),
    }
    return sha256_hex(canonical_json(skeleton))


def build_story_fingerprint(world_id: str, story_payload: dict[str, Any]) -> StoryFingerprint:
    return StoryFingerprint(
        world_id=world_id,
        skeleton_sha256=compute_narrative_skeleton_sha256(story_payload),
        shingles=compute_word_shingles(story_payload),
    )


def detect_duplicate_worlds(
    fingerprints: list[StoryFingerprint],
    *,
    priority_order: list[str] | None = None,
    text_jaccard_bp: int = CLONE_TEXT_JACCARD_BP,
) -> dict[str, str]:
    """Identify duplicate/cloned worlds in deterministic priority order.

    Returns `{duplicate_world_id: reason}` where earlier stories in `priority_order`
    (e.g., official benchmarks first, then earliest `approved_at`, then `world_id`) are kept
    and later skeleton-identical or >=70% text-similar stories are flagged as clones.
    """
    fp_by_id = {fp.world_id: fp for fp in fingerprints}
    ordered_ids = (
        [wid for wid in priority_order if wid in fp_by_id]
        if priority_order is not None
        else sorted(fp_by_id.keys())
    )

    seen_skeletons: dict[str, str] = {}
    accepted: list[StoryFingerprint] = []
    duplicates: dict[str, str] = {}

    for wid in ordered_ids:
        fp = fp_by_id[wid]
        if fp.skeleton_sha256 in seen_skeletons:
            orig = seen_skeletons[fp.skeleton_sha256]
            duplicates[wid] = f"duplicate_skeleton_of:{orig}"
            continue

        text_clone_of: str | None = None
        for prev in accepted:
            sim_bp = jaccard_basis_points(fp.shingles, prev.shingles)
            if sim_bp >= text_jaccard_bp:
                text_clone_of = f"duplicate_text_{sim_bp}bp_of:{prev.world_id}"
                break

        if text_clone_of is not None:
            duplicates[wid] = text_clone_of
            continue

        seen_skeletons[fp.skeleton_sha256] = wid
        accepted.append(fp)

    return duplicates
