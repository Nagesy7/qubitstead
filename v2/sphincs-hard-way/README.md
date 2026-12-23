# SPHINCS+ the Hard Way (Solana Quantum Readiness Challenge 9)

> **Devnet only. Unaudited reference build.** This challenge ran on Solana devnet with no real funds. It is separate from the live Qubitstead mainnet vaults. Developer-reviewed, not independently audited.

A custom `no_std` **Pinocchio 0.12** program that verifies **SLH-DSA-SHA2-128s (FIPS 205 / SPHINCS+)** signatures on-chain, with zero heap and under 1 KiB of stack, compiled to **SBPF v3**.

- **Result:** PASSED, **#7 of 14**. `342,710` CU normalized (`341,350` raw CU over `1,860` WOTS+ steps).
- Program: [`B9bkchnX1PnH7s6bdsjhM2i92prfrH995sDayadiNWzi`](https://explorer.solana.com/address/B9bkchnX1PnH7s6bdsjhM2i92prfrH995sDayadiNWzi?cluster=devnet) (ProgramData [`8R9fCdqavbZrAuoZvW9SxYBxTqU1Jzbw3vNhDmaMtU4h`](https://explorer.solana.com/address/8R9fCdqavbZrAuoZvW9SxYBxTqU1Jzbw3vNhDmaMtU4h?cluster=devnet), deployed in slot `536230984`)
- Binary: `14,384` bytes, SHA-256 `3f655cb17141c7a496a27620adb029d706aaf2ffec47da6553d79a1909da6a68` (the `.so` is not committed; rebuild it and compare the hash)
- Signature buffer PDA: [`6BpoHviaPQfsW2TsrSP7K8xJyaMtPm3y8MtGHSpiFsjs`](https://explorer.solana.com/address/6BpoHviaPQfsW2TsrSP7K8xJyaMtPm3y8MtGHSpiFsjs?cluster=devnet) (`7,856` bytes, uploaded in 3 transactions at slots `536231735`, `536231747`, `536231759`)
- Judge checks all green: `prove` x2, deploy-before-prove order (slot `536230984` before `536231543`), 4 unchanged controls, all 10 single-byte tampers rejected, wrong message and wrong public key rejected.
- Tests: `26/26` local host tests against [`vectors.json`](vectors.json)

## Layout

- `program/`: the on-chain verifier (`src/slh_dsa.rs` holds the SLH-DSA implementation)
- `host-tests/`: runs the verifier natively against `vectors.json` (from this folder: `cargo run --release --manifest-path host-tests/Cargo.toml`)
- `client/sphincs-v1.ts`: devnet client (upload the signature buffer, call `prove`)

Build the program with the Solana platform-tools SBPF v3 toolchain. The program keypair used for the devnet deploy is not published.

Disclosure: unaudited devnet reference code. Do not use it on mainnet with real funds without your own review and audit.
