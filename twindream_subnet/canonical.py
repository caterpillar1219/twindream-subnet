"""Canonical JSON hashing and Bittensor sr25519 signature verification.

Contract (`twindream-daily-log-v1`):
1. Canonicalize `payload` (sorted keys, compact separators, UTF-8, NO signature inside payload).
2. Compute `commitment_sha256 = sha256(canonical_json.encode("utf-8")).hexdigest()`.
3. Build domain-separated signing message: `f"twindream:daily-log:v1:{commitment_sha256}"`.
4. Verify sr25519 signature directly against the subnet owner's on-chain SS58 hotkey.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from bittensor_wallet import CRYPTO_SR25519, Keypair


DAILY_LOG_PROTOCOL = "twindream-daily-log-v1"


def canonical_json(obj: Any) -> str:
    """Serialize to compact, key-sorted UTF-8 JSON matching Node `canonicalJsonStringify`."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_hex(data: str | bytes) -> str:
    raw = data.encode("utf-8") if isinstance(data, str) else data
    return hashlib.sha256(raw).hexdigest()


def build_daily_log_signing_message(commitment_sha256: str) -> str:
    return f"twindream:daily-log:v1:{commitment_sha256}"


def build_hotkey_bind_message(network: str, handle: str, hotkey: str, nonce: str) -> str:
    return f"twindream:bind-hotkey:v1:{network}:{handle}:{hotkey}:{nonce}"


def compute_payload_commitment(payload: dict[str, Any]) -> str:
    return sha256_hex(canonical_json(payload))


def verify_sr25519_signature(message: str, signature_hex: str, ss58_address: str) -> bool:
    """Verify an sr25519 signature produced by Node (@polkadot/util-crypto) or Python (bittensor)."""
    if not message or not signature_hex or not ss58_address:
        return False
    clean_hex = signature_hex[2:] if signature_hex.startswith(("0x", "0X")) else signature_hex
    try:
        sig_bytes = bytes.fromhex(clean_hex)
        kp = Keypair(ss58_address=ss58_address, crypto_type=CRYPTO_SR25519)
        return bool(kp.verify(message.encode("utf-8"), sig_bytes))
    except Exception:
        return False


def sign_daily_log_payload(payload: dict[str, Any], keypair: Keypair) -> dict[str, Any]:
    """Compute canonical SHA-256 commitment over `payload` and sign it with an sr25519 Keypair."""
    commitment = compute_payload_commitment(payload)
    signing_message = build_daily_log_signing_message(commitment)
    sig_bytes = keypair.sign(signing_message.encode("utf-8"))
    return {
        "payload": payload,
        "commitment_sha256": commitment,
        "signing_message": signing_message,
        "signature_alg": "sr25519",
        "signature_hex": "0x" + sig_bytes.hex(),
    }


def verify_signed_daily_log(
    signed_doc: dict[str, Any],
    expected_owner_hotkey: str | None = None,
) -> tuple[bool, str]:
    """Verify integrity, commitment hash, owner hotkey match, and sr25519 signature of a daily log.

    Never hashes `signature_hex` into the commitment (sr25519 signatures are randomized).
    """
    payload = signed_doc.get("payload")
    if not isinstance(payload, dict):
        return False, "Missing or invalid payload object"

    if payload.get("protocol") != DAILY_LOG_PROTOCOL:
        return False, f"Unsupported protocol: {payload.get('protocol')!r}"

    owner_hotkey = str(payload.get("owner_hotkey") or "").strip()
    if not owner_hotkey:
        return False, "Missing owner_hotkey in payload"

    if expected_owner_hotkey and owner_hotkey != expected_owner_hotkey:
        return (
            False,
            f"Owner hotkey mismatch: log signed by {owner_hotkey}, on-chain owner is {expected_owner_hotkey}",
        )

    claimed_commitment = str(signed_doc.get("commitment_sha256") or "").strip().lower()
    recomputed_commitment = compute_payload_commitment(payload)
    if claimed_commitment != recomputed_commitment:
        return (
            False,
            f"Commitment SHA-256 mismatch: claimed={claimed_commitment} recomputed={recomputed_commitment}",
        )

    signing_message = build_daily_log_signing_message(recomputed_commitment)
    sig_hex = str(signed_doc.get("signature_hex") or "").strip()
    if not verify_sr25519_signature(signing_message, sig_hex, owner_hotkey):
        return False, f"Invalid sr25519 signature for owner hotkey {owner_hotkey}"

    return True, recomputed_commitment
