# TwinDream Subnet Anti-Gaming & Verification Architecture (`docs/ANTI_GAMING.md`)

This document summarizes the threat model, deterministic code defenses, trust boundaries, and pre-mainnet roadmap controls for `twindream-subnet` (live on **Bittensor Testnet `NetUID 717`**). Every code defense in the matrix below is verified automatically in CI via `python scripts/redteam_audit.py` using schema-valid `.story.json` fixtures (checked by the canonical TypeScript story checker) and clearly labeled offline simulated play/spend data.

---

## Trust Boundaries (Honest Disclosure)

We explicitly separate **post-publication immutability & deterministic rule execution** (which any validator verifies independently) from **off-chain consumer telemetry** (where the platform is the data source and is constrained by auditability and mechanism design):

1. **Independently verified by any validator (zero trust in platform scoring math):**
   - **Tamper-evident daily logs:** Daily play and paid-spend logs freeze at `00:05 UTC`, are serialized as canonical JSON, hashed with SHA-256, and signed with the subnet owner's on-chain Bittensor `sr25519` hotkey (`metagraph.owner_hotkey`). Any post-hoc alteration invalidates the commitment. *(Planned for Final/Mainnet: anchor a rolling SHA-256 hash chain `head[t] = SHA-256(head[t-1] : date : commitment[t])` daily on-chain via `UID 0` `set_commitment`, so a single on-chain slot proves the entire historical log sequence without requiring an archive node.)*
   - **Story file integrity & playability:** Validators download every story's `.story.json` (pinned by `?hash=<content_hash>`), locally recompute `SHA-256(canonical_json(story))`, and run the canonical TypeScript story checker (`node checker/dist/cli.mjs`) to verify qualified chapters, reachability, and art pack presence.
   - **Catalogue-wide clone detection (including official benchmarks):** Validators fingerprint **all** stories in the catalogue — including `is_official=true` benchmarks (which take top priority in dedup while still earning `0` emissions) — using `twindream_subnet/dedup.py` over the real `.story.json` schema (`chapters[*].beats`, `chapters[*].events`, `globalEvents`, `derivedFlags`, `secrets`, and `endings[*].trigger`, plus full authored prose).
     - **Standalone text clone:** `5-word shingle Jaccard >= 70%` (`7000 bp`) → auto-excluded from Work Pool.
     - **Structural + text corroborated clone:** exact skeleton match OR `>= 85%` structural feature-graph Jaccard (`8500 bp`) **AND** `>= 10%` 3-word shingle overlap (`1000 bp`) → auto-excluded from Work Pool.
     - **Skeleton-only match (low prose overlap):** if two stories match structurally (`>= 85%`) but share `< 10%` 3-word prose overlap, the validator does **NOT** auto-zero the miner; instead it emits a `review_flag` for manual inspection to avoid false positives on honest stories of similar scale.
   - **Bit-identical integer weight calculation:** `twindream_subnet/scoring.py` uses 100% arbitrary-precision integer arithmetic (zero floats) to produce exact `uint16` weights summing to `65535`.

