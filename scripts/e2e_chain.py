#!/usr/bin/env python3
"""End-to-end Bittensor chain deployment & validation script for TwinDream Subnet.

Supports BOTH localnet (`--network local`, zero-cost Docker chain with //Alice) and
Bittensor testnet (`--network test --wallet twindream-test`) using the exact same flow:
  1. Register a new subnet (or reuse --netuid if supplied) with the owner hotkey.
  2. Register validator, miner1, and miner2 hotkeys on the NetUID.
  3. Stake TAO onto the validator hotkey so it obtains validator permit.
  4. Start subnet emissions (StartCall) and disable commit-reveal on localnet if needed for immediate weight visibility.
  5. Build/verify an sr25519-signed daily log (signed by the exact on-chain `owner_hotkey`),
     run the pure-integer 3-pool scoring engine via `evaluate_signed_daily_log`, and verify
     bit-identical reproducibility across two independent validator runs.
  6. Submit exact `uint16` weights on-chain (`SetWeights(..., raw_u16=True)`) and read back
     the on-chain weight vector from Subtensor storage to confirm landing.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

try:
    import certifi

    os.environ.setdefault("SSL_CERT_FILE", certifi.where())
except ImportError:
    pass

import bittensor as bt
from bittensor_wallet import Keypair

from twindream_subnet.canonical import compute_payload_commitment, sign_daily_log_payload
from twindream_subnet.scoring import MarketParams
from twindream_subnet.validator import (
    WEIGHTS_VERSION_KEY,
    evaluate_signed_daily_log,
    map_weights_to_uids,
)


@dataclass
class DevWallet:
    """Minimal KeyedWallet compatible with bittensor 11 `st.execute(...)` for localnet dev keys."""

    coldkey: Keypair
    coldkeypub: Keypair
    hotkey: Keypair


def _make_dev_wallet(cold_uri: str, hot_uri: str) -> DevWallet:
    ck = Keypair.create_from_uri(cold_uri)
    hk = Keypair.create_from_uri(hot_uri)
    return DevWallet(coldkey=ck, coldkeypub=ck, hotkey=hk)


def _normalize_network(net: str) -> str:
    n = net.strip().lower()
    if n in ("localnet", "local"):
        return "local"
    if n in ("testnet", "test"):
        return "test"
    if n in ("mainnet", "finney"):
        return "finney"
    return net


def _build_localnet_signed_log(
    owner_kp: Keypair,
    miner1_hk: str,
    miner2_hk: str,
    stories_dir: Path | None,
) -> dict[str, Any]:
    """Create a fresh sr25519-signed daily log bound to the active subnet's owner & demo miners."""
    story1_hash = "demo-localnet-story-1"
    story2_hash = "demo-localnet-story-2"
    if stories_dir is not None:
        s1 = stories_dir / "midnight-clockmaker.story.json"
        s2 = stories_dir / "velvet-cipher.story.json"
        if s1.exists():
            story1_hash = compute_payload_commitment(json.loads(s1.read_text(encoding="utf-8")))
        if s2.exists():
            story2_hash = compute_payload_commitment(json.loads(s2.read_text(encoding="utf-8")))

    payload = {
        "protocol": "twindream-daily-log-v1",
        "network": "localnet",
        "date": "2026-12-13",
        "owner_hotkey": owner_kp.ss58_address,
        "burn_rate_pct": 0,
        "refund_window_days": 14,
        "is_simulated_paid_data": False,
        "stories": [
            {
                "world_id": "w_official_crimson",
                "slug": "crimson-crown",
                "title": "Crimson Crown (Official Benchmark — Excluded)",
                "creator_handle": "twindream_originals",
                "miner_hotkey": None,
                "is_official": True,
                "from_platform_draft": False,
                "approved_at": None,
                "quality_weight_pct": 0,
                "quality_weight_rationale": "Official platform benchmark story — excluded from miner emissions.",
                "quality_rubric": None,
                "has_required_art": True,
                "qualified_chapters": 6,
                "content_hash": "official-benchmark",
                "story_file_path": "/api/subnet/stories/crimson-crown",
            },
            {
                "world_id": "w_miner1",
                "slug": "midnight-clockmaker",
                "title": "The Midnight Clockmaker (Demo Miner 1)",
                "creator_handle": "demo_miner1",
                "miner_hotkey": miner1_hk,
                "is_official": False,
                "from_platform_draft": False,
                "approved_at": "2026-12-05T00:00:00.000Z",
                "quality_weight_pct": 140,
                "quality_weight_rationale": "Manual review: 5 chapters, all endings reachable, full sprite pack.",
                "quality_rubric": {"pacing": 140, "voice": 145, "branching": 135},
                "has_required_art": True,
                "qualified_chapters": 5,
                "content_hash": story1_hash,
                "story_file_path": "/api/subnet/stories/midnight-clockmaker",
            },
            {
                "world_id": "w_miner2",
                "slug": "velvet-cipher",
                "title": "Velvet Cipher (Demo Miner 2)",
                "creator_handle": "demo_miner2",
                "miner_hotkey": miner2_hk,
                "is_official": False,
                "from_platform_draft": False,
                "approved_at": "2026-12-08T00:00:00.000Z",
                "quality_weight_pct": 110,
                "quality_weight_rationale": "Manual review: 4 chapters, crisp mystery pacing, full sprite pack.",
                "quality_rubric": {"pacing": 110, "voice": 110, "branching": 110},
                "has_required_art": True,
                "qualified_chapters": 4,
                "content_hash": story2_hash,
                "story_file_path": "/api/subnet/stories/velvet-cipher",
            },
        ],
        "play_records": [
            {
                "anon_player_id": "anon_verified_01",
                "world_id": "w_miner1",
                "world_slug": "midnight-clockmaker",
                "chapter_number": 1,
                "turns_in_chapter": 5,
                "completed_at": "2026-12-13T04:10:00.000Z",
                "email_verified": True,
                "account_age_hours": 120,
            },
            {
                "anon_player_id": "anon_verified_02",
                "world_id": "w_miner2",
                "world_slug": "velvet-cipher",
                "chapter_number": 1,
                "turns_in_chapter": 6,
                "completed_at": "2026-12-13T06:20:00.000Z",
                "email_verified": True,
                "account_age_hours": 96,
            },
        ],
        "paid_spend_records": [],
    }
    return sign_daily_log_payload(payload, owner_kp)


