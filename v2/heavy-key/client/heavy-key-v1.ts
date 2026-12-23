#!/usr/bin/env bun
/**
 * Challenge 5 (The Heavy Key) — Solana v1 (SIMD-0385) client for setup & E2E verification.
 * Uses @noble/post-quantum 0.7.1 (ml_dsa44) exactly as specified by the judge.
 *
 * Commands:
 *   # Register the judge's ML-DSA-44 public key (1,312 bytes hex) on devnet:
 *   RPC_URL=https://api.devnet.solana.com \
 *   PROGRAM_ID=<program_id> \
 *   PAYER_KEYPAIR=<path> \
 *   bun run heavy-key-v1.ts --register <1312_byte_hex_pubkey>
 *
 *   # Run full live devnet E2E (prove x2, register fresh test key, verify x3 + 5 tamper cases):
 *   RPC_URL=https://api.devnet.solana.com \
 *   PROGRAM_ID=<program_id> \
 *   PAYER_KEYPAIR=<path> \
 *   bun run heavy-key-v1.ts --e2e [--send]
 *
 *   # Smoke-test SIMD-0385 v1 serializer against devnet RPC simulateTransaction (no SOL spent):
 *   RPC_URL=https://api.devnet.solana.com \
 *   PAYER_KEYPAIR=<path> \
 *   bun run heavy-key-v1.ts --v1-selftest
 */
import { createHash, randomBytes, sign as ed25519Sign, createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";

const RPC_URL = process.env.RPC_URL || "https://api.devnet.solana.com";
const PROGRAM_ID = new PublicKey(
  process.env.PROGRAM_ID || "7BmfTNwoswdHPUcgoFWLBKEKiWB8635SYMnNqDUcuYT8"
);
const PAYER_PATH = process.env.PAYER_KEYPAIR;

if (!PAYER_PATH) {
  console.error("PAYER_KEYPAIR env var is required");
  process.exit(1);
}

const payer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(PAYER_PATH, "utf8")))
);

const PROVE = Buffer.from("34f61aa1d3aa56d7", "hex");
const VERIFY = Buffer.from("85a18d3078c65896", "hex");
const INIT = Buffer.from("dc3bcfec6cfa2f64", "hex");
const EXTEND = Buffer.from("e47f0001f79a1238", "hex");

function sha256(...parts: Uint8Array[]): Buffer {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
}

async function keyPda(publicKey: Uint8Array): Promise<PublicKey> {
  const pkHash = sha256(publicKey);
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(PROGRAM_ID.toBase58()),
    seeds: [Buffer.from("mldsa"), pkHash],
  });
  return new PublicKey(pda);
}
// @solana/kit address encoder: same 32 raw bytes as the legacy web3.js v1 key serializer.
const ADDRESS_ENCODER = getAddressEncoder();
const keyBytes = (k: PublicKey): Uint8Array => ADDRESS_ENCODER.encode(address(k.toBase58()));


function ed25519SignRaw(message: Uint8Array, secretKey64: Uint8Array): Buffer {
  // PKCS8 DER wrapper for raw 32-byte Ed25519 private seed
  const seed = secretKey64.subarray(0, 32);
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  const keyObj = createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed]),
    format: "der",
    type: "pkcs8",
  });
  return ed25519Sign(null, message, keyObj);
}

/**
 * SIMD-0385 Transaction V1 serializer.
 * Layout:
 *   VersionByte (u8 = 129)
 *   LegacyHeader (numReqSigs, numRoSigned, numRoUnsigned)
 *   TransactionConfigMask (u32 LE)
 *   LifetimeSpecifier ([u8; 32] recent blockhash)
 *   NumInstructions (u8)
 *   NumAddresses (u8)
 *   Addresses ([[u8; 32]])
 *   ConfigValues ([[u8; 4]], popcount(mask) entries)
 *   InstructionHeaders ([(progIdx: u8, numAccs: u8, dataLen: u16 LE)])
 *   InstructionPayloads (account indices + instruction data per ix)
 *   Signatures ([[u8; 64]], signing everything prior)
 */
