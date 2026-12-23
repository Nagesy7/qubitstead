// End-to-end flow for Challenge 3 (One-Time Vault) against any cluster. Works on a local validator and on devnet.
//   RPC_URL=... PROGRAM_ID=... PAYER_KEYPAIR=path bun run e2e.ts [--send]   (without --send: simulate only)
// The Winternitz keys here are one-time and generated fresh per run; each key signs exactly ONE message (never reuse).
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { SecretKey } from "@blueshift-gg/solana-winternitz/hazmat";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { address, getProgramDerivedAddress } from "@solana/kit";

const RPC = process.env.RPC_URL ?? "http://127.0.0.1:8899";
const PROGRAM = new PublicKey(process.env.PROGRAM_ID!);
const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.PAYER_KEYPAIR!, "utf8"))));
const OUT = process.env.OUT_JSON; // optional: write a JSON record of the real run
const conn = new Connection(RPC, "confirmed");
const sha = (...p: Uint8Array[]) => createHash("sha256").update(Buffer.concat(p)).digest();
const disc = (n: string) => sha(Buffer.from("global:" + n)).subarray(0, 8);
const fill = (b: Uint8Array) => { crypto.getRandomValues(b); };
const u64 = (n: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };

const openIx = (pk: Uint8Array, vault: PublicKey, amount: bigint) =>
  new TransactionInstruction({ programId: PROGRAM, data: Buffer.concat([disc("open"), pk, u64(amount)]),
    keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: true }, { pubkey: vault, isSigner: false, isWritable: true }, { pubkey: SystemProgram.programId, isSigner: false, isWritable: false }] });
const spendIx = (vault: PublicKey, recipient: PublicKey, sig: Uint8Array) =>
  new TransactionInstruction({ programId: PROGRAM, data: Buffer.concat([disc("spend"), sig]),
    keys: [{ pubkey: vault, isSigner: false, isWritable: true }, { pubkey: recipient, isSigner: false, isWritable: true }] });
const vaultFor = async (pk: Uint8Array) => new PublicKey((await getProgramDerivedAddress({ programAddress: address(PROGRAM.toBase58()), seeds: [Buffer.from("vault"), sha(pk)] }))[0]);
const digestFor = (vault: PublicKey, recipient: PublicKey) => sha(Buffer.from("quantum-ready:vault:"), vault.toBytes(), recipient.toBytes());

async function simulate(ixs: TransactionInstruction[]) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
  tx.sign(payer);
  const r = await conn.simulateTransaction(tx);
  const cu: number[] = [];
  for (const l of r.value.logs ?? []) { const m = l.match(/Program (\w+) consumed (\d+) of/); if (m && m[1] === PROGRAM.toBase58()) cu.push(Number(m[2])); }
  return { err: r.value.err, cu, logs: r.value.logs ?? [] };
}
const failsAt = (err: any) => (err && err.InstructionError ? err.InstructionError[0] : null);

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, extra = "") => { (ok ? pass++ : fail++); console.log((ok ? "PASS " : "FAIL ") + name + (extra ? "  " + extra : "")); };

// 1. prove
for (let i = 0; i < 2; i++) {
  const nonce = crypto.getRandomValues(new Uint8Array(32));
  const tx = new Transaction().add(new TransactionInstruction({ programId: PROGRAM, keys: [], data: Buffer.concat([disc("prove"), nonce]) }));
  tx.feePayer = payer.publicKey; tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash; tx.sign(payer);
  const r = await conn.simulateTransaction(tx);
  const rd = r.value.returnData ? Buffer.from(r.value.returnData.data[0], "base64") : Buffer.alloc(0);
  check("prove returns sha256(nonce||builder)", rd.equals(sha(nonce, payer.publicKey.toBytes())));
}

