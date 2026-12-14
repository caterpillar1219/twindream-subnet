"""Pure-integer 3-pool scoring unit tests."""

from __future__ import annotations

import pytest

from twindream_subnet.scoring import (
    SCALE,
    U16_MAX,
    MarketParams,
    VerifiedStoryInfo,
    normalize_to_u16_weights,
    score_daily_log,
)
from twindream_subnet.validator import map_weights_to_uids


def _story(
    wid: str,
    hk: str | None = "5MinerA",
    *,
    is_official: bool = False,
    from_platform_draft: bool = False,
    approved_at: str | None = "2026-12-01T00:00:00.000Z",
    quality_weight_pct: int = 100,
    has_required_art: bool = True,
    checker_ok: bool = True,
    qualified_chapters: int = 5,
) -> VerifiedStoryInfo:
    return VerifiedStoryInfo(
        world_id=wid,
        slug=f"slug-{wid}",
        miner_hotkey=hk,
        is_official=is_official,
        from_platform_draft=from_platform_draft,
        approved_at=approved_at,
        quality_weight_pct=quality_weight_pct,
        has_required_art=has_required_art,
        checker_ok=checker_ok,
        qualified_chapters=qualified_chapters,
    )


def _base_payload(
    *,
    date: str = "2026-12-13",
    play_records: list | None = None,
    paid_spend_records: list | None = None,
    is_simulated_paid_data: bool = False,
) -> dict:
    return {
        "protocol": "twindream-daily-log-v1",
        "network": "testnet",
        "date": date,
        "owner_hotkey": "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY",
        "burn_rate_pct": 0,
        "refund_window_days": 14,
        "is_simulated_paid_data": is_simulated_paid_data,
        "stories": [],
        "play_records": play_records or [],
        "paid_spend_records": paid_spend_records or [],
    }


def test_normalize_to_u16_weights_exact_sum_and_determinism():
    # Equal 3-way split: 65535 / 3 = 21845 exact
    w3 = normalize_to_u16_weights({"hk_c": 1, "hk_a": 1, "hk_b": 1})
    assert sum(w3.values()) == U16_MAX
    assert w3 == {"hk_a": 21845, "hk_b": 21845, "hk_c": 21845}

    # Non-divisible 7-way split: largest-remainder + lexicographic tie-break
    w7 = normalize_to_u16_weights({f"hk_{i}": 100 for i in range(7)})
    assert sum(w7.values()) == U16_MAX
    assert all(isinstance(v, int) for v in w7.values())
    # 65535 = 7 * 9362 + 1 -> hk_0 gets the +1 tie-break
    assert w7["hk_0"] == 9363
    assert all(w7[f"hk_{i}"] == 9362 for i in range(1, 7))


def test_official_draft_art_chapters_and_30d_exclusions():
    stories = {
        "w_good": _story("w_good", "5MinerGood", qualified_chapters=4, quality_weight_pct=100),
        "w_official": _story("w_official", "5MinerOfficial", is_official=True),
        "w_draft": _story("w_draft", "5MinerDraft", from_platform_draft=True),
        "w_no_art": _story("w_no_art", "5MinerNoArt", has_required_art=False),
        "w_short": _story("w_short", "5MinerShort", qualified_chapters=2),
        "w_expired": _story(
            "w_expired", "5MinerExpired", approved_at="2026-10-01T00:00:00.000Z"
        ),
        "w_bad_chk": _story("w_bad_chk", "5MinerBadChk", checker_ok=False),
        "w_zero_q": _story("w_zero_q", "5MinerZeroQ", quality_weight_pct=0),
    }
    res = score_daily_log(_base_payload(), stories, commitment_sha256="abc")
    # Paid & Free pools empty -> 100% rolls into Work Pool -> only 5MinerGood scores!
    assert res.e_paid == 0
    assert res.e_free == 0
    assert res.e_work == SCALE
    assert res.weights_u16 == {"5MinerGood": U16_MAX}
    assert sum(res.weights_u16.values()) == U16_MAX


def test_work_pool_chapter_cap_at_6_and_max_3_stories_per_hotkey():
    stories = {
        # Miner A has 4 valid stories: chapters 8 (capped to 6), 5, 4, 3 -> top 3 = 6+5+4 = 15 * 100 = 1500
        "a1": _story("a1", "5MinerA", qualified_chapters=8, quality_weight_pct=100),
        "a2": _story("a2", "5MinerA", qualified_chapters=5, quality_weight_pct=100),
        "a3": _story("a3", "5MinerA", qualified_chapters=4, quality_weight_pct=100),
        "a4": _story("a4", "5MinerA", qualified_chapters=3, quality_weight_pct=100),
        # Miner B has 1 story: 5 ch * 100% = 500
        "b1": _story("b1", "5MinerB", qualified_chapters=5, quality_weight_pct=100),
    }
    res = score_daily_log(_base_payload(), stories, commitment_sha256="cap")
    assert res.total_work_points == 2000  # 1500 + 500 (a4 excluded, a1 capped at 6)
    by_id = {b.world_id: b for b in res.story_breakdowns}
    assert by_id["a4"].work_points == 0
    assert by_id["a4"].work_ineligible_reason == "exceeds_max_3_stories_per_hotkey"
    assert by_id["a1"].work_points == 600  # capped at 6 chapters
    # 1500:500 = 3:1 ratio -> 49151 : 16384 (sum 65535)
    assert res.weights_u16["5MinerA"] + res.weights_u16["5MinerB"] == U16_MAX
    assert res.weights_u16["5MinerA"] == 49151
    assert res.weights_u16["5MinerB"] == 16384


