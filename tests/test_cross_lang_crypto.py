"""Cross-language Node <-> Python sr25519 verification, TS checker bridge, and validator reproducibility tests."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest
from bittensor_wallet import Keypair

from twindream_subnet.canonical import (
    build_hotkey_bind_message,
    sign_daily_log_payload,
    verify_signed_daily_log,
)
from twindream_subnet.checker_bridge import run_story_checker
from twindream_subnet.validator import evaluate_signed_daily_log

REPO_ROOT = Path(__file__).resolve().parent.parent
FIXTURE_LOG = REPO_ROOT / "fixtures" / "sample_daily_log.json"
TWINDREAM_MAIN_REPO = REPO_ROOT.parent / "twindream"


def test_signed_fixture_reproducibility_and_tamper_rejection():
    assert FIXTURE_LOG.exists(), f"Missing fixture {FIXTURE_LOG}"
    doc = json.loads(FIXTURE_LOG.read_text(encoding="utf-8"))

    # Run evaluator twice independently -> bit-identical weights and weights_sha256
    r1 = evaluate_signed_daily_log(doc, trust_fixture_chapters=True)
    r2 = evaluate_signed_daily_log(doc, trust_fixture_chapters=True)
    assert r1.weights_u16 == r2.weights_u16
    assert r1.weights_sha256 == r2.weights_sha256
    assert sum(r1.weights_u16.values()) == 65535
    assert r1.is_simulated_paid_data is True

    # Tampering with a single field inside payload MUST fail verification
    tampered = json.loads(json.dumps(doc))
    tampered["payload"]["stories"][0]["quality_weight_pct"] = 200
    ok, reason = verify_signed_daily_log(tampered)
    assert not ok
    assert "mismatch" in reason.lower()

    # Wrong expected owner hotkey MUST fail verification
    bob = Keypair.create_from_uri("//Bob")
    ok_owner, reason_owner = verify_signed_daily_log(doc, expected_owner_hotkey=bob.ss58_address)
    assert not ok_owner
    assert "mismatch" in reason_owner.lower()


def test_sr25519_randomization_does_not_affect_commitment_or_weights():
    alice = Keypair.create_from_uri("//Alice")
    payload = {
        "protocol": "twindream-daily-log-v1",
        "network": "localnet",
        "date": "2026-12-13",
        "owner_hotkey": alice.ss58_address,
        "burn_rate_pct": 0,
        "refund_window_days": 14,
        "is_simulated_paid_data": False,
        "stories": [
            {
                "world_id": "w1",
                "slug": "story-1",
                "title": "Story One",
                "creator_handle": "alice",
                "miner_hotkey": Keypair.create_from_uri("//Bob").ss58_address,
                "is_official": False,
                "from_platform_draft": False,
                "approved_at": "2026-12-10T00:00:00.000Z",
                "quality_weight_pct": 120,
                "has_required_art": True,
                "qualified_chapters": 4,
            }
        ],
        "play_records": [],
        "paid_spend_records": [],
    }
    doc1 = sign_daily_log_payload(payload, alice)
    doc2 = sign_daily_log_payload(payload, alice)

    # sr25519 signatures are randomized so they differ, yet commitments and weights match!
    assert doc1["signature_hex"] != doc2["signature_hex"]
    assert doc1["commitment_sha256"] == doc2["commitment_sha256"]

    r1 = evaluate_signed_daily_log(doc1, expected_owner_hotkey=alice.ss58_address, trust_fixture_chapters=True)
    r2 = evaluate_signed_daily_log(doc2, expected_owner_hotkey=alice.ss58_address, trust_fixture_chapters=True)
    assert r1.weights_sha256 == r2.weights_sha256
    assert r1.weights_u16 == r2.weights_u16


def test_ts_story_checker_bridge_via_node():
    # Minimal invalid story fails cleanly via Node bridge
    bad_res = run_story_checker({"title": "Broken", "config": {}})
    assert bad_res.ok is False
    assert bad_res.qualified_chapters == 0
    assert len(bad_res.errors) > 0

    # Valid example story (if main repo present alongside) passes with 0 errors
    example_story = TWINDREAM_MAIN_REPO / "docs" / "examples" / "last-ferry.story.json"
    if example_story.exists():
        good_res = run_story_checker(example_story)
        assert good_res.ok is True
        assert good_res.qualified_chapters == 2
        assert good_res.reachable_endings == good_res.total_endings


@pytest.mark.skipif(
    not (TWINDREAM_MAIN_REPO / "node_modules" / "@polkadot" / "util-crypto").exists(),
    reason="Main TwinDream Node repo with @polkadot/util-crypto not present alongside",
)
def test_live_node_to_python_and_python_to_node_sr25519_interop():
    """Proves bit-level sr25519 + canonical JSON interoperability between Node (@polkadot/util-crypto) and Python (bittensor_wallet)."""
    # 1. Node signs a daily log with //Alice -> Python verifies it
    node_sign_script = r"""
