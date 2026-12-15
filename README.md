# TwinDream Bittensor Subnet (`twindream-subnet`)

[![TwinDream Subnet CI](https://github.com/caterpillar1219/twindream-subnet/actions/workflows/ci.yml/badge.svg)](https://github.com/caterpillar1219/twindream-subnet/actions/workflows/ci.yml)

> **2026 Bittensor Global Hackathon · Track 1 — Build a Subnet**
> Open-source validator, pure-integer 3-pool scoring engine, sr25519 log verification, narrative-skeleton clone detector, red-team audit suite, miner CLI, and canonical TypeScript story checker for the **TwinDream** AI Interactive Visual-Novel Creator Subnet.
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

*(Reads `metagraph.owner_hotkey` directly from Bittensor Testnet NetUID 717, verifies today's sr25519 log from `https://twindream.app`, downloads all `.story.json` files pinned by SHA-256, runs the canonical TS story checker + dedup, and outputs bit-identical `uint16` weights summing to `65535`.)*

---

## Pre-Existing Work Disclosure

In accordance with the 2026 Bittensor Global Hackathon rules:

- **Pre-existing (built prior to the hackathon, kept in a separate private consumer-app repository):** The TwinDream Next.js web application, AI visual-novel story engine, theater player UI, creator studio, story checker logic, and three flagship benchmark stories (*Crimson Crown*, *After Leifeng Pagoda*, *Dead Air on the Lantern*). Official flagship stories serve only as quality benchmarks and player acquisition and **never claim miner emissions**.
- **Built during the hackathon (this repository + platform subnet endpoints):** The entire Bittensor creator subnet layer — sr25519 daily-log signing & hotkey-binding protocol, public `.story.json` & daily-log export APIs, standalone Node CLI bundle of the story checker invoked by Python validators, 100% pure-integer 3-pool scoring engine (`uint16` exact weights), validator & miner CLIs, cross-language Node↔Python sr25519 verification tests, and testnet/localnet deployment tooling.

---

## How the Subnet Works

Miners are independent interactive-story creators or **publishers** (like TTedu's tutor agencies, signing multiple creators) who submit multi-chapter `.story.json` packages (with art packs) under a Bittensor **sr25519 hotkey**. Creators earn exclusively through a miner (their own, or a publisher's); unbound stories can still be published and played for free, but earn `0` rewards. Validators independently verify each day's signed log, re-run the deterministic story checker on every candidate story, compute exact `uint16` weights using zero-float integer arithmetic, and submit weights on-chain (`SetWeights`).

```
Platform (Subnet Owner Hotkey)
  │  1. Publishes canonical daily log (stories, anonymized completions, settled paid spend)
  │  2. Computes commitment_sha256 = SHA-256(canonical_json(payload))
  │  3. Signs "twindream:daily-log:v1:<commitment_sha256>" with sr25519 owner hotkey
  ▼
Independent Validator (Python + Node Checker)
  │  1. Reads on-chain `metagraph.owner_hotkey` for NetUID (no external PKI)
  │  2. Recomputes SHA-256 over canonical JSON & verifies sr25519 signature
  │  3. Downloads every `.story.json` (including official benchmarks for dedup), recomputes SHA-256 locally, and runs `node checker/dist/cli.mjs`
  │  4. Computes 100% pure-integer 3-pool scores -> exact uint16 weights (sum = 65535)
  │  5. Submits `SetWeights(netuid, uids, weights_u16)` on-chain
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

## Pure-Integer 3-Pool Scoring (`twindream_subnet/scoring.py`, `SCORING_VERSION = 2`)

Zero floating-point numbers are used anywhere in scoring so independent validators on any CPU/OS produce **bit-identical** `uint16` weight vectors summing to `65535` (Hamilton largest-remainder apportionment with lexicographic hotkey tie-breaking).

$$\text{score}_i = E_{\text{paid}} \frac{p_i}{\sum p} + E_{\text{work}} \frac{w_i}{\sum w} + E_{\text{free}} \frac{f_i}{\sum f}$$

| Pool | Per-Story Score | Pool Allocation | Anti-Gaming Controls |
| :--- | :--- | :--- | :--- |
| **Paid Pool** | Net paid gems spent on the story (next-day `00:05 UTC` `T+1` settlement in pre-mainnet paid design) | Capped at **45%** (`= creator share S`) of daily net revenue from emission-taking stories converted to Alpha at `max(7d_avg, spot)`, capped at 100% of daily miner emissions (no carry-over; any shortfall vs. 45% is topped up by the platform with market-bought Alpha to coldkey, or optional USDT) | Fixed 45% creator payout makes external wash-trading strictly unprofitable ($1 spent returns ≤ $0.45, net loss ≥ 55%); 3DS + non-refundable ToS + 1:1 clawback + `<= 20%` per card fingerprint; market-buy tx hashes published in daily log |
| **Work Pool** | `(6 + min(qualified_chapters, 6) - 3) × clamp(quality_weight_pct, 0, 200)` for 30 days after approval (`<3` ch = `0`; `3` ch = `6×`, `6+` ch = `9×`, i.e. `+50%`) | `work_bp = 10000 - free_bp` (**80% → 60%** of remaining emissions, + any empty/capped pool rollover) | Excludes official stories, unbound stories, one-click platform drafts, stories lacking cover + ≥3 sprites, `<3` valid chapters, and caps at **5 active Work-Pool stories per hotkey** (top 5 by score) |
| **Free-Player Pool** | `1` point per unique verified player completing a chapter for the first time | `free_bp = 2000 + (2000 × min(C, 500)) // 500` (**20% → 40%** of remaining emissions, `N_TARGET = 500`) | Requires `email_verified=true`, `account_age_hours >= 72`, `turns_in_chapter >= 4`; single story capped at **25%** of the Free Pool (excess rolls into Work Pool) |

- **Scoring Changelog:** `SCORING_VERSION = 2` is active from **`2026-12-15 UTC`** (v2 paid-pool cap = `45%` (`= creator share S`), with any shortfall above daily emissions topped up by the platform via market-bought Alpha; max concurrent Work-Pool stories per hotkey = `5` for solo/publisher miners; Work Pool updated from `min(ch, 6) × quality` to `(6 + min(ch, 6) - 3) × quality`; Work/Free split scales dynamically from `80% / 20%` to `60% / 40%` with total filtered free completions `C` up to `N_TARGET = 500`; live testnet demo weights move from v1 `46260 / 19275` to v2 `42130 / 23405`, `64.29% / 35.71%`). Earlier on-chain extrinsics recorded in the deployment table above (`8658197-0009`) were computed under `v1`.
- **Zero Routine Burn:** Official stories take `0` weight; active qualifying miners receive 100% of `65535` `uint16` weights.
- **Empty Paid Pool Behavior:** Before live paid billing is enabled (e.g., during free beta/testnet), `paid_spend_records` is empty and the Paid Pool cleanly evaluates to `0`, rolling 100% into Work + Free pools. Any demo fixture containing simulated paid data MUST set `"is_simulated_paid_data": true`.

---

## Repository Layout

```text
twindream-subnet/
├── twindream_subnet/
│   ├── canonical.py         # Canonical JSON, SHA-256 commitment, sr25519 sign/verify
│   ├── checker_bridge.py    # Subprocess bridge to bundled TypeScript story checker (`node`)
│   ├── dedup.py             # Deterministic narrative-skeleton & text-shingle clone detector
│   ├── scoring.py           # 100% pure-integer 3-pool scoring -> exact uint16 weights
│   ├── validator.py         # `twindream-validator` CLI (dry-run & on-chain SetWeights)
│   └── miner.py             # `twindream-miner` CLI (`check` story, `sign-bind` hotkey)
├── checker/                 # Canonical TypeScript story checker + esbuild standalone bundle
│   ├── src/
│   └── dist/cli.mjs
├── docs/
│   └── ANTI_GAMING.md       # Trust boundaries & 7-attack red-team defense matrix
├── fixtures/
│   ├── sample_daily_log.json   # Signed localnet reproducibility fixture (clearly labeled simulated)
│   └── sample_story.story.json # Real-schema, TS-checker-passing story fixture for dedup & red-team CI
├── scripts/
│   ├── e2e_chain.py            # Unified localnet / testnet deploy, stake, score & SetWeights runner
│   ├── redteam_audit.py        # 7-attack offline adversarial anti-gaming verification suite
│   └── run_localnet_e2e.sh     # One-command Docker Subtensor localnet end-to-end verification
└── tests/
    ├── test_scoring.py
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

### 1. Run the Test Suite & 7-Attack Red-Team Audit

```bash
pytest -v
python scripts/redteam_audit.py
```

See [docs/ANTI_GAMING.md](./docs/ANTI_GAMING.md) for the full threat model and honest disclosure of trust boundaries (logs are tamper-evident and validators independently verify story files and recompute deterministic weights; unpaid player authenticity relies on platform anti-abuse logs and is bounded by the 20%–40% Free Pool cap and 25% single-story Free Pool cap).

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

> **24/7 Production / Testnet Deployment:** Run `--loop` on an always-on Linux VPS under `systemd` (`Restart=always`, `RestartSec=30`) or Docker (`restart: unless-stopped`) rather than a laptop. Copy **only** `coldkeypub.txt` (public address) and `hotkeys/<validator>` (`chmod 600`) to the server — **never** place the `coldkey` private key on the validator host.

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