export function buildV1Transaction(params: {
  feePayer: Keypair;
  recentBlockhash: string;
  instructions: TransactionInstruction[];
  computeUnitLimit?: number;
  loadedAccountsDataSizeLimit?: number;
  heapSize?: number;
}): Buffer {
  const {
    feePayer,
    recentBlockhash,
    instructions,
    computeUnitLimit = 1_400_000,
    loadedAccountsDataSizeLimit = 1_048_576,
    heapSize = 262_144,
  } = params;

  // Collect unique accounts with highest privilege (signer > non-signer, writable > readonly)
  const metaMap = new Map<string, { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }>();
  const touch = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => {
    const k = pubkey.toBase58();
    const cur = metaMap.get(k);
    if (!cur) {
      metaMap.set(k, { pubkey, isSigner, isWritable });
    } else {
      cur.isSigner = cur.isSigner || isSigner;
      cur.isWritable = cur.isWritable || isWritable;
    }
  };

  touch(feePayer.publicKey, true, true);
  for (const ix of instructions) {
    touch(ix.programId, false, false);
    for (const m of ix.keys) {
      touch(m.pubkey, m.isSigner, m.isWritable);
    }
  }

  const feePayerKey = feePayer.publicKey.toBase58();
  const rwSigned: PublicKey[] = [feePayer.publicKey];
  const roSigned: PublicKey[] = [];
  const rwUnsigned: PublicKey[] = [];
  const roUnsigned: PublicKey[] = [];

  for (const [k, m] of metaMap) {
    if (k === feePayerKey) continue;
    if (m.isSigner && m.isWritable) rwSigned.push(m.pubkey);
    else if (m.isSigner && !m.isWritable) roSigned.push(m.pubkey);
    else if (!m.isSigner && m.isWritable) rwUnsigned.push(m.pubkey);
    else roUnsigned.push(m.pubkey);
  }

  const addresses = [...rwSigned, ...roSigned, ...rwUnsigned, ...roUnsigned];
  const idxOf = (pk: PublicKey) => {
    const i = addresses.findIndex((a) => a.equals(pk));
    if (i < 0) throw new Error("missing address " + pk.toBase58());
    return i;
  };

  const numRequiredSigs = rwSigned.length + roSigned.length;
  const numRoSigned = roSigned.length;
  const numRoUnsigned = roUnsigned.length;
  if (numRequiredSigs !== 1) {
    throw new Error("Expected single signer (feePayer), got " + numRequiredSigs);
  }

  // ConfigMask bits: bit 2 = CU limit, bit 3 = loaded accounts data size, bit 4 = heap size
  const configMask = (1 << 2) | (1 << 3) | (1 << 4);
  const configValues = Buffer.alloc(12);
  configValues.writeUInt32LE(computeUnitLimit, 0);
  configValues.writeUInt32LE(loadedAccountsDataSizeLimit, 4);
  configValues.writeUInt32LE(heapSize, 8);

  const header = Buffer.alloc(1 + 3 + 4 + 32 + 1 + 1);
  let o = 0;
  header[o++] = 129; // VersionByte = 129 (v1)
  header[o++] = numRequiredSigs;
  header[o++] = numRoSigned;
  header[o++] = numRoUnsigned;
  header.writeUInt32LE(configMask, o); o += 4;
  Buffer.from(bs58.decode(recentBlockhash)).copy(header, o); o += 32;
  header[o++] = instructions.length;
  header[o++] = addresses.length;

  const addrBuf = Buffer.concat(addresses.map((a) => keyBytes(a)));
  const ixHeaders: Buffer[] = [];
  const ixPayloads: Buffer[] = [];
  for (const ix of instructions) {
    const h = Buffer.alloc(4);
    h[0] = idxOf(ix.programId);
    h[1] = ix.keys.length;
    h.writeUInt16LE(ix.data.length, 2);
    ixHeaders.push(h);
    const accIdxs = Buffer.from(ix.keys.map((m) => idxOf(m.pubkey)));
    ixPayloads.push(Buffer.concat([accIdxs, Buffer.from(ix.data)]));
  }

  const message = Buffer.concat([
    header,
    addrBuf,
    configValues,
    ...ixHeaders,
    ...ixPayloads,
  ]);
  const sig = ed25519SignRaw(message, feePayer.secretKey);
  return Buffer.concat([message, sig]);
}

