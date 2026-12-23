# Winternitz One-Time Vault (Solana Quantum Readiness Challenge 3)

**Devnet only. Unaudited.** A Pinocchio program: a vault that pays out once against a Winternitz one-time
signature, then burns the key for good. No Ed25519 key authorises the payout.

- Scheme: `solana-winternitz` 0.3.0 (DKKW25 target-sum Winternitz over Keccak-256, SBPF v3). Public key 41 B, signature 849 B, message = 32-byte digest used as is.
- Player / builder key (compiled into `prove`): `9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP` (player `qubitstead`).
- Devnet program: `7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz` (upgradeable, upgrade authority = builder key). See [DEPLOYMENT.md](DEPLOYMENT.md).

## Interface (Anchor-style 8-byte discriminators, raw little-endian args)

| ix | discriminator | args | accounts |
|---|---|---|---|
| `prove` | `34f61aa1d3aa56d7` | `nonce[32]` | none; return data = `sha256(nonce ‖ OWNER)` |
| `open` | `e4dc9b47c7bd3c2d` | `public_key[41]`, `amount u64` | payer (s,w), vault (w), System |
| `spend` | `f2cdff5765d9f539` | `signature[849]` | vault (w), recipient (w) |

Vault = PDA `["vault", sha256(public_key)]`, owned by the program, data = `public_key[41] ‖ amount u64 LE ‖ spent u8` (50 bytes), holding rent-exempt minimum + `amount`.
Signed digest = `sha256("quantum-ready:vault:" ‖ vault ‖ recipient)`.

## Design notes

- `spend` verifies the signature (target-sum check included, inside the crate), sets `spent = 1` **before** moving lamports, pays exactly `amount` and leaves the vault (rent stays). A second `spend` fails (`AlreadySpent`), and `open` fails for any existing vault (open or spent), so a burned key stays burned. Top-ups never reset or re-arm a vault: the paid amount is stored, not read from the balance.
- `open` also works when someone pre-funded the still system-owned PDA (it tops up, then allocate + assign), so the vault address cannot be griefed by a dust transfer.
- `spend` requires: vault owned by this program, exact data length, writable accounts, recipient != vault, exact 849-byte signature.
- Errors: custom 1 AlreadyOpened, 2 AlreadySpent, 3 BadSignature, 4 BadVault.
- One key, one signature: never sign two messages with a Winternitz key, and never reuse or restore a key. The e2e script generates a fresh key per run.

## Results

- `.so`: 16,296 bytes (sha256 `39169f2574c61c5c64ef2a808f34693500c5956e90b7907abdbe00230e381352`), built with `cargo build-sbf` (platform-tools v1.57, Rust 1.95).
- `spend` ≈ **34,627-34,629 CU** (Mollusk, local validator and devnet simulation agree). Baseline uses the crate verifier unchanged, not hand-tuned; the verifier is ~243 Keccak syscalls.
- Mollusk tests: 8/8 pass. Live e2e script: 14/14 pass on a local validator and on devnet.

## Reproduce

```
./verify.sh                       # build + Mollusk tests (artifacts in /tmp, not here)
cd client && bun install && RPC_URL=... PROGRAM_ID=... PAYER_KEYPAIR=... bun run e2e.ts --send
```

`host-tests/Cargo.lock` is pinned from the solana-xmss example's lockfile so Mollusk 0.15.1 resolves; newer Mollusk releases currently fail to compile against mixed solana-* versions.
The target-sum-miss case is enforced by the crate verifier (covered by the crate's own vectors); this repo's tests cover wrong recipient and flipped salt/first/middle/last bytes.
Program keypair and builder key are **not** in this folder.
