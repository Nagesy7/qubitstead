#!/usr/bin/env bun
/**
 * Challenge 4 (Falcon Gate) live devnet E2E verification & execution script.
 * Uses @noble/post-quantum 0.7.1 (falcon512padded) exactly as specified by the judge.
 *
 * Usage:
 *   RPC_URL=https://api.devnet.solana.com \
 *   PROGRAM_ID=CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx \
 *   PAYER_KEYPAIR=<path> \
 *   SAVE_FALCON_KEY=<optional path> \
 *   bun run e2e.ts [--send]
 */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, chmodSync } from "node:fs";
import { falcon512padded } from "@noble/post-quantum/falcon.js";
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";

const RPC_URL = process.env.RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey(
  process.env.PROGRAM_ID || "CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx"
);
const PAYER_PATH = process.env.PAYER_KEYPAIR;
const SAVE_FALCON_KEY = process.env.SAVE_FALCON_KEY || "";
const DO_SEND = process.argv.includes("--send");

if (!PAYER_PATH) {
  console.error("PAYER_KEYPAIR env var is required");
  process.exit(1);
}

const payer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(PAYER_PATH, "utf8")))
);

const PROVE = Buffer.from("34f61aa1d3aa56d7", "hex");
const REGISTER = Buffer.from("d37c430fd3c2b2f0", "hex");
const TRANSFER = Buffer.from("a334c8e78c0345ba", "hex");
const PREFIX = Buffer.from("quantum-ready:gate:", "utf8");

const FUND_LAMPORTS = 30_000_000; // 0.03 SOL (judge F)
const PAY_LAMPORTS = 10_000_000;  // 0.01 SOL (judge amount)

function sha256(...parts: Uint8Array[]): Buffer {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
}

function u64le(n: bigint | number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(n));
  return b;
}

async function gatePda(publicKey: Uint8Array): Promise<PublicKey> {
  const keyHash = sha256(publicKey);
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(PROGRAM_ID.toBase58()),
    seeds: [Buffer.from("gate"), keyHash],
  });
  return new PublicKey(pda);
}
// @solana/kit address encoder: same 32 raw bytes as the legacy web3.js v1 key serializer.
const ADDRESS_ENCODER = getAddressEncoder();
const keyBytes = (k: PublicKey): Uint8Array => ADDRESS_ENCODER.encode(address(k.toBase58()));


function intentDigest(
  gate: PublicKey,
  recipient: PublicKey,
  amount: number,
  nonce: number
): Buffer {
  return sha256(
    PREFIX,
    keyBytes(gate),
    keyBytes(recipient),
    u64le(amount),
    u64le(nonce)
  );
}

function proveIx(nonce: Uint8Array): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [],
    data: Buffer.concat([PROVE, Buffer.from(nonce)]),
  });
}

function registerIx(gate: PublicKey, pk: Uint8Array): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: gate, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([REGISTER, Buffer.from(pk)]),
  });
}

function transferIx(
  gate: PublicKey,
  recipient: PublicKey,
  amount: number,
  sig: Uint8Array
): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: gate, isSigner: false, isWritable: true },
      { pubkey: recipient, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([TRANSFER, u64le(amount), Buffer.from(sig)]),
  });
}

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error("ASSERTION FAILED: " + msg);
  }
}

function parseProgramCu(logs: string[] | null | undefined): number | null {
  if (!logs) return null;
  for (const line of logs) {
    const m = line.match(
      new RegExp(`Program ${PROGRAM_ID.toBase58()} consumed (\\d+) of`)
    );
    if (m) return Number(m[1]);
  }
  return null;
}

const conn = new Connection(RPC_URL, "finalized");
let passed = 0;

console.log(`RPC: ${RPC_URL}`);
console.log(`Program: ${PROGRAM_ID.toBase58()}`);
console.log(`Payer (builder): ${payer.publicKey.toBase58()}`);

