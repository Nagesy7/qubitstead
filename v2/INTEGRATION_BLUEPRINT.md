# Qubitstead v2 — Solana Native Post-Quantum Integration Matrix & Alternatives Blueprint

*Last verified: 23 December 2026 (Sydney / UTC+11). Every item below distinguishes strictly between what is **live on Solana mainnet today**, what is a **working-today off-chain / SPL Memo bridge**, and what is **devnet or pending Solana L1 activation**.*

---

## 1. Current Qubitstead v1 Baseline (Live on Solana Mainnet Today)

- **Program:** Blueshift Vector v3 deployed at `7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8` (ProgramData `6JVwNcLzWPgMm8sq78FsaZwkGibPLnfR4MmuZG6U8WtZ`, pinned ELF SHA-256 `0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8`).
- **Active PQ scheme:** **Falcon-512** (897-byte public key, verified on-chain inside Vector v3) protecting 5 live mainnet vault PDAs (Creator Fee, Quantum Heist 35%, Training 15%, Bug Bounty 20%, Offline Reserve 10%).
- **Known v1 gaps addressed by v2:**
  1. Single PQ family (lattice-only Falcon-512) — no hash-based fallback yet.
  2. No in-place key/scheme rotation (`Vector Migrate`) deployed yet.
  3. Automated fee-split execution still needs an Ed25519 fee payer until native PQ fee payers (`SIMD-0759`) activate.
  4. Legacy Ed25519 wallets have no native Solana L1 PQ recovery registry until Anza's `PQ Key Registry` activates.

---

## 2. Ecosystem Integration Matrix (Verified Dec 2026)

