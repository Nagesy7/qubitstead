# Qubitstead ($QBTSTD) — public release pack

**Live on Solana mainnet since 23 Dec 2026. Developer-reviewed, not independently audited.**

Site: [qubitstead.com](https://qubitstead.com) · Watch: [qubitstead.com/watch](https://qubitstead.com/watch) · Challenges: [qubitstead.com/challenges](https://qubitstead.com/challenges) · Addresses: [qubitstead.com/addresses](https://qubitstead.com/addresses) · X: [@qubitstead](https://x.com/qubitstead) · Telegram: [t.me/Qubitstead](https://t.me/Qubitstead)

This repository lets anyone independently check what Qubitstead says it built: the pinned patch, the build recipe, the expected binary hash, the verifier tooling and the rules.

## Solana Quantum Readiness Challenges

**10 of 10 challenges passed**, ranked on all 8 optimization boards ([official profile](https://solana.com/quantum/readiness-challenges/u/qubitstead), completed 24 Dec 2026). Public proof board for our devnet challenge builds (program IDs, finalized transactions, compute units, test counts, source): [v2/CHALLENGES.md](v2/CHALLENGES.md) · [qubitstead.com/challenges](https://qubitstead.com/challenges). Devnet challenge builds are unaudited reference code and are separate from the live mainnet vaults.

| # | Challenge | Result | Score |
|---|-----------|--------|-------|
| 1 | Challenge 1 | PASSED | pass/fail |
| 2 | Falcon-512 Spend | #8 | `163,659` CU |
| 3 | One-Time Winternitz Vault | #8 | `27,886` CU |
| 4 | Falcon Gate | #8 | `115,469` CU |
| 5 | The Heavy Key | #8 | `160,816` CU |
| 6 | Quantum Swap | #2 | `56,410` CU |
| 7 | Airlock | #12 | `2,428` B (ties #1 wire size) |
| 8 | Crypto Agility | #4 | `1,153,926` CU (#1 among XMSS -> ML-DSA-44) |
| 9 | SPHINCS+ the Hard Way | #7 | `298,642` CU |
| 10 | Q-Day Audit | PASSED | pass/fail |

Transaction receipts and devnet Explorer links for every challenge are in [v2/CHALLENGES.md](v2/CHALLENGES.md).

## Verify it in 30 seconds

**One command (Node.js 18+, zero dependencies, read-only):**

```bash
npx github:Nagesy7/qubitstead
```

It checks the live mainnet token mint (Token-2022, 6 decimals, supply above 0 and at most the 1,000,000,000 launch cap, reporting current and burned supply, mint/freeze authority revoked), the Vector v3 program and the SHA-256 of the deployed ELF, all 5 Falcon-512 vault PDAs (owner and size) with their balances, the Pump.fun BondingCurve PDA and its creator, the Pump.fun creator vault, and the signed manifest at qubitstead.com against the pinned test vectors in [vectors/mainnet-v1.json](vectors/mainnet-v1.json). It prints a PASS/FAIL table and exits non-zero on any failure. Options: `--json`, `--rpc <url>` (or `SOLANA_RPC_URL`), `--rpc-secondary <url>`, `--dual-rpc`, `--export-snapshot <path>`, `--offline-snapshot <path>`, `--no-site`, `--vectors` (offline self-check), and the CI compute-unit gate flags `--max-cu`, `--cu-report`/`--receipt`, `--baseline`, `--max-cu-delta`, `--write-baseline` and `--tx` (see below). It never signs or sends anything. It does not verify the Falcon-512 manifest signature itself (that needs a Falcon verifier; see `tools/`).

### Don't trust one RPC: dual-RPC cross-check and offline snapshots

```bash
# Ask two independent public RPCs and require them to agree (default secondary: solana-rpc.publicnode.com, no API key needed)
npx github:Nagesy7/qubitstead --dual-rpc
npx github:Nagesy7/qubitstead --rpc https://api.mainnet-beta.solana.com --rpc-secondary https://solana-rpc.publicnode.com

# Save a sealed, pinned snapshot of everything that was read (account payloads, ProgramData SHA-256, signed manifest, RPC metadata, slot, UTC time)
npx github:Nagesy7/qubitstead --dual-rpc --export-snapshot my-snapshot.json

# Replay the ENTIRE suite from a snapshot with zero network calls (works on an air-gapped machine)
npx github:Nagesy7/qubitstead --offline-snapshot vectors/mainnet-snapshot-v1.json
```

- `--dual-rpc` / `--rpc-secondary` read the same accounts from both RPCs and fail (exit 1, with the exact differing field printed) if they disagree on any owner, executable flag, ProgramData SHA-256, mint/freeze/metadata-update authority, vault data, `bonding_curve.creator` or PDA identity. Only balances that move on their own (the Pump.fun creator vault, system PDAs, bonding-curve reserves) may drift by a slot. The two RPCs must be different hosts. If `HELIUS_API_KEY` is set, Helius is used as the default secondary; RPC URL credentials are never printed or written to a snapshot.
- `--offline-snapshot` checks the `snapshotSha256` seal first (any 1-byte edit is rejected with exit 1), then re-runs every PDA, authority and hash check on the saved bytes. The seal detects accidental or malicious edits; it is not a signature, so pin the snapshot's hash or git commit from a source you trust. [vectors/mainnet-snapshot-v1.json](vectors/mainnet-snapshot-v1.json) is a ready-made dual-RPC snapshot of the live deployment.
- Tests: `npm run test:unit` (`node --test`, zero dependencies; `QBTSTD_SKIP_LIVE=1` skips the live mainnet tests).

### CI compute-unit gate: `--max-cu`, `--baseline`, `--write-baseline` (v1.2.0)

`qubitstead-verify` 1.2.0 adds an offline compute-unit (CU) budget and regression gate for CI. It reads CU numbers from JSON files (or one finalized transaction via RPC) and exits non-zero when a build goes over budget or regresses.

```bash
# Bundled, verified Edgenet benchmarks (vectors/cu-benchmarks-v1.json), after the 8 offline vector checks
npx qubitstead-verify --vectors --max-cu 200000     # exit 0: Falcon-512 151,393 / 151,465 CU, ML-DSA-44 197,133 / 197,017 / 197,340 CU
npx qubitstead-verify --vectors --max-cu 100000     # exit 2: over budget

# Your own measurements (one entry, an array, { "entries": [...] }, a saved getTransaction response, or an Edgenet receipts file)
npx qubitstead-verify --cu-report cu-results.json --max-cu 200000

# Save a baseline, then fail CI if any entry grows by more than --max-cu-delta CU (default 0)
npx qubitstead-verify --cu-report cu-results.json --write-baseline cu-baseline.json
npx qubitstead-verify --cu-report cu-results.json --baseline cu-baseline.json --max-cu-delta 500

# Live: gate one finalized transaction's meta.computeUnitsConsumed
npx qubitstead-verify --tx <signature> --rpc https://edgenet.solana.com --max-cu 200000

# Machine-readable summary for CI
npx qubitstead-verify --vectors --max-cu 200000 --json
```

- Entries are matched to the baseline by `name` (or `label`). CU is read from `computeUnitsConsumed`, `cu` or `txComputeUnits`. The baseline diff prints `baseline -> current (delta, %)` per entry. Improvements always pass.
- A baseline entry that is missing from the current results fails with exit 1. A current entry with no baseline is listed as new and only checked against `--max-cu`. If an entry says `verified: false` or carries a transaction error, the run fails with exit 1.
- CU gate exit codes: `0` pass, `1` verification failure, invalid input file, missing baseline entry or failed transaction, `2` CU budget exceeded or baseline regression (also usage or RPC errors). All other modes keep their existing exit codes.
- `--receipt <path>` is an alias for `--cu-report <path>`. `--json` prints `entries`, `summary`, `exitCode` and, with `--vectors`, the vector results.
- The bundled benchmarks are whole-transaction `computeUnitsConsumed` values of finalized Edgenet transactions (Falcon-512 transactions include the 150 CU SetComputeUnitLimit instruction). Account setup transactions are not part of the bundled set.

GitHub Actions:

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 20
- name: CU regression gate
  run: npx qubitstead-verify@1.2.0 --vectors --max-cu 200000 --baseline cu-baseline.json --json
```

Or by hand:

```bash
solana program dump 7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8 dumped-vector.so -u mainnet-beta
sha256sum dumped-vector.so   # expect 0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8
```

The hash of the deployed program (ProgramData `6JVwNcLzWPgMm8sq78FsaZwkGibPLnfR4MmuZG6U8WtZ`) matches the pinned build below. Reproduce the build yourself in [Reproduce and verify](#reproduce-and-verify-vectorso).

## What is post-quantum, and what is not

| Part | Post-quantum? |
|---|---|
| Vector vaults on Solana mainnet (Creator Fee Vault, Quantum Heist, Training, Bug Bounty, Offline Reserve): withdrawals need a **Falcon-512** signature, verified on-chain by the program | **Yes** |
| XMSS hash-based backup vault on Solana mainnet (DKKW25 XMSS, scheme 7) | **Yes — live on mainnet** (`B4xdQifKkEgGmwoNG6AyHJfyL8ejXYNqCWq83RDDixCn`, init tx `3ff3WNs3…WaFYS`) |
| Policy-Vault v1.2 (`4TkF89QmsxWDSZgXp3r7K1hu43utKCVeVhJEMAsYrctR`) — permanently immutable (`--final`, `Authority: none`), WOTS+ Merkle root + Lean 4 verified invariants | **Yes — live on mainnet** (valid capped-spend proof `23Gi25Lf…v4sa`, on-chain drain rejection `kYQqRbSR…GJYpL`) |
| The $QBTSTD token itself (SPL token transfers, holder wallets) | **No.** Ordinary Solana Ed25519 signatures |
| Solana's base transaction signatures and fee payer | **No** |
| The temporary upgrade authority, the build-costs wallet and users' own wallets | **No.** Ordinary Ed25519 keys |

Wording we hold ourselves to: **"PQ-hardened, never quantum-proof."** The token is a normal token. The vault is the experiment.

## Mainnet addresses (checked against the chain)

| Item | Address |
|---|---|
| Token mint ($QBTSTD, 1,000,000,000 launch supply, 6 decimals; supply only falls with on-chain burns; mint and freeze authority revoked) | `2WPoQ2svfpR2rnYSp2uCRoUQTaVeonPrT4tr1rGw5vHk` |
| Vector v3 program | `7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8` |
| ProgramData | `6JVwNcLzWPgMm8sq78FsaZwkGibPLnfR4MmuZG6U8WtZ` |
| Creator Fee Vault (100% inflow) | vault PDA `7QbtYeMNzftEKeRGcRHgryqGfbBj4LdXhwNeQkdDtRoD`, system PDA (the coin's creator on pump.fun) `m5bm2fNusktCZp6JazAC5UBVjTWAcFtDBsmXAp5vEVH` |
| Quantum Heist (35%) | vault PDA `6yLnvZin3EFE5UrDDXzgAAtk2Go6jEQKj6UgKnFRqX8J`, system PDA `2fkucWMR2ZasFqSr819qtThFcdeGd6oJuz4EqDMR8Ghn` |
| Training Vault (15%) | vault PDA `2robpNSSn1CCLTZCvsngAtLpC1GYgDYt4YacemXwro5n`, system PDA `9x3CrEfLeatRX56ftB2bZCKJjhN5Ut1dgugnWBkuGuen` |
| Bug Bounty (20%) | vault PDA `DTFxPpXTAKSnsQHafQecxQWAvVBNetanG9BMkYaAUHRG`, system PDA `3W326vC37vRjgzYNHEEJF7yX2oURa1TuerhRz8maTX8i` |
| Offline Reserve (10%) | vault PDA `Bxn3SKTKVda4fxSGqs9tvn1jtxaVUZTmQ5WDKuDjZ85g`, system PDA `Dcjo9gJTt9ynoB1nhxWoobTPumWZBuCW8S3o5R84neZG` |
| XMSS Backup Vault (DKKW25 XMSS, scheme 7) | vault PDA `B4xdQifKkEgGmwoNG6AyHJfyL8ejXYNqCWq83RDDixCn`, system PDA `B5m5px5n2pvWVCAGhr2NbqV6LH1PjMjWFZWtA5v97xHQ` |
| Policy-Vault v1.2 (permanently immutable `--final`, `Authority: none`) | program `4TkF89QmsxWDSZgXp3r7K1hu43utKCVeVhJEMAsYrctR`, Flywheel PDA `74AFGNxvfyuquCYXnN1dqBJeVfjZKfKpFyGZaJyUtbGJ`, Honeypot PDA `33B1JN9nmzzXMDfCKhtzobt36DHAK9U79w8nuuuNtM9n` |
| Signed manifest fingerprint (SHA-256 of the creator vault's Falcon-512 public key) | `3ce8ca3aeb5daf7d81fe9926351821dd0dcd74812a8106b0aa2b109b50a21091` |

The website's [addresses.json](https://qubitstead.com/addresses) is signed with the creator vault's Falcon-512 key. Never trust an address that is not on the official Addresses page or in this table.

## What Qubitstead is

Most Solana wallets sign with Ed25519 keys that a large enough quantum computer could one day break.
Qubitstead is a Solana experiment: the coin's creator fees on pump.fun go into a **quantum-safe creator vault**
built on [Blueshift Vector](https://github.com/blueshift-gg/vector), which only opens with post-quantum
signatures: **Falcon-512**, with an **XMSS** hash-based backup. The vault is the coin's creator, so creator fees can only be claimed into the vault.

Every two weeks, one public Falcon-512-signed transaction splits the fees:

| Share | Destination | Protection |
|---|---|---|
| 35% | Quantum Heist vault (open cryptographic challenge, see [docs/HEIST_RULES.md](docs/HEIST_RULES.md)) | own Falcon-512 vault |
| 15% | Training Vault (public live testing and education) | own Falcon-512 vault |
| 20% | Bug bounty vault (see [docs/HEIST_RULES.md](docs/HEIST_RULES.md)) | own Falcon-512 vault |
| 20% | Build and running costs; first savings goal is an independent security audit (a goal, not a promise) | plain dedicated wallet, **not** quantum-safe |
| 10% | Reserve, kept offline and cold | own Falcon-512 vault |

- **Dev bag:** about 2% of supply, to be locked on Streamflow with a **3-month cliff, then 12-month linear monthly vesting**. The lock link is not published yet; check the Addresses page.
- **Contact:** X [@qubitstead](https://x.com/qubitstead), Telegram [t.me/Qubitstead](https://t.me/Qubitstead), or [@AusTraderNSW](https://x.com/AusTraderNSW).

## Audit status and upgrade policy

- **Developer-reviewed, not independently audited.** Prosper 33 commits to commissioning an independent third-party audit once the **150 SOL audit-fund target** is reached. Funding pace and audit findings are not guaranteed, and we will publish what an audit finds, good or bad.
- **Upgrade policy: Option B (locked 23 Dec 2026).** The program is live with a **temporary upgrade authority**, used only for critical security fixes. Until it is burned, that key *can* replace the program's code, and it is an ordinary Ed25519 key. It is burned publicly with `solana program set-upgrade-authority 7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8 --final` **90 days after launch or when the independent audit is complete, whichever comes first**, with no extensions. **The burn has not happened yet.** See [docs/UPGRADE_POLICY.md](docs/UPGRADE_POLICY.md).

## Required public disclosures

These disclosures are published on the website, the pinned post and here. Please read them before relying on anything.

1. **Developer-reviewed, not independently audited.**
   An outside crypto review has not been done yet. See the audit commitment above. The audit fund is a goal, not a promise.

2. **New, unaudited signatures with a hard limit per key (audit finding #9).**
   The XMSS backup uses one-time signatures. Each key can sign at most 256 times, and reusing one would weaken it. Our signer switches to a fresh key at signature 254. It never wraps around or silently reuses an old one; if it can't rotate safely, it refuses to sign. These post-quantum schemes and their settings (including shorter 23-byte hashes) are new and have not been independently audited.
   *Note:* the 256-signature guard and rotation are enforced by our client-side signer, not by the chain. A different client, or a restored old backup, is not stopped by it.

3. **Vault re-creation resets the count (audit finding #2).**
   If a vault is ever closed and re-made, its used-signature count starts again from zero. Our signer blocks reusing a key, but the chain itself doesn't.
   *Applies to XMSS:* closing and recreating an XMSS vault resets the on-chain used-leaf counter to 0, and anyone can re-create the same address. Treat a closed or drained XMSS key as burned.

Also disclosed: Solana's base transaction signatures, the fee payer, the temporary upgrade authority, the build-costs wallet, the token and users' own wallets all use ordinary (classical) keys.

### Security scans run (not an audit)

Automated scans on 13 Dec 2026: Sec3 X-Ray (ran but could not read this code style; inconclusive, not counted as a pass), Auditware Radar (29 flags reviewed, none real issues), cargo-audit and bun audit (issues only in test or off-chain tooling, none in the deployed program), Clippy (no code warnings). Automated scans are not an audit.

## What is pinned

| Item | Value |
|---|---|
| Upstream | Blueshift Vector, commit [`4b31a5dab4fe52555e84c19fc89f53c31f3a1c5a`](https://github.com/blueshift-gg/vector/commit/4b31a5dab4fe52555e84c19fc89f53c31f3a1c5a) |
| Patch | [patches/vector-v3-patch.diff](patches/vector-v3-patch.diff) |
| Build | `cargo build-sbf --arch v3 --manifest-path programs/vector/Cargo.toml` |
| Toolchain used | Agave / solana-cli 4.4.1 (the version Vector's CI uses), cargo-build-sbf 4.5.0, platform-tools **v1.57** (SBF Rust 1.95.0) |
| `vector.so` size | 570,992 bytes |
| `vector.so` SHA-256 | `0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8` |
| Mainnet program ID | `7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8` |

The binary itself is **not** committed here, to keep the repository text-only. Anyone can dump the
on-chain program and compare:

```bash
solana program dump 7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8 dumped-vector.so -u mainnet-beta
sha256sum dumped-vector.so   # expect 0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8
```

### What the patch changes (the entire delta from upstream)

The binary is **not** byte-identical to upstream `4b31a5d`. The patch:
- enables `static-syscalls` on `solana-nostd-sha256`, `solana-nostd-keccak`, `solana-winternitz` and `solana-secp256k1`, because mainnet SIMD-0500 disables deploying SBPF v0–v2 programs;
- vendors `brine-ed25519 0.7.0` (`vendor/brine-ed25519`) with **one function changed** to call `sol_curve_multiscalar_mul` at its static syscall ID (`0x60a40880`);
- changes `declare_id!` (and the SDK `PROGRAM_ID`) to the mainnet program ID `7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8`;
- updates `Cargo.lock`, and moves the off-chain SDK to `@noble/post-quantum ^0.8.0`.

Please review this diff first.

## Reproduce and verify `vector.so`

```bash
# 1. Upstream source at the pinned commit
git clone https://github.com/blueshift-gg/vector.git
cd vector
git checkout 4b31a5dab4fe52555e84c19fc89f53c31f3a1c5a

# 2. Vendor pristine brine-ed25519 0.7.0 from crates.io (the patch then modifies two of its files)
cargo fetch
mkdir -p vendor
cp -r "$(ls -d ~/.cargo/registry/src/*/brine-ed25519-0.7.0 | head -1)" vendor/brine-ed25519
chmod -R u+w vendor/brine-ed25519

# 3. Apply the Qubitstead patch (check its hash first, from the release folder: sha256sum -c CHECKSUMS.sha256)
patch -p1 < /path/to/qubitstead-release/patches/vector-v3-patch.diff

# 4. Build with platform-tools v1.57 (Agave 4.4.1)
cargo build-sbf --arch v3 --manifest-path programs/vector/Cargo.toml
rm -f target/deploy/vector-keypair.json     # auto-generated build keypair; not needed, never publish it
ls -l target/deploy/vector.so               # expect 570992 bytes
sha256sum target/deploy/vector.so           # expect 0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8
```

Check the files in this pack, from the root of this repository:

```bash
sha256sum -c CHECKSUMS.sha256 --ignore-missing
./scripts/check-release-clean.sh
```

This procedure was re-run from scratch on 23 Dec 2026 (Sydney time), starting from a `git archive` of upstream
`4b31a5d` plus pristine `brine-ed25519 0.7.0`, and produced a byte-identical `vector.so` (570,992 bytes) with the
pinned SHA-256. A different platform-tools version may produce a different hash; use v1.57.

## Verify a birth record

Qubitstead will publish a **birth record** (not published yet; the token launched before it was signed, and the website says so): a canonical JSON record (token mint, creator vault PDA, program ID,
program SHA-256, Falcon-512 public-key hash, the 35/15/20/20/10 split and the upgrade-authority policy), signed with
Falcon-512 and optionally timestamped with OpenTimestamps.

```bash
cd tools
node verify-birth-record.mjs birth-record.json                    # exit 0 and VERIFIED only if every check passes
node verify-birth-record.mjs birth-record.json proof.ots          # also checks the .ots digest
```

The verifier also checks `<name>.canonical.json` next to the record if present, so `sha256sum` of that file must equal
`record_sha256`. It needs Node 18+ and makes no network requests. Its dependencies (`@noble/hashes` 1.8.2 and
`@noble/post-quantum` 0.6.1, both MIT, plus their `@noble` dependencies) are vendored unmodified in `tools/node_modules/`,
so no `npm install` is needed. `tools/lib.mjs` holds the shared verification helpers.

Checks performed: record digest equals `record_sha256`; public-key SHA-256 matches the record and envelope; signed-message
domain is `qubitstead-birth-record-v1:`; the Falcon-512 signature verifies; the split is 35/15/20/20/10; the dry-run flag is consistent.

## Contents

| Path | What it is |
|---|---|
| [README.md](README.md) | This file |
| [v2/CHALLENGES.md](v2/CHALLENGES.md) | Solana Quantum Readiness Challenges proof board: 10 / 10 passed, exact ranks, CU / wire sizes and devnet Explorer links |
| [v2/](v2/README.md) | Devnet challenge sources: `winternitz-vault` (C3), `falcon-gate` (C4), `heavy-key` (C5), `quantum-swap` (C6), `airlock` (C7), `crypto-agility-rotation` (C8), `sphincs-hard-way` (C9), `qday-audit` (C10) |
| [CHECKSUMS.sha256](CHECKSUMS.sha256) | SHA-256 of `vector.so`, the patch and the verifier |
| [patches/vector-v3-patch.diff](patches/vector-v3-patch.diff) | Exact diff from upstream Vector `4b31a5d` |
| [tools/verify-birth-record.mjs](tools/verify-birth-record.mjs) | Birth-record verifier |
| [docs/AUDIT_READINESS.md](docs/AUDIT_READINESS.md) | Handoff notes for an independent auditor |
| [docs/UPGRADE_POLICY.md](docs/UPGRADE_POLICY.md) | **Locked (23 Dec 2026)**: Option B, temporary upgrade authority, burned at 90 days post-launch or audit completion, whichever comes first |
| [docs/HEIST_RULES.md](docs/HEIST_RULES.md) | **Locked (23 Dec 2026)**: Quantum Heist (35%) and bug bounty (20%) rules; the Heist vault must be swept on-chain to win it |
| [scripts/check-release-clean.sh](scripts/check-release-clean.sh) | Scans this pack for secrets and local paths, and checks checksums |

## Licence

Blueshift Vector is MIT-licensed (Copyright (c) 2026 Blueshift Labs Limited). The vendored `@noble/*` packages are MIT-licensed.
Qubitstead's own additions are provided for verification and review.

---
Qubitstead is an experiment. Developer-reviewed, not independently audited. General education, not financial advice.
Nothing here promises any future token value.
