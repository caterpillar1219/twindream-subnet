"""100% Pure-Integer 3-Pool Scoring Engine for TwinDream Bittensor Subnet (v3).

ZERO floating-point arithmetic is used anywhere in this module so that independent
validators on different CPUs, OSes, and Python builds compute bit-identical `uint16`
weight vectors summing to 65535 for any given verified story set.

Formula (Scoring v3):
    score_i = E_paid * (p_i / sum(p)) + E_work * (w_i / sum(w)) + E_free * (f_i / sum(f))

Rules enforced:
- Official flagship stories (`is_official=True`) and unbound stories earn 0.
- Paid Pool allocated first, capped at 45% (= fixed creator revenue share S) of net external
  USD revenue converted to Alpha at max(7d_avg_price, spot_price), capped at 100% of daily
  miner emissions (any shortfall vs. 45% is topped up off-pool by the platform via market-bought
  Alpha or USDT; no cross-day carry-over).
- Remaining emissions split dynamically in basis points (`BP_SCALE = 10_000`) based on `C`
  (total filtered, deduplicated free chapter completions across eligible stories before the
  25% single-story cap, with `N_TARGET = 500`):
      free_bp = 2000 + (2000 * min(C, N_TARGET)) // N_TARGET   (20% -> 40%)
      work_bp = 10000 - free_bp                                (80% -> 60%)
- Empty pools (or excess from the 25% per-story Free Pool cap) roll cleanly into Work Pool.
- Work Pool eligibility & v3 points: not official, not platform draft, real art (cover +
  >=3 sprites), checker passed with >=3 qualified chapters (capped at 6), within 30 days of
  approval, no `judge_injection` flag, validator-evaluated `quality_weight_pct` in [1, 200]
  (via `quality_judge.py` Rubric v1, with daily-log `quality_weight_pct` retained only as
  fallback/reference), and at most 5 active stories per miner hotkey.
  Per-story Work units = `(6 + min(qualified_chapters, 6) - 3) * quality_weight_pct`
  (3 ch -> 6x, 4 ch -> 7x, 5 ch -> 8x, 6+ ch -> 9x; 6 chapters earns +50% over 3 chapters).
- Free-Player Pool sybil filters: email_verified=True, account_age_hours>=72,
  turns_in_chapter>=4, unique (anon_player_id, world_id, chapter_number), single-story
  allocation capped at 25% of Free Pool base.
- Zero routine miner burn: active miners receive exact `uint16` weights summing to 65535.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from .canonical import canonical_json, sha256_hex

# Protocol scoring version
SCORING_VERSION = 3

# Fixed-point integer scale (100% of daily miner emissions = 10^12 units)
SCALE = 10**12
U16_MAX = 65535
BP_SCALE = 10_000

# Protocol constants matching Proposal (v2)
PAID_REVENUE_CAP_PCT = 45  # Equals fixed creator revenue share S = 45%
FREE_BASE_BP = 2_000
FREE_MAX_BONUS_BP = 2_000
N_TARGET = 500
FREE_SINGLE_STORY_CAP_PCT = 25

MIN_QUALIFIED_CHAPTERS = 3
MAX_QUALIFIED_CHAPTERS = 6
WORK_BASE_UNITS = 6
MAX_QUALITY_WEIGHT_PCT = 200
WORK_WINDOW_DAYS = 30
MAX_WORK_STORIES_PER_HOTKEY = 5

SYBIL_MIN_ACCOUNT_AGE_HOURS = 72
SYBIL_MIN_TURNS_IN_CHAPTER = 4


@dataclass(frozen=True)
class MarketParams:
    """Integer-only market parameters for Paid Pool USD -> Alpha conversion.

    All prices and quantities are integers in micro-units (10^-6) to avoid floats.
    Set alpha_price_*_microusd=0 or daily_emissions_alpha_micro=0 when paid billing is
    not yet live; Paid Pool then evaluates to 0 and rolls into Work/Free pools.
    """

    microusd_per_paid_gem: int = 10_000  # $0.01 per paid gem = 10,000 micro-USD
    alpha_price_7d_microusd: int = 0
    alpha_price_spot_microusd: int = 0
    daily_emissions_alpha_micro: int = 0


@dataclass(frozen=True)
class VerifiedStoryInfo:
    """Validator-verified story metadata combining daily log, TS checker, and Rubric v1 judge."""

    world_id: str
    slug: str
    miner_hotkey: str | None
    is_official: bool
    from_platform_draft: bool
    approved_at: str | None
    quality_weight_pct: int
    has_required_art: bool
    checker_ok: bool
    qualified_chapters: int
    duplicate_reason: str | None = None
    review_flag: str | None = None
    platform_quality_weight_pct: int | None = None
    quality_source: str = "platform"
    judge_model: str | None = None
    judge_total_score: int | None = None
    judge_dimensions: dict[str, dict[str, Any]] | None = None


@dataclass(frozen=True)
class StoryScoreBreakdown:
    world_id: str
    slug: str
    miner_hotkey: str
    qualified_chapters: int
    quality_weight_pct: int
    paid_gems: int
    free_completions: int
    work_points: int
    paid_score: int
    work_score: int
    free_score: int
    total_score: int
    work_ineligible_reason: str | None
    review_flag: str | None = None
    platform_quality_weight_pct: int = 0
    quality_source: str = "platform"
    judge_model: str | None = None
    judge_total_score: int | None = None
    judge_dimensions: dict[str, dict[str, Any]] | None = None


@dataclass(frozen=True)
class ScoringResult:
    scoring_version: int
    log_date: str
    network: str
    commitment_sha256: str
    is_simulated_paid_data: bool
    work_bp: int
    free_bp: int
    e_paid: int
    e_work: int
    e_free: int
    total_paid_gems: int
    total_work_points: int
    total_free_points: int
    story_breakdowns: tuple[StoryScoreBreakdown, ...]
    raw_scores_by_hotkey: dict[str, int]
    weights_u16: dict[str, int]
    weights_sha256: str


def _parse_utc_date(iso_str: str | None) -> date | None:
    if not iso_str or not isinstance(iso_str, str):
        return None
    s = iso_str.strip()
    if len(s) >= 10:
        try:
            return date.fromisoformat(s[:10])
        except ValueError:
            pass
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt.date()
    except ValueError:
        return None


def _clamp_int(val: int, lo: int, hi: int) -> int:
    if val < lo:
        return lo
    if val > hi:
        return hi
    return val


def normalize_to_u16_weights(raw_scores: dict[str, int]) -> dict[str, int]:
    """Convert non-negative integer scores to exact uint16 weights summing to 65535.

    Uses deterministic largest-remainder (Hamilton) apportionment with lexicographic
    hotkey tie-breaking. Zero floats.
    """
    positive = {hk: int(score) for hk, score in raw_scores.items() if int(score) > 0}
    if not positive:
        return {}

    total = sum(positive.values())
    if total <= 0:
        return {}

    floors: dict[str, int] = {}
    remainders: dict[str, int] = {}
    for hk, score in positive.items():
        numerator = score * U16_MAX
        floors[hk] = numerator // total
        remainders[hk] = numerator % total

    leftover = U16_MAX - sum(floors.values())
    assert leftover >= 0

    # Deterministic tie-breaking: largest remainder first, then lexicographic hotkey
    ordered = sorted(positive.keys(), key=lambda hk: (-remainders[hk], hk))
    for i in range(leftover):
        floors[ordered[i]] += 1

    # Return deterministically sorted by hotkey
    result = {hk: floors[hk] for hk in sorted(floors.keys())}
    assert sum(result.values()) == U16_MAX
    assert all(isinstance(v, int) and 0 <= v <= U16_MAX for v in result.values())
    return result


def _distribute_free_pool_capped(
    free_points: dict[str, int],
    e_free_base: int,
) -> dict[str, int]:
    """Distribute `e_free_base` proportionally with a strict 25% per-story cap.

    Uses pure-integer iterative water-filling:
    - No single story ever exceeds `cap = (e_free_base * 25) // 100`.
    - When a story hits the cap, excess flows to uncapped stories up to their caps.
    - If fewer than 4 stories have completions, leftover budget stays unallocated so
      the caller rolls it cleanly into the Work Pool.
    """
    active = {wid: int(pts) for wid, pts in free_points.items() if int(pts) > 0}
    if not active or e_free_base <= 0:
        return {}

    cap = (e_free_base * FREE_SINGLE_STORY_CAP_PCT) // 100
    if cap <= 0:
        return {}

    allocated: dict[str, int] = {}
    remaining_budget = e_free_base
    uncapped = dict(active)

    while uncapped and remaining_budget > 0:
        total_pts = sum(uncapped.values())
        if total_pts <= 0:
            break

        newly_capped: list[str] = []
        for wid, pts in uncapped.items():
            # Exact check without floats: (remaining_budget * pts) // total_pts >= cap
            if remaining_budget * pts >= cap * total_pts:
                newly_capped.append(wid)

        if not newly_capped:
            for wid in sorted(uncapped.keys()):
                allocated[wid] = (remaining_budget * uncapped[wid]) // total_pts
            break

        for wid in sorted(newly_capped):
            allocated[wid] = cap
            remaining_budget -= cap
            del uncapped[wid]

    return allocated


def score_daily_log(
    payload: dict[str, Any],
    verified_stories: dict[str, VerifiedStoryInfo],
    commitment_sha256: str = "",
    market: MarketParams | None = None,
) -> ScoringResult:
    """Compute deterministic 3-pool integer scores and uint16 weights from a daily log."""
    market = market or MarketParams()
    log_date_str = str(payload.get("date") or "")
    log_day = _parse_utc_date(log_date_str)
    network = str(payload.get("network") or "testnet")
    is_simulated_paid = bool(payload.get("is_simulated_paid_data", False))

    # 1. Identify base-eligible external stories (non-official, bound hotkey, passed checker, >=3 ch)
    #    and exclude clone (`duplicate_reason`) or prompt-injection (`judge_injection`) stories from ALL three pools.
    eligible_stories: dict[str, VerifiedStoryInfo] = {}
    disqualified_stories: dict[str, tuple[VerifiedStoryInfo, str]] = {}
    for wid in sorted(verified_stories.keys()):
        st = verified_stories[wid]
        if st.is_official:
            continue
        if not st.miner_hotkey:
            continue
        if not st.checker_ok or st.qualified_chapters < MIN_QUALIFIED_CHAPTERS:
            continue
        if st.duplicate_reason:
            disqualified_stories[wid] = (st, st.duplicate_reason)
            continue
        has_injection_flag = bool(
            st.review_flag and "judge_injection" in str(st.review_flag).split(",")
        )
        if has_injection_flag:
            disqualified_stories[wid] = (st, "judge_injection")
            continue
        eligible_stories[wid] = st

    # 2. Aggregate Paid Pool points (net_paid_gems per eligible story)
    paid_gems_by_world: dict[str, int] = {wid: 0 for wid in eligible_stories}
    for rec in payload.get("paid_spend_records") or []:
        if not isinstance(rec, dict):
            continue
        wid = str(rec.get("world_id") or "")
        if wid not in eligible_stories:
            continue
        gems = int(rec.get("net_paid_gems") or 0)
        if gems > 0:
            paid_gems_by_world[wid] += gems

    total_paid_gems = sum(paid_gems_by_world.values())
    conversion_price_microusd = max(
        int(market.alpha_price_7d_microusd),
        int(market.alpha_price_spot_microusd),
    )

    e_paid = 0
    paid_scores: dict[str, int] = {wid: 0 for wid in eligible_stories}
    if (
        total_paid_gems > 0
        and int(market.microusd_per_paid_gem) > 0
        and conversion_price_microusd > 0
        and int(market.daily_emissions_alpha_micro) > 0
    ):
        net_revenue_microusd = total_paid_gems * int(market.microusd_per_paid_gem)
        paid_cap_microusd = (net_revenue_microusd * PAID_REVENUE_CAP_PCT) // 100
        # Convert micro-USD cap to micro-Alpha at max(7d_avg, spot)
        paid_alpha_micro = (paid_cap_microusd * 1_000_000) // conversion_price_microusd
        e_paid = min(SCALE, (paid_alpha_micro * SCALE) // int(market.daily_emissions_alpha_micro))

        if e_paid > 0:
            for wid in sorted(eligible_stories.keys()):
                g = paid_gems_by_world[wid]
                if g > 0:
                    paid_scores[wid] = (e_paid * g) // total_paid_gems

    e_paid_actual = sum(paid_scores.values())
    e_remaining = SCALE - e_paid_actual

    # 3. Aggregate Free-Player Pool points with strict Sybil filters + deduplication
    seen_completions: set[tuple[str, str, int]] = set()
    free_points_by_world: dict[str, int] = {wid: 0 for wid in eligible_stories}
    for rec in payload.get("play_records") or []:
        if not isinstance(rec, dict):
            continue
        wid = str(rec.get("world_id") or "")
        if wid not in eligible_stories:
            continue
        if rec.get("email_verified") is not True:
            continue
        if int(rec.get("account_age_hours") or 0) < SYBIL_MIN_ACCOUNT_AGE_HOURS:
            continue
        if int(rec.get("turns_in_chapter") or 0) < SYBIL_MIN_TURNS_IN_CHAPTER:
            continue
        anon_id = str(rec.get("anon_player_id") or "").strip()
        ch_num = int(rec.get("chapter_number") or 0)
        if not anon_id or ch_num <= 0:
            continue
        dedup_key = (anon_id, wid, ch_num)
        if dedup_key in seen_completions:
            continue
        seen_completions.add(dedup_key)
        free_points_by_world[wid] += 1

    total_free_points = sum(free_points_by_world.values())
    capped_completions = min(total_free_points, N_TARGET)
    free_bp = FREE_BASE_BP + (FREE_MAX_BONUS_BP * capped_completions) // N_TARGET
    work_bp = BP_SCALE - free_bp

    e_free_base = (e_remaining * free_bp) // BP_SCALE
    free_scores_sparse = _distribute_free_pool_capped(free_points_by_world, e_free_base)
    free_scores: dict[str, int] = {
        wid: free_scores_sparse.get(wid, 0) for wid in eligible_stories
    }
    e_free_actual = sum(free_scores.values())

    # 4. Work Pool receives work_bp share PLUS any unused Free Pool budget (including empty/capped excess)
    e_work_budget = e_remaining - e_free_actual

    work_ineligible_reason: dict[str, str | None] = {}
    work_candidates_by_hotkey: dict[str, list[tuple[int, str]]] = {}

    for wid in sorted(eligible_stories.keys()):
        st = eligible_stories[wid]
        reason: str | None = None
        has_injection_flag = bool(
            st.review_flag and "judge_injection" in str(st.review_flag).split(",")
        )
        if st.from_platform_draft:
            reason = "platform_draft_excluded"
        elif st.duplicate_reason:
            reason = st.duplicate_reason
        elif not st.has_required_art:
            reason = "missing_required_art"
        elif has_injection_flag:
            reason = "judge_injection"
        elif _clamp_int(int(st.quality_weight_pct), 0, MAX_QUALITY_WEIGHT_PCT) <= 0:
            reason = "zero_quality_weight"
        else:
            approved_day = _parse_utc_date(st.approved_at)
            if approved_day is None or log_day is None:
                reason = "missing_approval_date"
            else:
                age_days = (log_day - approved_day).days
                if age_days < 0:
                    reason = "approved_after_log_date"
                elif age_days > WORK_WINDOW_DAYS:
                    reason = "work_window_expired_30d"

        work_ineligible_reason[wid] = reason
        if reason is None:
            capped_chapters = _clamp_int(
                int(st.qualified_chapters), MIN_QUALIFIED_CHAPTERS, MAX_QUALIFIED_CHAPTERS
            )
            chapter_units = WORK_BASE_UNITS + capped_chapters - MIN_QUALIFIED_CHAPTERS
            q_pct = _clamp_int(int(st.quality_weight_pct), 0, MAX_QUALITY_WEIGHT_PCT)
            pts = chapter_units * q_pct
            hk = st.miner_hotkey or ""
            work_candidates_by_hotkey.setdefault(hk, []).append((pts, wid))

    # Enforce per-hotkey cap: at most 5 active Work Pool stories per miner hotkey
    work_points_by_world: dict[str, int] = {wid: 0 for wid in eligible_stories}
    for hk in sorted(work_candidates_by_hotkey.keys()):
        ranked = sorted(work_candidates_by_hotkey[hk], key=lambda item: (-item[0], item[1]))
        for idx, (pts, wid) in enumerate(ranked):
            if idx < MAX_WORK_STORIES_PER_HOTKEY:
                work_points_by_world[wid] = pts
            else:
                work_ineligible_reason[wid] = (
                    f"exceeds_max_{MAX_WORK_STORIES_PER_HOTKEY}_stories_per_hotkey"
                )

    total_work_points = sum(work_points_by_world.values())
    work_scores: dict[str, int] = {wid: 0 for wid in eligible_stories}
    if total_work_points > 0 and e_work_budget > 0:
        for wid in sorted(eligible_stories.keys()):
            wp = work_points_by_world[wid]
            if wp > 0:
                work_scores[wid] = (e_work_budget * wp) // total_work_points

    e_work_actual = sum(work_scores.values())

    # 5. Aggregate per-story breakdowns and per-hotkey totals
    breakdowns: list[StoryScoreBreakdown] = []
    raw_by_hotkey: dict[str, int] = {}

    for wid in sorted(set(eligible_stories.keys()) | set(disqualified_stories.keys())):
        if wid in disqualified_stories:
            st, disq_reason = disqualified_stories[wid]
            hk = st.miner_hotkey or ""
            raw_by_hotkey.setdefault(hk, 0)
            plat_q = (
                int(st.platform_quality_weight_pct)
                if st.platform_quality_weight_pct is not None
                else int(st.quality_weight_pct)
            )
            breakdowns.append(
                StoryScoreBreakdown(
                    world_id=wid,
                    slug=st.slug,
                    miner_hotkey=hk,
                    qualified_chapters=st.qualified_chapters,
                    quality_weight_pct=_clamp_int(int(st.quality_weight_pct), 0, MAX_QUALITY_WEIGHT_PCT),
                    paid_gems=0,
                    free_completions=0,
                    work_points=0,
                    paid_score=0,
                    work_score=0,
                    free_score=0,
                    total_score=0,
                    work_ineligible_reason=disq_reason,
                    review_flag=st.review_flag,
                    platform_quality_weight_pct=_clamp_int(plat_q, 0, MAX_QUALITY_WEIGHT_PCT),
                    quality_source=st.quality_source,
                    judge_model=st.judge_model,
                    judge_total_score=st.judge_total_score,
                    judge_dimensions=st.judge_dimensions,
                )
            )
            continue

        st = eligible_stories[wid]
        hk = st.miner_hotkey or ""
        p_s = paid_scores[wid]
        w_s = work_scores[wid]
        f_s = free_scores[wid]
        tot = p_s + w_s + f_s
        raw_by_hotkey[hk] = raw_by_hotkey.get(hk, 0) + tot
        plat_q = (
            int(st.platform_quality_weight_pct)
            if st.platform_quality_weight_pct is not None
            else int(st.quality_weight_pct)
        )
        breakdowns.append(
            StoryScoreBreakdown(
                world_id=wid,
                slug=st.slug,
                miner_hotkey=hk,
                qualified_chapters=st.qualified_chapters,
                quality_weight_pct=_clamp_int(int(st.quality_weight_pct), 0, MAX_QUALITY_WEIGHT_PCT),
                paid_gems=paid_gems_by_world[wid],
                free_completions=free_points_by_world[wid],
                work_points=work_points_by_world[wid],
                paid_score=p_s,
                work_score=w_s,
                free_score=f_s,
                total_score=tot,
                work_ineligible_reason=work_ineligible_reason.get(wid),
                review_flag=st.review_flag,
                platform_quality_weight_pct=_clamp_int(plat_q, 0, MAX_QUALITY_WEIGHT_PCT),
                quality_source=st.quality_source,
                judge_model=st.judge_model,
                judge_total_score=st.judge_total_score,
                judge_dimensions=st.judge_dimensions,
            )
        )

    weights_u16 = normalize_to_u16_weights(raw_by_hotkey)
    weights_commitment_doc = {
        "commitment_sha256": commitment_sha256,
        "date": log_date_str,
        "network": network,
        "scoring_version": SCORING_VERSION,
        "weights_u16": weights_u16,
    }
    weights_sha256 = sha256_hex(canonical_json(weights_commitment_doc))

    return ScoringResult(
        scoring_version=SCORING_VERSION,
        log_date=log_date_str,
        network=network,
        commitment_sha256=commitment_sha256,
        is_simulated_paid_data=is_simulated_paid,
        work_bp=work_bp,
        free_bp=free_bp,
        e_paid=e_paid_actual,
        e_work=e_work_actual,
        e_free=e_free_actual,
        total_paid_gems=total_paid_gems,
        total_work_points=total_work_points,
        total_free_points=total_free_points,
        story_breakdowns=tuple(breakdowns),
        raw_scores_by_hotkey={hk: raw_by_hotkey[hk] for hk in sorted(raw_by_hotkey.keys())},
        weights_u16=weights_u16,
        weights_sha256=weights_sha256,
    )