2. **Relies on platform records (constrained by transparency, receipts, and dTAO economics):**
   - **Off-chain gem & play attribution:** Because players top up a **universal platform Gem wallet** (and spend Gems per turn or on-demand CG across stories), on-chain crypto inflows prove total crypto revenue, while per-story Gem spend and unpaid chapter completions come from platform records.
   - **Per-receipt creator & player auditability:** Creators earn exclusively through a miner hotkey — either their own solo hotkey or a **Publisher Miner** (analogous to TTedu's tutor agencies, where any revenue split between publisher and signed writers is private between them; the platform no longer pays a separate non-miner creator cash share). For bound miner stories, every paid Gem spend is published as an anonymized receipt (`receipt_id`, `world_id`, `net_paid_gems`, UTC date — no personal data or cross-receipt user link). Paying players can verify their own receipts in `/wallet`, and creators/publishers can audit every attributed spend on their stories, making under-reporting or misattribution visible to affected parties. Unbound stories can still be published and played, but earn `0` rewards, do not enter the Paid Pool, and any spend on them stays with the platform (alongside `0`-emission official stories, which keep private financials).
   - **Unpaid player uniqueness:** Bounded structurally by scaling the **Free-Player Pool from 20% up to at most 40%** of non-paid emissions (`free_bp = 2000 + (2000 * min(C, N_TARGET)) // N_TARGET` with `N_TARGET = 500`, while the Work Pool steps down from 80% to 60%) and capping **any single story at 25% of the Free Pool** (`<= 5%–10%` of non-paid emissions), alongside 6-digit email OTP verification, `>= 72h` account age, `>= 4` turns in a completed chapter, and Cloudflare IP rate limits (with per-device-fingerprint and per-IP-range completion caps in the exported log planned before mainnet).
   - **Owner self-dealing alignment:** Pure cryptography cannot stop a platform operator from secretly funding or favoring a puppet miner; constraints here are **economic and reputational**. Official stories earn `0` emissions, all story weights/rationales and spend distributions are public, and under Bittensor dTAO the subnet owner already earns the owner's default 18% share (in staked Alpha) plus consumer product profit. Self-dealing does not increase total emissions, but it diverts miner emissions away from honest creators — which would drain creator supply, community trust, and Alpha value.

---

## 7-Attack Red-Team Matrix (`scripts/redteam_audit.py`)

| # | Attack Vector | Mechanism Defense in Code | Observed Outcome |
| :--- | :--- | :--- | :--- |
| 1 | **External Paid-Pool Wash Trading + Spot-Dump Arbitrage** | `PAID_REVENUE_CAP_PCT = 45` (`= creator share S`), conversion at `max(alpha_7d, alpha_spot)`, real payment backing check, fixed 45% total creator payout (emissions first + platform market-bought Alpha top-up; no carry-over) | \$100 external self-spend during 50% spot dip returns ≤ \$45 total (strict net loss ≥ \$55) |
| 2 | **Free-Player Sybil Bot Swarm** | `email_verified=True`, `account_age_hours>=72`, `turns_in_chapter>=4`, dedup `(anon_player_id, world_id, chapter_number)`, dynamic Free Pool `20%..40%` (`N_TARGET=500`), single-story cap = 25% of Free Pool | 60 unverified/new/short bots earn `0`; 100 aged accounts cap at 6% and even 600 aged accounts (`C >= 500`) cap at 10% total emissions |
| 3 | **Paraphrased Narrative-Skeleton Clone (+ Irrelevant Event)** | `dedup.py` extracts real-schema graph features (`beats`, `events`, `globalEvents`, `endings.trigger`, connected flags) + 3-word prose corroboration (`>= 1000 bp`) | Renamed-ID, lightly paraphrased clone with 1 dummy event (`5-gram < 70%`) matches `>= 85%` skeleton + `>= 10%` 3-gram → cloner weight = `0` |
| 4 | **Platform 1-Click Draft / Missing Art / Unapproved / Short Spam** | `from_platform_draft=True` excluded, `has_required_art` requires real cover + ≥3 sprites, `approved_at` defaults `null` & `quality_weight_pct` defaults `0`, `>= 3` valid chapters | All 4 spam classes earn `0`; honest miner receives `65535/65535` |
| 5 | **Single-Hotkey Story Flooding & Chapter Padding** | `MAX_WORK_STORIES_PER_HOTKEY = 5`, `MAX_QUALIFIED_CHAPTERS = 6`, v2 Work units `(6 + min(ch, 6) - 3)` (`6..9` units/story) | 10 stories × 20 chapters (200 ch) capped strictly to top 5 stories × 9 max units (45 units) |
| 6 | **Official Story Self-Dealing** | `is_official=True` unconditionally excluded before any pool math (while still included in the dedup corpus) | Official stories always receive `0` weight |
| 7 | **Post-Commitment Daily Log Tampering** | Canonical JSON SHA-256 + `sr25519` owner hotkey verification | Modifying any single field immediately fails verification |

---

## Paid-Pool Settlement & Chargeback Defense Design (Pre-Mainnet Paid Launch)

During the current public free beta / testnet phase, live billing is disabled (`paid_spend_records` is empty and rolls 100% into Work + Free pools). Before enabling real payments on mainnet, the Paid Pool transitions from a blunt 14-day hold to **next-day (`00:05 UTC`) settlement** backed by five layered controls:

1. **Fixed 45% Creator Share — Emissions First + Market-Bought Alpha Top-Up (`S = 45%`, *pre-mainnet design*):** At each UTC day's `T+1` (`00:05 UTC`) settlement, each emission-taking story earns a fixed **`45%`** (`S = 45`) of its daily net revenue:
   - **Creator entitlement:** `entitlement_i = net_revenue_i × 45%`.
   - **Emissions pay first:** `Paid Pool = min(total_net_revenue × 45%, total_daily_miner_emissions)`, allocated proportionally to each story's net revenue share, with USD converted to Alpha at `max(7d_avg_price, spot_price)`.
   - **Platform tops up any shortfall:** `shortfall_i = entitlement_i − paid_pool_value_i`. Whenever `total_net_revenue × 45%` exceeds that day's miner emissions, the platform uses cash to **buy subnet Alpha on the open market** and sends it to the miner's `coldkey` (or pays USDT if the miner opts into stablecoin payouts), recording every market-buy transaction's on-chain tx hash in that day's public log.
   - **Effects:** Regardless of revenue scale, creators always receive **45%** of net revenue, external self-spending always loses **≥ 55%** (≥ \$55 per \$100 spent), high consumer revenue directly creates verifiable on-chain Alpha buy pressure, and **there is no carry-over** across days.
2. **Next-Day (`T+1`) Settlement (No Carry-Over — Shortfall Topped Up by Platform):** Verified crypto (USDT/USDC/TAO) and 3DS-passed Stripe Gem consumption on bound miner stories are included in the next `00:05 UTC` frozen daily log (spend on unbound or official stories is excluded from the Paid Pool and retained by the platform). Because any Paid-Pool demand above 100% of that day's miner emissions is immediately covered by the platform's market-bought Alpha (or USDT) top-up rather than deferred, **there is no cross-day carry-over or unpaid emission backlog**. All Work-Pool windows and clawback liabilities attach permanently to `world_id` rather than any individual hotkey.
3. **3D Secure (3DS) Liability Shift:** Card checkouts require **3DS authentication** (shifting stolen-card fraud chargeback liability to the issuing bank); non-3DS or high-risk Stripe Radar transactions are excluded from Paid-Pool scoring.
4. **Explicit Non-Refundable Digital Goods Policy:** Stripe Checkout enforces mandatory Terms acceptance (`Non-refundable` on checkout and receipts, plus explicit EU/UK consent to immediate digital delivery waiving the 14-day statutory withdrawal right). Platform operators do not issue discretionary refunds on purchased Gems, and the timestamped `receipt_id` consumption log serves as primary dispute evidence against "service not received" claims.
5. **Hit-and-Run Chargeback Mitigation (Exact Clawback + Card Ban + Per-Payer Cap + Sunk Registration Costs):**
   - *Threat:* An attacker uploads a throwaway approved story, spends \$100 on their own card, claims `T+1` payout, files a bank chargeback, and abandons the story/account.
   - *Mitigations:* (a) 3DS + non-refundable consent + per-turn consumption logs make bank disputes high-probability losses for the attacker (losing ≥ \$55 per \$100 spent, plus dispute flags); (b) any refunded or disputed spend is clawed back **1:1** from the story's future Paid-Pool points and unpaid top-ups (without slashing honest creators' deposits on third-party buyer refunds, preventing competitor refund-griefing); (c) any disputing `card.fingerprint` is permanently blocked from Paid-Pool eligibility across all accounts; (d) **Alpha submission deposit** *(mainnet design, not yet implemented)*: required on story submission (~3 days of average Work-Pool rewards) and forfeited if the submission is rated `0%` or if the creator abandons the account with unpaid chargeback clawback debt — alongside the non-refundable mainnet `BurnedRegister` fee and the cost of producing a checker-passing, illustrated 3-chapter story; and (e) **Per-payer cap** *(pre-mainnet)*: Each card fingerprint counts for at most 20% of a story's daily paid score, so a story needs at least 5 distinct payers to earn its full paid score. If overall card dispute rates ever exceed safety thresholds, card spend falls back to a delayed settlement window while irreversible crypto remains `T+1`.

