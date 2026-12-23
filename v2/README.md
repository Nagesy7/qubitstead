# Qubitstead v2 Post-Quantum Integration Suite

Zero-dependency Node.js ESM modules (`>=18`, tested on Node 24) and verified Solana integration blueprint for Qubitstead v2.

## Contents

- `pq-grants/` — Scoped, expiring, cap-limited PQ spend-grant verifier with **AND-semantics hybrid & dual-family quorum** (`ed25519 + falcon-512`, `falcon-512 + xmss`, etc.), fail-closed reason codes, replay/budget ledger, and salted Merkle-root SPL Memo anchors (`qubitstead:v2:split:<root>`). Working-today bridge until Solana `SIMD-0759` activates.
- `pq-recovery/` — Deterministic **Ed25519 ↔ PQ Recovery Binding** (`falcon-512`, `ml-dsa-44`, `xmss`, `slh-dsa-128s`) with real Ed25519 signatures and SPL Memo anchors (`qubitstead:v2:pq-bind:<scheme>:<hash16>`). Working-today bridge until Anza's native `PQ Key Registry` activates.
- `INTEGRATION_BLUEPRINT.md` — Verified Dec 2026 Solana native PQ integration matrix (Blueshift Vector PR #13 + `STARKraft`, Squads mainnet ML-DSA-44 + Falcon-512 multisig, Anza Feb 2027 `SIMD-0759`/`SIMD-0772`, Project Eleven `Yellowpages`, and Algorand/QRL/NEAR/Starknet Solana-fit equivalents).

- `winternitz-vault/`, `falcon-gate/`, `heavy-key/`, `quantum-swap/`, `airlock/`, `crypto-agility-rotation/`, `sphincs-hard-way/`, `qday-audit/` — **devnet-only** sources for Solana Quantum Readiness Challenges 3–10 (10 / 10 passed). See [CHALLENGES.md](CHALLENGES.md). These are unaudited reference builds; the challenge scripts read your own devnet signing keys from `$KEYS_DIR` and no keys are committed.

## Run Tests

```bash
node --test v2/pq-grants/index.test.mjs v2/pq-recovery/index.test.mjs
```

The `pq-grants` and `pq-recovery` modules are MIT-licensed, zero-dependency, and contain no private keys or mainnet write logic. The challenge folders are devnet reference code with their own dependencies (see each folder's README).
