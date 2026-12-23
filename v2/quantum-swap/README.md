# Quantum Swap (Solana Quantum Readiness Challenge 6)

> **Devnet only. Unaudited reference build.** This challenge ran on Solana devnet with no real funds. It is separate from the live Qubitstead mainnet vaults. Developer-reviewed, not independently audited.

A live **Raydium CPMM swap** on devnet, authorised by a Falcon-512 Vector account and sent as a SIMD-0385 Transaction V1 (`1,579` bytes).

- **Result:** PASSED, **#13** on the Challenge 6 board: `227,024` CU, `1,579`-byte v1 transaction.
- Swap: `0.009245525` SOL to `0.099144` QAGRV (SOL wrapped, swapped, and the WSOL account closed in the same transaction).
- Swap tx (slot `536221619`): [`2KLdEL16kk3NHnmrWfq5H2xQjcW3fBZ7gyw8Um3t29S3aGMVYSa9QBm9NL1BJEBpfSqePMqqb8pHYVE2ioXyi92E`](https://explorer.solana.com/tx/2KLdEL16kk3NHnmrWfq5H2xQjcW3fBZ7gyw8Um3t29S3aGMVYSa9QBm9NL1BJEBpfSqePMqqb8pHYVE2ioXyi92E?cluster=devnet)
- Receipt: [`receipt-06-swap.json`](receipt-06-swap.json)

## Files

- `src/swap.ts`: builds, simulates and sends the swap (`bun src/swap.ts` simulates, `--send` sends)
- `src/pool.ts`: Raydium CPMM pool decoding and swap instruction
- `src/vector.ts`: Vector (Falcon-512) account helpers
- `src/swap.test.ts`: unit tests (`bun test`)
- `inspect.ts`, `verify.ts`: read-only transaction inspection and receipt writer

Keys are never committed. Scripts read signing keys from `$KEYS_DIR` (default `./keys`); create your own devnet keys there. The builder key used for the real run is published only as an address.

Disclosure: unaudited devnet reference code. Do not use it on mainnet with real funds without your own review and audit.