// 1. Simulate prove() twice on-chain
for (let i = 0; i < 2; i++) {
  const nonce = randomBytes(32);
  const expected = sha256(nonce, keyBytes(payer.publicKey));
  const tx = new Transaction().add(proveIx(nonce));
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  const sim = await conn.simulateTransaction(tx);
  assert(!sim.value.err, `prove[${i}] err: ${JSON.stringify(sim.value.err)}`);
  assert(sim.value.returnData?.data?.[0], `prove[${i}] missing returnData`);
  const got = Buffer.from(sim.value.returnData!.data[0], "base64");
  assert(got.equals(expected), `prove[${i}] returnData mismatch`);
  console.log(`[PASS] prove[${i}] returnData verified (CU=${parseProgramCu(sim.value.logs)})`);
  passed++;
}

if (!DO_SEND) {
  console.log(`Simulation-only mode done (${passed} checks passed). Pass --send to execute live devnet txs.`);
  process.exit(0);
}

// 2. Generate fresh Falcon-512 keypair with @noble/post-quantum 0.7.1
const { publicKey, secretKey } = falcon512padded.keygen();
assert(publicKey.length === 897, `expected 897-byte pubkey, got ${publicKey.length}`);
const gate = await gatePda(publicKey);

if (SAVE_FALCON_KEY) {
  writeFileSync(
    SAVE_FALCON_KEY,
    JSON.stringify(
      {
        scheme: "falcon-512-padded",
        library: "@noble/post-quantum@0.7.1",
        programId: PROGRAM_ID.toBase58(),
        gatePda: gate.toBase58(),
        publicKeyHex: Buffer.from(publicKey).toString("hex"),
        secretKeyHex: Buffer.from(secretKey).toString("hex"),
      },
      null,
      2
    ) + "\n"
  );
  chmodSync(SAVE_FALCON_KEY, 0o600);
  console.log(`Saved Falcon-512 keypair to ${SAVE_FALCON_KEY} (chmod 600)`);
}

console.log(`Gate PDA: ${gate.toBase58()}`);

// 3. Tx 1: register(publicKey) + fund 0.03 SOL
const tx1 = new Transaction()
  .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 }))
  .add(registerIx(gate, publicKey))
  .add(
    SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: gate,
      lamports: FUND_LAMPORTS,
    })
  );
const sig1 = await sendAndConfirmTransaction(conn, tx1, [payer], {
  commitment: "finalized",
});
const res1 = await conn.getTransaction(sig1, {
  commitment: "finalized",
  maxSupportedTransactionVersion: 0,
});
assert(res1 && !res1.meta?.err, `tx1 failed: ${JSON.stringify(res1?.meta?.err)}`);
console.log(
  `[PASS] Tx1 register+fund finalized: ${sig1} | slot=${res1.slot} | register CU=${parseProgramCu(res1.meta?.logMessages)} | total CU=${res1.meta?.computeUnitsConsumed}`
);
passed++;

// 4. Tx 2: transfer(nonce 0, 0.01 SOL) to recipient 1
const recipient1 = Keypair.generate().publicKey;
const msg0 = intentDigest(gate, recipient1, PAY_LAMPORTS, 0);
const fSig0 = falcon512padded.sign(msg0, secretKey);
assert(fSig0.length === 666 && fSig0[0] === 0x39, "unexpected falcon512padded signature format");

const tx2 = new Transaction()
  .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }))
  .add(transferIx(gate, recipient1, PAY_LAMPORTS, fSig0));
const sig2 = await sendAndConfirmTransaction(conn, tx2, [payer], {
  commitment: "finalized",
});
const res2 = await conn.getTransaction(sig2, {
  commitment: "finalized",
  maxSupportedTransactionVersion: 0,
});
assert(res2 && !res2.meta?.err, `tx2 failed: ${JSON.stringify(res2?.meta?.err)}`);
const bal1 = await conn.getBalance(recipient1, "finalized");
assert(bal1 === PAY_LAMPORTS, `recipient1 expected ${PAY_LAMPORTS}, got ${bal1}`);
console.log(
  `[PASS] Tx2 transfer(nonce 0) finalized: ${sig2} | slot=${res2.slot} | recipient1=${recipient1.toBase58()} (bal=${bal1}) | transfer CU=${parseProgramCu(res2.meta?.logMessages)}`
);
passed++;

