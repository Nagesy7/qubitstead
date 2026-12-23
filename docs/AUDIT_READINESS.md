# Qubitstead — external auditor handoff

Status: **developer-reviewed, NOT independently audited.** Prepared 23 Dec 2026 (Sydney time). The Vector v3 program and $QBTSTD are live on Solana mainnet (deployed 23 Dec 2026). The tests listed below all run locally; none of them touch mainnet.

Paths below are relative to the Qubitstead source trees supplied to the auditor; this public pack contains the patch, checksums and birth-record verifier.

## 1. What is in scope

| Item | Pin |
|---|---|
| On-chain program | Blueshift **Vector @ `4b31a5d`** (full `4b31a5dab4fe52555e84c19fc89f53c31f3a1c5a`), built for SBPF v3 |
| Binary | `vector.so`, 570,992 B (not committed to this pack; rebuild it as below) |
| Binary SHA-256 | `0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8` |
| Mainnet program ID | `7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8` (ProgramData `6JVwNcLzWPgMm8sq78FsaZwkGibPLnfR4MmuZG6U8WtZ`); the deployed bytes hash to the pinned SHA-256 above |
| Temporary upgrade authority | Retained for critical security fixes only; address kept private for security (deliberately not listed in this pack). Will be burned, see section 5 |
| Off-chain client | Browser Wallet Vault (SOL + SPL/Token-2022) |
| Experimental chain | Local single-sequencer PQ chain + Solana Memo state-root anchoring |
| Launch tooling | Pre-flight, birth record, mint pre-generation (verifier included here: `tools/verify-birth-record.mjs`) |

**The binary is not byte-identical source to upstream 4b31a5d.** It is a `git archive` of 4b31a5d plus the diff in [`patches/vector-v3-patch.diff`](../patches/vector-v3-patch.diff):
- `static-syscalls` enabled on solana-nostd-sha256, solana-nostd-keccak, solana-secp256k1, solana-winternitz (mainnet SIMD-0500 disables deploying SBPF v0–v2);
- `brine-ed25519 0.7.0` vendored (`vendor/brine-ed25519`) with **one function changed** to call `sol_curve_multiscalar_mul` at its static syscall ID (`0x60a40880`);
- `declare_id!` changed to the mainnet program ID above;
- upgraded `Cargo.lock`; off-chain SDK moved to `@noble/post-quantum 0.8.0`.

Please review that diff first; it is the entire delta from upstream.

**Rebuild and compare** (full steps, including vendoring pristine `brine-ed25519 0.7.0`, are in the [README](../README.md))
```bash
# in the patched Vector tree, toolchain: Agave 4.4.1, platform-tools v1.57
cargo build-sbf --arch v3 --manifest-path programs/vector/Cargo.toml
rm -f target/deploy/vector-keypair.json
sha256sum target/deploy/vector.so   # expect 0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8
```
On mainnet, `solana program dump 7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8 dumped.so -u mainnet-beta && sha256sum dumped.so` must give the same hash.

## 2. How to run the tests (all local; nothing touches mainnet)

| Target | Command | Last known result |
|---|---|---|
| Vector v3 on a local validator with mainnet's feature set | start the local mainnet-feature validator, then run the v3 test script (`mainnetfeat`, also `sealed`) | 21/21 e2e (13 Dec 2026) |
| Wallet Vault unit tests | `npm test` | 40/40 (24 core + 16 key-guard) |
| Wallet Vault build + typecheck | `npm run build` | clean |
| Wallet Vault on-chain e2e (isolated local Agave) | `npm run test:e2e` (SOL + SPL; classic, Token-2022, Token-2022 TransferFee) | pass; includes on-chain rejection of tampered destination, replay, overdraw |
| Wallet Vault browser e2e | `npm run build`, then the UI and key-guard browser e2e scripts | pass |
| PQ Chain | `cargo test --workspace` | 18/18 at Phase 2 (count may rise as the quorum-signing work lands) |
| Launch tools | `npm test` | 11/11 |
| Upstream Vector suite (reference tree) | `cargo test --workspace` in a copy of Vector @ 4b31a5d | 97 passed, 0 failed, 1 ignored (Audit Sentry, 13 Dec 2026) |

Earlier automated review: Audit Sentry notes (12 findings, none critical/high on-chain; it explicitly cannot vouch for the Falcon-512 / XMSS cryptography).

