# Devnet deployment record (Challenge 3)

Cluster: Solana devnet (v4.5.0). Deployed 23 Dec 2026 (Sydney time) from the builder key.

| item | value |
|---|---|
| Program ID | `7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz` ([explorer](https://explorer.solana.com/address/7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz?cluster=devnet)) |
| ProgramData | `AdWfyZygHHkDDqZ8cMfDCej7VEVhTQHXpLrZi9L6zUnK` |
| Upgrade authority | `9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP` (builder key; keep upgradeable for Challenge 10) |
| Deploy tx | `4dhWoCYBXyKyYDLJnqqku5GddnAjNGq6t5AEBT44UizHUtssfGHrxMNfYtvsyWNs9D8ijjJNGLd5TgsLQ6TuQgMm` ([explorer](https://explorer.solana.com/tx/4dhWoCYBXyKyYDLJnqqku5GddnAjNGq6t5AEBT44UizHUtssfGHrxMNfYtvsyWNs9D8ijjJNGLd5TgsLQ6TuQgMm?cluster=devnet)) |
| Open + fund + WOTS spend (one tx, finalized) | `5kYCDmAp68xmbGLgoDzdb369CoaPoMP2sBs53t8bW3MvePQH5qC3nmE44EKzpLxUyvcsdgQg2fNsWLZ1p4kVyuAF` ([explorer](https://explorer.solana.com/tx/5kYCDmAp68xmbGLgoDzdb369CoaPoMP2sBs53t8bW3MvePQH5qC3nmE44EKzpLxUyvcsdgQg2fNsWLZ1p4kVyuAF?cluster=devnet)), slot 536193980 |
| Vault (PDA, spent, still exists) | `HsPGZMVdnHQHN1RrENxGmUQN8V9xtDSgXywA6MqYEuD` |
| Recipient | `6aTgswroF8UmQyLUYFJVEzZvYfVFJtNRyA4Lvq55TYh4` (received 1,707,180 lamports) |
| CU | spend 34,629 (max of 3 simulated fresh keys); whole open+spend tx 37,749 |
| Binary | 16,296 bytes, sha256 `39169f25...e381352`, matches `solana program dump` from devnet |
| Deploy cost | ≈ 0.0431 SOL (rent 0.0424 SOL held in ProgramData) |

Judge submission: <https://solana.com/quantum/readiness-challenges/challenge/3> (Submit section): program id + builder key `9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP`. The builder key must have passed Challenge 1 and hold >= 0.01 SOL.