// 5. Tx 3: transfer(nonce 1, 0.01 SOL) to recipient 2
const recipient2 = Keypair.generate().publicKey;
const msg1 = intentDigest(gate, recipient2, PAY_LAMPORTS, 1);
const fSig1 = falcon512padded.sign(msg1, secretKey);
assert(fSig1.length === 666 && fSig1[0] === 0x39, "unexpected falcon512padded signature format");

const tx3 = new Transaction()
  .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }))
  .add(transferIx(gate, recipient2, PAY_LAMPORTS, fSig1));
const sig3 = await sendAndConfirmTransaction(conn, tx3, [payer], {
  commitment: "finalized",
});
const res3 = await conn.getTransaction(sig3, {
  commitment: "finalized",
  maxSupportedTransactionVersion: 0,
});
assert(res3 && !res3.meta?.err, `tx3 failed: ${JSON.stringify(res3?.meta?.err)}`);
const bal2 = await conn.getBalance(recipient2, "finalized");
assert(bal2 === PAY_LAMPORTS, `recipient2 expected ${PAY_LAMPORTS}, got ${bal2}`);
const gateAcct = await conn.getAccountInfo(gate, "finalized");
assert(gateAcct && gateAcct.data.length === 1032, "unexpected gate account length");
const onChainNonce = Number(gateAcct.data.readBigUInt64LE(1024));
assert(onChainNonce === 2, `expected on-chain nonce=2, got ${onChainNonce}`);
console.log(
  `[PASS] Tx3 transfer(nonce 1) finalized: ${sig3} | slot=${res3.slot} | recipient2=${recipient2.toBase58()} (bal=${bal2}) | on-chain nonce=${onChainNonce} | transfer CU=${parseProgramCu(res3.meta?.logMessages)}`
);
passed++;

// 6. Simulate negative judge cases against live devnet gate (now at nonce 2)
async function expectSimFail(label: string, ix: TransactionInstruction) {
  const tx = new Transaction()
    .add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }))
    .add(ix);
  tx.feePayer = payer.publicKey;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  const sim = await conn.simulateTransaction(tx);
  assert(sim.value.err !== null, `${label} unexpectedly succeeded!`);
  console.log(`[PASS] negative case rejected (${label}): ${JSON.stringify(sim.value.err)}`);
  passed++;
}

const r3 = Keypair.generate().publicKey;
const rOther = Keypair.generate().publicKey;
const validAtNonce2 = falcon512padded.sign(
  intentDigest(gate, r3, PAY_LAMPORTS, 2),
  secretKey
);
const otherKey = falcon512padded.keygen();

await expectSimFail("replay nonce-0 sig", transferIx(gate, recipient1, PAY_LAMPORTS, fSig0));
await expectSimFail("replay nonce-1 sig", transferIx(gate, recipient2, PAY_LAMPORTS, fSig1));
await expectSimFail("wrong recipient", transferIx(gate, rOther, PAY_LAMPORTS, validAtNonce2));
await expectSimFail("wrong amount", transferIx(gate, r3, PAY_LAMPORTS + 1, validAtNonce2));
await expectSimFail(
  "different Falcon key",
  transferIx(gate, r3, PAY_LAMPORTS, falcon512padded.sign(intentDigest(gate, r3, PAY_LAMPORTS, 2), otherKey.secretKey))
);

const flip = (idx: number) => {
  const copy = Uint8Array.from(validAtNonce2);
  copy[idx] ^= 0x01;
  return copy;
};
await expectSimFail("flipped salt byte", transferIx(gate, r3, PAY_LAMPORTS, flip(10)));
await expectSimFail("flipped coeff 1st half", transferIx(gate, r3, PAY_LAMPORTS, flip(120)));
await expectSimFail("flipped coeff 2nd half", transferIx(gate, r3, PAY_LAMPORTS, flip(450)));
await expectSimFail("flipped zero padding byte", transferIx(gate, r3, PAY_LAMPORTS, flip(665)));
await expectSimFail("duplicate register", registerIx(gate, publicKey));

const endBal = await conn.getBalance(payer.publicKey, "finalized");
console.log(`ALL ${passed} LIVE DEVNET CHECKS PASSED! Builder remaining balance: ${(endBal / 1e9).toFixed(9)} SOL`);
