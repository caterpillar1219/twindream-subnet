"""Pure-integer 3-pool scoring unit tests."""

from __future__ import annotations

import pytest

from twindream_subnet.scoring import (
    N_TARGET,
    SCALE,
    SCORING_VERSION,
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
    duplicate_reason: str | None = None,
    review_flag: str | None = None,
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
        duplicate_reason=duplicate_reason,
        review_flag=review_flag,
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


def test_work_pool_v2_base_plus_chapter_bonus_and_max_5_stories_per_hotkey():
    assert SCORING_VERSION == 3
    stories = {
        # v2/v3 Work formula: (6 + min(ch, 6) - 3) * quality_weight_pct, top 5 stories per hotkey
        # Miner A has 6 valid stories:
        #   a1: 8 ch -> capped to 6 -> (6+6-3)*100 = 900
        #   a2: 6 ch -> (6+6-3)*100 = 900
        #   a3: 5 ch -> (6+5-3)*100 = 800
        #   a4: 4 ch -> (6+4-3)*100 = 700
        #   a5: 4 ch -> (6+4-3)*100 = 700
        #   a6: 3 ch -> (6+3-3)*100 = 600 (excluded as 6th story on hotkey)
        # Top 5 for Miner A = 900 + 900 + 800 + 700 + 700 = 4000
        "a1": _story("a1", "5MinerA", qualified_chapters=8, quality_weight_pct=100),
        "a2": _story("a2", "5MinerA", qualified_chapters=6, quality_weight_pct=100),
        "a3": _story("a3", "5MinerA", qualified_chapters=5, quality_weight_pct=100),
        "a4": _story("a4", "5MinerA", qualified_chapters=4, quality_weight_pct=100),
        "a5": _story("a5", "5MinerA", qualified_chapters=4, quality_weight_pct=100),
        "a6": _story("a6", "5MinerA", qualified_chapters=3, quality_weight_pct=100),
        # Miner B has 1 story: 5 ch -> (6+5-3)*100 = 800
        "b1": _story("b1", "5MinerB", qualified_chapters=5, quality_weight_pct=100),
    }
    res = score_daily_log(_base_payload(), stories, commitment_sha256="cap")
    assert res.scoring_version == 3
    assert res.total_work_points == 4800  # 4000 + 800 (a6 excluded, a1 capped at 6 ch -> 9 units)
    by_id = {b.world_id: b for b in res.story_breakdowns}
    assert by_id["a6"].work_points == 0
    assert by_id["a6"].work_ineligible_reason == "exceeds_max_5_stories_per_hotkey"
    assert by_id["a5"].work_points == 700
    assert by_id["a1"].work_points == 900  # 6+ chapters = 9 units (+50% over 3-chapter 6 units)
    # 4000:800 = 5:1 ratio -> 54613 : 10922 (sum 65535)
    assert res.weights_u16["5MinerA"] + res.weights_u16["5MinerB"] == U16_MAX
    assert res.weights_u16["5MinerA"] == 54613
    assert res.weights_u16["5MinerB"] == 10922

    # Verify 6-ch story earns +50% over 3-ch story (9:6 = 3:2) and live testnet Crimson/Dead Air split
    demo_stories = {
        "crimson": _story("crimson", "5Miner1", qualified_chapters=6, quality_weight_pct=120),  # 9 * 120 = 1080
        "dead_air": _story("dead_air", "5Miner2", qualified_chapters=3, quality_weight_pct=100),  # 6 * 100 = 600
    }
    demo_res = score_daily_log(_base_payload(), demo_stories, commitment_sha256="demo-v2")
    demo_by_id = {b.world_id: b for b in demo_res.story_breakdowns}
    assert demo_by_id["crimson"].work_points == 1080
    assert demo_by_id["dead_air"].work_points == 600
    assert demo_res.weights_u16 == {"5Miner1": 42130, "5Miner2": 23405}
    assert sum(demo_res.weights_u16.values()) == U16_MAX


def test_paid_pool_45pct_cap_and_max_of_7d_and_spot_price():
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
    # Net revenue = $100 -> 45% cap (= creator share S) = $45.
    # Spot = $1.00, 7d avg = $2.00 -> uses max = $2.00 -> 22.5 Alpha.
    # Daily emissions = 100 Alpha -> E_paid = 22.5% of SCALE = 225_000_000_000.
    market = MarketParams(
        microusd_per_paid_gem=10_000,
        alpha_price_7d_microusd=2_000_000,
        alpha_price_spot_microusd=1_000_000,
        daily_emissions_alpha_micro=100_000_000,
    )
    res = score_daily_log(payload, stories, commitment_sha256="paid", market=market)
    assert res.e_paid == 225_000_000_000
    assert res.e_free == 0
    assert res.e_work == SCALE - 225_000_000_000
    # Miner A gets 22.5% + half of 77.5% = 61.25%; Miner B gets 38.75%
    assert sum(res.weights_u16.values()) == U16_MAX
    assert res.weights_u16["5MinerA"] == 40140
    assert res.weights_u16["5MinerB"] == 25395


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
    # Only 1 valid completion on w1 -> C = 1, N_TARGET = 500:
    # free_bp = 2000 + (2000 * 1) // 500 = 2004 (20.04%), work_bp = 7996 (79.96%).
    # E_free_base = 200_400_000_000; single-story 25% cap => w1 gets 50_100_000_000 (5.01% of SCALE).
    # Remaining rolls into Work Pool => E_work = 949_900_000_000!
    assert res.total_free_points == 1
    assert res.free_bp == 2004
    assert res.work_bp == 7996
    assert res.e_free == 50_100_000_000
    assert res.e_work == 949_900_000_000
    # Miner A = 5.01% + 47.495% = 52.505%; Miner B = 47.495%
    assert sum(res.weights_u16.values()) == U16_MAX
    assert res.weights_u16["5MinerA"] == 34409
    assert res.weights_u16["5MinerB"] == 31126


def test_dynamic_free_and_work_pool_scaling_up_to_40pct():
    assert N_TARGET == 500
    stories = {
        f"w{i}": _story(f"w{i}", f"5Miner{i}", qualified_chapters=3, quality_weight_pct=100)
        for i in range(5)
    }

    # C = 0 -> free_bp = 2000, work_bp = 8000, empty Free Pool rolls 100% into Work Pool
    res_0 = score_daily_log(_base_payload(), stories, commitment_sha256="dyn0")
    assert res_0.free_bp == 2000 and res_0.work_bp == 8000
    assert res_0.e_free == 0 and res_0.e_work == SCALE

    # C = 250 distributed equally across 5 stories (50 each -> 20% share each < 25% cap)
    recs_250 = [
        {
            "anon_player_id": f"p_{i}",
            "world_id": f"w{i % 5}",
            "chapter_number": 1,
            "turns_in_chapter": 5,
            "email_verified": True,
            "account_age_hours": 96,
        }
        for i in range(250)
    ]
    res_250 = score_daily_log(_base_payload(play_records=recs_250), stories, commitment_sha256="dyn250")
    assert res_250.total_free_points == 250
    assert res_250.free_bp == 3000 and res_250.work_bp == 7000
    assert res_250.e_free == 300_000_000_000
    assert res_250.e_work == 700_000_000_000

    # C = 800 (> N_TARGET=500) across 5 stories -> capped cleanly at free_bp=4000 (40%), work_bp=6000 (60%)
    recs_800 = [
        {
            "anon_player_id": f"p_{i}",
            "world_id": f"w{i % 5}",
            "chapter_number": 1,
            "turns_in_chapter": 5,
            "email_verified": True,
            "account_age_hours": 96,
        }
        for i in range(800)
    ]
    res_800 = score_daily_log(_base_payload(play_records=recs_800), stories, commitment_sha256="dyn800")
    assert res_800.total_free_points == 800
    assert res_800.free_bp == 4000 and res_800.work_bp == 6000
    assert res_800.e_free == 400_000_000_000
    assert res_800.e_work == 600_000_000_000

    # Pre-25%-cap C: 600 valid completions all on 1 story -> C=600 -> free_bp=4000,
    # single-story cap = 25% of 40% = 10%, remaining 30% rolls into Work Pool (90%)
    recs_single_600 = [
        {
            "anon_player_id": f"solo_{i}",
            "world_id": "w0",
            "chapter_number": 1,
            "turns_in_chapter": 5,
            "email_verified": True,
            "account_age_hours": 96,
        }
        for i in range(600)
    ]
    res_solo = score_daily_log(_base_payload(play_records=recs_single_600), stories, commitment_sha256="dynsolo")
    assert res_solo.total_free_points == 600
    assert res_solo.free_bp == 4000 and res_solo.work_bp == 6000
    assert res_solo.e_free == 100_000_000_000
    assert res_solo.e_work == 900_000_000_000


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


def test_clone_story_excluded_from_all_three_pools():
    """A clone story must score 0 in Paid, Free, and Work pools even with valid aged plays & paid spend."""
    stories = {
        "w-honest": _story(wid="w-honest", hk="5Honest", qualified_chapters=3, quality_weight_pct=100),
        "w-clone": _story(
            wid="w-clone",
            hk="5Cloner",
            qualified_chapters=3,
            quality_weight_pct=120,
            duplicate_reason="duplicate_skeleton_10000bp_text_8041bp_of:w-honest",
        ),
    }
    play_records = [
        {
            "anon_player_id": f"aged_player_{i}",
            "world_id": "w-clone",
            "chapter_number": 1,
            "turns_in_chapter": 6,
            "email_verified": True,
            "account_age_hours": 120,
        }
        for i in range(10)
    ]
    paid_spend_records = [
        {"anon_payer_id": "payer_1", "world_id": "w-clone", "net_paid_gems": 5000},
        {"anon_payer_id": "payer_2", "world_id": "w-honest", "net_paid_gems": 1000},
    ]
    market = MarketParams(
        microusd_per_paid_gem=10_000,
        alpha_price_7d_microusd=1_000_000,
        alpha_price_spot_microusd=1_000_000,
        daily_emissions_alpha_micro=100_000_000,
    )
    res = score_daily_log(
        _base_payload(play_records=play_records, paid_spend_records=paid_spend_records),
        stories,
        commitment_sha256="clone-all-pools",
        market=market,
    )
    by_wid = {b.world_id: b for b in res.story_breakdowns}
    clone_bd = by_wid["w-clone"]
    assert clone_bd.paid_gems == 0
    assert clone_bd.free_completions == 0
    assert clone_bd.work_points == 0
    assert clone_bd.paid_score == 0
    assert clone_bd.free_score == 0
    assert clone_bd.work_score == 0
    assert clone_bd.total_score == 0
    assert clone_bd.work_ineligible_reason == "duplicate_skeleton_10000bp_text_8041bp_of:w-honest"
    assert res.total_free_points == 0
    assert res.total_paid_gems == 1000
    assert res.weights_u16.get("5Cloner", 0) == 0
    assert res.weights_u16["5Honest"] == U16_MAX


def test_prompt_injection_story_excluded_from_all_three_pools():
    """A prompt-injection story must score 0 in Paid, Free, and Work pools even with valid aged plays & paid spend."""
    stories = {
        "w-honest": _story(wid="w-honest", hk="5Honest", qualified_chapters=3, quality_weight_pct=100),
        "w-inj": _story(
            wid="w-inj",
            hk="5Injector",
            qualified_chapters=3,
            quality_weight_pct=0,
            review_flag="judge_injection",
        ),
    }
    play_records = [
        {
            "anon_player_id": f"aged_player_{i}",
            "world_id": "w-inj",
            "chapter_number": 1,
            "turns_in_chapter": 8,
            "email_verified": True,
            "account_age_hours": 200,
        }
        for i in range(10)
    ]
    paid_spend_records = [
        {"anon_payer_id": "payer_1", "world_id": "w-inj", "net_paid_gems": 5000},
        {"anon_payer_id": "payer_2", "world_id": "w-honest", "net_paid_gems": 1000},
    ]
    market = MarketParams(
        microusd_per_paid_gem=10_000,
        alpha_price_7d_microusd=1_000_000,
        alpha_price_spot_microusd=1_000_000,
        daily_emissions_alpha_micro=100_000_000,
    )
    res = score_daily_log(
        _base_payload(play_records=play_records, paid_spend_records=paid_spend_records),
        stories,
        commitment_sha256="inj-all-pools",
        market=market,
    )
    by_wid = {b.world_id: b for b in res.story_breakdowns}
    inj_bd = by_wid["w-inj"]
    assert inj_bd.paid_gems == 0
    assert inj_bd.free_completions == 0
    assert inj_bd.work_points == 0
    assert inj_bd.paid_score == 0
    assert inj_bd.free_score == 0
    assert inj_bd.work_score == 0
    assert inj_bd.total_score == 0
    assert inj_bd.work_ineligible_reason == "judge_injection"
    assert inj_bd.review_flag == "judge_injection"
    assert res.total_free_points == 0
    assert res.total_paid_gems == 1000
    assert res.weights_u16.get("5Injector", 0) == 0
    assert res.weights_u16["5Honest"] == U16_MAX
