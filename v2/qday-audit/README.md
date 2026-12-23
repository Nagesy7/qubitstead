# Q-Day Audit (Solana Quantum Readiness Challenge 10)

> **Devnet only. Unaudited reference build.** This challenge ran on Solana devnet with no real funds. It is separate from the live Qubitstead mainnet vaults. Developer-reviewed, not independently audited.

The capstone: move **every authority the player owns** behind post-quantum keys, then prove one of them works.

- **Result:** PASSED (24 Dec 2026, 12:06 AM AEDT). Challenge 10 is pass/fail, not an optimization board.
- SPL Token mint: [`9PYfhXbqwuKMfYgYfNr8ypxXNok1p8wTw5gnMn2uKV7y`](https://explorer.solana.com/address/9PYfhXbqwuKMfYgYfNr8ypxXNok1p8wTw5gnMn2uKV7y?cluster=devnet). `mintAuthority` is the 2-of-2 PQ Squads vault [`9WE1Hhumpa334HqX7cyjJzARDUVYaNCXtCwVAPr95QR1`](https://explorer.solana.com/address/9WE1Hhumpa334HqX7cyjJzARDUVYaNCXtCwVAPr95QR1?cluster=devnet), `freezeAuthority` is none, supply `1,000,000` (6 decimals) in ATA [`6VKySEew3PRnpmYJgpaM3n5ibcuLbyfWLQ5HPQQm8U8N`](https://explorer.solana.com/address/6VKySEew3PRnpmYJgpaM3n5ibcuLbyfWLQ5HPQQm8U8N?cluster=devnet)
- Mint setup tx: [`4od1obfHYX1XE7jERiNMeZfDYt8Q8zgLYgfR6LbDu44UgmMTARqzXPLuiQGpLBGERTSDyVyEPE9nrCPNvKiK9q2J`](https://explorer.solana.com/tx/4od1obfHYX1XE7jERiNMeZfDYt8Q8zgLYgfR6LbDu44UgmMTARqzXPLuiQGpLBGERTSDyVyEPE9nrCPNvKiK9q2J?cluster=devnet)
- The **Challenge 3 program** ([`7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz`](https://explorer.solana.com/address/7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz?cluster=devnet), ProgramData [`AdWfyZygHHkDDqZ8cMfDCej7VEVhTQHXpLrZi9L6zUnK`](https://explorer.solana.com/address/AdWfyZygHHkDDqZ8cMfDCej7VEVhTQHXpLrZi9L6zUnK?cluster=devnet)) had its upgrade authority migrated to the same PQ vault.
- Proof: **2-of-2 Falcon-512 + ML-DSA-44** `executeTransactionSync(MintToChecked)`: [`2nBZcU1Z6etxrKjwGcDBBXvXrRUvgc4uq6LoXoLmUGdvvZcQmExsHoyvFADKM1KdDwHZ1QbDP8qgeLC2SW9ucVWB`](https://explorer.solana.com/tx/2nBZcU1Z6etxrKjwGcDBBXvXrRUvgc4uq6LoXoLmUGdvvZcQmExsHoyvFADKM1KdDwHZ1QbDP8qgeLC2SW9ucVWB?cluster=devnet) (slot `536233349`, `3,798` bytes, `458,209` CU)
- Receipt: [`receipt-10-proof.json`](receipt-10-proof.json)
- Tests: `5` unit tests in `src/token.test.ts` (`bun test`)

## Files

- `src/audit-devnet.ts`: read-only authority audit (mint, freeze, program upgrade authority, Smart Account settings)
- `src/setup-mint-devnet.ts`: creates the mint and hands authorities to the PQ vault
- `src/proof-devnet.ts`: the 2-of-2 PQ `MintToChecked` proof
- `src/token.ts`, `src/vector-agility.ts`, `src/squads-smart.ts`: SPL Token / Vector / Squads helpers

The XMSS signer comes from upstream [`blueshift-gg/solana-xmss`](https://github.com/blueshift-gg/solana-xmss) at commit `75892d66accd8bfe85c1cf8ea02b6f1f93b29d0d`. Clone it into `vendor/solana-xmss` (git-ignored) before running: `git clone https://github.com/blueshift-gg/solana-xmss vendor/solana-xmss && git -C vendor/solana-xmss checkout 75892d66accd8bfe85c1cf8ea02b6f1f93b29d0d`.

Keys are never committed. Scripts read signing keys from `$KEYS_DIR` (default `./keys`); create your own devnet keys there. The builder key used for the real run is published only as an address.

Disclosure: unaudited devnet reference code. Do not use it on mainnet with real funds without your own review and audit.
