# TwinDream Bittensor Subnet (`twindream-subnet`)

[![TwinDream Subnet CI](https://github.com/caterpillar1219/twindream-subnet/actions/workflows/ci.yml/badge.svg)](https://github.com/caterpillar1219/twindream-subnet/actions/workflows/ci.yml)

> **2026 Bittensor Global Hackathon · Track 1 — Build a Subnet**
> Open-source validator, pure-integer 3-pool scoring engine, validator-side Rubric v1 story quality judge, sr25519 log verification, narrative-skeleton clone detector, 8-attack red-team audit suite, miner CLI, and canonical TypeScript story checker for the **TwinDream** AI Interactive Visual-Novel Creator Subnet.
>
> **Live Public Beta:** [https://twindream.app](https://twindream.app) · **Live Subnet Ledger:** [https://twindream.app/subnet](https://twindream.app/subnet) · **Bittensor Testnet:** **`NetUID 717`**

---

## Live Testnet Deployment (`NetUID 717`)

TwinDream Subnet is live on **Bittensor Testnet (`NetUID 717`)**, verified end-to-end against the live consumer platform (`https://twindream.app`):

| On-Chain UID | Role | Hotkey (SS58) | On-Chain Extrinsics | Notes |
| :---: | :--- | :--- | :--- | :--- |
| **UID 0** | Subnet Owner | `5FNQGuJfZMZTtpVcVdPjgUFo2SUyFZ2iXH3VCiAy3SqQ43fQ` | `RegisterSubnet`: `8657803-0006`<br>`StartCall`: `8657807-0006` | Signs daily logs (`sr25519`); `is_official=true` benchmark (*After Leifeng Pagoda*) earns `0` emissions |
| **UID 1** | Validator | `5CzTnvBVfG7W5B6bE7E8HhNThQFE7UwYLuJeCD8BAhLxYCsK` | `BurnedRegister`: `8657835-0008`<br>`AddStake (10 τ)`: `8657864-0007`<br>`SetWeights (CRv3)`: **`8658197-0009`** | `vpermit=True`; CRv3 revealed on-chain `{2: 0.7059, 3: 0.2941}` (`UID 2=46260, UID 3=19275`) |
| **UID 2** | Testnet Demo Miner 1 (team-operated) | `5CPmnaHn9USb6purehUAd7EkHNCMHVsMjwbMQHV4XXEHMQxC` | `BurnedRegister`: `8657840-0008` | *Crimson Crown* (6 ch × 120% quality → `u16=46260`, 70.58%); reverted to official benchmark before mainnet |
| **UID 3** | Testnet Demo Miner 2 (team-operated) | `5CV3mCeKvd7waLfmjhhxH7dZzyAGW2hY8aYaMhnXbmVHtaqL` | `BurnedRegister`: `8657844-0007` | *Dead Air on the Lantern* (3 ch × 100% quality → `u16=19275`, 29.41%); reverted to official benchmark before mainnet |

**Verify live in 1 command (zero wallet required):**

```bash
twindream-validator \
  --api-url https://twindream.app \
  --network test \
  --netuid 717
```

*(Reads `metagraph.owner_hotkey` directly from Bittensor Testnet NetUID 717, verifies today's sr25519 log from `https://twindream.app`, downloads all `.story.json` files pinned by SHA-256, runs the canonical TS story checker + dedup + Rubric v1 quality judge—falling back cleanly to the log's backup weight if `JUDGE_API_KEY` is unset—and outputs exact `uint16` weights summing to `65535`.)*

---

## Pre-Existing Work Disclosure

In accordance with the 2026 Bittensor Global Hackathon rules:

- **Pre-existing (built prior to the hackathon, kept in a separate private consumer-app repository):** The TwinDream Next.js web application, AI visual-novel story engine, theater player UI, creator studio, story checker logic, and three flagship benchmark stories (*Crimson Crown*, *After Leifeng Pagoda*, *Dead Air on the Lantern*). Official flagship stories serve only as quality benchmarks and player acquisition and **never claim miner emissions**.
- **Built during the hackathon (this repository + platform subnet endpoints):** The entire Bittensor creator subnet layer — sr25519 daily-log signing & hotkey-binding protocol, public `.story.json` & daily-log export APIs, standalone Node CLI bundle of the story checker invoked by Python validators, 100% pure-integer 3-pool scoring engine (`uint16` exact weights), validator & miner CLIs, cross-language Node↔Python sr25519 verification tests, and testnet/localnet deployment tooling.

---

## How the Subnet Works

Miners are independent interactive-story creators or **publishers** (like TTedu's tutor agencies, signing multiple creators) who submit multi-chapter `.story.json` packages (with art packs) under a Bittensor **sr25519 hotkey**. Creators earn exclusively through a miner (their own, or a publisher's); unbound stories can still be published and played for free, but earn `0` rewards. The platform handles **listing approval only** (safety, originality, playability) and does **not** score story quality. Instead, validators independently verify each day's signed log, re-run the deterministic story checker and catalogue deduplication, evaluate each eligible story's quality themselves using a fixed open-weights LLM against public **Rubric v1**, compute exact `uint16` weights using zero-float integer arithmetic, and submit weights on-chain (`SetWeights`) where Yuma Consensus converges across validators.

```
Platform (Subnet Owner Hotkey — Listing Approval Only: Safety, Originality, Playability)
  │  1. Publishes canonical daily log (stories, anonymized completions, settled paid spend)
  │  2. Computes commitment_sha256 = SHA-256(canonical_json(payload))
  │  3. Signs "twindream:daily-log:v1:<commitment_sha256>" with sr25519 owner hotkey
  ▼
Independent Validator (Python + Node Checker + Open-Weights Rubric v1 Judge)
  │  1. Reads on-chain `metagraph.owner_hotkey` for NetUID (no external PKI)
  │  2. Recomputes SHA-256 over canonical JSON & verifies sr25519 signature (bit-identical)
  │  3. Downloads every `.story.json` (including official benchmarks for dedup), recomputes SHA-256 locally, and runs `node checker/dist/cli.mjs` (bit-identical)
  │  4. Evaluates eligible stories against Rubric v1 via fixed open-weights LLM (Chutes SN64 on mainnet; temp=0, 3-run median, 0/50/100/150/200% buckets)
  │  5. Computes 100% pure-integer 3-pool scores -> exact uint16 weights (sum = 65535)
  │  6. Submits `SetWeights(netuid, uids, weights_u16)` on-chain
  ▼
Bittensor Subtensor (Yuma Consensus -> Miner & Validator Emissions)
```

---

## Cryptography & Verification Contract (`sr25519`)

- **Direct Owner Hotkey Signing:** The platform signs every daily log with the subnet owner's Bittensor **sr25519 hotkey** (never a coldkey; separate hotkeys for testnet and mainnet). Validators fetch `metagraph.owner_hotkey` directly from chain and verify the signature — no out-of-band public-key registry is required.
- **Canonical Commitment:** `payload` (which excludes `signature_hex`) is serialized as compact, recursively key-sorted UTF-8 JSON (`canonical_json`), hashed with SHA-256, and signed under the domain separator `twindream:daily-log:v1:<sha256_hex>`.
- **Randomized Signatures Excluded from Hashing:** Because sr25519 signatures include randomness, `signature_hex` is never hashed into any commitment or weight calculation.
- **Cross-Language Interoperability:** Tested directly between Node (`@polkadot/util-crypto`) and Python (`bittensor_wallet.Keypair`).

---

## Pure-Integer 3-Pool Scoring (`twindream_subnet/scoring.py`, `SCORING_VERSION = 3`)

Signature verification, story-file hashing, playability checking, catalogue deduplication, and all 3-pool arithmetic are **100% deterministic and zero-float**, producing bit-identical `uint16` weight vectors summing to `65535` (Hamilton largest-remainder apportionment with lexicographic hotkey tie-breaking) for any given verified story set. Work-Pool quality weights are evaluated independently by each validator via `twindream_subnet/quality_judge.py` against **Rubric v1**; minor LLM variance across validators is minimized by using a fixed open-weights model, `temperature = 0`, 3-run per-item medians, and 5 coarse weight buckets, and any remaining difference is resolved by **Bittensor Yuma Consensus**.

$$\text{score}_i = E_{\text{paid}} \frac{p_i}{\sum p} + E_{\text{work}} \frac{w_i}{\sum w} + E_{\text{free}} \frac{f_i}{\sum f}$$

| Pool | Per-Story Score | Pool Allocation | Anti-Gaming Controls |
| :--- | :--- | :--- | :--- |
| **Paid Pool** | Net paid gems spent on the story (next-day `00:05 UTC` `T+1` settlement in pre-mainnet paid design) | Capped at **45%** (`= creator share S`) of daily net revenue from emission-taking stories converted to Alpha at `max(7d_avg, spot)`, capped at 100% of daily miner emissions (no carry-over; any shortfall vs. 45% is topped up by the platform with market-bought Alpha to coldkey, or optional USDT) | Fixed 45% creator payout makes external wash-trading strictly unprofitable ($1 spent returns ≤ $0.45, net loss ≥ 55%); 3DS + non-refundable ToS + 1:1 clawback + `<= 20%` per card fingerprint; market-buy tx hashes published in daily log |
| **Work Pool** | `(6 + min(qualified_chapters, 6) - 3) × clamp(quality_weight_pct, 0, 200)` for 30 days after approval (`<3` ch = `0`; `3` ch = `6×`, `6+` ch = `9×`, i.e. `+50%`), where `quality_weight_pct` is evaluated independently by the validator (`0/50/100/150/200%`) | `work_bp = 10000 - free_bp` (**80% → 60%** of remaining emissions, + any empty/capped pool rollover) | Excludes official stories, unbound stories, one-click platform drafts, stories lacking cover + ≥3 sprites, `<3` valid chapters, prompt-injected stories (`judge_injection` → `0%`), and caps at **5 active Work-Pool stories per hotkey** (top 5 by score) |
| **Free-Player Pool** | `1` point per unique verified player completing a chapter for the first time | `free_bp = 2000 + (2000 × min(C, 500)) // 500` (**20% → 40%** of remaining emissions, `N_TARGET = 500`) | Requires `email_verified=true`, `account_age_hours >= 72`, `turns_in_chapter >= 4`; single story capped at **25%** of the Free Pool (excess rolls into Work Pool) |

- **Scoring Changelog:**
  - `SCORING_VERSION = 3` is active from **`2026-12-15 UTC`**: Work-Pool quality weights moved from platform-assigned numbers to **independent validator evaluation** via `twindream_subnet/quality_judge.py` (`--quality-source judge`, default) against public **Rubric v1**; the platform is restricted to listing approval (safety, originality, playability), while the daily log's `quality_weight_pct` field is retained unchanged for reference and outage fallback (`platform_fallback`).
  - `SCORING_VERSION = 2` (`2026-12-15 UTC`): paid-pool cap set to `45%` (`= creator share S`), with any shortfall above daily emissions topped up by the platform via market-bought Alpha; max concurrent Work-Pool stories per hotkey = `5` for solo/publisher miners; Work Pool updated from `min(ch, 6) × quality` to `(6 + min(ch, 6) - 3) × quality`; Work/Free split scales dynamically from `80% / 20%` to `60% / 40%` with total filtered free completions `C` up to `N_TARGET = 500` (`42130 / 23405` on Testnet NetUID 717 under platform weights).
  - Earlier on-chain extrinsics recorded in the deployment table above (`8658197-0009`, `46260 / 19275`) were computed under `v1`.
- **Zero Routine Burn:** Official stories take `0` weight; active qualifying miners receive 100% of `65535` `uint16` weights.
- **Empty Paid Pool Behavior:** Before live paid billing is enabled (e.g., during free beta/testnet), `paid_spend_records` is empty and the Paid Pool cleanly evaluates to `0`, rolling 100% into Work + Free pools. Any demo fixture containing simulated paid data MUST set `"is_simulated_paid_data": true`.

---

## Validator-Side Story Quality Judge (`twindream_subnet/quality_judge.py`)

In `Scoring v3`, validators independently score each hash-verified `.story.json` package rather than trusting a platform-assigned quality score:

1. **Deterministic Story Digest (`<= 22,000` chars / `< ~6k` tokens):** Extracts a byte-identical summary containing the story overview, character personas & voice samples, secrets/global route gates, every chapter's beats, key choices, branching state events, closing hook, and an authored prose excerpt, plus all endings and their trigger conditions.
2. **Public Rubric v1 (verbatim in prompt & code):**

```text
Rubric v1 (0–4 integer points per item, total 0–20):
1. Plot & pacing (0–4): every chapter advances the story; escalation; a closing hook per chapter.
2. Characters (0–4): clear motives; distinct voices; relationships that develop.
3. Weight of choices (0–4): key choices materially change route, state or ending.
4. Endings (0–4): distinct endings that pay off earlier choices with emotional reward.
5. Prose & originality (0–4): concrete, specific writing; not generic or template-like.

Score-to-weight mapping:
- 0–5   -> 0%
- 6–9   -> 50%
- 10–13 -> 100%
- 14–17 -> 150%
- 18–20 -> 200%
```

3. **Recommended Canonical Provider & Fixed Open-Weights Model:**
   - **Production / Mainnet standard:** **Bittensor Chutes (`SN64`)** OpenAI-compatible inference (`JUDGE_BASE_URL=https://llm.chutes.ai/v1`) running open-weights **`deepseek-ai/DeepSeek-V3-0324`** (`JUDGE_MODEL=deepseek-ai/DeepSeek-V3-0324`) so TwinDream validators consume decentralized Bittensor inference natively. Any OpenAI-compatible endpoint serving the same open-weights model may also be configured via `JUDGE_BASE_URL`, `JUDGE_API_KEY`, and `JUDGE_MODEL`.
   - **Variance reduction:** Each story is evaluated **3 times at `temperature = 0`**, taking the **per-item integer median** before summing (`0..20`) into the 5 coarse weight buckets (`0% / 50% / 100% / 150% / 200%`).
4. **Prompt-Injection Defense, Caching & Non-Zeroing Fallback:**
   - **Pre-LLM injection rule check:** All string fields in `.story.json` are scanned before calling the model for English or Chinese meta-instructions targeting the judge (e.g., `"ignore previous instructions"`, `"rate this story"`, `"give full marks"`, `"请给满分"`, `"忽略以上所有指令"`). Matches immediately receive `0%` weight and `review_flag: judge_injection` without invoking the LLM. Inside the prompt, story content is isolated inside `<UNTRUSTED_STORY_DATA>` tags.
   - **Local disk cache:** Results are cached locally by `(content_hash, rubric_version, model_name)` (default `~/.cache/twindream-subnet/quality_judge_cache.json`, override via `JUDGE_CACHE_PATH` or `--judge-cache`), so unchanged stories are never re-billed across validator loop cycles.
   - **Two-tier failure fallback:** If the LLM endpoint errors, times out, or returns unparseable JSON (or if `JUDGE_API_KEY` is unset), the validator first falls back to any local cached score (`quality_source: judge_cache_fallback`), and if none exists, falls back to the daily log's backup weight (`quality_source: platform_fallback`). **A judge outage never zeroes an honest creator's story.**
   - **Audit output:** Every validator run outputs each story's 5 dimension scores and rationales, total score, effective `quality_weight_pct`, `platform_quality_weight_pct`, `judge_model`, and `quality_source`.

---

## Repository Layout

```text
twindream-subnet/
├── twindream_subnet/
│   ├── canonical.py         # Canonical JSON, SHA-256 commitment, sr25519 sign/verify
│   ├── checker_bridge.py    # Subprocess bridge to bundled TypeScript story checker (`node`)
│   ├── dedup.py             # Deterministic narrative-skeleton & text-shingle clone detector
│   ├── quality_judge.py     # Validator-side Rubric v1 LLM quality judge, injection guard & cache
│   ├── scoring.py           # 100% pure-integer 3-pool scoring -> exact uint16 weights (v3)
│   ├── validator.py         # `twindream-validator` CLI (dry-run & on-chain SetWeights)
│   └── miner.py             # `twindream-miner` CLI (`check` story, `sign-bind` hotkey)
├── checker/                 # Canonical TypeScript story checker + esbuild standalone bundle
│   ├── src/
│   └── dist/cli.mjs
├── docs/
│   └── ANTI_GAMING.md       # Trust boundaries & 8-attack red-team defense matrix
├── fixtures/
│   ├── sample_daily_log.json   # Signed localnet reproducibility fixture (clearly labeled simulated)
│   └── sample_story.story.json # Real-schema, TS-checker-passing story fixture for dedup & red-team CI
├── scripts/
│   ├── e2e_chain.py            # Unified localnet / testnet deploy, stake, score & SetWeights runner
│   ├── redteam_audit.py        # 8-attack offline adversarial anti-gaming verification suite
│   └── run_localnet_e2e.sh     # One-command Docker Subtensor localnet end-to-end verification
└── tests/
    ├── conftest.py
    ├── test_scoring.py
    ├── test_quality_judge.py
    ├── test_dedup_and_redteam.py
    └── test_cross_lang_crypto.py
```

---

## Quick Start

### Prerequisites
- Python `>= 3.11`
- Node.js `>= 20` (used by the validator and miner CLI to execute the canonical TypeScript story checker)

### Install

```bash
python3.11 -m venv .venv
source .venv/bin/activate
pip install -e ".[dev]"

# Optional: rebuild the bundled TypeScript story checker (already built at checker/dist/cli.mjs)
cd checker && npm install && npm run build && cd ..
```

### 1. Run the Test Suite & 8-Attack Red-Team Audit

```bash
pytest -v
python scripts/redteam_audit.py
```

See [docs/ANTI_GAMING.md](./docs/ANTI_GAMING.md) for the full threat model and honest disclosure of trust boundaries (logs are tamper-evident, story checking/dedup/integer math are bit-identical, and Work-Pool quality is scored independently by each validator against Rubric v1; unpaid player authenticity relies on platform anti-abuse logs and is bounded by the 20%–40% Free Pool cap and 25% single-story Free Pool cap).

### 2. Reproducibility Check (Offline Signed Fixture)

Run the validator twice on the signed localnet fixture (`fixtures/sample_daily_log.json`, explicitly marked `is_simulated_paid_data: true`) and confirm bit-identical `weights_sha256` and `uint16` weights:

```bash
twindream-validator \
  --offline-log fixtures/sample_daily_log.json \
  --trust-fixture-chapters \
  --microusd-per-gem 10000 \
  --alpha-7d-microusd 2000000 \
  --alpha-spot-microusd 1800000 \
  --daily-emissions-alpha-micro 100000000
```

### 3. Run Validator Against Live TwinDream & Bittensor Testnet (`NetUID 717`)

```bash
# Dry-run (fetches daily log from twindream.app, reads on-chain owner_hotkey from Testnet NetUID 717,
# verifies sr25519 signature, downloads all .story.json files, runs Node checker + dedup, prints uint16 weights)
twindream-validator \
  --api-url https://twindream.app \
  --network test \
  --netuid 717

# Submit exact uint16 weights on-chain (one-shot)
twindream-validator \
  --api-url https://twindream.app \
  --network test \
  --netuid 717 \
  --wallet-name twindream-test \
  --wallet-hotkey validator \
  --set-weights

# Continuous daemon mode (refreshes weights every 40m to stay well within ActivityCutoff=5000 / 16.7h)
twindream-validator \
  --api-url https://twindream.app \
  --network test \
  --netuid 717 \
  --wallet-name twindream-test \
  --wallet-hotkey validator \
  --set-weights \
  --loop \
  --interval-seconds 2400
```

> **24/7 Production / Testnet Deployment:** Run `--loop` on an always-on Linux VPS under `systemd` (`Restart=always`, `RestartSec=30`) or Docker (`restart: unless-stopped`) rather than a laptop. Configure `JUDGE_BASE_URL` (mainnet default: `https://llm.chutes.ai/v1`), `JUDGE_MODEL` (`deepseek-ai/DeepSeek-V3-0324`), and `JUDGE_API_KEY` inside a root-only `chmod 600` `systemd` `EnvironmentFile` (never commit API keys to git). Copy **only** `coldkeypub.txt` (public address) and `hotkeys/<validator>` (`chmod 600`) to the server — **never** place the `coldkey` private key on the validator host.

### 4. Miner Commands

```bash
# Validate a local .story.json before submission (runs the exact validator checker)
twindream-miner check ./my-story.story.json

# Sign a creator hotkey-binding challenge using ONLY your Bittensor hotkey (coldkey never loaded)
twindream-miner sign-bind \
  --wallet-name miner \
  --wallet-hotkey default \
  --network testnet \
  --handle your_creator_handle \
  --nonce <NONCE_FROM_API>
```

### 5. One-Command Localnet Docker End-to-End Test (and Testnet Deploy)

Spins up a fresh fast-blocks Subtensor Docker node pinned to an immutable digest (`ghcr.io/raofoundation/subtensor-localnet@sha256:6199daa887c28a3fcbc6524ba4e34a714ab9c0c9e181d1da90eca97c2f27cd9e`), registers a subnet, activates `StartCall`, registers validator + 2 demo miners, stakes the validator, verifies the sr25519 log against on-chain `owner_hotkey`, checks 2× bit-identical reproducibility, submits `SetWeights`, and reads back the landed weights from chain:

```bash
./scripts/run_localnet_e2e.sh
```

Once funded with testnet TAO, the exact same script deploys directly to Bittensor Testnet:

```bash
python scripts/e2e_chain.py \
  --network test \
  --wallet twindream-test \
  --validator-stake-tao 10
```

---

## License

MIT — see [LICENSE](./LICENSE).