## 3. Not covered by any review so far (please focus here)
1. **Cryptographic correctness** of `solana-falcon512` and the DKKW25 XMSS implementation in `solana-winternitz`/`solana-xmss` (XMSS parameters: 256 signatures per key, 23-byte truncated hashes).
2. The v3 patch above (syscall IDs and the vendored brine-ed25519 change).
3. Wallet Vault transaction construction: Falcon-signed Passthrough into `Token::TransferChecked`, signed-buffer layout (Compute Budget inside the signed bytes), the 1,232 B packet-limit margin (SOL withdraw 975–1,007 B est., SPL withdraw 1,106 B / 1,118 B with priority fee; creating the destination ATA inside the signed tx would be 1,212 B, so it is a separate pre-tx).
4. Side channels and secret handling in the browser (scrypt + AES-256-GCM encrypted key in IndexedDB).

## 4. Known threat boundaries (published as "Known limits")

| Boundary | What is and is not protected | Mitigation / status |
|---|---|---|
| **Ed25519 fee payer** | Falcon-512 signs vault PDA, destination, amount, mint and nonce/advance. The Solana fee payer and the base layer stay classical Ed25519 and are **not** bound by the Falcon signature. A fee payer can pay or withhold the transaction but cannot redirect or change vault funds. A quantum attacker could still break Ed25519 keys elsewhere (wallets, deployer, upgrade authority). | Wording is "PQ-hardened, never quantum-proof". The Wallet Vault shows a Security Boundary readout beside every withdraw preview, plus a Rewrite Guard and a Session Fee-Payer fallback against wallets that inject instructions. |
| **256-signature rotation (audit #9)** | XMSS keys sign at most 256 times; reuse breaks security. Falcon-512 itself is stateless, but the client applies the same cap as policy. | Wallet Vault key guard counts each produced signature per key hash (localStorage, travels in the backup JSON), warns at 200, hard-blocks at 256 and offers guided rotation. Client-side only: a different client or a restored old backup is not stopped. |
| **XMSS closed-vault leaf reset (audit #2)** | Closing and recreating an XMSS vault resets the on-chain used-leaf counter to 0 and anyone can re-create the same address. The chain cannot detect key reuse. | Key guard keeps a tombstone registry of retired key hashes and refuses to create, import, sign with or deposit to them. Recommendation stands: treat a closed/drained XMSS key as burned; the signer's own persisted record is the authority. |
| **No persistent XMSS leaf ledger in the reference signer (audit #3)** | Restores, crashes or a second instance can reuse a leaf. | Needs an append-only fsynced ledger and single-writer lock before real value. Not yet built. |
| **Expiry / CU headroom (audit #5, #6)** | A withheld signed tx stays valid until its `valid_until` slot; Falcon advance + withdraw used 175,829 of 200,000 CU in the reference test. | Wallet Vault sets `valid_until = slot + DEFAULT_EXPIRY_SLOTS` and signs a Compute Budget limit inside the buffer (SPL withdraw uses 220,000 CU). |
| **PQ Chain is single-sequencer (local devnet)** | Solana Memo anchoring proves when a state root existed, not decentralised consensus. | Roadmap: public read-only node, then ML-DSA-44 multi-validator quorum. Do not market as a live network. |
| **Token-2022 scope** | Transfer-hook and non-transferable mints are blocked; other extensions warn. | UI blocks unsupported mints. |

## 5. Upgrade authority (locked 23 Dec 2026: Option B)

See [UPGRADE_POLICY.md](UPGRADE_POLICY.md) for the plain-English comparison. **Locked (23 Dec 2026): Option B.** The program was deployed with a temporary upgrade authority, used only for critical security fixes. It is burned publicly with `solana program set-upgrade-authority 7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8 --final` **90 days after launch or when the independent audit is complete, whichever comes first**, with no extensions. The burn has not happened yet.

Until then, the authority can replace the program's code. It is a classical Ed25519 key and is not quantum-safe. Any upgrade during the window will be announced with the new binary hash published.

| Option | Summary | Chosen? |
|---|---|---|
| A. `--final` at deploy | Immutable from day 1; no bug fixes ever; ships unaudited code permanently | No |
| **B. Temporary authority, then `--final`** | Allows patching audit findings; single key can swap the program until the burn | **Yes** |
| C. Multisig authority, then `--final` | No single point of failure; slower, more setup | No |

## 6. Handoff checklist
- [ ] Share `vector.so`, the patch diff, the Audit Sentry notes, this file and the repos' READMEs.
- [ ] Auditor reproduces the SHA-256 above.
- [x] Upgrade policy decided: Option B (see section 5). Record it in the birth record (`upgrade_authority_policy`: `upgradeable_retained` until the burn).
- [ ] Re-run the test table after any change; keep the `.so` hash pinned.
