"""Deterministic narrative-skeleton and textual clone deduplication for TwinDream Subnet.

Reads the REAL TwinDream `.story.json` schema (`storyFileSchema`):
- `config.characters`, `config.stats`, `config.lorebook`, `config.opening` / `config.openings`
- `config.chapters[*]` (`enterWhen`, `routeCharacterId`, `isFinale`, `beats`, `events`, `derivedFlags`)
- `config.globalEvents[*]`
- `config.secrets[*]` (`knownBy`, `revealScope`, `revealWhen`, `memoryCard`)
- `config.endings[*]` (`rarity`, `category`, `terminal`, `routeCharacterId`, `trigger`)

100% pure-integer arithmetic (zero floats) so independent validators always agree.

Decision policy:
1. High standalone prose overlap (`5-word shingle Jaccard >= 7000 bp` / 70%) -> auto-excluded as clone.
2. Identical or near-identical narrative graph (`skeleton_sha256` match OR `skeleton_jaccard_bp >= 8500` / 85%)
   AND corroborating prose overlap (`3-word shingle Jaccard >= 1000 bp` / 10%) -> auto-excluded as clone.
3. Identical or near-identical narrative graph WITHOUT corroborating prose overlap (`3-word Jaccard < 1000 bp`)
   -> NOT auto-zeroed; surfaced in `review_flags` for human review to avoid false positives on honest stories.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from typing import Any

from .canonical import canonical_json, sha256_hex

# Pure-integer basis-point thresholds (0..10000), zero floats
CLONE_TEXT_JACCARD_BP = 7000          # 70.0% 5-word shingle overlap -> standalone text clone
SKELETON_SIMILARITY_BP = 8500         # 85.0% structural feature overlap -> near-identical skeleton
SKELETON_CORROBORATE_3GRAM_BP = 1000  # 10.0% 3-word shingle overlap -> corroborates skeleton clone

SHINGLE_WORDS = 5
SHORT_SHINGLE_WORDS = 3
MIN_FEATURES_FOR_FUZZY_SKELETON = 6


@dataclass(frozen=True)
class StoryFingerprint:
    world_id: str
    skeleton_sha256: str
    skeleton_features: frozenset[str]
    shingles: frozenset[str]
    short_shingles: frozenset[str]


@dataclass(frozen=True)
class DedupResult:
    """Deterministic deduplication outcome separating auto-excluded clones from review flags."""

    duplicates: dict[str, str]
    review_flags: dict[str, str]


def _normalize_text_words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def _extract_story_text(story_payload: dict[str, Any]) -> str:
    """Extract all authored prose from the real TwinDream `.story.json` schema."""
    parts: list[str] = []
    for k in ("title", "tagline", "synopsis"):
        v = story_payload.get(k)
        if isinstance(v, str) and v.strip():
            parts.append(v)

    cfg = story_payload.get("config")
    if not isinstance(cfg, dict):
        return " ".join(parts)

    for ch in cfg.get("characters") or []:
        if not isinstance(ch, dict):
            continue
        for k in ("persona", "publicBio", "exampleDialogue", "greeting"):
            v = ch.get(k)
            if isinstance(v, str) and v.strip():
                parts.append(v)

    for lb in cfg.get("lorebook") or []:
        if not isinstance(lb, dict):
            continue
        for k in ("title", "content"):
            v = lb.get(k)
            if isinstance(v, str) and v.strip():
                parts.append(v)

    openings: list[Any] = []
    if isinstance(cfg.get("opening"), dict):
        openings.append(cfg["opening"])
    if isinstance(cfg.get("openings"), list):
        openings.extend(cfg["openings"])
    for op in openings:
        if not isinstance(op, dict):
            continue
        for k in ("title", "narration"):
            v = op.get(k)
            if isinstance(v, str) and v.strip():
                parts.append(v)
        for sg in op.get("suggestions") or []:
            if isinstance(sg, dict) and isinstance(sg.get("text"), str) and sg["text"].strip():
                parts.append(sg["text"])

    for chapter in cfg.get("chapters") or []:
        if not isinstance(chapter, dict):
            continue
        for k in (
            "title",
            "goal",
            "keyEvent",
            "chapterHook",
            "openingProse",
            "chapterHookProse",
            "nextChapterTeaser",
            "evasionRules",
            "keyChoiceHint",
        ):
            v = chapter.get(k)
            if isinstance(v, str) and v.strip():
                parts.append(v)

        for entry in (chapter.get("openingProseByFlag") or []) + (chapter.get("closingProseByFlag") or []):
            if isinstance(entry, dict) and isinstance(entry.get("prose"), str) and entry["prose"].strip():
                parts.append(entry["prose"])

        for note in chapter.get("conditionalNotes") or []:
            if isinstance(note, dict) and isinstance(note.get("note"), str) and note["note"].strip():
                parts.append(note["note"])

        for sg in chapter.get("openingSuggestions") or []:
            if isinstance(sg, dict) and isinstance(sg.get("text"), str) and sg["text"].strip():
                parts.append(sg["text"])

        pf = chapter.get("passiveFallback")
        if isinstance(pf, dict):
            for k in ("note", "recapLine"):
                v = pf.get(k)
                if isinstance(v, str) and v.strip():
                    parts.append(v)
        for pf_item in chapter.get("passiveFallbackByFlag") or []:
            if isinstance(pf_item, dict):
                for k in ("note", "recapLine"):
                    v = pf_item.get(k)
                    if isinstance(v, str) and v.strip():
                        parts.append(v)

        for beat in chapter.get("beats") or []:
            if not isinstance(beat, dict):
                continue
            for k in ("summary", "requiredQuote"):
                v = beat.get(k)
                if isinstance(v, str) and v.strip():
                    parts.append(v)

        for ev in chapter.get("events") or []:
            if not isinstance(ev, dict):
                continue
            for k in ("description", "recapLine", "warningLine"):
                v = ev.get(k)
                if isinstance(v, str) and v.strip():
                    parts.append(v)
            cs = ev.get("choiceSuggestion")
            if isinstance(cs, dict) and isinstance(cs.get("text"), str) and cs["text"].strip():
                parts.append(cs["text"])

    for ev in cfg.get("globalEvents") or []:
        if not isinstance(ev, dict):
            continue
        for k in ("description", "recapLine", "warningLine"):
            v = ev.get(k)
            if isinstance(v, str) and v.strip():
                parts.append(v)
        cs = ev.get("choiceSuggestion")
        if isinstance(cs, dict) and isinstance(cs.get("text"), str) and cs["text"].strip():
            parts.append(cs["text"])

    for sec in cfg.get("secrets") or []:
        if not isinstance(sec, dict):
            continue
        if isinstance(sec.get("fact"), str) and sec["fact"].strip():
            parts.append(sec["fact"])
        for st in sec.get("safeTruths") or []:
            if isinstance(st, str) and st.strip():
                parts.append(st)
        mc = sec.get("memoryCard")
        if isinstance(mc, dict):
            for k in ("title", "tagline", "prose"):
                v = mc.get(k)
                if isinstance(v, str) and v.strip():
                    parts.append(v)

    for end in cfg.get("endings") or []:
        if not isinstance(end, dict):
            continue
        for k in ("title", "summary", "hint", "cgCaption"):
            v = end.get(k)
            if isinstance(v, str) and v.strip():
                parts.append(v)

    if isinstance(cfg.get("backstageTruth"), str) and cfg["backstageTruth"].strip():
        parts.append(cfg["backstageTruth"])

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


def _extract_flag_keys_from_condition(cond: Any) -> list[str]:
    if not isinstance(cond, dict):
        return []
    keys: list[str] = []
    for map_field in ("whenFlags", "requireFlags", "forbidFlags"):
        fm = cond.get(map_field)
        if isinstance(fm, dict):
            keys.extend(str(k).strip() for k in fm.keys() if str(k).strip())
    fc = cond.get("flagCount")
    if isinstance(fc, dict) and isinstance(fc.get("keys"), list):
        keys.extend(str(k).strip() for k in fc["keys"] if str(k).strip())
    return keys


def _build_structural_representation(story_payload: dict[str, Any]) -> tuple[dict[str, Any], frozenset[str]]:
    """Build canonical structural skeleton + multiset feature tokens from real `.story.json` fields.

    Maps character IDs, stat IDs, beat IDs, exclusive groups, and *connected* flag keys into
    canonical ordinal slots so renaming IDs produces the same topology. Isolated write-only flags
    (flags set by a single event and never read anywhere) map to `F_ISOLATED` so inserting one
    irrelevant dummy event cannot shift the slot indices of real plot flags.
    """
    cfg = story_payload.get("config")
    if not isinstance(cfg, dict):
        return {}, frozenset()

    # Pass 1: collect all flag reads & writes to identify connected flags vs isolated dummy flags
    flag_read_counts: Counter[str] = Counter()
    flag_write_counts: Counter[str] = Counter()

    def count_reads(cond: Any) -> None:
        for fk in _extract_flag_keys_from_condition(cond):
            flag_read_counts[fk] += 1

    def count_writes(fm: Any) -> None:
        if isinstance(fm, dict):
            for k in fm.keys():
                s = str(k).strip()
                if s:
                    flag_write_counts[s] += 1

    for ch in cfg.get("characters") or []:
        if not isinstance(ch, dict):
            continue
        count_reads(ch.get("revealNameWhen"))
        bc = ch.get("bondConfig")
        if isinstance(bc, dict):
            for stg in bc.get("stages") or []:
                if isinstance(stg, dict):
                    count_reads({"requireFlags": stg.get("requireFlags")})
                    for fk in stg.get("requireAnyFlags") or []:
                        s = str(fk).strip()
                        if s:
                            flag_read_counts[s] += 1

    for chapter in cfg.get("chapters") or []:
        if not isinstance(chapter, dict):
            continue
        count_reads(chapter.get("enterWhen"))
        for b in chapter.get("beats") or []:
            count_reads(b)
        for ev in chapter.get("events") or []:
            if isinstance(ev, dict):
                count_reads(ev)
                count_writes(ev.get("setFlags"))
        for df in chapter.get("derivedFlags") or []:
            if isinstance(df, dict):
                count_reads(df)
                fk = str(df.get("flagKey") or "").strip()
                if fk:
                    flag_write_counts[fk] += 1
        pf = chapter.get("passiveFallback")
        if isinstance(pf, dict):
            count_writes(pf.get("setFlags"))
        for pf_item in chapter.get("passiveFallbackByFlag") or []:
            if isinstance(pf_item, dict):
                count_reads(pf_item)
                count_writes(pf_item.get("setFlags"))

    for ev in cfg.get("globalEvents") or []:
        if isinstance(ev, dict):
            count_reads(ev)
            count_writes(ev.get("setFlags"))

    for sec in cfg.get("secrets") or []:
        if isinstance(sec, dict):
            count_reads(sec.get("revealWhen"))

    for end in cfg.get("endings") or []:
        if isinstance(end, dict):
            count_reads(end.get("trigger"))

    connected_flags = {
        fk for fk in (set(flag_read_counts.keys()) | set(flag_write_counts.keys()))
        if flag_read_counts[fk] > 0 or flag_write_counts[fk] >= 2
    }

    # Slot tables (deterministic first-seen order over connected identifiers)
    char_slots: dict[str, str] = {}
    stat_slots: dict[str, str] = {}
    flag_slots: dict[str, str] = {}
    flag_val_slots: dict[tuple[str, str], str] = {}
    beat_slots: dict[str, str] = {}
    ending_sig_by_id: dict[str, str] = {}

    def slot_char(name: Any) -> str:
        s = str(name or "").strip()
        if not s:
            return ""
        if s not in char_slots:
            char_slots[s] = f"C{len(char_slots)}"
        return char_slots[s]

    def slot_stat(name: Any) -> str:
        s = str(name or "").strip()
        if not s:
            return ""
        if s not in stat_slots:
            stat_slots[s] = f"S{len(stat_slots)}"
        return stat_slots[s]

    def slot_flag(name: Any) -> str:
        s = str(name or "").strip()
        if not s:
            return ""
        if s not in connected_flags:
            return "F_ISOLATED"
        if s not in flag_slots:
            flag_slots[s] = f"F{len(flag_slots)}"
        return flag_slots[s]

    def slot_flag_val(flag_slot: str, val: Any) -> Any:
        if isinstance(val, bool):
            return val
        s = str(val)
        key = (flag_slot, s)
        if key not in flag_val_slots:
            idx = sum(1 for (fs, _) in flag_val_slots if fs == flag_slot)
            flag_val_slots[key] = f"V{idx}"
        return flag_val_slots[key]

    def norm_flag_map(fm: Any) -> list[list[Any]]:
        if not isinstance(fm, dict):
            return []
        pairs: list[list[Any]] = []
        for k, v in fm.items():
            fs = slot_flag(k)
            if not fs:
                continue
            pairs.append([fs, slot_flag_val(fs, v)])
        return sorted(pairs, key=lambda item: (str(item[0]), str(item[1])))

    def norm_stat_rules(sr: Any, *, is_bond: bool = False) -> list[list[Any]]:
        if not isinstance(sr, dict):
            return []
        items: list[list[Any]] = []
        for k, v in sr.items():
            slot = slot_char(k) if is_bond else slot_stat(k)
            if not slot:
                continue
            if isinstance(v, dict):
                lo = int(v["min"]) if isinstance(v.get("min"), (int, float)) else None
                hi = int(v["max"]) if isinstance(v.get("max"), (int, float)) else None
                items.append([slot, lo, hi])
            elif isinstance(v, (int, float)):
                items.append([slot, int(v), None])
        return sorted(items, key=lambda x: str(x[0]))

    def norm_condition(obj: Any) -> dict[str, Any]:
        if not isinstance(obj, dict):
            return {}
        out: dict[str, Any] = {}
        for fld in ("whenFlags", "requireFlags", "forbidFlags"):
            nm = norm_flag_map(obj.get(fld))
            if nm:
                out[fld] = nm
        rs = norm_stat_rules(obj.get("requireStats"), is_bond=False)
        if rs:
            out["requireStats"] = rs
        rb = norm_stat_rules(obj.get("requireBonds"), is_bond=True)
        if rb:
            out["requireBonds"] = rb
        fc = obj.get("flagCount")
        if isinstance(fc, dict) and isinstance(fc.get("keys"), list):
            out["flagCount"] = {
                "keys": sorted(slot_flag(k) for k in fc["keys"] if str(k).strip()),
                "min": int(fc["min"]) if isinstance(fc.get("min"), (int, float)) else None,
                "max": int(fc["max"]) if isinstance(fc.get("max"), (int, float)) else None,
            }
        for num_fld in ("minTurn", "minChapter", "minEvidenceCount", "maxEvidenceCount"):
            if isinstance(obj.get(num_fld), (int, float)):
                out[num_fld] = int(obj[num_fld])
        return out

    # Pre-register characters, stats, endings, and beats in declared order
    for ch in cfg.get("characters") or []:
        if isinstance(ch, dict):
            slot_char(ch.get("id"))
    for st in cfg.get("stats") or []:
        if isinstance(st, dict):
            slot_stat(st.get("id"))
    for end in cfg.get("endings") or []:
        if isinstance(end, dict):
            eid = str(end.get("id") or "").strip()
            if eid:
                ending_sig_by_id[eid] = (
                    f"{end.get('rarity', '')}:{end.get('category', 'main')}:{bool(end.get('terminal', True))}"
                )

    for chapter in cfg.get("chapters") or []:
        if not isinstance(chapter, dict):
            continue
        ch_num = int(chapter.get("number") or 0)
        for idx, b in enumerate(chapter.get("beats") or []):
            if isinstance(b, dict):
                bid = str(b.get("id") or "").strip()
                if bid and bid not in beat_slots:
                    beat_slots[bid] = f"B{ch_num}:{idx}"

    def norm_event(ev: dict[str, Any], scope_ch: int, group_counts: Counter[str], group_slots: dict[str, str]) -> dict[str, Any]:
        eg_raw = str(ev.get("exclusiveGroup") or "").strip()
        if eg_raw and group_counts[eg_raw] >= 2:
            if eg_raw not in group_slots:
                group_slots[eg_raw] = f"G{scope_ch}:{len(group_slots)}"
            eg_slot = group_slots[eg_raw]
        elif eg_raw:
            eg_slot = "G_SINGLE"
        else:
            eg_slot = ""

        deltas = sorted(
            (slot_stat(k), int(v))
            for k, v in (ev.get("deltas") or {}).items()
            if isinstance(v, (int, float)) and int(v) != 0
        )
        bond_deltas = sorted(
            (slot_char(k), int(v))
            for k, v in (ev.get("bondDeltas") or {}).items()
            if isinstance(v, (int, float)) and int(v) != 0
        )
        comp_beat = str(ev.get("completesBeatId") or "").strip()
        req_beat = str(ev.get("requiresCompletedBeatId") or "").strip()
        bad_end = str(ev.get("triggersBadEndId") or "").strip()
        trig_end = str(ev.get("triggersEndingId") or "").strip()

        return {
            "ch": scope_ch,
            "cond": norm_condition(ev),
            "setFlags": norm_flag_map(ev.get("setFlags")),
            "deltas": deltas,
            "bondDeltas": bond_deltas,
            "locksRoute": slot_char(ev.get("lockRouteCharacterId")) if ev.get("lockRouteCharacterId") else "",
            "unlocksMemCard": bool(ev.get("unlockMemoryCardId")),
            "completesBeat": beat_slots.get(comp_beat, "") if comp_beat else "",
            "requiresBeat": beat_slots.get(req_beat, "") if req_beat else "",
            "isKeyChoice": bool(ev.get("isKeyChoice", False)),
            "oneTime": bool(ev.get("oneTime", False)),
            "exclusiveGroup": eg_slot,
            "deferredUntil": int(ev["deferredUntilChapter"]) if isinstance(ev.get("deferredUntilChapter"), (int, float)) else None,
            "triggersBadEnd": ending_sig_by_id.get(bad_end, "END") if bad_end else "",
            "triggersEnding": ending_sig_by_id.get(trig_end, "END") if trig_end else "",
        }

    # Build canonical lists & multiset feature tokens
    feature_counts: Counter[str] = Counter()

    def add_feature(kind: str, obj: dict[str, Any]) -> None:
        raw = f"{kind}:{canonical_json(obj)}"
        idx = feature_counts[raw]
        feature_counts[raw] = idx + 1

    chapters_sig: list[dict[str, Any]] = []
    beats_sig: list[dict[str, Any]] = []
    events_sig: list[dict[str, Any]] = []
    derived_sig: list[dict[str, Any]] = []

    for chapter in cfg.get("chapters") or []:
        if not isinstance(chapter, dict):
            continue
        ch_num = int(chapter.get("number") or 0)
        ch_obj = {
            "number": ch_num,
            "isFinale": bool(chapter.get("isFinale", False)),
            "routeChar": slot_char(chapter.get("routeCharacterId")) if chapter.get("routeCharacterId") else "",
            "enterWhen": norm_condition(chapter.get("enterWhen")),
            "hasKeyCg": bool(chapter.get("keyCgR2Key") or chapter.get("keyCgVariants")),
            "hasPassiveFallback": bool(chapter.get("passiveFallback") or chapter.get("passiveFallbackByFlag")),
        }
        chapters_sig.append(ch_obj)
        add_feature("chapter", ch_obj)

        for b in chapter.get("beats") or []:
            if not isinstance(b, dict):
                continue
            b_obj = {
                "ch": ch_num,
                "isKeyChoice": bool(b.get("isKeyChoice", False)),
                "isSevere": bool(b.get("isSevere", False)),
                "required": bool(b.get("required", True)),
                "minTurn": int(b["minChapterTurn"]) if isinstance(b.get("minChapterTurn"), (int, float)) else None,
                "cond": norm_condition(b),
            }
            beats_sig.append(b_obj)
            add_feature("beat", b_obj)

        ch_events = [e for e in (chapter.get("events") or []) if isinstance(e, dict)]
        eg_counts: Counter[str] = Counter(
            str(e.get("exclusiveGroup") or "").strip() for e in ch_events if str(e.get("exclusiveGroup") or "").strip()
        )
        eg_slots: dict[str, str] = {}
        for ev in ch_events:
            ev_obj = norm_event(ev, ch_num, eg_counts, eg_slots)
            events_sig.append(ev_obj)
            add_feature("event", ev_obj)

        for df in chapter.get("derivedFlags") or []:
            if not isinstance(df, dict):
                continue
            fs = slot_flag(df.get("flagKey"))
            df_obj = {
                "ch": ch_num,
                "flag": fs,
                "evalTurn": int(df["evaluateAtTurn"]) if isinstance(df.get("evaluateAtTurn"), (int, float)) else None,
                "cond": norm_condition(df),
            }
            derived_sig.append(df_obj)
            add_feature("derived", df_obj)

    global_events = [e for e in (cfg.get("globalEvents") or []) if isinstance(e, dict)]
    g_eg_counts: Counter[str] = Counter(
        str(e.get("exclusiveGroup") or "").strip() for e in global_events if str(e.get("exclusiveGroup") or "").strip()
    )
    g_eg_slots: dict[str, str] = {}
    global_events_sig: list[dict[str, Any]] = []
    for ev in global_events:
        ev_obj = norm_event(ev, 0, g_eg_counts, g_eg_slots)
        global_events_sig.append(ev_obj)
        add_feature("global_event", ev_obj)

    secrets_sig: list[dict[str, Any]] = []
    for sec in cfg.get("secrets") or []:
        if not isinstance(sec, dict):
            continue
        sec_obj = {
            "knownBy": sorted(slot_char(cid) for cid in (sec.get("knownBy") or []) if str(cid).strip()),
            "revealScope": str(sec.get("revealScope") or "global"),
            "revealWhen": norm_condition(sec.get("revealWhen")),
            "hasMemCard": bool(sec.get("memoryCard")),
        }
        secrets_sig.append(sec_obj)
        add_feature("secret", sec_obj)

    endings_sig: list[dict[str, Any]] = []
    for end in cfg.get("endings") or []:
        if not isinstance(end, dict):
            continue
        end_obj = {
            "rarity": str(end.get("rarity") or ""),
            "category": str(end.get("category") or "main"),
            "terminal": bool(end.get("terminal", True)),
            "routeChar": slot_char(end.get("routeCharacterId")) if end.get("routeCharacterId") else "",
            "trigger": norm_condition(end.get("trigger")),
        }
        endings_sig.append(end_obj)
        add_feature("ending", end_obj)

    skeleton = {
        "castCount": len(cfg.get("characters") or []),
        "statCount": len(cfg.get("stats") or []),
        "chapters": sorted(chapters_sig, key=canonical_json),
        "beats": sorted(beats_sig, key=canonical_json),
        "events": sorted(events_sig, key=canonical_json),
        "globalEvents": sorted(global_events_sig, key=canonical_json),
        "derivedFlags": sorted(derived_sig, key=canonical_json),
        "secrets": sorted(secrets_sig, key=canonical_json),
        "endings": sorted(endings_sig, key=canonical_json),
    }

    # Expand multiset counts into deterministic unique feature tokens (`raw#0`, `raw#1`, ...)
    features: set[str] = set()
    for raw, cnt in feature_counts.items():
        for i in range(cnt):
            features.add(f"{raw}#{i}")

    return skeleton, frozenset(features)


def compute_narrative_skeleton_sha256(story_payload: dict[str, Any]) -> str:
    """Compute a structural SHA-256 fingerprint over the real `.story.json` graph topology."""
    skeleton, _ = _build_structural_representation(story_payload)
    if not skeleton:
        return sha256_hex("{}")
    return sha256_hex(canonical_json(skeleton))


def build_story_fingerprint(world_id: str, story_payload: dict[str, Any]) -> StoryFingerprint:
    skeleton, features = _build_structural_representation(story_payload)
    skel_hash = sha256_hex(canonical_json(skeleton)) if skeleton else sha256_hex("{}")
    return StoryFingerprint(
        world_id=world_id,
        skeleton_sha256=skel_hash,
        skeleton_features=features,
        shingles=compute_word_shingles(story_payload, k=SHINGLE_WORDS),
        short_shingles=compute_word_shingles(story_payload, k=SHORT_SHINGLE_WORDS),
    )


def analyze_duplicate_worlds(
    fingerprints: list[StoryFingerprint],
    *,
    priority_order: list[str] | None = None,
    text_jaccard_bp: int = CLONE_TEXT_JACCARD_BP,
    skeleton_jaccard_bp: int = SKELETON_SIMILARITY_BP,
    skeleton_corroborate_3gram_bp: int = SKELETON_CORROBORATE_3GRAM_BP,
) -> DedupResult:
    """Classify worlds deterministically into auto-excluded clones vs manual-review flags.

    Earlier stories in `priority_order` (official benchmarks first, then earliest `approved_at`,
    then `world_id`) keep priority.

    - Auto-excluded (`duplicates`):
      1. `5-word text Jaccard >= text_jaccard_bp` (default 7000 bp / 70%), OR
      2. `(exact skeleton hash OR structural feature Jaccard >= skeleton_jaccard_bp)` AND
         `3-word text Jaccard >= skeleton_corroborate_3gram_bp` (default 1000 bp / 10%).
    - Flagged for human review only (`review_flags`, NOT auto-zeroed):
      - `(exact skeleton hash OR structural feature Jaccard >= skeleton_jaccard_bp)` with
        `3-word text Jaccard < skeleton_corroborate_3gram_bp`.
    """
    fp_by_id = {fp.world_id: fp for fp in fingerprints}
    ordered_ids = (
        [wid for wid in priority_order if wid in fp_by_id]
        if priority_order is not None
        else sorted(fp_by_id.keys())
    )

    accepted: list[StoryFingerprint] = []
    duplicates: dict[str, str] = {}
    review_flags: dict[str, str] = {}

    for wid in ordered_ids:
        fp = fp_by_id[wid]
        clone_reason: str | None = None
        review_reason: str | None = None

        for prev in accepted:
            sim_5g = jaccard_basis_points(fp.shingles, prev.shingles)
            if sim_5g >= text_jaccard_bp:
                clone_reason = f"duplicate_text_{sim_5g}bp_of:{prev.world_id}"
                break

            exact_skel = fp.skeleton_sha256 == prev.skeleton_sha256
            skel_sim = 10_000 if exact_skel else 0
            if not exact_skel and (
                len(fp.skeleton_features) >= MIN_FEATURES_FOR_FUZZY_SKELETON
                and len(prev.skeleton_features) >= MIN_FEATURES_FOR_FUZZY_SKELETON
            ):
                skel_sim = jaccard_basis_points(fp.skeleton_features, prev.skeleton_features)

            if exact_skel or skel_sim >= skeleton_jaccard_bp:
                sim_3g = jaccard_basis_points(fp.short_shingles, prev.short_shingles)
                if sim_3g >= skeleton_corroborate_3gram_bp:
                    clone_reason = (
                        f"duplicate_skeleton_{skel_sim}bp_text_{sim_3g}bp_of:{prev.world_id}"
                    )
                    break
                if review_reason is None:
                    review_reason = (
                        f"skeleton_match_{skel_sim}bp_low_text_{sim_3g}bp_review_of:{prev.world_id}"
                    )

        if clone_reason is not None:
            duplicates[wid] = clone_reason
            continue

        if review_reason is not None:
            review_flags[wid] = review_reason

        accepted.append(fp)

    return DedupResult(duplicates=duplicates, review_flags=review_flags)


def detect_duplicate_worlds(
    fingerprints: list[StoryFingerprint],
    *,
    priority_order: list[str] | None = None,
    text_jaccard_bp: int = CLONE_TEXT_JACCARD_BP,
    skeleton_jaccard_bp: int = SKELETON_SIMILARITY_BP,
    skeleton_corroborate_3gram_bp: int = SKELETON_CORROBORATE_3GRAM_BP,
) -> dict[str, str]:
    """Convenience wrapper returning only auto-excluded `{duplicate_world_id: reason}`."""
    return analyze_duplicate_worlds(
        fingerprints,
        priority_order=priority_order,
        text_jaccard_bp=text_jaccard_bp,
        skeleton_jaccard_bp=skeleton_jaccard_bp,
        skeleton_corroborate_3gram_bp=skeleton_corroborate_3gram_bp,
    ).duplicates
