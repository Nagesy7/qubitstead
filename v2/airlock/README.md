# Airlock (Solana Quantum Readiness Challenge 7)

> **Devnet only. Unaudited reference build.** This challenge ran on Solana devnet with no real funds. It is separate from the live Qubitstead mainnet vaults. Developer-reviewed, not independently audited.

A **2-of-2 autonomous Squads Smart Account** whose only members are post-quantum Vector wallets: **Falcon-512 + XMSS** (two PQ families, no classical member, no settings authority).

- **Result:** PASSED, **#12 of 16** by submission time. Wire size `2,428` bytes (**ties the #1 byte score**), `225,313` CU.
- Transfer tx (slot `536225008`): [`4gViWbhdCnWejQcVAwYLyujscnvAHB9yDbQckQWBVfhoqtBnziMg8DwuXLKGardk55sayLncy8jGhqPNXN188oSR`](https://explorer.solana.com/tx/4gViWbhdCnWejQcVAwYLyujscnvAHB9yDbQckQWBVfhoqtBnziMg8DwuXLKGardk55sayLncy8jGhqPNXN188oSR?cluster=devnet) (`0.001` SOL from Vault 0 to `FZ2hc9r3gQ5wymdeYPJjuXxCWPeJMnLXDSrNcMDdy7xC`)
- Smart Account Settings: [`GTD6WmASosk8nuYndexyQRyYhTu4ADu2doWZiEiyRUtC`](https://explorer.solana.com/address/GTD6WmASosk8nuYndexyQRyYhTu4ADu2doWZiEiyRUtC?cluster=devnet)
- Vault 0: [`9WE1Hhumpa334HqX7cyjJzARDUVYaNCXtCwVAPr95QR1`](https://explorer.solana.com/address/9WE1Hhumpa334HqX7cyjJzARDUVYaNCXtCwVAPr95QR1?cluster=devnet)
- Falcon-512 Vector: [`27M8D5SuDNe1zoD1q8qZTAR55wwtdfUBPpEvdv8vbtGm`](https://explorer.solana.com/address/27M8D5SuDNe1zoD1q8qZTAR55wwtdfUBPpEvdv8vbtGm?cluster=devnet) (wallet [`2WU3Z2UTj5r446Vm5LhArTqmEpX9hVr58j9Hwm7QKLEa`](https://explorer.solana.com/address/2WU3Z2UTj5r446Vm5LhArTqmEpX9hVr58j9Hwm7QKLEa?cluster=devnet))
- XMSS Vector: [`8ddMvwertQhrt4m19nLJwtW17vjBXiV4J8RdZfj7LGZY`](https://explorer.solana.com/address/8ddMvwertQhrt4m19nLJwtW17vjBXiV4J8RdZfj7LGZY?cluster=devnet) (wallet [`2kDL6SdJpJSqoTvryAKgDavoQM6VAWT1CjsMomE8F3Gr`](https://explorer.solana.com/address/2kDL6SdJpJSqoTvryAKgDavoQM6VAWT1CjsMomE8F3Gr?cluster=devnet))
- Tests: `4` unit tests in `src/airlock.test.ts` (`bun test`)
- Receipt: [`receipt-07-airlock.json`](receipt-07-airlock.json)

## Files

- `src/setup-devnet.ts`: creates the PQ Vectors and the Smart Account
- `src/execute-devnet.ts`: builds and sends the 2-of-2 `executeTransactionSync` transfer
- `src/vector-multi.ts`, `src/squads-smart.ts`: multi-signature Vector instruction and Squads Smart Account encoders

The XMSS signer comes from upstream [`blueshift-gg/solana-xmss`](https://github.com/blueshift-gg/solana-xmss) at commit `75892d66accd8bfe85c1cf8ea02b6f1f93b29d0d`. Clone it into `vendor/solana-xmss` (git-ignored) before running: `git clone https://github.com/blueshift-gg/solana-xmss vendor/solana-xmss && git -C vendor/solana-xmss checkout 75892d66accd8bfe85c1cf8ea02b6f1f93b29d0d`.

Keys are never committed. Scripts read signing keys from `$KEYS_DIR` (default `./keys`); create your own devnet keys there. The builder key used for the real run is published only as an address.

Disclosure: unaudited devnet reference code. Do not use it on mainnet with real funds without your own review and audit.
