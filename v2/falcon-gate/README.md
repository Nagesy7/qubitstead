# Falcon Gate (Solana Quantum Readiness Challenge 4)

**Devnet only. Unaudited.** A Pinocchio SBF v3 program that holds lamports behind a Falcon-512 public key and pays out against Falcon-512 signed intents with on-chain `u64` nonce replay protection. No Ed25519 key authorises payouts.

- Scheme: `solana-falcon512 = "=0.2.1"` (standard SHAKE256, `TURBO = false`). Public key 897 B (stored prepared as 1,024 B NTT form), padded compressed signature 666 B (`0x39` header), message = 32-byte SHA-256 digest used as is.
- Signer (client): `@noble/post-quantum@0.7.1` (`falcon512padded`).
- Player / builder key (compiled into `prove`): `9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP` (player `qubitstead`).
- Devnet program: `CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx` (upgradeable, upgrade authority = builder key). See [DEPLOYMENT.md](DEPLOYMENT.md).

## Interface (Anchor-style 8-byte discriminators, raw little-endian args)

| ix | discriminator | args | accounts |
|---|---|---|---|
| `prove` | `34f61aa1d3aa56d7` | `nonce[32]` | none; return data = `sha256(nonce ‖ OWNER)` |
| `register` | `d37c430fd3c2b2f0` | `public_key[897]` | payer (s,w), gate (w), System |
| `transfer` | `a334c8e78c0345ba` | `amount u64 LE`, `signature[666]` | gate (w), recipient (w) |

Gate = PDA `["gate", sha256(public_key)]`, owned by the program, data = `prepared_pubkey[1024] ‖ nonce u64 LE` (1,032 bytes, 8-byte aligned).
Signed digest = `sha256("quantum-ready:gate:" ‖ gate ‖ recipient ‖ amount_le ‖ nonce_le)`.

## Design notes

- **Prepare once, verify many:** `register` decodes and forward-NTTs the 897-byte wire public key once in a `#[inline(never)]` helper (so `try_prepare_pubkey` gets its own 4 KiB SBF stack frame) and stores the 1,024-byte `Falcon512PreparedPubkey` at offset 0 of the gate PDA.
- **Zero-copy verification:** `transfer` borrows the 1,024-byte prepared key directly from the program-owned gate account without copying and verifies the 666-byte padded signature via `Falcon512Signature::from_ref`.
- **Replay protection:** `transfer` binds the signature to `(gate, recipient, amount, nonce)` and advances `nonce -> nonce + 1` **before** moving lamports. Replaying a signature fails cleanly with `GateError::BadSignature` (`Custom(2)`).
- **Pre-funded PDA safety:** `register` handles pre-funded system-owned PDAs via top-up + `Allocate` + `Assign`, and rejects already-registered gates (`AlreadyRegistered`, `Custom(1)`).
- **Rent guard:** `transfer` checks that the gate remains at or above rent-exempt minimum after paying `amount`, and rejects `recipient == gate`.
- Errors: custom `1` `AlreadyRegistered`, `2` `BadSignature`, `3` `BadGate`.

## Results

- `.so`: 110,104 bytes (sha256 `5845216a7e72294d726dfa07efcb4e18d4b459bf98d2719037158a2d1e71c150`), built with Agave 4.4.1 / `cargo-build-sbf` 4.5.0 (SBPF v3, fat LTO).
- `register` ≈ **49,636–51,136 CU**; `transfer` ≈ **160,059–170,091 CU** (depends on SHAKE256 hash-to-point block count; 9-block runs ≈ 169.8k–170.1k CU).
- Mollusk tests: **6/6 pass** (covering all judge requirements and edge cases).
- Live devnet E2E (`@noble/post-quantum@0.7.1`): **15/15 checks pass** (prove x2, register+fund, nonce 0 transfer, nonce 1 transfer, and 10 negative/tamper/replay checks).

## Reproduce

```bash
./verify.sh
cd client && bun install
RPC_URL=https://api.devnet.solana.com PROGRAM_ID=CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx PAYER_KEYPAIR=<keypair.json> bun run e2e.ts --send
```
