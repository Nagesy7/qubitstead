# Qubitstead v2 - crypto-agility test (Blueshift Vector: Migrate / XMSS / ML-DSA-44 / Falcon-512)

**Local only.** Mollusk (the Solana runtime in-process) against Blueshift's real verifier builds. No validator, no RPC, no devnet,
no mainnet, no wallet, no real keys (all keys are throwaway, generated in memory by the test). Nothing here is deployed.

## What was verified upstream (exact)

| Item | Result |
|---|---|
| Repo | https://github.com/blueshift-gg/vector |
| PR #13 | "Add Winternitz/XMSS rotation and ML-DSA-44", **MERGED** 2026-10-09 (UTC), merge commit **`9a4d9265b114c3f8115ec4995e49765a8dc61240`** (head `b9694bd`). Matches the blueprint's `9a4d926`. |
| Does PR #13 contain `Migrate`? | **No.** `grep -ri migrate` at 9a4d926 finds nothing. PR #13 = one program per scheme (own program IDs), in-scheme rotation for Winternitz/XMSS only. |
| Where `Migrate` landed | **PR #37** `feat/migrate-in-place`, merge `e7e830a` (2026-12-12). Cross-scheme, in place, same address. |
| Tested commit (upstream `master`) | **`07d7ca379268e9fad099725ae10c0f5ec957e1af`** (2026-12-23, version `0.2.0-rc.2`; 238 commits after PR #13). |
| Architecture at that commit | "Vector 2.0": one Vector program (`vector6ET6FCE7SuVSX4sySruk7LmVKbgrHKfGZMeny`) + separate **verifier programs** per scheme (Ed25519, ML-DSA-44, Falcon-512, secp256k1, EIP-191, XMSS). Winternitz was **removed** (`018c0f9`, 2026-12-19). |
| Instruction discriminants (`VectorInstruction` repr(u8), declaration order) | `0 Advance`, `1 Passthrough`, `2 Initialize`, `3 Withdraw`, `4 Close`, `5 InitializeNonce`, `6 CloseNonce`, `7 Migrate` |
| `Migrate` layout | accounts `[vector (signer, mut), new verifier (executable), payer (signer, mut), system program]`; data `[0x07, state_len u16 LE, key_hash[32] = SHA256(verifier || new_key)]` (35 bytes). Runs inside a `Passthrough` (vector signs via PDA). Clears the nonce to zero. The new key is then installed by `Initialize` at the same address (anyone can send it). |
| Schemes (README table) | Ed25519 (in audit), ML-DSA-44 key 1,312 B / sig 2,420 B (in audit), **Falcon-512 (unaudited)** 897 B / 666 B, **XMSS (unaudited)** 41 B / 1,037 B, 256 sigs per key, secp256k1, EIP-191, MAYO-2. README states: *"Vector 2.0 is not deployed and no audit of it is complete."* (I did not check chain state.) |

## What compiled and passed

- Upstream suite at the pinned commit, host build, Mollusk: **15 + 96 passed, 0 failed, 1 ignored** (the ignored test regenerates fixtures); includes upstream `migrate.rs` (every scheme -> every scheme).
- Qubitstead harness (`harness/qbtstd_crypto_agility.rs`): **10 passed, 0 failed** (see BENCHMARK_REPORT.md).
- PR #13 commit itself (9a4d926): its test crate compiles on the host, but it ships **no prebuilt `.so` files** and its programs cannot be built here
  (the installed `cargo build-sbf` is Solana 2.1.21 with an embedded cargo 1.79, which cannot parse the `solana-ml-dsa` dependency, which needs edition 2024). Result: 1 passed / 35 failed, all 35 "program ELF not found". Not a PR defect; no PR #13 numbers are reported. The current-master numbers cover the same schemes through the committed verifiable builds.
- **Not rebuilt from source:** the program under test is Blueshift's committed verifiable build `crates/testing/vector.so` (sha256 `727f0a8e...a95e8`), plus the six committed `tests/verifiers/*.so`. `cargo build-sbf --arch v3` is unavailable with the installed Solana 2.1.21 (needs 4.x). Hashes are in the report. Treat results as "behaviour of Blueshift's published binaries", not "of the source I read".

## What the Qubitstead harness does (per target scheme; atomic and split modes)

1. Real `Initialize` of a **Falcon-512** vault (Vector 2.0's Falcon verifier), funded with 5 SOL in the vault PDA and 2 SOL in its System PDA.
2. Falcon-512 spends (Withdraw from the vault, System transfer from the System PDA), measured.
3. `Migrate` signed by the Falcon key to **ML-DSA-44**, **XMSS**, and (control) a fresh Falcon-512 key:
   *atomic* = Migrate + the new key's `Initialize` call(s) in one transaction; *split* = Migrate alone, then Initialize separately (tests the zero-nonce "no key acts" window).
4. Asserts: same vault address, same owner program, vault lamports not reduced (no rent top-up needed when funded), System PDA balance untouched, nothing left to the receiver, stored verifier = new scheme.
5. Asserts the old Falcon key is dead: fresh Falcon withdraw, Falcon System-PDA spend, Falcon re-Migrate (attacker tries to move the vault), a Falcon tx signed before the migration but never sent, and replay of a Falcon tx that landed before - all refused. During the limbo window the same set is refused.
6. New key spends (Withdraw + System transfer), exact lamports checked; replay of the landed tx refused; XMSS leaf re-use refused, next fresh leaf accepted (positive control).
7. Extra: Falcon CU over 8 signatures; Ed25519-source Migrate to measure Migrate's own overhead (+~470 CU); fresh-vault Initialize costs.

## Run it

```
cd v2/crypto-agility
./run.sh                 # clone @ pinned commit into /tmp/qbtstd-pr13, build into /tmp/qbtstd-pr13-target, run all, rewrite report
SKIP_UPSTREAM=1 ./run.sh # harness only (~1 min after first build)
```
Needs: Rust >= 1.97.1 (box has 1.100.1), git, python3, network for the clone and crates.io. ~2.6 GB under /tmp. `run.sh` overlays the harness
file onto a scratch clone only (adds `solana-message`/`solana-hash` dev-deps and one `mod` line); it never commits, pushes or touches this repo.
Falcon-512 signing is randomised, so Falcon CU varies ~166K-177K per run; other numbers move only by the PDA bump search.

## Files

- `run.sh` - reproducible runner. `make_report.py` - turns harness output into the report.
- `harness/qbtstd_crypto_agility.rs` - the Rust test module.
- `BENCHMARK_REPORT.md`, `results.json` - every measurement and assertion from the last run.

## Key findings for Qubitstead

1. **Crypto-agility works as advertised, in place.** Falcon-512 -> ML-DSA-44 / XMSS keeps the vault address, the vault lamports, and the System PDA balance; only the new key can spend afterwards; the old Falcon key, stale or landed old signatures, and a Falcon-signed re-Migrate are all refused.
2. **Migrate itself is nearly free**: +~470 CU over a plain spend and ~523 bytes (V1). Cost sits in the old key's signature and the new key's Initialize.
3. **ML-DSA-44 is the expensive target**: spend ~263K CU and ~2.8 KB (V1 only); activating the key (Initialize x3) ~1.12M CU in three txs. Migrate + all 3 Initialize in one tx measured ~1.29M CU, which is within 8% of the 1.4M cap. Prefer Migrate+first Initialize atomically (README advice), then the rest separately.
4. **XMSS is the cheap target**: spend ~40.5K CU, 1,444 B (V1; still over the legacy 1,232 B limit), Initialize ~2K CU. But it is stateful (256 signatures per key; the leaf counter is advanced on-chain by the Verify update) and **unaudited**: never sign the same leaf twice off-chain, and plan a re-Migrate before leaf 256.
5. **Falcon-512 fits a legacy tx** (1,038 B) at ~166-177K CU; ML-DSA-44 and XMSS need V1 transactions (SIMD-0385 format, the SDK refuses anything else that is oversized).
6. **Mainnet v3 cannot just gain Migrate.** The deployed Qubitstead program (Vector v3, `7iEa8k...`) is a different program from upstream Vector 2.0 (`vector6ET6...`): different program ID (so different PDA addresses), different account layout, and Falcon built in rather than a separate verifier. Adopting Migrate means a **new Vector 2.0 deployment and new vaults**; existing v3 vaults would move once (Falcon-signed withdrawal to a new 2.0 vault), after which every later scheme change is a Migrate with no fund movement. I did not read mainnet to confirm v3 internals; this follows from the blueprint's description plus Vector 2.0's account layout.
7. **Safe-adoption rules** (from the Migrate docs and these tests): the new key does not sign Migrate, so prove you can sign with it first and keep its bytes until the last Initialize lands (a lost or verifier-refused new key loses the vault); send Migrate with the first Initialize in the same tx so a refused key fails the whole tx; migrate before the old key is breakable; do not close a migrated vault that still owns anything; fund vaults above rent so no payer top-up is needed when the account grows (ML-DSA-44 grows the vector account from 1,136 to 21,968 bytes; rent top-up was 0 only because the test vault held 5 SOL).
8. **Do not rely on Vector 2.0 for mainnet yet**: upstream says it is not deployed and unaudited; Falcon-512 and XMSS verifiers are labelled unaudited; verifier programs are trusted for their accounts, and an upgradeable verifier means whoever holds its upgrade authority. Qubitstead should pin ELF hashes and require immutable (authority-burned) verifier deployments.

## Corrections suggested for ../INTEGRATION_BLUEPRINT.md (not edited here)

- PR #13 did not add `Migrate`; `Migrate` is PR #37 (2026-12-12). PR #13's "106 B identity + current_public_key[41]" XMSS layout and Winternitz support are superseded: Winternitz is removed and XMSS/ML-DSA-44 are separate verifier programs behind a single Vector 2.0 program.
- "All three schemes fit within CU limits" is true but ML-DSA-44 needs V1 transactions and ~263K CU per spend, ~1.1M CU to activate.