### Top-Up Payout Execution (*pre-paid-launch design*)

All items below take effect once paid billing launches and `bound_story_net_revenue × 45%` exceeds daily miner emissions (*pre-paid-launch design*):

1. **Recipient (`coldkey` snapshot on Day `D`):** Day `D`'s top-up is paid to the on-chain `coldkey` that owned the miner `hotkey` bound to that story on Day `D`. When the daily log freezes at `00:05 UTC`, it records the `hotkey -> coldkey` mapping from the subnet metagraph so any validator can verify ownership directly on-chain. Only miners registered on the subnet and actively bound to the story on Day `D` earn Day `D` top-ups.
2. **Miner deregistration:** Top-ups already earned before deregistration are still paid out in full to the original `coldkey` from Day `D`'s snapshot (never forfeited). After deregistration, subsequent revenue on that story no longer accrues to the deregistered hotkey; once the story rebinds to a new miner under the 24-hour deregistration fallback rule, earnings accrue to the new miner from the effective UTC date.
3. **On-chain execution (staked Alpha via `transfer_stake`, or optional `USDT`; no fiat payouts):** The `T+1` settlement job aggregates top-ups per `coldkey`, uses the platform's TAO treasury to stake-buy subnet Alpha directly in the subnet liquidity pool under the team validator `hotkey` (executing a real open-market Alpha buy), and uses Bittensor's `transfer_stake` extrinsic to transfer ownership of that staked Alpha to each miner's `coldkey`, writing the transaction hashes into the next day's public log. Miners may opt to receive `USDT` instead; the platform never sends fiat payouts to miners — following the same default staked-Alpha-to-coldkey (+ optional `USDT`) precedent used on mainnet by **Lium (`SN51`)**.
4. **Minimum payout batching & split buys:** Payouts trigger per `coldkey` once accrued top-ups reach **\$10** (amounts below \$10 roll forward to the next payout). Large Alpha purchases are split into multiple smaller orders spread across the day to reduce AMM price impact.
5. **Key isolation & fund security:** Automated payouts use a dedicated **payout `coldkey`** funded with at most 1–2 weeks of expected payout volume, strictly separated from the subnet owner `coldkey` and main treasury. Before paid launch, we will evaluate Bittensor proxy accounts to restrict the automated signer's permissions strictly to staking and `transfer_stake` extrinsics.
6. **USD-to-TAO treasury conversion:** The operating company opens a corporate exchange account (one-time KYB), schedules recurring bank transfers from fiat revenue, buys TAO programmatically via exchange API, and withdraws exclusively to the pre-whitelisted payout wallet address. This pipeline is needed **only** once `revenue × 45%` exceeds 100% of daily miner emissions (until then, native emissions cover the full 45% with zero platform coin purchases), and the same corporate account handles the **25%–30% net-profit Alpha buybacks**.