// 2. judge-style simulations with fresh keys (a simulated spend reveals a signature, so each key is used for ONE message only)
async function fresh() {
  const key = SecretKey.generate(fill); const pk = key.verifyingKey().toBytes();
  const vault = await vaultFor(pk); const recipient = Keypair.generate().publicKey;
  const amount = BigInt(1_000_000 + Math.floor(Math.random() * 1_000_001));
  return { key, pk, vault, recipient, amount };
}
let maxCu = 0;
for (let i = 0; i < 3; i++) {
  const f = await fresh();
  const sig = f.key.signAt(0, digestFor(f.vault, f.recipient), fill).toBytes();
  const r = await simulate([openIx(f.pk, f.vault, f.amount), spendIx(f.vault, f.recipient, sig)]);
  check("[open, spend(valid)] succeeds #" + (i + 1), r.err === null, "spend CU=" + r.cu[1]);
  if (r.err) console.log(r.logs.join("\n"));
  maxCu = Math.max(maxCu, r.cu[1] ?? 0);
}
console.log("max spend CU =", maxCu);
{ const f = await fresh(); const other = Keypair.generate().publicKey;
  const sig = f.key.signAt(0, digestFor(f.vault, other), fill).toBytes();
  const r = await simulate([openIx(f.pk, f.vault, f.amount), spendIx(f.vault, f.recipient, sig)]);
  check("[open, spend(sig for another recipient)] fails at ix 1", failsAt(r.err) === 1); }
for (const [name, idx] of [["salt", 7], ["first chain value", 21 + 5], ["middle chain value", 21 + 18 * 23 + 9], ["last chain value", 848]] as const) {
  const f = await fresh(); const sig = f.key.signAt(0, digestFor(f.vault, f.recipient), fill).toBytes(); sig[idx] ^= 1;
  const r = await simulate([openIx(f.pk, f.vault, f.amount), spendIx(f.vault, f.recipient, sig)]);
  check("[open, spend(flipped " + name + ")] fails at ix 1", failsAt(r.err) === 1);
}
// (target-sum miss: enforced by the solana-winternitz 0.3.0 verifier; covered by the crate's own vectors and the Mollusk tests' bit flips)

// 3. real run (only with --send): open+spend in one tx, then re-use attempts
if (process.argv.includes("--send")) {
  const f = await fresh();
  const sig = f.key.signAt(0, digestFor(f.vault, f.recipient), fill).toBytes();
  const tx = new Transaction().add(openIx(f.pk, f.vault, f.amount), spendIx(f.vault, f.recipient, sig));
  const before = await conn.getBalance(payer.publicKey);
  const txSig = await conn.sendTransaction(tx, [payer], { skipPreflight: false });
  const lbh = await conn.getLatestBlockhash();
  await conn.confirmTransaction({ signature: txSig, ...lbh }, "finalized");
  const t = await conn.getTransaction(txSig, { commitment: "finalized", maxSupportedTransactionVersion: 0 });
  const rec = await conn.getBalance(f.recipient, "finalized");
  const v = await conn.getAccountInfo(f.vault, "finalized");
  check("real tx finalized, recipient paid", rec === Number(f.amount), "recipient=" + rec + " amount=" + f.amount);
  check("vault still exists, owned by program", !!v && v.owner.equals(PROGRAM), "vault lamports=" + v?.lamports + " spent flag=" + v?.data[49]);
  const again = await simulate([spendIx(f.vault, f.recipient, sig)]);
  check("second spend (same sig) fails", again.err !== null);
  const reopen = await simulate([openIx(f.pk, f.vault, f.amount)]);
  check("open again for burned key fails", reopen.err !== null);
  const rec2 = { program: PROGRAM.toBase58(), vault: f.vault.toBase58(), recipient: f.recipient.toBase58(), amountLamports: f.amount.toString(),
    openSpendTx: txSig, slot: t?.slot, computeUnitsWholeTx: t?.meta?.computeUnitsConsumed, spendCuSim: maxCu, payerSpent: before - (await conn.getBalance(payer.publicKey)) };
  console.log(JSON.stringify(rec2, null, 2)); if (OUT) writeFileSync(OUT, JSON.stringify(rec2, null, 2));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