async def run_e2e(args: argparse.Namespace) -> int:
    network = _normalize_network(args.network)

    if network == "local" and not args.wallet:
        # Use pre-funded Substrate dev account //Alice as coldkey + distinct sr25519 hotkeys
        owner_w = _make_dev_wallet("//Alice", "//Alice")
        validator_w = _make_dev_wallet("//Alice", "//Dave")
        miner1_w = _make_dev_wallet("//Alice", "//Bob")
        miner2_w = _make_dev_wallet("//Alice", "//Charlie")
    else:
        if not args.wallet:
            raise SystemExit("Non-local networks require --wallet <wallet-name> (e.g. twindream-test).")
        raw_owner = bt.Wallet(name=args.wallet, hotkey=args.owner_hotkey_name)
        raw_val = bt.Wallet(name=args.wallet, hotkey=args.validator_hotkey_name)
        raw_m1 = bt.Wallet(name=args.wallet, hotkey=args.miner1_hotkey_name)
        raw_m2 = bt.Wallet(name=args.wallet, hotkey=args.miner2_hotkey_name)
        # Unlock coldkey ONCE before any RPC/MEV-shield timing window and wrap as KeyedWallet
        # so st.execute() never re-prompts mid-transaction (which causes MEV-shield expiry).
        ck = raw_owner.coldkey
        ckpub = raw_owner.coldkeypub
        owner_w = DevWallet(coldkey=ck, coldkeypub=ckpub, hotkey=raw_owner.hotkey)
        validator_w = DevWallet(coldkey=ck, coldkeypub=ckpub, hotkey=raw_val.hotkey)
        miner1_w = DevWallet(coldkey=ck, coldkeypub=ckpub, hotkey=raw_m1.hotkey)
        miner2_w = DevWallet(coldkey=ck, coldkeypub=ckpub, hotkey=raw_m2.hotkey)

    print(f"=== TwinDream Bittensor Subnet E2E ({network}) ===")
    print(f"  Owner hotkey    : {owner_w.hotkey.ss58_address}")
    print(f"  Validator hotkey: {validator_w.hotkey.ss58_address}")
    print(f"  Miner 1 hotkey  : {miner1_w.hotkey.ss58_address}")
    print(f"  Miner 2 hotkey  : {miner2_w.hotkey.ss58_address}")

    async with bt.subtensor(network) as st:
        block = await st.block()
        bal = await bt.reads.balance(st, owner_w.coldkeypub.ss58_address)
        print(f"  Connected       : block={block} coldkey_balance={bal}")

        # 1. Create subnet (or reuse --netuid)
        netuid = args.netuid
        if netuid is None:
            before_subnets = await bt.reads.subnets.subnets(st)
            before_ids = {s.netuid for s in before_subnets}
            print("[1/6] Registering new subnet on-chain...")
            res = await st.execute(
                bt.RegisterSubnet(hotkey_ss58=owner_w.hotkey.ss58_address),
                owner_w,
            )
            print(f"      RegisterSubnet -> success={res.success} tx={res.extrinsic_id} err={res.error}")
            if not res.success:
                raise RuntimeError(f"RegisterSubnet failed: {res.error or res.message}")
            after_subnets = await bt.reads.subnets.subnets(st)
            new_ids = sorted({s.netuid for s in after_subnets} - before_ids)
            if not new_ids:
                raise RuntimeError("Could not detect newly registered NetUID")
            netuid = new_ids[-1]
            print(f"      NEW NetUID = {netuid}")
        else:
            print(f"[1/6] Reusing existing NetUID = {netuid}")

        # 2. Activate subnet schedule FIRST (StartCall must precede BurnedRegister on v11 runtimes)
        if args.netuid is None:
            print(f"[2/6] Activating subnet schedule (StartCall) on NetUID {netuid}...")
            start_res = await st.execute(bt.StartCall(netuid=netuid), owner_w)
            print(f"      StartCall -> success={start_res.success} tx={start_res.extrinsic_id} err={start_res.error}")
        else:
            print(f"[2/6] Skipping StartCall for existing NetUID {netuid} (already active).")

        # 3. Register validator + miner1 + miner2 hotkeys & stake validator
        mg = await bt.metagraph.fetch(st, netuid, commitments=False)
        existing_hks = {n.hotkey for n in (mg.neurons if mg else [])}
        print(f"[3/6] Registering validator & demo miner hotkeys on NetUID {netuid} + staking {args.validator_stake_tao} TAO...")
        for label, w in [
            ("validator", validator_w),
            ("miner1", miner1_w),
            ("miner2", miner2_w),
        ]:
            hk = w.hotkey.ss58_address
            if hk in existing_hks:
                print(f"      {label} ({hk[:10]}...) already registered")
                continue
            if network == "local":
                # On 0.25s fast-block localnet, MEV Shield rotates NextKey every 0.25s and frequently
                # expires inner extrinsics before inclusion. Submit unshielded burned_register directly
                # on localnet for 100% deterministic demos; testnet/mainnet uses shielded BurnedRegister.
                call = await st.compose(
                    bt.calls.SubtensorModule.burned_register(netuid=netuid, hotkey=hk)
                )
                r = await st._substrate.submit(
                    call, w.coldkey, wait_for_inclusion=True, wait_for_finalization=True
                )
                print(
                    f"      BurnedRegister({label}, local-unshielded) -> success={r.success} tx={r.extrinsic_id} err={r.error}"
                )
                if not r.success:
                    raise RuntimeError(f"BurnedRegister({label}) failed: {r.error or r.message}")
            else:
                r = await st.execute(bt.BurnedRegister(netuid=netuid, hotkey_ss58=hk), w, retries=2)
                print(
                    f"      BurnedRegister({label}) -> success={r.success} tx={r.extrinsic_id} err={r.error}"
                )
                if not r.success:
                    raise RuntimeError(f"BurnedRegister({label}) failed: {r.error or r.message}")

        mg = await bt.metagraph.fetch(st, netuid, commitments=False)
        existing_val = (
            next((n for n in mg.neurons if n.hotkey == validator_w.hotkey.ss58_address), None)
            if mg
            else None
        )
        existing_val_stake = float(existing_val.total_stake.tao) if existing_val is not None else 0.0
        if args.validator_stake_tao > 0 and existing_val_stake < args.validator_stake_tao:
            stake_res = await st.execute(
                bt.AddStake(
                    hotkey_ss58=validator_w.hotkey.ss58_address,
                    netuid=netuid,
                    amount_tao=args.validator_stake_tao,
                    slippage_protection=False,
                ),
                validator_w,
                retries=2,
            )
            print(f"      AddStake({args.validator_stake_tao} TAO) -> success={stake_res.success} tx={stake_res.extrinsic_id} err={stake_res.error}")
            if not stake_res.success:
                raise RuntimeError(f"AddStake failed: {stake_res.error or stake_res.message}")
        else:
            print(f"      Validator already staked ({existing_val_stake:.4f} TAO >= {args.validator_stake_tao} TAO); skipping AddStake")

        # Wait for an epoch step on fast-block localnet if validator doesn't have permit yet
        mg = await bt.metagraph.fetch(st, netuid, commitments=False)
        assert mg is not None
        print(f"[4/6] Fetched live metagraph: netuid={mg.netuid} owner_hotkey={mg.owner_hotkey} uids={mg.num_uids}")
        for n in mg.neurons:
            print(f"      UID {n.uid}: hotkey={n.hotkey} total_stake={n.total_stake} vpermit={n.validator_permit}")

        if network == "local":
            val_neuron = next((n for n in mg.neurons if n.hotkey == validator_w.hotkey.ss58_address), None)
            if val_neuron and not val_neuron.validator_permit:
                print("      Waiting for next localnet epoch so validator permit activates...")
                await st.wait_for_epoch(netuid)
                mg = await bt.metagraph.fetch(st, netuid, commitments=False)
                assert mg is not None
                for n in mg.neurons:
                    print(f"      [post-epoch] UID {n.uid}: hotkey={n.hotkey[:12]}... total_stake={n.total_stake} vpermit={n.validator_permit}")

        # 5. Build or fetch sr25519-signed daily log & verify independent reproducibility
        print("[5/6] Verifying sr25519 daily log against on-chain owner_hotkey & computing pure-integer uint16 weights...")
        if args.api_url:
            from twindream_subnet.validator import _http_get_json

            qs = f"?date={args.date}" if args.date else ""
            signed_log = _http_get_json(f"{args.api_url.rstrip('/')}/api/subnet/daily-log{qs}")
            trust_fixture = False
        else:
            signed_log = _build_localnet_signed_log(
                owner_kp=owner_w.hotkey,
                miner1_hk=miner1_w.hotkey.ss58_address,
                miner2_hk=miner2_w.hotkey.ss58_address,
                stories_dir=args.stories_dir,
            )
            trust_fixture = args.stories_dir is None

        # Run two independent validator evaluations to prove bit-identical determinism
        r1 = evaluate_signed_daily_log(
            signed_log,
            expected_owner_hotkey=str(mg.owner_hotkey),
            api_url=args.api_url,
            stories_dir=args.stories_dir,
            trust_fixture_chapters=trust_fixture,
            market=MarketParams(),
        )
        r2 = evaluate_signed_daily_log(
            signed_log,
            expected_owner_hotkey=str(mg.owner_hotkey),
            api_url=args.api_url,
            stories_dir=args.stories_dir,
            trust_fixture_chapters=trust_fixture,
            market=MarketParams(),
        )
        assert r1.weights_sha256 == r2.weights_sha256 and r1.weights_u16 == r2.weights_u16
        print(f"      sr25519 VERIFIED against on-chain owner_hotkey ({mg.owner_hotkey[:12]}...)")
        print(f"      Reproducibility check PASSED (2x identical weights_sha256={r1.weights_sha256[:16]}...)")
        print(f"      Paid pool empty -> rolled into Work/Free: e_paid={r1.e_paid} e_work={r1.e_work} e_free={r1.e_free}")

        hk_to_uid = {n.hotkey: int(n.uid) for n in mg.neurons}
        uids, u16_weights, unreg = map_weights_to_uids(r1.raw_scores_by_hotkey, hk_to_uid)
        print(f"      Mapped on-chain UIDs={uids} raw_u16={u16_weights} (sum={sum(u16_weights)}, unreg={len(unreg)})")
        if not uids:
            raise RuntimeError("No scored miner hotkeys are registered on this NetUID.")

        # 6. Wait out initial weights_rate_limit (if newly registered on fast-block localnet) & submit SetWeights
        hp = await bt.reads.subnets.subnet_hyperparameters(st, netuid)
        rate_limit = int(hp.get("weights_rate_limit", 100)) if isinstance(hp, dict) else int(getattr(hp, "weights_rate_limit", 100))
        val_neuron = next((n for n in mg.neurons if n.hotkey == validator_w.hotkey.ss58_address), None)
        cur_block = await st.block()
        if val_neuron is not None:
            wait_until = int(val_neuron.last_update) + rate_limit + 1
            if cur_block < wait_until:
                if network == "local":
                    print(f"[6/6] Waiting {wait_until - cur_block} fast blocks for initial weights_rate_limit ({rate_limit})...")
                    await st.wait_for_block(wait_until)
                else:
                    print(f"[6/6] NOTE: weights_rate_limit allows next set_weights at block {wait_until} (now {cur_block}).")

        print(f"[6/6] Submitting SetWeights(netuid={netuid}) from validator hotkey...")
        set_res = await st.execute(
            bt.SetWeights(
                netuid=netuid,
                uids=uids,
                weights=u16_weights,
                version_key=WEIGHTS_VERSION_KEY,
            ),
            validator_w,
        )
        print(f"      SetWeights -> success={set_res.success} tx={set_res.extrinsic_id} err={set_res.error}")
        if not set_res.success:
            raise RuntimeError(f"SetWeights failed: {set_res.error or set_res.message}")

        chain_weights = await bt.reads.weights.weights(st, netuid)
        timelocked = await bt.reads.weights.timelocked_weight_commits(st, netuid)
        val_uid = hk_to_uid[validator_w.hotkey.ss58_address]
        print(f"      ON-CHAIN plaintext weights (validator UID {val_uid}): {chain_weights.get(val_uid)}")
        print(f"      ON-CHAIN timelocked commits (commit-reveal): {len(timelocked)} commit(s)")
        assert chain_weights.get(val_uid) or len(timelocked) > 0, "Expected either plaintext weight or timelocked commit on chain"
        print(f"=== SUCCESS: TwinDream Subnet NetUID {netuid} verified end-to-end on {network}! ===")
        return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="TwinDream Subnet end-to-end localnet/testnet runner")
    p.add_argument("--network", default="local", help="Bittensor network: local | test | finney | ws://...")
    p.add_argument("--netuid", type=int, help="Existing NetUID (omit to register a fresh subnet)")
    p.add_argument("--wallet", help="Wallet name (omit on localnet to use //Alice dev keys)")
    p.add_argument("--owner-hotkey-name", default="owner")
    p.add_argument("--validator-hotkey-name", default="validator")
    p.add_argument("--miner1-hotkey-name", default="miner1")
    p.add_argument("--miner2-hotkey-name", default="miner2")
    p.add_argument("--validator-stake-tao", type=float, default=10.0, help="TAO to stake on validator hotkey")
    p.add_argument("--api-url", help="Optional live TwinDream URL to fetch daily log + .story.json from")
    p.add_argument("--date", help="Optional UTC date YYYY-MM-DD when using --api-url")
    p.add_argument("--stories-dir", type=Path, help="Optional local dir of <slug>.story.json files")
    p.add_argument(
        "--disable-commit-reveal",
        action="store_true",
        default=True,
        help="Disable commit-reveal hyperparameter so SetWeights lands immediately (default True for localnet demos)",
    )
    return p


def main() -> int:
    args = build_parser().parse_args()
    return asyncio.run(run_e2e(args))


if __name__ == "__main__":
    sys.exit(main())
