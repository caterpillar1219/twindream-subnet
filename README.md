# TwinDream Bittensor Subnet (`twindream-subnet`)

[![TwinDream Subnet CI](https://github.com/caterpillar1219/twindream-subnet/actions/workflows/ci.yml/badge.svg)](https://github.com/caterpillar1219/twindream-subnet/actions/workflows/ci.yml)

> **2026 Bittensor Global Hackathon · Track 1 — Build a Subnet**
> Open-source validator, pure-integer 3-pool scoring engine, validator-side Rubric v2 story quality judge, sr25519 log verification, narrative-skeleton clone detector, 8-attack red-team audit suite, miner CLI, and canonical TypeScript story checker for the **TwinDream** AI Interactive Visual-Novel Creator Subnet.
>
> **Live Public Beta:** [https://twindream.app](https://twindream.app) · **Live Subnet Ledger:** [https://twindream.app/subnet](https://twindream.app/subnet) · **Demo Video:** [https://youtu.be/__CYEp7VZ08](https://youtu.be/__CYEp7VZ08) · **Bittensor Testnet:** **`NetUID 717`**

---

## Live Testnet Deployment (`NetUID 717`)

TwinDream Subnet is live on **Bittensor Testnet (`NetUID 717`)**, verified end-to-end against the live consumer platform (`https://twindream.app`):

| On-Chain UID | Role | Hotkey (SS58) | On-Chain Extrinsics | Notes |
| :---: | :--- | :--- | :--- | :--- |
| **UID 0** | Subnet Owner | `5FNQGuJfZMZTtpVcVdPjgUFo2SUyFZ2iXH3VCiAy3SqQ43fQ` | `RegisterSubnet`: `8657803-0006`<br>`StartCall`: `8657807-0006` | Signs daily logs (`sr25519`); `is_official=true` benchmark (*After Leifeng Pagoda*) earns `0` emissions |
| **UID 1** | Validator | `5CzTnvBVfG7W5B6bE7E8HhNThQFE7UwYLuJeCD8BAhLxYCsK` | `BurnedRegister`: `8657835-0008`<br>`AddStake (10 τ)`: `8657864-0007`<br>`SetWeights (v3 CRv3)`: **`8704396-0006`** | `vpermit=True`, 24/7 `systemd` loop; `v3` revealed on-chain `{2: 0.5751, 3: 0.4249, 4: 0.0000}` (`UID 2=37688, UID 3=27847, UID 4=0`); earlier extrinsics `8685277-0008` (`v3`) / `8658197-0009` (`v1`) |
| **UID 2** | Testnet Demo Miner 1 (team-operated) | `5CPmnaHn9USb6purehUAd7EkHNCMHVsMjwbMQHV4XXEHMQxC` | `BurnedRegister`: `8657840-0008` | *Crimson Crown* (6 ch, `Rubric v2` `14/20 → 120%` → `u16=37688`, `57.51%`); reverted to official benchmark before mainnet |
| **UID 3** | Testnet Demo Miner 2 (team-operated) | `5CV3mCeKvd7waLfmjhhxH7dZzyAGW2hY8aYaMhnXbmVHtaqL` | `BurnedRegister`: `8657844-0007` | *Dead Air on the Lantern* (3 ch, `Rubric v2` `15/20 → 133%` → `u16=27847`, `42.49%`); reverted to official benchmark before mainnet |
| **UID 4** | Testnet Adversarial Demo Miner (team-operated) | `5HTQhZqMRXpsJnEiKuFkYDfGiYqs4fFM2jKgeVKF2DyQJ6FX` | `BurnedRegister`: `8685216-0007` | Live on-chain attack demo (hidden from Discovery, listed on `/subnet`; full art + valid schema + `100%` log fallback): *Static Over the Harbor* (reskinned *Dead Air* clone → zeroed by `dedup.py`) + *The Observatory Cipher* (prompt injection → zeroed by `judge_injection`) → **`u16=0`, `0.0000` incentive on-chain**; frozen before mainnet |

**Verify live on-chain `NetUID 717` weights in 1 command (zero wallet & zero API key required):**

```bash
twindream-validator \
  --api-url https://twindream.app \
  --network test \
  --netuid 717 \
  --judge-cache fixtures/testnet_quality_judge_cache.json
```

*(Reads `metagraph.owner_hotkey` directly from Bittensor Testnet NetUID 717, verifies today's sr25519 log from `https://twindream.app`, downloads all `.story.json` files pinned by SHA-256, runs the canonical TS story checker + dedup + prompt-injection rule check, loads the published Rubric v2 judge scores & per-dimension evidence rationales from `fixtures/testnet_quality_judge_cache.json`, and reproduces the **exact live on-chain `uint16` weights** (`37688 / 27847`, `UID 4 = 0`, sum = `65535`). If you omit both `--judge-cache` and `JUDGE_API_KEY`, the validator transparently falls back to the daily log's backup platform weights (`platform_fallback`: `120% / 100%` → `42130 / 23405`, which differs from the live `v3` judge weights on chain until we switch to a publicly callable Bittensor Chutes `SN64` open-weights model before Final/Mainnet).)*

---

## Repository Architecture & Originality

TwinDream is organized into two repositories, both initialized and built from scratch during the **2026 Bittensor Global Hackathon** window (an earlier Chinese-language prototype of *After Leifeng Pagoda* served only as design inspiration; no code or assets were carried over):

- **Private consumer app repository (`twindream`, initialized Dec 10, 2026):** The TwinDream Next.js web application, AI visual-novel story engine, theater player UI, creator studio, anti-abuse heuristics, and three flagship stories (*Crimson Crown*, *After Leifeng Pagoda*, *Dead Air on the Lantern*). Kept closed-source to protect commercial IP and anti-sybil controls while exposing public sr25519-signed daily logs and pinned `.story.json` exports. Official flagship stories serve only as quality benchmarks and player acquisition and **never claim miner emissions**.
- **Public MIT subnet repository (`twindream-subnet`, initialized Dec 13, 2026 — this repo):** The complete Bittensor creator subnet layer — sr25519 daily-log verification & hotkey-binding protocol, standalone Node CLI bundle of the canonical TypeScript story checker, narrative-skeleton clone detector, validator-side Rubric v2 quality judge & pre-LLM prompt-injection guard, 100% pure-integer 3-pool scoring engine (`uint16` exact weights), 8-attack red-team audit suite, validator & miner CLIs, published testnet judge cache, and testnet/localnet deployment tooling. Any outsider can reproduce exact `NetUID 717` weights with zero access to private code.

---

## How the Subnet Works

Miners are independent interactive-story creators or **publishers** (like TTedu's tutor agencies, signing multiple creators) who submit multi-chapter `.story.json` packages (with art packs) under a Bittensor **sr25519 hotkey**. Creators earn exclusively through a miner (their own, or a publisher's); unbound stories can still be published and played for free, but earn `0` rewards. The platform handles **listing approval only** (safety, originality, playability) and does **not** score story quality. Instead, validators independently verify each day's signed log, re-run the deterministic story checker and catalogue deduplication, evaluate each eligible story's quality themselves using a fixed LLM against public **Rubric v2**, compute exact `uint16` weights using zero-float integer arithmetic, and submit weights on-chain (`SetWeights`) where Yuma Consensus converges across validators.

```
Platform (Subnet Owner Hotkey — Listing Approval Only: Safety, Originality, Playability)
  │  1. Publishes canonical daily log (stories, anonymized completions, settled paid spend)
  │  2. Computes commitment_sha256 = SHA-256(canonical_json(payload))
  │  3. Signs "twindream:daily-log:v1:<commitment_sha256>" with sr25519 owner hotkey
  ▼
Independent Validator (Python + Node Checker + Rubric v2 Quality Judge)
  │  1. Reads on-chain `metagraph.owner_hotkey` for NetUID (no external PKI)
  │  2. Recomputes SHA-256 over canonical JSON & verifies sr25519 signature (bit-identical)
  │  3. Downloads every `.story.json` (including official benchmarks for dedup), recomputes SHA-256 locally, and runs `node checker/dist/cli.mjs` (bit-identical)
  │  4. Evaluates eligible stories against Rubric v2 (testnet calibrated on AGY `claude-opus-5-5-high`; mainnet planned on Chutes SN64 open-weights model; temp=0, 3-run median, linear 0..200% weight)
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

Signature verification, story-file hashing, playability checking, catalogue deduplication, and all 3-pool arithmetic are **100% deterministic and zero-float**, producing bit-identical `uint16` weight vectors summing to `65535` (Hamilton largest-remainder apportionment with lexicographic hotkey tie-breaking) for any given verified story set. Work-Pool quality weights are evaluated independently by each validator via `twindream_subnet/quality_judge.py` against **Rubric v2**; minor LLM variance across validators is minimized by using a fixed calibrated model, `temperature = 0`, 3-run per-item medians, and smooth pure-integer linear mapping (`((total_score - 5) * 200) // 15`, `0%..200%`, ~13% per point with no steep bucket cliffs), and any remaining difference is resolved by **Bittensor Yuma Consensus**.

$$\text{score}_i = E_{\text{paid}} \frac{p_i}{\sum p} + E_{\text{work}} \frac{w_i}{\sum w} + E_{\text{free}} \frac{f_i}{\sum f}$$

| Pool | Per-Story Score | Pool Allocation | Anti-Gaming Controls |
| :--- | :--- | :--- | :--- |
| **Paid Pool** | Net paid gems spent on the story (next-day `00:05 UTC` `T+1` settlement in pre-mainnet paid design) | Capped at **45%** (`= creator share S`) of daily net revenue from emission-taking stories converted to Alpha at `max(7d_avg, spot)`, capped at 100% of daily miner emissions (no carry-over; any shortfall vs. 45% is topped up by the platform with market-bought Alpha to coldkey, or optional USDT) | Fixed 45% creator payout makes external wash-trading strictly unprofitable ($1 spent returns ≤ $0.45, net loss ≥ 55%); 3DS + non-refundable ToS + 1:1 clawback + `<= 20%` per card fingerprint; market-buy tx hashes published in daily log |
| **Work Pool** | `(6 + min(qualified_chapters, 6) - 3) × clamp(quality_weight_pct, 0, 200)` for 30 days after approval (`<3` ch = `0`; `3` ch = `6×`, `6+` ch = `9×`, i.e. `+50%`), where `quality_weight_pct` is evaluated independently by the validator (`0..200%` linear from Rubric v2) | `work_bp = 10000 - free_bp` (**80% → 60%** of remaining emissions, + any empty/capped pool rollover) | Excludes official stories, unbound stories, one-click platform drafts, stories lacking cover + ≥3 sprites, `<3` valid chapters, prompt-injected stories (`judge_injection` → `0%`), and caps at **5 active Work-Pool stories per hotkey** (top 5 by score) |
| **Free-Player Pool** | `1` point per unique verified player completing a chapter for the first time | `free_bp = 2000 + (2000 × min(C, 500)) // 500` (**20% → 40%** of remaining emissions, `N_TARGET = 500`) | Requires `email_verified=true`, `account_age_hours >= 72`, `turns_in_chapter >= 4`; single story capped at **25%** of the Free Pool (excess rolls into Work Pool) |

- **Scoring Changelog:**
  - `SCORING_VERSION = 3` is active from **`2026-12-15 UTC`**: Work-Pool quality weights moved from platform-assigned numbers to **independent validator evaluation** via `twindream_subnet/quality_judge.py` (`--quality-source judge`, default) against public **Rubric v2** (calibrated on AGY `claude-opus-5-5-high` for testnet, yielding `14/20 -> 120%` on *Crimson Crown* and `15/20 -> 133%` on upgraded *Dead Air* → `u16` weights `37688 / 27847`, `57.51% / 42.49%`; planned to migrate to an open-weights model on Bittensor Chutes `SN64` for mainnet after re-calibration); the platform is restricted to listing approval (safety, originality, playability), while the daily log's `quality_weight_pct` field is retained unchanged for reference and outage fallback (`platform_fallback`). Clone (`duplicate_reason`) and prompt-injection (`judge_injection`) stories are excluded from **all three pools** (Paid, Free, and Work) at base eligibility.
  - `SCORING_VERSION = 2` (`2026-12-15 UTC`, superseded by `v3`): paid-pool cap set to `45%` (`= creator share S`), with any shortfall above daily emissions topped up by the platform via market-bought Alpha; max concurrent Work-Pool stories per hotkey = `5` for solo/publisher miners; Work Pool updated from `min(ch, 6) × quality` to `(6 + min(ch, 6) - 3) × quality`; Work/Free split scales dynamically from `80% / 20%` to `60% / 40%` with total filtered free completions `C` up to `N_TARGET = 500` (`42130 / 23405` on Testnet NetUID 717 under platform weights).
  - Earlier on-chain extrinsics recorded in the deployment table above (`8658197-0009`, `46260 / 19275`) were computed under `v1`.
- **Zero Routine Burn:** Official stories take `0` weight; active qualifying miners receive 100% of `65535` `uint16` weights.
- **Empty Paid Pool Behavior:** Before live paid billing is enabled (e.g., during free beta/testnet), `paid_spend_records` is empty and the Paid Pool cleanly evaluates to `0`, rolling 100% into Work + Free pools. Any demo fixture containing simulated paid data MUST set `"is_simulated_paid_data": true`.

---

## Validator-Side Story Quality Judge (`twindream_subnet/quality_judge.py`)

In `Scoring v3`, validators independently score each hash-verified `.story.json` package rather than trusting a platform-assigned quality score:

1. **Deterministic Story Digest (`<= 22,000` chars / `< ~6k` tokens):** Extracts a byte-identical summary containing the story overview, character personas & voice samples, secrets/global route gates, every chapter's beats, key choices, branching state events, closing hook, and an authored prose excerpt, plus all endings and their trigger conditions.
2. **Public Rubric v2 (verbatim in prompt & code; evidence listed before score):**

```text
Rubric v2 (0–4 integer points per item, total 0–20):
General calibration rule: Score 2 means "a competent, ordinary work—most normal passable stories should land here." Score 4 means "rare professional craft—requires concrete textual and structural evidence with no notable shortcuts." Unedited one-click AI drafts that rely on recycled beat skeletons, formulaic character bio templates, disconnected flags, or echoed paragraph structures belong at 1.

1. Plot & pacing (0–4): every chapter advances the story; escalation; a closing hook per chapter.
   - 0: Broken, incoherent, or static chapters that fail to advance a story.
   - 1: Formulaic progression that recycles a near-identical beat pattern across chapters (e.g., confrontation -> abrupt outside interruption -> pulled aside -> choose) with predictable escalation.
   - 2: Competent ordinary work (most normal passable stories should land here): every chapter advances the central conflict through distinct situations, rising stakes, and a functional closing hook.
   - 3: Tightly constructed arc featuring genuine mid-story turning points, concrete time or situational pressure, and sharp chapter-ending hooks.
   - 4: Rare professional craft (requires concrete evidence): multi-act dramatic architecture with earned reversals, structural callbacks or inversions across acts, and sustained tension with zero filler beats.

2. Characters (0–4): clear motives; distinct voices; relationships that develop.
   - 0: Empty, contradictory, or interchangeable placeholder characters with no discernible motive or voice.
   - 1: Template-driven cast whose personas read like structured prompt checklists or stock archetypes, with little unspoken subtext or independent inner life.
   - 2: Competent ordinary work (most normal passable stories should land here): natural character portraits with clear motives, distinguishable speech habits, and a believable central relationship arc.
   - 3: Richly drawn cast whose dialogue carries subtext, competing moral loyalties, and personal history that genuinely complicates how relationships evolve under pressure.
   - 4: Rare professional craft (requires concrete evidence): ensemble of vividly individuated characters across factions or routes with unmistakable speech cadences, layered contradictions, and emotionally earned transformation backed by specific lines in the digest.

3. Weight of choices (0–4): key choices materially change route, state or ending.
   - 0: Cosmetic or broken choices that leave flags, stats, routes, and outcomes unchanged.
   - 1: Superficial or partially disconnected branching (e.g., an early chapter sets a key choice flag that later chapters never check, secrets unlock on chapter count alone without player agency, or intermediate chapters lack flag-gated scenes).
   - 2: Competent ordinary work (most normal passable stories should land here): earlier chapter flags and stat shifts are actively read by subsequent chapter events, secret reveals, and ending triggers.
   - 3: Consequential multi-layered agency combining cross-chapter flag callbacks, conditional intermediate scenes, mid-story failure hazards, and meaningful trade-offs between competing loyalties or goals.
   - 4: Rare professional craft (requires concrete evidence): deeply interlocking cross-act choice web where early moral and tactical decisions reshape intermediate scenes, gate secret knowledge, and culminate in high-stakes dilemmas with no obvious "correct" button.

4. Endings (0–4): distinct endings that pay off earlier choices with emotional reward.
   - 0: Only a single generic ending, or endings disconnected from player choices.
   - 1: Standard minimal ending template (e.g., four N/R/SR/SSR tiers mapped largely to final-chapter checks plus a single early walkout bad end, with brief summary outcomes).
   - 2: Competent ordinary work (most normal passable stories should land here): 5–6+ distinct endings (including earned mid-story or route-specific bad ends) whose triggers reflect accumulated choices and relationship progression.
   - 3: Varied, emotionally resonant ending suite (7+ distinct outcomes across main and bad tiers) paying off specific combinations of gathered truths, moral compromises, and intimacy.
   - 4: Rare professional craft (requires concrete evidence): expansive, meticulously differentiated ending codex (10+ distinct endings or equivalently deep multi-route finales) where every tier resolves both external plot stakes and intimate character callbacks.

5. Prose & originality (0–4): concrete, specific writing; not generic or template-like.
   - 0: Clumsy, repetitive boilerplate or incoherent filler prose.
   - 1: Smooth on the surface but recognizably template-generated prose (e.g., echoing parallel sentence structures or repeated atmospheric openings across chapters, stock gesture clichés, and safe generic diction).
   - 2: Competent ordinary work (most normal passable stories should land here): clean, varied scene prose and natural dialogue free of echoed chapter openings, though imagery and trope execution remain conventional.
   - 3: Distinct, atmospheric writing grounded in domain-specific sensory detail, sharp dialogue subtext, and fresh execution of genre conventions.
   - 4: Rare professional craft (requires concrete evidence): exceptional literary specificity across all sampled chapters—arresting recurring physical motifs, sharp spoken subtext where what characters withhold hits harder than exposition, and zero stock phrasing.

Score-to-weight mapping (pure-integer linear interpolation, 0%..200%):
- total_score <= 5 : 0%
- total_score > 5  : ((total_score - 5) * 200) // 15
  (e.g., 5 -> 0%, 7 -> 26%, 10 -> 66%, 12 -> 93%, 14 -> 120%, 17 -> 160%, 20 -> 200%)
```

3. **Judge Model Calibration & Mainnet Chutes Migration:**
   - **Testnet calibrated model:** **`claude-opus-5-5-high`** on **AGY** (via local `127.0.0.1` OpenAI-compatible bridge), calibrated against a 4-tier benchmark set (one-click draft `5/20 -> 0%`, lightly human-edited draft `7/20 -> 26%`, *Crimson Crown* `14/20 -> 120%`, upgraded *Dead Air on the Lantern* `15/20 -> 133%`).
   - **Mainnet planned model:** Migrate to a fixed open-weights model on **Bittensor Chutes (`SN64`, `https://llm.chutes.ai/v1`)** (such as `deepseek-ai/DeepSeek-V3-0324`, configurable via `JUDGE_BASE_URL`, `JUDGE_API_KEY`, `JUDGE_MODEL`) so validators consume decentralized Bittensor inference directly.
   - **Pre-Mainnet / Model-Switch Launch Checklist Requirement:**
     - [ ] **Mandatory re-calibration before switching judge models:** Before changing the canonical judge model (including migrating from AGY `claude-opus-5-5-high` to an open-weights model on Chutes `SN64`), re-run the 4-story calibration set (`3` runs per story) on the new model and verify all pass criteria (`one-click draft <= 50%`, `lightly edited draft strictly > raw draft`, and `the two flagship stories not both 20/20`).
   - **Variance reduction:** Each story is evaluated **3 times at `temperature = 0`** with concrete evidence required before each integer score, taking the **per-item integer median** before mapping `total_score` (`0..20`) linearly via `max(0, ((total_score - 5) * 200) // 15)` (`0%..200%`, eliminating 50% step cliffs so a 1-point difference shifts weight by only ~13%).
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
│   ├── quality_judge.py     # Validator-side Rubric v2 LLM quality judge, injection guard & cache
│   ├── scoring.py           # 100% pure-integer 3-pool scoring -> exact uint16 weights (v3)
│   ├── validator.py         # `twindream-validator` CLI (dry-run & on-chain SetWeights)
│   └── miner.py             # `twindream-miner` CLI (`check` story, `sign-bind` hotkey)
├── checker/                 # Canonical TypeScript story checker + esbuild standalone bundle
│   ├── src/
│   └── dist/cli.mjs
├── docs/
│   └── ANTI_GAMING.md       # Trust boundaries & 8-attack red-team defense matrix
├── fixtures/
│   ├── sample_daily_log.json              # Signed localnet reproducibility fixture (clearly labeled simulated)
│   ├── sample_story.story.json            # Real-schema, TS-checker-passing story fixture for dedup & red-team CI
│   └── testnet_quality_judge_cache.json   # Published Rubric v2 judge scores & rationales for exact NetUID 717 weight reproduction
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

See [docs/ANTI_GAMING.md](./docs/ANTI_GAMING.md) for the full threat model and honest disclosure of trust boundaries (logs are tamper-evident, story checking/dedup/integer math are bit-identical, and Work-Pool quality is scored independently by each validator against Rubric v2; unpaid player authenticity relies on platform anti-abuse logs and is bounded by the 20%–40% Free Pool cap and 25% single-story Free Pool cap).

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
# Dry-run reproducing exact live NetUID 717 v3 weights (zero wallet & zero API key required):
twindream-validator \
  --api-url https://twindream.app \
  --network test \
  --netuid 717 \
  --judge-cache fixtures/testnet_quality_judge_cache.json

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