import { cryptoWaitReady } from '@polkadot/util-crypto';
import { Keyring } from '@polkadot/keyring';
import { u8aToHex } from '@polkadot/util';
import { createHash } from 'node:crypto';

function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

await cryptoWaitReady();
const kr = new Keyring({ type: 'sr25519' });
const pair = kr.addFromUri('//Alice');
const payload = {
  protocol: 'twindream-daily-log-v1',
  network: 'testnet',
  date: '2026-12-13',
  owner_hotkey: pair.address,
  burn_rate_pct: 0,
  refund_window_days: 14,
  is_simulated_paid_data: false,
  stories: [],
  play_records: [],
  paid_spend_records: [],
};
const commitment = createHash('sha256').update(canonical(payload), 'utf8').digest('hex');
const msg = `twindream:daily-log:v1:${commitment}`;
const sig = u8aToHex(pair.sign(new TextEncoder().encode(msg)));
console.log(JSON.stringify({ payload, commitment_sha256: commitment, signature_alg: 'sr25519', signature_hex: sig }));
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", node_sign_script],
        cwd=str(TWINDREAM_MAIN_REPO),
        capture_output=True,
        check=True,
        text=True,
    )
    signed_by_node = json.loads(proc.stdout.strip())
    alice_py = Keypair.create_from_uri("//Alice")
    ok, detail = verify_signed_daily_log(signed_by_node, expected_owner_hotkey=alice_py.ss58_address)
    assert ok is True, f"Python failed to verify Node sr25519 signature: {detail}"
    assert detail == signed_by_node["commitment_sha256"]

    # 2. Python signs a miner bind-hotkey challenge with //Bob -> Node verifies it
    bob_py = Keypair.create_from_uri("//Bob")
    bind_msg = build_hotkey_bind_message("testnet", "miner_bob", bob_py.ss58_address, "nonce-42")
    bind_sig = "0x" + bob_py.sign(bind_msg.encode("utf-8")).hex()

    node_verify_script = f"""
import {{ cryptoWaitReady, signatureVerify }} from '@polkadot/util-crypto';
await cryptoWaitReady();
const res = signatureVerify({json.dumps(bind_msg)}, {json.dumps(bind_sig)}, {json.dumps(bob_py.ss58_address)});
console.log(JSON.stringify({{ isValid: res.isValid }}));
"""
    proc2 = subprocess.run(
        ["node", "--input-type=module", "-e", node_verify_script],
        cwd=str(TWINDREAM_MAIN_REPO),
        capture_output=True,
        check=True,
        text=True,
    )
    verified_by_node = json.loads(proc2.stdout.strip())
    assert verified_by_node["isValid"] is True


def test_validator_recomputes_story_content_hash_and_rejects_mismatch(tmp_path: Path):
    """Validator MUST compute SHA-256(canonical_json(story)) itself and reject swapped files."""
    from twindream_subnet.canonical import compute_payload_commitment
    from twindream_subnet.validator import verify_stories_for_log

    story_path = TWINDREAM_MAIN_REPO / "docs" / "examples" / "last-ferry.story.json"
    if not story_path.exists():
        pytest.skip("Example story not present")

    story_obj = json.loads(story_path.read_text(encoding="utf-8"))
    true_hash = compute_payload_commitment(story_obj)
    bob_hk = Keypair.create_from_uri("//Bob").ss58_address

    local_dir = tmp_path / "stories"
    local_dir.mkdir()
    (local_dir / "last-ferry.story.json").write_text(json.dumps(story_obj), encoding="utf-8")

    # Matching self-computed hash -> checker runs and passes
    payload_ok = {
        "stories": [
            {
                "world_id": "w1",
                "slug": "last-ferry",
                "miner_hotkey": bob_hk,
                "is_official": False,
                "from_platform_draft": False,
                "approved_at": "2026-12-10T00:00:00.000Z",
                "quality_weight_pct": 100,
                "has_required_art": False,
                "content_hash": true_hash,
                "story_file_path": "/api/subnet/stories/last-ferry",
            }
        ]
    }
    verified_ok = verify_stories_for_log(payload_ok, stories_dir=local_dir)
    assert verified_ok["w1"].checker_ok is True
    assert verified_ok["w1"].qualified_chapters == 2

    # Tampered hash in signed log (or swapped story file on disk) -> rejected before scoring
    payload_bad = json.loads(json.dumps(payload_ok))
    payload_bad["stories"][0]["content_hash"] = "0" * 64
    verified_bad = verify_stories_for_log(payload_bad, stories_dir=local_dir)
    assert verified_bad["w1"].checker_ok is False
    assert verified_bad["w1"].qualified_chapters == 0