| Project / Ecosystem | Verified Status (Dec 2026) | Solana Fit (4 KB v1 tx / 1.4M CU) | Direct Qubitstead v2 Integration OR Working-Today Alternative |
|---|---|---|---|
| **Blueshift `Vector`** (`github.com/blueshift-gg/vector`, PR #13 merged Oct 9, 2026, commit `9a4d926`) | **Live / merged in repo:** adds **Winternitz** (849 B sig, 1-time + rotation), **XMSS** (1,037 B sig, 256 sigs/tree, DKKW25 target-sum + Keccak-256, 106 B account separating permanent `identity` PDA seed from `current_public_key[41]`), and **ML-DSA-44** (2,420 B sig, 1,312 B pubkey, ~20.5 KB prepared-key PDA). | **Fits Solana mainnet.** All three schemes use Vector's `Advance` / `Passthrough` / `Migrate` flow within Solana CU limits. | **Direct upgrade (Vector v3 → v4):** Adopt `Vector Migrate` for in-place key/scheme rotation without moving vault funds; add **XMSS** (hash-based) and **ML-DSA-44** (NIST FIPS 204) verifier adapters alongside Falcon-512. |
| **Blueshift `STARKraft`** (`github.com/blueshift-gg/starkraft`) | **Devnet / experimental:** post-quantum ZK STARK proofs verified on Solana for proving wallet ownership and key migration without exposing private Ed25519 keys. | **Devnet-verified** (multi-tx / verifier program). Not yet audited for mainnet TVL. | **Track for v2.1+:** Use as an optional migration proof path so legacy Ed25519 holders can prove ownership privately when migrating to PQ vaults, once audited. |
| **Squads Protocol** (Mainnet PQ Multisig, Dec 14, 2026) | **Live on Solana mainnet:** Squads approved a mainnet 2-of-3 multisig transaction signed by **ML-DSA-44 + Falcon-512** keys (Dec 14, 2026). | **Fits Solana mainnet** (production-proven on mainnet with Falcon-512 and ML-DSA-44). | **Direct integration (`Airlock` pattern):** Put v2 Reserve and Heist vaults behind a **2-of-2 or 2-of-3 dual-scheme PQ Squads multisig** pairing a **lattice key** (Falcon-512 or ML-DSA-44) with a **hash-based key** (XMSS / SLH-DSA-128s) so a single cryptographic break cannot sweep funds. |
| **Anza / Firedancer / Solana PQ Working Group** (`SIMD-0759`, `SIMD-0772`, `PQ Key Registry`) | **Pending L1 activation:** On Dec 17, 2026, Anza accelerated mainnet PQ transaction signing (`SIMD-0759`, ML-DSA-44 fee payer & signing) + consensus safety (`SIMD-0772`, ML-DSA-44 Alpenglow finality votes) from Mar 31, 2027 to a **February 2027 developer target**. Not active on mainnet yet. | **Native L1** once activated. | **Working-today alternatives shipped in this repo:**<br>1. **`v2/pq-grants/`** (alternative to `SIMD-0759`): Scoped, expiring, cap-limited spend grants signed by hybrid/dual-PQ quorum + disposable zero-balance Ed25519 relayer.<br>2. **`v2/pq-recovery/`** (alternative to `PQ Key Registry`): Ed25519 → PQ recovery bindings anchored via SPL Memo today, designed to migrate cleanly into Anza's native registry once live. |
| **Project Eleven (`Yellowpages`)** | Solana PQ Working Group member; PQ key-binding registry linking legacy Ed25519 wallets to post-quantum recovery keys. | **Fits Solana mainnet** (off-chain signed statement + on-chain commitment/memo). | **Working-today implementation in `v2/pq-recovery/`:** Deterministic domain-separated `QUBITSTEAD/v2/pq-recovery-binding` statement + `qubitstead:v2:pq-bind:<scheme>:<hash16>` SPL Memo anchor for Falcon-512, ML-DSA-44, XMSS, and SLH-DSA-128s. |
| **Algorand** (Falcon-1024 accounts) | Live Falcon-1024 on Algorand L1. | **Does NOT fit Solana v1 tx cleanly** (Falcon-1024 pubkey is 1,793 B, sig ~1,280 B; heavier CU). | **Solana equivalent:** **Falcon-512** (897 B pubkey, ~666 B sig — already live on Qubitstead mainnet) + **Hybrid Ed25519 + PQ AND-semantics** (implemented in `v2/pq-grants/`) so both classical and PQ keys must agree. |
| **QRL** (XMSS + QRL 2.0 ML-DSA-87 RC1) | Live XMSS on QRL L1; QRL 2.0 RC1 uses ML-DSA-87. | **ML-DSA-87 does NOT fit Solana 4 KB v1 tx** (4,627 B sig + 2,592 B pubkey). | **Solana equivalent:** **DKKW25 XMSS** (1,037 B sig, 256 sigs/tree with rotation via Blueshift Vector PR #13) + **ML-DSA-44** (2,420 B sig, prepared-key PDA) + **3-tx SLH-DSA-128s** upload for cold-storage hash-based fallback. |
| **NEAR** (ML-DSA signing) | Shipping ML-DSA support on NEAR. | **ML-DSA-44 fits Solana** via prepared-key PDA (~20.5 KB account) & Squads/Vector. | **Solana equivalent:** **ML-DSA-44** via Blueshift Vector PR #13 and Squads mainnet multisig. |
| **Starknet** (Falcon + STARK proofs) | Falcon account abstraction + STARK validity proofs. | **Falcon-512 fits natively**; STARK proofs fit via **Blueshift `STARKraft`** (devnet). | **Solana equivalent:** **Falcon-512** (live today) + **`STARKraft`** (track for v2.1 migration proofs once audited). |

---

## 3. Honest Boundary: On-Chain vs Off-Chain in `v2/`

- **`v2/pq-grants/` (Off-chain relayer policy + on-chain SPL Memo anchor):**
  - Enforces canonical JSON, domain separation (`QUBITSTEAD/v2/grant`), per-action & cumulative lamport caps, expiry, replay nonces, split-bps immutability (`[3500, 1500, 2000, 2000, 1000]`), and **AND-semantics quorum** (e.g., `["ed25519", "falcon-512"]` or `["falcon-512", "xmss"]`) **fail-closed**.
  - Ed25519 verification runs natively via Node.js `node:crypto`. PQ signature verification uses pluggable verifier callbacks (designed for `@noble/post-quantum` off-chain and Blueshift Vector on-chain) and **fails closed** (`VERIFIER_UNAVAILABLE`) if a required PQ verifier is not provided.
  - Fortnightly fee-split payouts are anchored on Solana via a salted SHA-256 Merkle root in SPL Memo (`qubitstead:v2:split:<64-hex-root>`).
  - *Honest note:* Until `SIMD-0759` activates on Solana L1, the relayer's Solana transaction fee is paid by a disposable zero-balance Ed25519 fee payer that holds zero vault authority.
- **`v2/pq-recovery/` (Off-chain signed statement + on-chain SPL Memo anchor):**
  - Produces a real Ed25519-signed binding committing a legacy Solana wallet to a PQ recovery key hash (`sha256(scheme || 0x00 || pq_pubkey)`) with strict byte-length validation for Falcon-512 (897 B), ML-DSA-44 (1,312 B), XMSS (41 B Vector / 64 B RFC 8391), and SLH-DSA-128s (32 B).
  - *Honest note:* This does not override Solana L1 Ed25519 consensus rules today; it creates a tamper-evident, pre-Q-Day on-chain record via SPL Memo (`qubitstead:v2:pq-bind:<scheme>:<hash16>`) ready for social/protocol recovery and future migration into Anza's native `PQ Key Registry`.

---

## 4. Qubitstead Vector v3 → v4 Upgrade Checklist (Mainnet Roadmap)

1. **Devnet verification first:** Deploy Vector PR #13 (`XMSS` + `ML-DSA-44` + `Migrate`) on Solana devnet and test in-place key rotation without moving vault SOL.
2. **Dual-family `Airlock` multisig:** Stand up a Squads 2-of-2 / 2-of-3 PQ multisig combining **Falcon-512 (lattice)** + **XMSS or SLH-DSA-128s (hash-based)** for future Reserve & Heist v2 vaults.
3. **Wire `v2/pq-grants/` to automated fee splits:** Use a disposable zero-balance relayer gated by Falcon-512 + Ed25519 AND-quorum grants and stamp each fortnightly split with a `qubitstead:v2:split:<root>` SPL Memo.
4. **Independent audit & authority burn:** Complete the committed independent security audit (150 SOL allocation) and honor the Option B upgrade-authority burn deadline (no later than 23 March 2027) — aligning with Anza's February 2027 `SIMD-0759` / `PQ Key Registry` window.
