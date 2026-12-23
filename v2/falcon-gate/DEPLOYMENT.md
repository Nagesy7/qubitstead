# Devnet deployment record (Challenge 4)

Cluster: Solana devnet. Deployed 23 Dec 2026 (Sydney time) from the builder key.

| item | value |
|---|---|
| Program ID | `CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx` ([explorer](https://explorer.solana.com/address/CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx?cluster=devnet)) |
| ProgramData | `FpaXoE8yrFqZxdQzD9HBiEf72MaA5uzeS6t2CTrDasax` |
| Upgrade authority | `9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP` (builder key; kept upgradeable for Challenge 10) |
| Deploy tx | `5KS9Sp6koBt5ZWgEWvu3gUFwEbMDigHaZ9MKinE8eaeu4rBppjadGEgm1igXsRw8saMfFcGaL4ZTHtrbUf4T6mer` ([explorer](https://explorer.solana.com/tx/5KS9Sp6koBt5ZWgEWvu3gUFwEbMDigHaZ9MKinE8eaeu4rBppjadGEgm1igXsRw8saMfFcGaL4ZTHtrbUf4T6mer?cluster=devnet)), slot 536206332 |
| Gate PDA (Falcon-512) | `6aAwShsRXUQpsU3zv8b4Pe7Zz7YnUrbJHCuX85t4Ayqe` ([explorer](https://explorer.solana.com/address/6aAwShsRXUQpsU3zv8b4Pe7Zz7YnUrbJHCuX85t4Ayqe?cluster=devnet)), on-chain nonce = 2 |
| Tx 1: register + fund (0.03 SOL) | `23GYePhuSc4ZLYDs6joPQjcFDtexX5AdaZu3opSQMk8YNL6ejXBuAMRWd8DFcqVcTDrph5WspEjFNsLncJDZ7u7h` ([explorer](https://explorer.solana.com/tx/23GYePhuSc4ZLYDs6joPQjcFDtexX5AdaZu3opSQMk8YNL6ejXBuAMRWd8DFcqVcTDrph5WspEjFNsLncJDZ7u7h?cluster=devnet)), slot 536206592, register CU 49,636 |
| Tx 2: transfer nonce 0 (0.01 SOL) | `2bXXRC1KnesLhVHLLEtLCS4wxyjfUugrdZsHphRgDQ6WHJ4fU2mKh5Rc1Lp25wt9fPUEtUieRwvT2DkcJTDg8aiE` ([explorer](https://explorer.solana.com/tx/2bXXRC1KnesLhVHLLEtLCS4wxyjfUugrdZsHphRgDQ6WHJ4fU2mKh5Rc1Lp25wt9fPUEtUieRwvT2DkcJTDg8aiE?cluster=devnet)), slot 536206609, transfer CU 160,602, recipient `2SSppxsw9XyjFyWVuvQZuj8rY141Rds2RVwBvRQdeHPM` |
| Tx 3: transfer nonce 1 (0.01 SOL) | `3JF2HKxNpmvZY9FbQs9VtkHyv23oWzwwXbQs67k5NR1J9MtbCvMgTeVWFCVGf7q7Yni7uJoG7fUuZ12nDVLDC6m1` ([explorer](https://explorer.solana.com/tx/3JF2HKxNpmvZY9FbQs9VtkHyv23oWzwwXbQs67k5NR1J9MtbCvMgTeVWFCVGf7q7Yni7uJoG7fUuZ12nDVLDC6m1?cluster=devnet)), slot 536206622, transfer CU 160,369, recipient `FRhHWBEmkoQ8qB9MR5ojcA9CSoJfbus2bKFNKdPZdu8d` |
| Binary | 110,104 bytes, sha256 `5845216a7e72294d726dfa07efcb4e18d4b459bf98d2719037158a2d1e71c150`, matches `solana program dump` from devnet |
| Deploy cost | ≈ 0.285 SOL (ProgramData balance 0.283963275 SOL) |

Judge submission: <https://solana.com/quantum/readiness-challenges/challenge/4> (Submit section):
- Program ID: `CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx`
- Builder key: `9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP` (must have passed Challenge 1 and hold >= 0.1 SOL; current balance 0.623672120 SOL).