def test_paid_pool_55pct_cap_and_max_of_7d_and_spot_price():
    stories = {
        "w1": _story("w1", "5MinerA", qualified_chapters=4, quality_weight_pct=100),
        "w2": _story("w2", "5MinerB", qualified_chapters=4, quality_weight_pct=100),
    }
    payload = _base_payload(
        is_simulated_paid_data=True,
        paid_spend_records=[
            {"anon_payer_id": "p1", "world_id": "w1", "net_paid_gems": 10_000},  # $100
        ],
    )
    # Net revenue = $100 -> 55% cap = $55.
    # Spot = $1.00, 7d avg = $2.00 -> uses max = $2.00 -> 27.5 Alpha.
    # Daily emissions = 100 Alpha -> E_paid = 27.5% of SCALE = 275_000_000_000.
    market = MarketParams(
        microusd_per_paid_gem=10_000,
        alpha_price_7d_microusd=2_000_000,
        alpha_price_spot_microusd=1_000_000,
        daily_emissions_alpha_micro=100_000_000,
    )
    res = score_daily_log(payload, stories, commitment_sha256="paid", market=market)
    assert res.e_paid == 275_000_000_000
    assert res.e_free == 0
    assert res.e_work == SCALE - 275_000_000_000
    # Miner A gets 27.5% + half of 72.5% = 63.75%; Miner B gets 36.25%
    assert sum(res.weights_u16.values()) == U16_MAX
    assert res.weights_u16["5MinerA"] == 41779
    assert res.weights_u16["5MinerB"] == 23756


def test_free_pool_sybil_filters_dedup_and_25pct_single_story_cap():
    stories = {
        "w1": _story("w1", "5MinerA", qualified_chapters=4, quality_weight_pct=100),
        "w2": _story("w2", "5MinerB", qualified_chapters=4, quality_weight_pct=100),
    }
    play_records = [
        # Valid completion on w1 (4-turn chapter passes normal pacing threshold)
        {
            "anon_player_id": "u1",
            "world_id": "w1",
            "chapter_number": 1,
            "turns_in_chapter": 5,
            "email_verified": True,
            "account_age_hours": 100,
        },
        # Duplicate of same (u1, w1, ch1) -> ignored
        {
            "anon_player_id": "u1",
            "world_id": "w1",
            "chapter_number": 1,
            "turns_in_chapter": 6,
            "email_verified": True,
            "account_age_hours": 100,
        },
        # Unverified email -> rejected
        {
            "anon_player_id": "u2",
            "world_id": "w1",
            "chapter_number": 1,
            "turns_in_chapter": 6,
            "email_verified": False,
            "account_age_hours": 200,
        },
        # Account younger than 72h -> rejected
        {
            "anon_player_id": "u3",
            "world_id": "w1",
            "chapter_number": 1,
            "turns_in_chapter": 6,
            "email_verified": True,
            "account_age_hours": 71,
        },
        # Fewer than 4 turns -> rejected
        {
            "anon_player_id": "u4",
            "world_id": "w1",
            "chapter_number": 1,
            "turns_in_chapter": 3,
            "email_verified": True,
            "account_age_hours": 100,
        },
    ]
    res = score_daily_log(_base_payload(play_records=play_records), stories, commitment_sha256="free")
    # Only 1 valid completion on w1. E_free_base = 20% of SCALE.
    # Single-story 25% cap => w1 gets 25% of 20% = 5% of SCALE (50_000_000_000).
    # Remaining 15% rolls into Work Pool => E_work = 95% of SCALE!
    assert res.total_free_points == 1
    assert res.e_free == 50_000_000_000
    assert res.e_work == 950_000_000_000
    # Miner A = 5% + 47.5% = 52.5%; Miner B = 47.5%
    assert sum(res.weights_u16.values()) == U16_MAX
    assert res.weights_u16["5MinerA"] == 34406
    assert res.weights_u16["5MinerB"] == 31129


def test_map_weights_to_uids_excludes_unregistered_and_preserves_sum():
    uids, weights, unreg = map_weights_to_uids(
        {"5MinerA": 300, "5MinerB": 100, "5Unreg": 500},
        {"5MinerA": 7, "5MinerB": 2},
    )
    assert unreg == ["5Unreg"]
    assert uids == [2, 7]
    assert sum(weights) == U16_MAX
    # B gets 25%, A gets 75%
    assert weights == [16384, 49151]
