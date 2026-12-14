"""TwinDream Bittensor Subnet Miner CLI.

Provides two creator/miner utilities:
1. `twindream-miner check <story.json>` — runs the exact same bundled TypeScript story
   checker that validators run, verifying reachability, art pack, and qualified chapters
   before submitting a story.
2. `twindream-miner sign-bind` — signs a TwinDream creator-hotkey ownership challenge
   using ONLY the miner's Bittensor sr25519 hotkey (never accesses coldkey).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from bittensor_wallet import Keypair, Wallet

from .canonical import build_hotkey_bind_message
from .checker_bridge import run_story_checker
from .scoring import MIN_QUALIFIED_CHAPTERS


def _cmd_check(args: argparse.Namespace) -> int:
    story_path = Path(args.story_file)
    if not story_path.exists():
        print(f"File not found: {story_path}", file=sys.stderr)
        return 2

    res = run_story_checker(story_path)
    out = {
        "file": str(story_path),
        "ok": res.ok,
        "qualified_chapters": res.qualified_chapters,
        "min_qualified_chapters": MIN_QUALIFIED_CHAPTERS,
        "subnet_work_eligible_chapters": res.ok and res.qualified_chapters >= MIN_QUALIFIED_CHAPTERS,
        "total_chapters": res.total_chapters,
        "reachable_endings": res.reachable_endings,
        "total_endings": res.total_endings,
        "has_required_art": res.has_required_art,
        "error_count": len(res.errors),
        "warning_count": len(res.warnings),
        "errors": list(res.errors),
        "warnings": list(res.warnings),
    }

    if args.json_output:
        print(json.dumps(out, indent=2))
    else:
        status = "PASS" if res.ok else "FAIL"
        print(f"[{status}] {story_path.name}")
        print(
            f"  Qualified chapters : {res.qualified_chapters}/{res.total_chapters} "
            f"(min {MIN_QUALIFIED_CHAPTERS} for subnet scoring)"
        )
        print(f"  Reachable endings  : {res.reachable_endings}/{res.total_endings}")
        print(f"  Required art pack  : {'YES' if res.has_required_art else 'NO (need cover + >=3 sprites)'}")
        if res.errors:
            print(f"  Errors ({len(res.errors)}):")
            for err in res.errors[:10]:
                loc = err.get("where") or err.get("code") or "story"
                print(f"    - [{loc}] {err.get('message')}")
        if res.warnings:
            print(f"  Warnings ({len(res.warnings)}):")
            for warn in res.warnings[:10]:
                loc = warn.get("where") or warn.get("code") or "story"
                print(f"    - [{loc}] {warn.get('message')}")

    return 0 if res.ok else 1


def _cmd_sign_bind(args: argparse.Namespace) -> int:
    if args.dev_uri:
        # Local/dev testing only (e.g. //Bob)
        kp = Keypair.create_from_uri(args.dev_uri)
    else:
        # Production path: loads ONLY the hotkey file, never touches coldkey
        wallet = Wallet(name=args.wallet_name, hotkey=args.wallet_hotkey)
        kp = wallet.hotkey

    hotkey_ss58 = kp.ss58_address
    msg = build_hotkey_bind_message(
        network=args.network,
        handle=args.handle,
        hotkey=hotkey_ss58,
        nonce=args.nonce,
    )
    sig_hex = "0x" + kp.sign(msg.encode("utf-8")).hex()
    print(
        json.dumps(
            {
                "network": args.network,
                "handle": args.handle,
                "hotkey": hotkey_ss58,
                "nonce": args.nonce,
                "message": msg,
                "signatureHex": sig_hex,
            },
            indent=2,
        )
    )
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="twindream-miner",
        description="TwinDream Bittensor Subnet Miner CLI — story checker and sr25519 hotkey binding.",
    )
    sub = p.add_subparsers(dest="command", required=True)

    p_check = sub.add_parser("check", help="Validate a local .story.json with the canonical TypeScript checker")
    p_check.add_argument("story_file", help="Path to .story.json")
    p_check.add_argument("--json", action="store_true", dest="json_output", help="Emit JSON output")
    p_check.set_defaults(func=_cmd_check)

    p_bind = sub.add_parser("sign-bind", help="Sign a creator hotkey-binding challenge with your Bittensor sr25519 hotkey")
    p_bind.add_argument("--wallet-name", default="default", help="Bittensor wallet name")
    p_bind.add_argument("--wallet-hotkey", default="default", help="Bittensor hotkey name (coldkey is never loaded)")
    p_bind.add_argument("--dev-uri", help="Optional Substrate dev URI (e.g. //Bob) for local testing")
    p_bind.add_argument("--network", default="testnet", choices=["testnet", "mainnet", "localnet"])
    p_bind.add_argument("--handle", required=True, help="TwinDream creator handle")
    p_bind.add_argument("--nonce", required=True, help="Challenge nonce returned by POST /api/subnet/miner/bind-challenge")
    p_bind.set_defaults(func=_cmd_sign_bind)

    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
