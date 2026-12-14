# TwinDream Subnet Anti-Gaming & Verification Architecture (`docs/ANTI_GAMING.md`)

This document summarizes the threat model, deterministic code defenses, trust boundaries, and known limitations implemented in `twindream-subnet`. Every attack below is verified automatically in CI via `python scripts/redteam_audit.py` using schema-valid `.story.json` fixtures (checked by the canonical TypeScript story checker) and clearly labeled offline simulated play/spend data.

---

## Trust Boundaries (Honest Disclosure)

We explicitly separate what is **cryptographically / deterministically verified by validators** from what relies on **platform anti-abuse controls**:

1. **Independently verified by any validator (zero trust in platform scoring):**
   - **Tamper-evident logs:** Daily play and settled paid-spend logs are serialized as canonical JSON, hashed with SHA-256, and signed with the subnet owner's on-chain Bittensor `sr25519` hotkey (`metagraph.owner_hotkey`). Any post-hoc alteration invalidates the commitment.
   - **Story file integrity & playability:** Validators download every story's `.story.json` (pinned by `?hash=<content_hash>`), locally recompute `SHA-256(canonical_json(story))`, and run the canonical TypeScript story checker (`node checker/dist/cli.mjs`) to verify qualified chapters, reachability, and art pack presence.
   - **Catalogue-wide clone detection (including official benchmarks):** Validators fingerprint **all** stories in the catalogue — including `is_official=true` benchmarks (which take top priority in dedup while still earning `0` emissions) — using `twindream_subnet/dedup.py` over the real `.story.json` schema (`chapters[*].beats`, `chapters[*].events`, `globalEvents`, `derivedFlags`, `secrets`, and `endings[*].trigger`, plus full authored prose).
     - **Standalone text clone:** `5-word shingle Jaccard >= 70%` (`7000 bp`) → auto-excluded from Work Pool.
     - **Structural + text corroborated clone:** exact skeleton match OR `>= 85%` structural feature-graph Jaccard (`8500 bp`) **AND** `>= 10%` 3-word shingle overlap (`1000 bp`) → auto-excluded from Work Pool.
     - **Skeleton-only match (low prose overlap):** if two stories match structurally (`>= 85%`) but share `< 10%` 3-word prose overlap, the validator does **NOT** auto-zero the miner; instead it emits a `review_flag` for manual inspection to avoid false positives on honest stories of similar scale.
   - **Bit-identical integer weight calculation:** `twindream_subnet/scoring.py` uses 100% arbitrary-precision integer arithmetic (zero floats) to produce exact `uint16` weights summing to `65535`.
2. **Relies on platform records (bounded by mechanism design):**
   - Whether an unpaid player account is a unique human relies on platform anti-abuse logs (6-digit email OTP verification, `>= 72h` account age, `>= 4` turns per chapter, Cloudflare IP rate limits). That is why the **Free-Player Pool is capped at 20%** of remaining emissions and **no single story can take more than 25% of the Free Pool**.
   - Initial `quality_weight_pct` (`0–200%`) values are published by the platform with public rubric scores and written rationales; Work Pool eligibility expires automatically after **30 days**, after which stories earn solely from real player completions and paid spend.

---

## 7-Attack Red-Team Matrix (`scripts/redteam_audit.py`)

| # | Attack Vector | Mechanism Defense in Code | Observed Outcome |
| :--- | :--- | :--- | :--- |
| 1 | **Paid-Pool Wash Trading + Spot-Dump Arbitrage** | `PAID_REVENUE_CAP_PCT = 55`, conversion at `max(alpha_7d, alpha_spot)`, 14-day refund window, emissions-or-cash exclusivity | \$100 self-spend during 50% spot dip returns ≤ \$55 emissions (strict net loss ≥ \$45) |
| 2 | **Free-Player Sybil Bot Swarm** | `email_verified=True`, `account_age_hours>=72`, `turns_in_chapter>=4`, dedup `(anon_player_id, world_id, chapter_number)`, single-story cap = 25% of Free Pool | 60 unverified/new/short bots earn `0`; even 100 aged accounts cap at 5% total emissions |
| 3 | **Paraphrased Narrative-Skeleton Clone (+ Irrelevant Event)** | `dedup.py` extracts real-schema graph features (`beats`, `events`, `globalEvents`, `endings.trigger`, connected flags) + 3-word prose corroboration (`>= 1000 bp`) | Renamed-ID, lightly paraphrased clone with 1 dummy event (`5-gram < 70%`) matches `>= 85%` skeleton + `>= 10%` 3-gram → cloner weight = `0` |
| 4 | **Platform 1-Click Draft / Missing Art / Unapproved / Short Spam** | `from_platform_draft=True` excluded, `has_required_art` requires real cover + ≥3 sprites, `approved_at` defaults `null` & `quality_weight_pct` defaults `0`, `>= 3` valid chapters | All 4 spam classes earn `0`; honest miner receives `65535/65535` |
| 5 | **Single-Hotkey Story Flooding & Chapter Padding** | `MAX_WORK_STORIES_PER_HOTKEY = 3`, `MAX_QUALIFIED_CHAPTERS = 6` | 10 stories × 20 chapters (200 ch) capped strictly to 3 × 6 (18 ch) |
| 6 | **Official Story Self-Dealing** | `is_official=True` unconditionally excluded before any pool math (while still included in the dedup corpus) | Official stories always receive `0` weight |
| 7 | **Post-Commitment Daily Log Tampering** | Canonical JSON SHA-256 + `sr25519` owner hotkey verification | Modifying any single field immediately fails verification |

---

## Known Limitations & Planned Improvements

We intentionally avoid over-claiming what deterministic hashing can solve:

1. **Ground-up heavy rewrites (known limitation):** If an attacker takes an existing story and rewrites virtually every sentence from scratch (dropping 3-word shingle overlap below 10%) — or significantly restructures chapter/event graphs while copying the plot concept — deterministic shingle + graph matching will **not** auto-zero the submission. When the narrative skeleton still matches `>= 85%`, `dedup.py` surfaces a `review_flag` for human review rather than risking false positives against honest creators.
   - *Planned (post-hackathon):* Add semantic embedding similarity during platform review (with published similarity evidence) while keeping the on-chain validator scoring path 100% deterministic.
2. **Unpaid player uniqueness (known limitation):** Validators cannot cryptographically prove that an unpaid player account corresponds to a unique human. This trust surface is bounded structurally by capping the Free-Player Pool at `20%` of non-paid emissions and capping any single story at `25%` of the Free Pool (`<= 5%` of total emissions).
3. **Bootstrap quality rubric (known limitation):** Early `quality_weight_pct` values are assigned manually with public rationales rather than by an automated decentralized panel. The 30-day Work Pool expiry ensures long-term emissions shift to verifiable player completions and settled paid spend.

Run the audit suite locally at any time:
```bash
python scripts/redteam_audit.py
```