### Pre-Paid-Launch Operational Checklist (*pre-paid-launch design*)

Before enabling real paid top-ups on mainnet:
- [ ] Open corporate exchange account (complete one-time company KYB and whitelist payout address).
- [ ] Provision dedicated capped payout `coldkey` (isolated from owner `coldkey` and main treasury; evaluate staking/transfer-only Bittensor proxy restrictions).
- [ ] Implement automated `T+1` top-up settlement job (`hotkey -> coldkey` metagraph snapshot, \$10 threshold aggregation, split AMM stake-buys + `transfer_stake` / optional `USDT`, and next-day log tx-hash recording).

---

## Known Limitations & Planned Improvements

We intentionally avoid over-claiming what deterministic hashing can solve:

1. **Ground-up heavy rewrites (known limitation):** If an attacker takes an existing story and rewrites virtually every sentence from scratch (dropping 3-word shingle overlap below 10%) — or significantly restructures chapter/event graphs while copying the plot concept — deterministic shingle + graph matching will **not** auto-zero the submission. When the narrative skeleton still matches `>= 85%`, `dedup.py` surfaces a `review_flag` for human review rather than risking false positives against honest creators.
   - *Planned (post-hackathon):* Add semantic embedding similarity during platform review (with published similarity evidence) while keeping the on-chain validator scoring path 100% deterministic.
2. **Daily on-chain hash-chain anchoring (planned before Final / Mainnet):**
   - Anchor each day's frozen log hash onto `UID 0` `set_commitment` as a cumulative hash chain (`head[t] = SHA-256(head[t-1] : date : commitment[t])`), with graceful validator warning if a day's chain tx is delayed.
3. **Story-level miner binding, transfer & daily-log binding signatures (*post-Final*; today each creator account binds one hotkey):**
   - **Two-party story binding:** An author selects a miner hotkey (their own solo hotkey or a Publisher Miner's) for a specific `world_id`, and the miner signs an `sr25519` challenge containing `(world_id, creator_handle, hotkey, nonce, network)` (plus `story_content_hash`). Once both confirm, the binding takes effect starting from the next UTC day's log (solo creator-miners confirm themselves).
   - **Story transfer conditions (effective next UTC day):** A bound story can move to a new hotkey if either **(a)** mutual confirmation — the author initiates, the current miner hotkey signs release, and the new miner hotkey signs acceptance; or **(b)** 24-hour deregistration fallback — the current miner hotkey has been absent from the subnet metagraph continuously for ≥ 24 hours, allowing the author to rebind unilaterally with only the new miner's acceptance signature.
   - **Non-resetting `world_id` state:** Transferring a story **never** resets its 30-day Work-Pool window (still measured from initial `approved_at`), any unpaid chargeback clawback debt stays attached to `world_id`, and already-distributed emissions are never clawed back retroactively.
   - **Log-embedded binding signatures:** Every bound story in the daily log includes the miner's `sr25519` confirmation signature; validators verify each signature individually and treat any story with a missing or invalid signature as unbound (`0` rewards).
4. **Bootstrap quality rubric (known limitation):** Early `quality_weight_pct` values are assigned manually with public rationales rather than by an automated decentralized panel. The 30-day Work Pool expiry ensures long-term emissions shift to real player completions and paid spend.

Run the audit suite locally at any time:
```bash
python scripts/redteam_audit.py
```
