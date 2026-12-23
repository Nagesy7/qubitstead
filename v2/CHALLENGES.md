# Solana Quantum Readiness Challenges — Qubitstead proof board

Public receipts for every [Solana Quantum Readiness Challenge](https://solana.com/quantum/readiness-challenges) Qubitstead has built, so Solana developers and the wider crypto community can check the work themselves: devnet program IDs, finalized transaction links, on-chain compute units, binary sizes, test counts and open-source code.

Live page: [qubitstead.com/challenges](https://qubitstead.com/challenges) · Repository: [github.com/Nagesy7/qubitstead](https://github.com/Nagesy7/qubitstead) · Player: `qubitstead`

**Builder key (DEVNET ONLY):** `9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP` ([Explorer](https://explorer.solana.com/address/9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP?cluster=devnet))

## Read this first

- **Devnet challenges are unaudited reference builds.** Everything in Part 1 runs on Solana **devnet**, holds no real funds, and exists to demonstrate post-quantum signature verification on Solana. None of it is the mainnet vault.
- **The mainnet vaults are separate.** The live Qubitstead vaults are listed in Part 2 and run on Solana **mainnet**.
- **Developer-reviewed, not independently audited.** An independent audit will be commissioned once the 150 SOL audit fund is reached. Funding pace and findings are not guaranteed.
- **Mainnet upgrade authority is temporary.** It is used only for critical security fixes and is burned permanently at 90 days or when the audit completes, whichever comes first.
- General education, not financial advice.

## Summary

**Progress: 5 / 10 challenges.** Challenge 5 is officially **PASSED** on the Solana leaderboard (#12 of 15, player `qubitstead`).

| # | Challenge | Scheme | Status |
|---|-----------|--------|--------|
| 1 | Challenge 1 | See judge page | Live on Devnet |
| 2 | Falcon-512 Spend | Falcon-512 (`177,888` CU) | Live on Devnet |
| 3 | One-Time Winternitz Vault | WOTS+ (`Pinocchio 0.12` + `solana-winternitz 0.3.0`) | Live on Devnet |
| 4 | Falcon Gate | Falcon-512 prepared key + on-chain `u64` nonce replay protection | Live on Devnet |
| 5 | The Heavy Key | FIPS 204 ML-DSA-44 + SIMD-0385 Transaction V1 | PASSED on Solana leaderboard (#12 of 15) |

## Part 1 — Devnet Challenges (Unaudited Reference Builds)

### Challenge 1 — Status: Live on Devnet

- Judge page: https://solana.com/quantum/readiness-challenges/challenge/1
- Finalized tx: [`3R1tMWDYxgwbgD1Cz1ePkgLfPAGv9HarRWZr9Jx5yFXyvH3TV9vMyvyjwjsATZDcYt4wim2hW2JMJrpHeuidUzZo`](https://explorer.solana.com/tx/3R1tMWDYxgwbgD1Cz1ePkgLfPAGv9HarRWZr9Jx5yFXyvH3TV9vMyvyjwjsATZDcYt4wim2hW2JMJrpHeuidUzZo?cluster=devnet)

### Challenge 2 — Falcon-512 Spend — Status: Live on Devnet

- Judge page: https://solana.com/quantum/readiness-challenges/challenge/2
- Scheme: Falcon-512 (`177,888` CU)
- Finalized spend tx: [`FJaBXXY2gkfnJ2curvmCFLECwXpw4hvaMYXtK8YmzncW4Bh8SAizJ3G6ZEYCEWGwbTki2bDoaJFRpD7B9LNve71`](https://explorer.solana.com/tx/FJaBXXY2gkfnJ2curvmCFLECwXpw4hvaMYXtK8YmzncW4Bh8SAizJ3G6ZEYCEWGwbTki2bDoaJFRpD7B9LNve71?cluster=devnet)

### Challenge 3 — One-Time Winternitz Vault — Status: Live on Devnet

- Judge page: https://solana.com/quantum/readiness-challenges/challenge/3
- Scheme: WOTS+ (`Pinocchio 0.12` + `solana-winternitz 0.3.0`), `16,296`-byte SBF binary
- Devnet Program ID: [`7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz`](https://explorer.solana.com/address/7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz?cluster=devnet)
- Deploy tx: [`4dhWoCYBXyKyYDLJnqqku5GddnAjNGq6t5AEBT44UizHUtssfGHrxMNfYtvsyWNs9D8ijjJNGLd5TgsLQ6TuQgMm`](https://explorer.solana.com/tx/4dhWoCYBXyKyYDLJnqqku5GddnAjNGq6t5AEBT44UizHUtssfGHrxMNfYtvsyWNs9D8ijjJNGLd5TgsLQ6TuQgMm?cluster=devnet)
- Spend tx (slot `536193980`, `37,749` total CU / `~34.6k` CU spend): [`5kYCDmAp68xmbGLgoDzdb369CoaPoMP2sBs53t8bW3MvePQH5qC3nmE44EKzpLxUyvcsdgQg2fNsWLZ1p4kVyuAF`](https://explorer.solana.com/tx/5kYCDmAp68xmbGLgoDzdb369CoaPoMP2sBs53t8bW3MvePQH5qC3nmE44EKzpLxUyvcsdgQg2fNsWLZ1p4kVyuAF?cluster=devnet)
- Tests: `8/8` Mollusk + `14/14` live devnet E2E
- Source: [`v2/winternitz-vault`](https://github.com/Nagesy7/qubitstead/tree/main/v2/winternitz-vault)

### Challenge 4 — Falcon Gate — Status: Live on Devnet

- Judge page: https://solana.com/quantum/readiness-challenges/challenge/4
- Scheme: Falcon-512 prepared key + on-chain `u64` nonce replay protection (`Pinocchio 0.12` + `solana-falcon512 0.2.1`), `110,104`-byte SBPF v3 binary
- Devnet Program ID: [`CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx`](https://explorer.solana.com/address/CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx?cluster=devnet)
- Deploy tx (slot `536206332`): [`5KS9Sp6koBt5ZWgEWvu3gUFwEbMDigHaZ9MKinE8eaeu4rBppjadGEgm1igXsRw8saMfFcGaL4ZTHtrbUf4T6mer`](https://explorer.solana.com/tx/5KS9Sp6koBt5ZWgEWvu3gUFwEbMDigHaZ9MKinE8eaeu4rBppjadGEgm1igXsRw8saMfFcGaL4ZTHtrbUf4T6mer?cluster=devnet)
- Register tx (slot `536206592`, `49,636` CU): [`23GYePhuSc4ZLYDs6joPQjcFDtexX5AdaZu3opSQMk8YNL6ejXBuAMRWd8DFcqVcTDrph5WspEjFNsLncJDZ7u7h`](https://explorer.solana.com/tx/23GYePhuSc4ZLYDs6joPQjcFDtexX5AdaZu3opSQMk8YNL6ejXBuAMRWd8DFcqVcTDrph5WspEjFNsLncJDZ7u7h?cluster=devnet)
- Transfer nonce 0 (slot `536206609`, `160,602` CU): [`2bXXRC1KnesLhVHLLEtLCS4wxyjfUugrdZsHphRgDQ6WHJ4fU2mKh5Rc1Lp25wt9fPUEtUieRwvT2DkcJTDg8aiE`](https://explorer.solana.com/tx/2bXXRC1KnesLhVHLLEtLCS4wxyjfUugrdZsHphRgDQ6WHJ4fU2mKh5Rc1Lp25wt9fPUEtUieRwvT2DkcJTDg8aiE?cluster=devnet)
- Transfer nonce 1 (slot `536206622`, `160,369` CU): [`3JF2HKxNpmvZY9FbQs9VtkHyv23oWzwwXbQs67k5NR1J9MtbCvMgTeVWFCVGf7q7Yni7uJoG7fUuZ12nDVLDC6m1`](https://explorer.solana.com/tx/3JF2HKxNpmvZY9FbQs9VtkHyv23oWzwwXbQs67k5NR1J9MtbCvMgTeVWFCVGf7q7Yni7uJoG7fUuZ12nDVLDC6m1?cluster=devnet)
- Live Gate PDA: [`6aAwShsRXUQpsU3zv8b4Pe7Zz7YnUrbJHCuX85t4Ayqe`](https://explorer.solana.com/address/6aAwShsRXUQpsU3zv8b4Pe7Zz7YnUrbJHCuX85t4Ayqe?cluster=devnet)
- Tests: `6/6` Mollusk + `15/15` live devnet E2E (`@noble/post-quantum@0.7.1`)
- Source: [`v2/falcon-gate`](https://github.com/Nagesy7/qubitstead/tree/main/v2/falcon-gate)

### Challenge 5 — The Heavy Key (ML-DSA-44 + SIMD-0385 Transaction V1) — Status: PASSED on Solana leaderboard — #12 of 15 (`qubitstead`)

- Judge page: https://solana.com/quantum/readiness-challenges/challenge/5
- Official judge score: `263,701` CU (worst of 3 valid runs: `263,701`, `263,512`, `263,548` CU). All 5 tampered / wrong-message runs were rejected with custom program error `0x2`.
- Scheme: FIPS 204 ML-DSA-44 prepared key (`21,864`-byte PDA, `Pinocchio 0.12` + `solana-ml-dsa 0.2.0`), `277,448`-byte SBPF v3 binary, SIMD-0385 Transaction V1 (`VersionByte = 129`)
- Devnet Program ID: [`7BmfTNwoswdHPUcgoFWLBKEKiWB8635SYMnNqDUcuYT8`](https://explorer.solana.com/address/7BmfTNwoswdHPUcgoFWLBKEKiWB8635SYMnNqDUcuYT8?cluster=devnet)
- Deploy tx (slot `536212924`): [`3Ub2tu5fbrNefruqhghLER4UiPqqVou4eZHEtfKLcUy26GN4G1zQbeyGWG4TBKopVxdK3S5Y2a1sktjDoPZhtHu4`](https://explorer.solana.com/tx/3Ub2tu5fbrNefruqhghLER4UiPqqVou4eZHEtfKLcUy26GN4G1zQbeyGWG4TBKopVxdK3S5Y2a1sktjDoPZhtHu4?cluster=devnet)
- Judge ML-DSA-44 key account (`21,864` bytes): [`6BVxQqip3ozcsPSB1H4Q8vkX8mnePKJpkKCm7EdCG2oa`](https://explorer.solana.com/address/6BVxQqip3ozcsPSB1H4Q8vkX8mnePKJpkKCm7EdCG2oa?cluster=devnet), register tx [`57HFdTopZNq6MN2zxnp2PDbrc8s6facMWFDp56yqTiK2K9AMwnkVjsJ4b9SX7dXtRcdsfKfN41A7Ys9zwvUE6cLM`](https://explorer.solana.com/tx/57HFdTopZNq6MN2zxnp2PDbrc8s6facMWFDp56yqTiK2K9AMwnkVjsJ4b9SX7dXtRcdsfKfN41A7Ys9zwvUE6cLM?cluster=devnet)
- Self-test SIMD-0385 Transaction V1 verify tx (`2,679`-byte v1 tx carrying the full `2,420`-byte ML-DSA-44 signature, `263,879` CU): [`5BiR82uZrgwoM4REUkeTFsAWz3STfyiKK2wpeegxffkRC5BnVnv3uYmyAw9gDAgdUtrWrU3Lo6c3r7WfZD95eSRK`](https://explorer.solana.com/tx/5BiR82uZrgwoM4REUkeTFsAWz3STfyiKK2wpeegxffkRC5BnVnv3uYmyAw9gDAgdUtrWrU3Lo6c3r7WfZD95eSRK?cluster=devnet)
- Benchmarks: `[init, extend, extend]` setup `~1,084.6k` CU, `verify` `~263.4k` CU
- Tests: `5/5` Mollusk tests including `@noble/post-quantum@0.7.1` interop, plus live devnet `simulateTransaction` with `sigVerify: true`
- Source: [`v2/heavy-key`](https://github.com/Nagesy7/qubitstead/tree/main/v2/heavy-key)

## Part 2 — Live Mainnet Vaults and Lab Receipts

These are **not** devnet challenge builds. They run on Solana mainnet.

- **Live mainnet Vector v3 program:** [`7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8`](https://solscan.io/account/7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8) with 5 Falcon-512 vaults. Full address list: [qubitstead.com/addresses](https://qubitstead.com/addresses).
- **`qubitstead-verify` v1.1.0:** `56/56` dual-RPC checks and offline snapshot replay. Run `npx github:Nagesy7/qubitstead --dual-rpc`. Source: [`bin/qubitstead-verify.mjs`](https://github.com/Nagesy7/qubitstead/blob/main/bin/qubitstead-verify.mjs).
- **Blueshift Vector 2.0 Crypto-Agility Lab:** [`v2/crypto-agility`](https://github.com/Nagesy7/qubitstead/tree/main/v2/crypto-agility), `10/10` tests proving in-place Falcon-512 → ML-DSA-44 / XMSS migration without changing the PDA.

## Disclosures

- Developer-reviewed, not independently audited. Read the [known limits](https://qubitstead.com/limits).
- Mainnet upgrade authority is temporary and burns permanently at 90 days or audit completion (150 SOL audit fund), whichever comes first.
- Devnet builds are reference code for education and benchmarking. Do not deploy them to mainnet with real funds without your own review and audit.
- Numbers on this page are copied from finalized devnet transactions and local test runs. Check them on the linked Explorer pages instead of taking our word for it.