async function rpcCall(method: string, params: unknown[]) {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = (await res.json()) as any;
  if (json.error) throw new Error(`RPC ${method} error: ${JSON.stringify(json.error)}`);
  return json.result;
}

async function simulateV1(txBytes: Buffer, sigVerify = false) {
  return rpcCall("simulateTransaction", [
    txBytes.toString("base64"),
    { encoding: "base64", sigVerify, commitment: "confirmed" },
  ]);
}

async function sendAndConfirmV1(txBytes: Buffer): Promise<string> {
  const sig: string = await rpcCall("sendTransaction", [
    txBytes.toString("base64"),
    { encoding: "base64", preflightCommitment: "confirmed" },
  ]);
  for (let i = 0; i < 60; i++) {
    const st = await rpcCall("getSignatureStatuses", [[sig], { searchTransactionHistory: true }]);
    const v = st?.value?.[0];
    if (v?.err) throw new Error(`Tx ${sig} failed: ${JSON.stringify(v.err)}`);
    if (v?.confirmationStatus === "finalized") return sig;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Tx ${sig} did not finalize in time`);
}

function proveIx(nonce: Uint8Array): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [],
    data: Buffer.concat([PROVE, Buffer.from(nonce)]),
  });
}

function initIx(pk: Uint8Array, pda: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([INIT, Buffer.from(pk)]),
  });
}

function extendIx(pda: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [{ pubkey: pda, isSigner: false, isWritable: true }],
    data: EXTEND,
  });
}

function verifyIx(pda: PublicKey, msg: Uint8Array, sig: Uint8Array): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [{ pubkey: pda, isSigner: false, isWritable: false }],
    data: Buffer.concat([VERIFY, Buffer.from(msg), Buffer.from(sig)]),
  });
}

async function main() {
  const conn = new Connection(RPC_URL, "confirmed");
  const { blockhash } = await conn.getLatestBlockhash("confirmed");

  if (process.argv.includes("--v1-selftest")) {
    const ix = SystemProgram.transfer({
      fromPubkey: payer.publicKey,
      toPubkey: payer.publicKey,
      lamports: 0,
    });
    const tx = buildV1Transaction({
      feePayer: payer,
      recentBlockhash: blockhash,
      instructions: [ix],
    });
    const sim = await simulateV1(tx, true);
    if (sim.value.err) {
      console.error("V1 selftest failed:", JSON.stringify(sim.value));
      process.exit(1);
    }
    console.log("V1 selftest PASSED on devnet! tx bytes:", tx.length, "logs:", sim.value.logs);
    return;
  }

  const regIdx = process.argv.indexOf("--register");
  if (regIdx >= 0) {
    const pkHex = process.argv[regIdx + 1];
    if (!pkHex || pkHex.length !== 2624) {
      console.error("--register requires a 1,312-byte (2,624 hex chars) ML-DSA-44 publicKey");
      process.exit(1);
    }
    const pk = Buffer.from(pkHex, "hex");
    const pda = await keyPda(pk);
    console.log("Registering ML-DSA-44 key on devnet...");
    console.log("  Program ID:", PROGRAM_ID.toBase58());
    console.log("  Key PDA:   ", pda.toBase58());
    console.log("  PK SHA-256:", sha256(pk).toString("hex"));

    const tx = buildV1Transaction({
      feePayer: payer,
      recentBlockhash: blockhash,
      instructions: [initIx(pk, pda), extendIx(pda), extendIx(pda)],
    });
    console.log("  V1 tx size:", tx.length, "bytes");
    const sim = await simulateV1(tx, true);
    if (sim.value.err) {
      console.error("Simulation failed:", JSON.stringify(sim.value, null, 2));
      process.exit(1);
    }
    console.log("  Simulated CU:", sim.value.unitsConsumed);
    const sig = await sendAndConfirmV1(tx);
    console.log("FINALIZED register tx:", sig);
    console.log("Explorer: https://explorer.solana.com/tx/" + sig + "?cluster=devnet");
    return;
  }

  if (process.argv.includes("--e2e")) {
    const doSend = process.argv.includes("--send");
    // 1. prove x2
    for (let i = 0; i < 2; i++) {
      const nonce = randomBytes(32);
      const tx = buildV1Transaction({
        feePayer: payer,
        recentBlockhash: blockhash,
        instructions: [proveIx(nonce)],
      });
      const sim = await simulateV1(tx, false);
      if (sim.value.err) throw new Error("prove failed: " + JSON.stringify(sim.value));
      const got = Buffer.from(sim.value.returnData.data[0], "base64").toString("hex");
      const want = sha256(nonce, keyBytes(payer.publicKey)).toString("hex");
      if (got !== want) throw new Error(`prove mismatch: ${got} != ${want}`);
      console.log(`[PASS] prove[${i}] CU=${sim.value.unitsConsumed}`);
    }

    // 2. Generate fresh @noble/post-quantum 0.7.1 ML-DSA-44 test key & register
    const { publicKey, secretKey } = ml_dsa44.keygen(randomBytes(32));
    const pda = await keyPda(publicKey);
    const setupTx = buildV1Transaction({
      feePayer: payer,
      recentBlockhash: blockhash,
      instructions: [initIx(publicKey, pda), extendIx(pda), extendIx(pda)],
    });
    const setupSim = await simulateV1(setupTx, true);
    if (setupSim.value.err) throw new Error("setup sim failed: " + JSON.stringify(setupSim.value));
    console.log(`[PASS] setup sim CU=${setupSim.value.unitsConsumed} bytes=${setupTx.length}`);
    if (!doSend) {
      console.log("Dry-run complete. Re-run with --send to land setup + verify on devnet.");
      return;
    }
    const setupSig = await sendAndConfirmV1(setupTx);
    console.log(`[PASS] setup finalized: ${setupSig}`);

    // 3. Three valid verify runs
    const bh2 = (await conn.getLatestBlockhash("confirmed")).blockhash;
    let maxCu = 0;
    let sampleMsg: Uint8Array = randomBytes(32);
    let sampleSig: Uint8Array = new Uint8Array();
    for (let i = 0; i < 3; i++) {
      const msg = randomBytes(32);
      const sig = ml_dsa44.sign(msg, secretKey);
      sampleMsg = msg;
      sampleSig = sig;
      const vtx = buildV1Transaction({
        feePayer: payer,
        recentBlockhash: bh2,
        instructions: [verifyIx(pda, msg, sig)],
      });
      const vsim = await simulateV1(vtx, false);
      if (vsim.value.err) throw new Error(`verify[${i}] failed: ${JSON.stringify(vsim.value)}`);
      maxCu = Math.max(maxCu, vsim.value.unitsConsumed);
      console.log(`[PASS] verify[${i}] CU=${vsim.value.unitsConsumed} bytes=${vtx.length}`);
    }
    console.log(`MAX verify CU: ${maxCu}`);

    // 4. Five tamper runs (must all fail)
    const tampers: [string, Uint8Array, Uint8Array][] = [];
    const c = Buffer.from(sampleSig); c[5] ^= 1; tampers.push(["flip c_tilde", sampleMsg, c]);
    const z = Buffer.from(sampleSig); z[400] ^= 1; tampers.push(["flip z", sampleMsg, z]);
    const h = Buffer.from(sampleSig); h[2419] ^= 1; tampers.push(["flip hint", sampleMsg, h]);
    const u = Buffer.from(sampleSig); u[2336 + sampleSig[2419]] = 1; tampers.push(["nonzero unused hint", sampleMsg, u]);
    const m = Buffer.from(sampleMsg); m[0] ^= 1; tampers.push(["wrong message", m, sampleSig]);

    for (const [label, msg, sig] of tampers) {
      const ttx = buildV1Transaction({
        feePayer: payer,
        recentBlockhash: bh2,
        instructions: [verifyIx(pda, msg, sig)],
      });
      const tsim = await simulateV1(ttx, false);
      if (!tsim.value.err) throw new Error(`Tamper '${label}' unexpectedly succeeded!`);
      console.log(`[PASS] tamper '${label}' rejected`);
    }
    return;
  }

  console.log("Usage: --v1-selftest | --register <pubkeyHex> | --e2e [--send]");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
