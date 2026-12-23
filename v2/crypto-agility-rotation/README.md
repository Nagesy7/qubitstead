# Crypto Agility (Solana Quantum Readiness Challenge 8)

> **Devnet only. Unaudited reference build.** This challenge ran on Solana devnet with no real funds. It is separate from the live Qubitstead mainnet vaults. Developer-reviewed, not independently audited.

Rotates the **XMSS** member of the live Challenge 7 Squads multisig **in place to ML-DSA-44** (same Vector account, no funds moved, no members changed), then proves the rotated multisig by executing a **2-of-2 Falcon-512 + ML-DSA-44** transfer from the same vault.

- **Result:** PASSED, **#12 of 15**. `1,158,215` CU on the rotation transaction (`2,823` bytes).
- Rotation tx (slot `536228208`): [`Y34ruHtJKn7jnuMU4mw6fqnZwNtuqBtoR5qbR6cbGF5pxbnLRvBAAtFdK5Y9Y6hQ4dTeqAnYk4MaktqdyqYyB59`](https://explorer.solana.com/tx/Y34ruHtJKn7jnuMU4mw6fqnZwNtuqBtoR5qbR6cbGF5pxbnLRvBAAtFdK5Y9Y6hQ4dTeqAnYk4MaktqdyqYyB59?cluster=devnet)
- Proof tx (slot `536228335`, `3,766` B, `457,745` CU, `0.001` SOL to `HYLV9oiefC9RcXEXMSMqapz7hCreLghBFdV95XvHGdNk`): [`4AXdwpLnJ6WAgDaJTP4aYpNFTpw7fd9UypCLp7zBL7fknJ37nsHzwi3caixHPkkqTjBn77jDtGq6c8s5Qs23hu8V`](https://explorer.solana.com/tx/4AXdwpLnJ6WAgDaJTP4aYpNFTpw7fd9UypCLp7zBL7fknJ37nsHzwi3caixHPkkqTjBn77jDtGq6c8s5Qs23hu8V?cluster=devnet)
- Rotated Vector account: [`8ddMvwertQhrt4m19nLJwtW17vjBXiV4J8RdZfj7LGZY`](https://explorer.solana.com/address/8ddMvwertQhrt4m19nLJwtW17vjBXiV4J8RdZfj7LGZY?cluster=devnet) (verifier `8g1iFffdk1rijdWT6dCTbnAdzB3FSc3bzeLAiUKcTrEp` to `6LoEpAAt7gL7o3QznFTBeCSAhMLWWhUShPsfvy1QjhFh`)
- Vault 0: [`9WE1Hhumpa334HqX7cyjJzARDUVYaNCXtCwVAPr95QR1`](https://explorer.solana.com/address/9WE1Hhumpa334HqX7cyjJzARDUVYaNCXtCwVAPr95QR1?cluster=devnet)
- Tests: `4/4` local unit tests (`bun test`) plus the live devnet run
- Receipts: [`receipt-08-rotation.json`](receipt-08-rotation.json), [`receipt-08-proof.json`](receipt-08-proof.json)

## Files

- `src/rotate-devnet.ts`: in-place XMSS to ML-DSA-44 rotation
- `src/proof-devnet.ts`: 2-of-2 Falcon-512 + ML-DSA-44 transfer
- `src/vector-agility.ts`, `src/squads-smart.ts`: Vector rotation and Smart Account encoders
- `src/agility.test.ts`: unit tests

For the offline benchmark lab behind this idea see [`../crypto-agility`](../crypto-agility).

The XMSS signer comes from upstream [`blueshift-gg/solana-xmss`](https://github.com/blueshift-gg/solana-xmss) at commit `75892d66accd8bfe85c1cf8ea02b6f1f93b29d0d`. Clone it into `vendor/solana-xmss` (git-ignored) before running: `git clone https://github.com/blueshift-gg/solana-xmss vendor/solana-xmss && git -C vendor/solana-xmss checkout 75892d66accd8bfe85c1cf8ea02b6f1f93b29d0d`.

Keys are never committed. Scripts read signing keys from `$KEYS_DIR` (default `./keys`); create your own devnet keys there. The builder key used for the real run is published only as an address.

Disclosure: unaudited devnet reference code. Do not use it on mainnet with real funds without your own review and audit.
