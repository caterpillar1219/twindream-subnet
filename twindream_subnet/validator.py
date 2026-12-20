"""TwinDream Bittensor Subnet Validator.

Verifies the platform's daily sr25519-signed log against the on-chain subnet owner
hotkey, independently re-runs the bundled TypeScript story checker (`node`) on every
candidate `.story.json`, computes 100% pure-integer 3-pool scores and exact `uint16`
weights, and optionally submits weights on-chain via Bittensor `SetWeights(raw_u16=True)`.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
import urllib.request
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

try:
    import certifi

    os.environ.setdefault("SSL_CERT_FILE", certifi.where())
except ImportError:
    pass

from .canonical import compute_payload_commitment, verify_signed_daily_log
from .checker_bridge import DEFAULT_CHECKER_CLI, run_story_checker
from .dedup import StoryFingerprint, analyze_duplicate_worlds, build_story_fingerprint
from .quality_judge import (
    DEFAULT_JUDGE_BASE_URL,
    DEFAULT_JUDGE_MODEL,
    DIMENSION_KEYS,
    JudgeCache,
    JudgeLLMClient,
    OpenAICompatibleJudgeClient,
    detect_judge_injection,
    evaluate_story_quality,
)
from .scoring import (
    MIN_QUALIFIED_CHAPTERS,
    N_TARGET,
    SCORING_VERSION,
    MarketParams,
    ScoringResult,
    VerifiedStoryInfo,
    normalize_to_u16_weights,
    score_daily_log,
)

# Protocol version key encoded into on-chain set_weights extrinsics
WEIGHTS_VERSION_KEY = 100


def _http_get_json(url: str, timeout_sec: int = 30) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": "twindream-subnet-validator/0.1.0",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        raw = resp.read().decode("utf-8")
    return json.loads(raw)


def _normalize_network(network: str) -> str:
    n = network.strip().lower()
    if n in ("testnet", "test"):
        return "test"
    if n in ("localnet", "local"):
        return "local"
    if n in ("mainnet", "finney"):
        return "finney"
    return network


def _merge_review_flags(first: str | None, second: str | None) -> str | None:
    parts: list[str] = []
    for val in (first, second):
        if not val:
            continue
        for token in str(val).split(","):
            t = token.strip()
            if t and t not in parts:
                parts.append(t)
    return ",".join(parts) if parts else None


def verify_stories_for_log(
    payload: dict[str, Any],
    *,
    api_url: str | None = None,
    stories_dir: Path | None = None,
    trust_fixture_chapters: bool = False,
    checker_cli: Path = DEFAULT_CHECKER_CLI,
    quality_source: str = "judge",
    judge_client: JudgeLLMClient | None = None,
    judge_cache: JudgeCache | None = None,
) -> dict[str, VerifiedStoryInfo]:
    """Independently verify every story in a daily log via TS checker + Rubric v1 judge."""
    if quality_source not in ("judge", "platform"):
        raise ValueError(f"Invalid quality_source {quality_source!r}; expected 'judge' or 'platform'")

    verified: dict[str, VerifiedStoryInfo] = {}
    fingerprints: list[StoryFingerprint] = []
    priority_entries: list[tuple[int, str, str]] = []
    base_url = (api_url or "").rstrip("/")

    for entry in payload.get("stories") or []:
        if not isinstance(entry, dict):
            continue
        wid = str(entry.get("world_id") or "").strip()
        slug = str(entry.get("slug") or "").strip()
        if not wid:
            continue

        is_official = bool(entry.get("is_official", False))
        miner_hotkey = entry.get("miner_hotkey")
        if isinstance(miner_hotkey, str):
            miner_hotkey = miner_hotkey.strip() or None
        else:
            miner_hotkey = None

        from_platform_draft = bool(entry.get("from_platform_draft", False))
        approved_at = entry.get("approved_at")
        platform_quality_weight_pct = int(entry.get("quality_weight_pct") or 0)
        effective_quality_weight_pct = platform_quality_weight_pct
        effective_quality_source = "platform"
        judge_model: str | None = None
        judge_total_score: int | None = None
        judge_dimensions: dict[str, dict[str, Any]] | None = None
        story_review_flag: str | None = None

        log_has_art = bool(entry.get("has_required_art", False))
        can_earn_emissions = (not is_official) and bool(miner_hotkey)

        checker_ok = False
        qualified_chapters = 0
        checker_has_art = log_has_art

        local_file: Path | None = None
        if stories_dir is not None and slug:
            candidate = stories_dir / f"{slug}.story.json"
            if candidate.exists():
                local_file = candidate

        story_payload: dict[str, Any] | None = None
        if local_file is not None:
            raw_loaded = json.loads(local_file.read_text(encoding="utf-8"))
            if isinstance(raw_loaded, dict) and isinstance(raw_loaded.get("story"), dict):
                story_payload = raw_loaded["story"]
            elif isinstance(raw_loaded, dict):
                story_payload = raw_loaded
        elif base_url and entry.get("story_file_path"):
            story_url = f"{base_url}{entry['story_file_path']}"
            envelope = _http_get_json(story_url)
            story_payload = envelope.get("story") if isinstance(envelope.get("story"), dict) else envelope

        if story_payload is not None:
            expected_hash = str(entry.get("content_hash") or "").strip().lower()
            # Always recompute SHA-256 locally over canonical JSON — NEVER trust envelope['content_hash']
            recomputed_hash = compute_payload_commitment(story_payload)
            if expected_hash and expected_hash != recomputed_hash:
                checker_ok = False
                qualified_chapters = 0
            else:
                if can_earn_emissions:
                    chk = run_story_checker(story_payload, checker_cli=checker_cli)
                    checker_ok = chk.ok
                    qualified_chapters = chk.qualified_chapters
                    checker_has_art = log_has_art and chk.has_required_art
                    if chk.ok:
                        fingerprints.append(build_story_fingerprint(wid, story_payload))
                        priority_entries.append((1, str(approved_at or "9999"), wid))

                        if quality_source == "judge":
                            if (
                                qualified_chapters >= MIN_QUALIFIED_CHAPTERS
                                and (not from_platform_draft)
                                and checker_has_art
                            ):
                                eval_res = evaluate_story_quality(
                                    story_payload,
                                    content_hash=recomputed_hash,
                                    platform_quality_weight_pct=platform_quality_weight_pct,
                                    client=judge_client,
                                    cache=judge_cache,
                                )
                                effective_quality_weight_pct = eval_res.quality_weight_pct
                                effective_quality_source = eval_res.quality_source
                                judge_model = eval_res.judge_model
                                judge_total_score = eval_res.total_score
                                if eval_res.dimensions is not None:
                                    judge_dimensions = {
                                        k: {
                                            "score": eval_res.dimensions[k].score,
                                            "rationale": eval_res.dimensions[k].rationale,
                                        }
                                        for k in DIMENSION_KEYS
                                        if k in eval_res.dimensions
                                    }
                                story_review_flag = _merge_review_flags(
                                    story_review_flag, eval_res.review_flag
                                )
                            else:
                                # Still screen ineligible spam for prompt injection at zero API cost
                                if detect_judge_injection(story_payload) is not None:
                                    effective_quality_weight_pct = 0
                                    effective_quality_source = "injection_rule"
                                    judge_total_score = 0
                                    story_review_flag = _merge_review_flags(
                                        story_review_flag, "judge_injection"
                                    )
                else:
                    # Official benchmarks & unbound stories STILL enter the catalogue dedup corpus
                    # (with official benchmarks taking top priority 0) so cloning an official story
                    # like After Leifeng Pagoda is caught, while scoring.py still assigns 0 emissions.
                    fingerprints.append(build_story_fingerprint(wid, story_payload))
                    priority_entries.append((0 if is_official else 1, str(approved_at or "9999"), wid))
        elif not can_earn_emissions:
            # Offline fixture without story file on disk: official/unbound story earns 0 anyway
            pass
        elif trust_fixture_chapters:
            # Offline math-only reproducibility fixture mode (no .story.json payload present)
            checker_ok = bool(entry.get("checker_ok", True))
            qualified_chapters = int(entry.get("qualified_chapters") or 0)
            checker_has_art = log_has_art
            if quality_source == "judge":
                effective_quality_source = "platform_fallback"
        else:
            raise RuntimeError(
                f"Cannot verify story '{slug}' ({wid}): provide --api-url, --stories-dir, "
                "or --trust-fixture-chapters for offline fixture scoring."
            )

        verified[wid] = VerifiedStoryInfo(
            world_id=wid,
            slug=slug,
            miner_hotkey=miner_hotkey,
            is_official=is_official,
            from_platform_draft=from_platform_draft,
            approved_at=approved_at,
            quality_weight_pct=effective_quality_weight_pct,
            has_required_art=checker_has_art,
            checker_ok=checker_ok,
            qualified_chapters=qualified_chapters,
            review_flag=story_review_flag,
            platform_quality_weight_pct=platform_quality_weight_pct,
            quality_source=effective_quality_source,
            judge_model=judge_model,
            judge_total_score=judge_total_score,
            judge_dimensions=judge_dimensions,
        )

    # Apply deterministic catalogue-wide clone/skeleton deduplication across ALL stories (including official benchmarks)
    if fingerprints:
        ordered_ids = [wid for _, _, wid in sorted(priority_entries)]
        dedup_res = analyze_duplicate_worlds(fingerprints, priority_order=ordered_ids)
        for dup_wid, dup_reason in dedup_res.duplicates.items():
            verified[dup_wid] = replace(verified[dup_wid], duplicate_reason=dup_reason)
        for rev_wid, rev_reason in dedup_res.review_flags.items():
            prev = verified[rev_wid]
            verified[rev_wid] = replace(
                prev,
                review_flag=_merge_review_flags(prev.review_flag, rev_reason),
            )

    return verified


def evaluate_signed_daily_log(
    signed_doc: dict[str, Any],
    *,
    expected_owner_hotkey: str | None = None,
    api_url: str | None = None,
    stories_dir: Path | None = None,
    trust_fixture_chapters: bool = False,
    market: MarketParams | None = None,
    checker_cli: Path = DEFAULT_CHECKER_CLI,
    quality_source: str = "judge",
    judge_client: JudgeLLMClient | None = None,
    judge_cache: JudgeCache | None = None,
) -> ScoringResult:
    """Verify sr25519 signature + commitment, run story checker + Rubric v1 judge, and score in pure integer math."""
    ok, detail = verify_signed_daily_log(
        signed_doc, expected_owner_hotkey=expected_owner_hotkey
    )
    if not ok:
        raise ValueError(f"Daily log verification failed: {detail}")

    commitment_sha256 = detail
    payload = signed_doc["payload"]
    verified = verify_stories_for_log(
        payload,
        api_url=api_url,
        stories_dir=stories_dir,
        trust_fixture_chapters=trust_fixture_chapters,
        checker_cli=checker_cli,
        quality_source=quality_source,
        judge_client=judge_client,
        judge_cache=judge_cache,
    )
    return score_daily_log(
        payload=payload,
        verified_stories=verified,
        commitment_sha256=commitment_sha256,
        market=market,
    )


def map_weights_to_uids(
    raw_scores_by_hotkey: dict[str, int],
    hotkey_to_uid: dict[str, int],
) -> tuple[list[int], list[int], list[str]]:
    """Map scored hotkeys to registered on-chain UIDs and re-normalize to exact uint16 sum=65535."""
    registered_scores: dict[str, int] = {}
    unregistered: list[str] = []

    for hk in sorted(raw_scores_by_hotkey.keys()):
        score = int(raw_scores_by_hotkey[hk])
        if score <= 0:
            continue
        if hk in hotkey_to_uid:
            registered_scores[hk] = score
        else:
            unregistered.append(hk)

    u16_by_hk = normalize_to_u16_weights(registered_scores)
    pairs = sorted(
        ((hotkey_to_uid[hk], u16_by_hk[hk]) for hk in u16_by_hk),
        key=lambda item: item[0],
    )
    uids = [uid for uid, _ in pairs]
    weights = [w for _, w in pairs]
    return uids, weights, unregistered


async def _fetch_chain_context(
    network: str, netuid: int
) -> tuple[str, dict[str, int]]:
    import bittensor as bt

    async with bt.subtensor(_normalize_network(network)) as st:
        mg = await bt.metagraph.fetch(st, netuid, commitments=False)
        if mg is None:
            raise RuntimeError(f"NetUID {netuid} not found on network '{network}'")
        hotkey_to_uid = {n.hotkey: int(n.uid) for n in mg.neurons}
        return str(mg.owner_hotkey), hotkey_to_uid


async def _submit_weights_chain(
    *,
    network: str,
    netuid: int,
    wallet_name: str,
    wallet_hotkey: str,
    uids: list[int],
    weights_u16: list[int],
) -> Any:
    import bittensor as bt

    wallet = bt.Wallet(name=wallet_name, hotkey=wallet_hotkey)
    intent = bt.SetWeights(
        netuid=netuid,
        uids=uids,
        weights=weights_u16,
        version_key=WEIGHTS_VERSION_KEY,
    )
    async with bt.subtensor(_normalize_network(network)) as st:
        return await st.execute(intent, wallet)


def _format_result_dict(result: ScoringResult) -> dict[str, Any]:
    return {
        "scoring_version": result.scoring_version,
        "log_date": result.log_date,
        "network": result.network,
        "commitment_sha256": result.commitment_sha256,
        "weights_sha256": result.weights_sha256,
        "is_simulated_paid_data": result.is_simulated_paid_data,
        "pool_split_bp": {
            "work_bp": result.work_bp,
            "free_bp": result.free_bp,
            "n_target": N_TARGET,
        },
        "pools_scaled_1e12": {
            "e_paid": result.e_paid,
            "e_work": result.e_work,
            "e_free": result.e_free,
        },
        "totals": {
            "paid_gems": result.total_paid_gems,
            "work_points": result.total_work_points,
            "free_points": result.total_free_points,
        },
        "weights_u16": result.weights_u16,
        "weights_u16_sum": sum(result.weights_u16.values()),
        "stories": [
            {
                "world_id": b.world_id,
                "slug": b.slug,
                "miner_hotkey": b.miner_hotkey,
                "qualified_chapters": b.qualified_chapters,
                "quality_weight_pct": b.quality_weight_pct,
                "platform_quality_weight_pct": b.platform_quality_weight_pct,
                "quality_source": b.quality_source,
                "judge_model": b.judge_model,
                "judge_total_score": b.judge_total_score,
                "judge_dimensions": b.judge_dimensions,
                "paid_gems": b.paid_gems,
                "free_completions": b.free_completions,
                "work_points": b.work_points,
                "total_score": b.total_score,
                "work_ineligible_reason": b.work_ineligible_reason,
                "review_flag": b.review_flag,
            }
            for b in result.story_breakdowns
        ],
    }


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="twindream-validator",
        description="TwinDream Bittensor Subnet Validator — sr25519 log verifier, TS story checker, and pure-integer weight setter.",
    )
    source = p.add_mutually_exclusive_group(required=True)
    source.add_argument("--api-url", help="Base URL of TwinDream platform (e.g. https://twindream.app)")
    source.add_argument("--offline-log", type=Path, help="Path to a signed daily log JSON file")

    p.add_argument("--date", help="UTC date YYYY-MM-DD to fetch from --api-url (defaults to yesterday UTC frozen log)")
    p.add_argument("--stories-dir", type=Path, help="Optional local directory of <slug>.story.json files for offline checking")
    p.add_argument(
        "--trust-fixture-chapters",
        action="store_true",
        help="Offline fixture mode only: trust qualified_chapters in fixture JSON instead of invoking TS checker",
    )
    p.add_argument("--network", default="test", help="Bittensor network: test | local | finney | ws://...")
    p.add_argument("--netuid", type=int, help="On-chain Bittensor subnet NetUID (required for --set-weights)")
    p.add_argument("--owner-hotkey", help="Expected subnet owner SS58 hotkey (auto-queried from chain if --netuid is set)")
    p.add_argument("--wallet-name", default="default", help="Bittensor validator wallet name")
    p.add_argument("--wallet-hotkey", default="default", help="Bittensor validator hotkey name")
    p.add_argument("--set-weights", action="store_true", help="Submit exact uint16 weights on-chain (off by default: dry-run)")
    p.add_argument("--loop", action="store_true", help="Run continuously in daemon mode, refreshing weights every --interval-seconds")
    p.add_argument(
        "--interval-seconds",
        type=int,
        default=2400,
        help="Sleep interval between --loop cycles in seconds (default: 2400 = 40m, safely > 20m rate limit and < 16.7h activity cutoff)",
    )
    p.add_argument(
        "--max-iterations",
        type=int,
        default=0,
        help="Optional maximum iterations in --loop mode (0 = run indefinitely)",
    )
    p.add_argument("--json", action="store_true", dest="json_output", help="Emit machine-readable JSON output")

    # Validator-side Story Quality Judge options (Scoring v3)
    p.add_argument(
        "--quality-source",
        choices=("judge", "platform"),
        default="judge",
        help="Source of Work-Pool story quality weights: independent validator LLM judge ('judge', default) or log's platform value ('platform')",
    )
    p.add_argument(
        "--judge-base-url",
        default=os.environ.get("JUDGE_BASE_URL", DEFAULT_JUDGE_BASE_URL),
        help=f"OpenAI-compatible base URL for quality judge (env JUDGE_BASE_URL, default {DEFAULT_JUDGE_BASE_URL})",
    )
    p.add_argument(
        "--judge-api-key",
        default=os.environ.get("JUDGE_API_KEY", ""),
        help="API key for quality judge endpoint (env JUDGE_API_KEY; falls back to cache/platform if unset)",
    )
    p.add_argument(
        "--judge-model",
        default=os.environ.get("JUDGE_MODEL", DEFAULT_JUDGE_MODEL),
        help=f"Model ID for quality judge (env JUDGE_MODEL, default {DEFAULT_JUDGE_MODEL})",
    )
    p.add_argument(
        "--judge-cache",
        type=Path,
        default=None,
        help="Optional path to local JSON cache for quality judge results (env JUDGE_CACHE_PATH)",
    )

    # Optional integer-only Paid Pool conversion parameters (0 = Paid Pool rolls into Work Pool)
    p.add_argument("--microusd-per-gem", type=int, default=10_000, help="Integer micro-USD per paid gem (default 10000 = $0.01)")
    p.add_argument("--alpha-7d-microusd", type=int, default=0, help="7-day avg Alpha price in micro-USD (0 disables Paid Pool)")
    p.add_argument("--alpha-spot-microusd", type=int, default=0, help="Spot Alpha price in micro-USD")
    p.add_argument("--daily-emissions-alpha-micro", type=int, default=0, help="Daily miner Alpha emissions in micro-Alpha")
    return p


def run_once(args: argparse.Namespace) -> dict[str, Any]:
    """Execute one full verification (+ optional on-chain SetWeights) cycle."""
    expected_owner = args.owner_hotkey
    hotkey_to_uid: dict[str, int] = {}

    if args.netuid is not None and (args.set_weights or not expected_owner):
        chain_owner, hotkey_to_uid = asyncio.run(
            _fetch_chain_context(args.network, args.netuid)
        )
        if not expected_owner:
            expected_owner = chain_owner

    if args.offline_log is not None:
        signed_doc = json.loads(args.offline_log.read_text(encoding="utf-8"))
    else:
        base = args.api_url.rstrip("/")
        target_date = args.date or (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
        signed_doc = _http_get_json(f"{base}/api/subnet/daily-log?date={target_date}")

    market = MarketParams(
        microusd_per_paid_gem=args.microusd_per_gem,
        alpha_price_7d_microusd=args.alpha_7d_microusd,
        alpha_price_spot_microusd=args.alpha_spot_microusd,
        daily_emissions_alpha_micro=args.daily_emissions_alpha_micro,
    )

    judge_client: OpenAICompatibleJudgeClient | None = None
    judge_cache: JudgeCache | None = None
    if args.quality_source == "judge":
        judge_client = OpenAICompatibleJudgeClient(
            base_url=args.judge_base_url,
            api_key=args.judge_api_key,
            model=args.judge_model,
        )
        judge_cache = JudgeCache(args.judge_cache)

    result = evaluate_signed_daily_log(
        signed_doc,
        expected_owner_hotkey=expected_owner,
        api_url=args.api_url,
        stories_dir=args.stories_dir,
        trust_fixture_chapters=args.trust_fixture_chapters,
        market=market,
        quality_source=args.quality_source,
        judge_client=judge_client,
        judge_cache=judge_cache,
    )

    out = _format_result_dict(result)

    if args.set_weights:
        if args.netuid is None:
            raise SystemExit("--set-weights requires --netuid")
        if not hotkey_to_uid:
            _, hotkey_to_uid = asyncio.run(_fetch_chain_context(args.network, args.netuid))
        uids, u16_weights, unregistered = map_weights_to_uids(
            result.raw_scores_by_hotkey, hotkey_to_uid
        )
        if not uids:
            raise SystemExit("No scored miner hotkeys are registered on the target NetUID.")
        ext_res = asyncio.run(
            _submit_weights_chain(
                network=args.network,
                netuid=args.netuid,
                wallet_name=args.wallet_name,
                wallet_hotkey=args.wallet_hotkey,
                uids=uids,
                weights_u16=u16_weights,
            )
        )
        out["chain_submission"] = {
            "network": args.network,
            "netuid": args.netuid,
            "uids": uids,
            "weights_u16": u16_weights,
            "unregistered_hotkeys": unregistered,
            "result": str(ext_res),
        }

    if args.json_output:
        print(json.dumps(out, indent=2, sort_keys=True), flush=True)
    else:
        ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
        print(
            f"[{ts}] TwinDream Subnet Validator (scoring v{result.scoring_version}) — "
            f"{result.log_date} ({result.network})",
            flush=True,
        )
        print(f"  Scoring Version  : v{result.scoring_version} (SCORING_VERSION={SCORING_VERSION})", flush=True)
        print(f"  sr25519 signature: VERIFIED (commitment={result.commitment_sha256[:16]}...)", flush=True)
        if result.is_simulated_paid_data:
            print("  NOTE: Log is marked is_simulated_paid_data=true (test/demo fixture, not live revenue)", flush=True)
        print(f"  Weights SHA-256  : {result.weights_sha256}", flush=True)
        print(
            f"  Pools (1e12=100%): paid={result.e_paid} work={result.e_work} free={result.e_free} "
            f"(split work={result.work_bp}bp / free={result.free_bp}bp, C={result.total_free_points}/{N_TARGET})",
            flush=True,
        )
        print(f"  Scored Hotkeys   : {len(result.weights_u16)} (sum u16={sum(result.weights_u16.values())})", flush=True)
        for hk, w in result.weights_u16.items():
            pct_bp = (w * 10000) // 65535
            print(f"    {hk} -> u16={w} ({pct_bp // 100}.{pct_bp % 100:02d}%)", flush=True)
        if result.story_breakdowns:
            print(f"  Story Quality    : {len(result.story_breakdowns)} candidate stories (--quality-source={args.quality_source})", flush=True)
            for b in result.story_breakdowns:
                score_tag = (
                    f"{b.judge_total_score}/20"
                    if b.judge_total_score is not None
                    else "n/a"
                )
                model_tag = (
                    "not_called"
                    if b.quality_source == "injection_rule"
                    else (b.judge_model or "n/a")
                )
                extra_flags: list[str] = []
                if b.work_ineligible_reason:
                    extra_flags.append(f"ineligible={b.work_ineligible_reason}")
                if b.review_flag:
                    extra_flags.append(f"review_flag={b.review_flag}")
                flag_suffix = f" [{' | '.join(extra_flags)}]" if extra_flags else ""
                print(
                    f"    - {b.slug} ({b.qualified_chapters} ch): quality={b.quality_weight_pct}% "
                    f"(platform={b.platform_quality_weight_pct}%, source={b.quality_source}, "
                    f"model={model_tag}, rubric_total={score_tag}, work_pts={b.work_points}){flag_suffix}",
                    flush=True,
                )
                if b.judge_dimensions:
                    for dim_key in DIMENSION_KEYS:
                        dim = b.judge_dimensions.get(dim_key)
                        if dim:
                            print(
                                f"        * {dim_key}: {dim['score']}/4 — {dim['rationale']}",
                                flush=True,
                            )
        if args.set_weights:
            cs = out.get("chain_submission", {})
            print(
                f"  Mode             : SUBMITTED ON-CHAIN (network={cs.get('network')} netuid={cs.get('netuid')} "
                f"uids={cs.get('uids')} weights={cs.get('weights_u16')})",
                flush=True,
            )
            print(f"  Chain Result     : {cs.get('result')}", flush=True)
        else:
            print("  Mode             : DRY-RUN (pass --set-weights --netuid <N> to submit on-chain)", flush=True)

    return out


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)

    if not args.loop:
        run_once(args)
        return 0

    interval = max(0, int(args.interval_seconds))
    max_iters = max(0, int(args.max_iterations))
    iteration = 0

    try:
        while True:
            iteration += 1
            try:
                run_once(args)
            except KeyboardInterrupt:
                raise
            except Exception as exc:
                ts = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
                print(
                    f"[{ts}] [WARN] Validator cycle #{iteration} failed ({type(exc).__name__}: {exc}); "
                    f"will retry in {interval}s",
                    file=sys.stderr,
                    flush=True,
                )

            if max_iters > 0 and iteration >= max_iters:
                break
            if interval > 0:
                time.sleep(interval)
    except KeyboardInterrupt:
        print("\nValidator loop stopped cleanly by user.", flush=True)

    return 0


if __name__ == "__main__":
    sys.exit(main())
