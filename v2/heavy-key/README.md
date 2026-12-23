# The Heavy Key (Solana Quantum Readiness Challenge 5)

**Devnet only. Unaudited.** A Pinocchio 0.12 SBF v3 program that verifies **ML-DSA-44 (FIPS 204)** signatures against a prepared 20,544-byte on-chain key stored at PDA `["mldsa", sha256(publicKey)]`.

- Scheme: `solana-ml-dsa` `0.2.0` (`rev = "ffbadd4"`, standard FIPS 204 SHAKE128/256, `TURBO = false`).
  - Compact public key: **1,312 bytes** (`ρ ‖ t1`)
  - Prepared key: **20,544 bytes** (20 `PreparedPoly` of 1,024 B + 64 B `tr = H(pk, 64)`)
  - Signature: **2,420 bytes** (pure ML-DSA-44, empty context, hedged; requires Solana **v1** transactions per SIMD-0385)
- Signer (client / judge): `@noble/post-quantum@0.7.1` (`ml_dsa44.sign(message, secretKey)`).
- Player / builder key (compiled into `prove`): `9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP` (player `qubitstead`).
- Devnet program ID: `7BmfTNwoswdHPUcgoFWLBKEKiWB8635SYMnNqDUcuYT8` ([Explorer](https://explorer.solana.com/address/7BmfTNwoswdHPUcgoFWLBKEKiWB8635SYMnNqDUcuYT8?cluster=devnet)), deployed in slot `536212924` (deploy tx `3Ub2tu5fbrNefruqhghLER4UiPqqVou4eZHEtfKLcUy26GN4G1zQbeyGWG4TBKopVxdK3S5Y2a1sktjDoPZhtHu4`).
- **Challenge 5 result: PASSED on the Solana leaderboard, #12 of 15 (`qubitstead`).** Official judge score `263,701` CU (worst of 3 valid runs: `263,701`, `263,512`, `263,548` CU); all 5 tampered / wrong-message runs rejected with custom program error `0x2`.
- Judge ML-DSA-44 key account `6BVxQqip3ozcsPSB1H4Q8vkX8mnePKJpkKCm7EdCG2oa` (`21,864` bytes), register tx `57HFdTopZNq6MN2zxnp2PDbrc8s6facMWFDp56yqTiK2K9AMwnkVjsJ4b9SX7dXtRcdsfKfN41A7Ys9zwvUE6cLM`.
- Self-test SIMD-0385 Transaction V1 verify tx `5BiR82uZrgwoM4REUkeTFsAWz3STfyiKK2wpeegxffkRC5BnVnv3uYmyAw9gDAgdUtrWrU3Lo6c3r7WfZD95eSRK` (`2,679`-byte v1 tx carrying the full `2,420`-byte signature, `263,879` CU).

## Interface (Anchor-style 8-byte discriminators, raw little-endian args)

| ix | discriminator | args | accounts |
|---|---|---|---|
| `prove` | `34f61aa1d3aa56d7` | `nonce[32]` | none; return data = `sha256(nonce ‖ OWNER)` |
| `init` | `dc3bcfec6cfa2f64` | `public_key[1312]` | `payer` (s,w), `key_account` (w), System |
| `extend` | `e47f0001f79a1238` | none | `key_account` (w) |
| `verify` | `85a18d3078c65896` | `message[32]`, `signature[2420]` | `key_account` (r) |

## Account Layout (`21,864` bytes, 8-byte aligned)

| Offset | Size | Field |
|---|---|---|
| `0..4` | 4 | Magic `b"MLD4"` |
| `4` | 1 | State (`1` = preparing, `2` = ready) |
| `5` | 1 | `polys_done` (`0..=20`) |
| `6..8` | 2 | Reserved (`0`) |
| `8..1320` | 1,312 | Compact `public_key` |
| `1320..21864` | 20,544 | `PreparedVerifyingKey<false>` (8-byte aligned) |

## Design Notes

- **Single-tx setup (`[init, extend, extend]`):** Solana limits per-instruction account growth to 10,240 bytes. `init` funds full rent for 21,864 bytes upfront (handling pre-funded PDAs via top-up + `Allocate` + `Assign`), allocates 10,240 bytes, stores `public_key`, and prepares polynomials `0..8`. The first `extend` resizes to 20,480 bytes and prepares polynomials `8..18`. The second `extend` resizes to 21,864 bytes, prepares polynomials `18..20`, writes `tr`, and marks `state = 2` (`READY`). Total setup ≈ **1,087,758 CU** (fits inside one 1.4M CU v1 transaction).
- **Owner & state checks on read-only `verify`:** `verify` checks `key_account.owned_by(program_id)`, `!key_account.executable()`, `data.len() == 21_864`, `magic == b"MLD4"`, and `state == 2` before borrowing `PreparedVerifyingKey<false>` zero-copy.
- **SIMD-0385 v1 client:** `client/heavy-key-v1.ts` implements a zero-external-encoder Transaction V1 serializer (`VersionByte = 129`, `TransactionConfigMask` bits 2/3/4 for 1.4M CU, 1 MiB loaded accounts, 256 KiB heap), verified live against Solana devnet RPC `simulateTransaction` (`sigVerify: true`).
- Errors: custom `1` `AlreadyRegistered`, `2` `BadSignature`, `3` `BadKeyAccount`.

## Verification Results

- `.so`: **277,448 bytes** (sha256 `57d8f7d115029640d50dc46f3d922f6ab62922b4274baa3c03195464726ae893`), rent-exempt minimum **0.7148 SOL**; key account (21,864 bytes) rent **0.0566 SOL**.
- Mollusk test suite: **5/5 pass** (including `prove` x2, `[init, extend, extend]` setup at **1,087,758 CU**, `verify` at **262,256–262,679 CU** on real `@noble/post-quantum@0.7.1` signatures, all 5 judge tamper cases — flipped `c̃`, flipped `z`, flipped hint, nonzero unused hint byte, wrong message — plus attacker-owned/executable/unready/re-init guards).
- Devnet RPC SIMD-0385 v1 serializer self-test: **PASS** (`sigVerify: true`).

## Reproduce & Deploy

```bash
# 1. Build & run Mollusk tests
./verify.sh

# 2. Deploy to devnet (~0.72 SOL rent; ensure builder key has >= 1.0 SOL from https://faucet.solana.com)
solana program deploy /tmp/heavy-key-target/deploy/heavy_key.so \
  --program-id <program-keypair.json> \
  --keypair <builder-keypair.json> \
  --url https://api.devnet.solana.com

# 3. Register the judge key (1,312-byte hex from https://solana.com/quantum/readiness-challenges/challenge/5)
cd client && bun install
RPC_URL=https://api.devnet.solana.com PROGRAM_ID=<program_id> PAYER_KEYPAIR=<builder-keypair.json> \
  bun run heavy-key-v1.ts --register <judge_public_key_hex>

# 4. Optional: run live devnet E2E against a fresh test key
RPC_URL=https://api.devnet.solana.com PROGRAM_ID=<program_id> PAYER_KEYPAIR=<builder-keypair.json> \
  bun run heavy-key-v1.ts --e2e --send
```
