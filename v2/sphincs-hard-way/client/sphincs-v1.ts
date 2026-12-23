#!/usr/bin/env bun
/**
 * Challenge 9 (SPHINCS+ the Hard Way) — Solana v1 (SIMD-0385) client.
 *
 * Usage:
 *   # Full live devnet judge-parity self-test:
 *   PROGRAM_ID=<id> bun run sphincs-v1.ts --selftest
 *
 *   # Upload judge-issued values & verify on devnet:
 *   PROGRAM_ID=<id> bun run sphincs-v1.ts --upload <publicKeyHex> <messageHex> <signatureHex>
 *   # Or from files (sig file can be raw hex):
 *   PROGRAM_ID=<id> bun run sphincs-v1.ts --upload-files <publicKeyHex> <messageHex> <sigHexPath>
 */
import { createHash, randomBytes, sign as ed25519Sign, createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import bs58 from "bs58";
import { address, getAddressEncoder, getProgramDerivedAddress } from "@solana/kit";

const RPC_URL = process.env.RPC_URL || "https://api.devnet.solana.com";
const PAYER_PATH =
  process.env.PAYER_KEYPAIR ||
  (process.env.KEYS_DIR ?? "./keys") + "/quantum-challenges-devnet.json";
const PROGRAM_ID_STR = process.env.PROGRAM_ID;
if (!PROGRAM_ID_STR) {
  console.error("PROGRAM_ID env var is required");
  process.exit(1);
}
const PROGRAM_ID = new PublicKey(PROGRAM_ID_STR);
const payer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(readFileSync(PAYER_PATH, "utf8")))
);

const PROVE = Buffer.from("34f61aa1d3aa56d7", "hex");
const WRITE = Buffer.from("eb745bc8ceaa9078", "hex");
const VERIFY = Buffer.from("85a18d3078c65896", "hex");
const SIG_LEN = 7856;

function sha256(...parts: Uint8Array[]): Buffer {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
}

async function bufferPda(owner: PublicKey): Promise<PublicKey> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(PROGRAM_ID.toBase58()),
    seeds: [Buffer.from("sig"), keyBytes(owner)],
  });
  return new PublicKey(pda);
}
// @solana/kit address encoder: same 32 raw bytes as the legacy web3.js v1 key serializer.
const ADDRESS_ENCODER = getAddressEncoder();
const keyBytes = (k: PublicKey): Uint8Array => ADDRESS_ENCODER.encode(address(k.toBase58()));


function ed25519SignRaw(message: Uint8Array, secretKey64: Uint8Array): Buffer {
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
 * SIMD-0385 Transaction V1 serializer (default 32 KiB heap, matching judge).
 */
export function buildV1Transaction(params: {
  feePayer: Keypair;
  recentBlockhash: string;
  instructions: TransactionInstruction[];
  computeUnitLimit?: number;
  loadedAccountsDataSizeLimit?: number;
}): Buffer {
  const {
    feePayer,
    recentBlockhash,
    instructions,
    computeUnitLimit = 1_400_000,
    loadedAccountsDataSizeLimit = 1_048_576,
  } = params;

  const metaMap = new Map<
    string,
    { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }
  >();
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

  // ConfigMask: bit 2 = CU limit, bit 3 = loadedAccountsDataSizeLimit (no heap override -> default 32 KiB)
  const configMask = (1 << 2) | (1 << 3);
  const configValues = Buffer.alloc(8);
  configValues.writeUInt32LE(computeUnitLimit, 0);
  configValues.writeUInt32LE(loadedAccountsDataSizeLimit, 4);

  const header = Buffer.alloc(1 + 3 + 4 + 32 + 1 + 1);
  let o = 0;
  header[o++] = 129; // v1
  header[o++] = rwSigned.length + roSigned.length;
  header[o++] = roSigned.length;
  header[o++] = roUnsigned.length;
  header.writeUInt32LE(configMask, o);
  o += 4;
  Buffer.from(bs58.decode(recentBlockhash)).copy(header, o);
  o += 32;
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

async function getBlockhash(): Promise<string> {
  const r = await rpcCall("getLatestBlockhash", [{ commitment: "confirmed" }]);
  return r.value.blockhash;
}

async function simulateV1(
  txBytes: Buffer,
  accounts?: string[]
) {
  const opts: any = {
    encoding: "base64",
    sigVerify: false,
    commitment: "confirmed",
  };
  if (accounts) {
    opts.accounts = { encoding: "base64", addresses: accounts };
  }
  const r = await rpcCall("simulateTransaction", [txBytes.toString("base64"), opts]);
  return r.value;
}

async function sendAndConfirmV1(txBytes: Buffer): Promise<{ sig: string; slot: number }> {
  const sig: string = await rpcCall("sendTransaction", [
    txBytes.toString("base64"),
    { encoding: "base64", preflightCommitment: "confirmed" },
  ]);
  for (let i = 0; i < 60; i++) {
    const st = await rpcCall("getSignatureStatuses", [
      [sig],
      { searchTransactionHistory: true },
    ]);
    const v = st?.value?.[0];
    if (v?.err) throw new Error(`Tx ${sig} failed: ${JSON.stringify(v.err)}`);
    if (v?.confirmationStatus === "finalized") {
      return { sig, slot: v.slot };
    }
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

function writeIx(pda: PublicKey, offset: number, chunk: Uint8Array): TransactionInstruction {
  const offBuf = Buffer.alloc(4);
  offBuf.writeUInt32LE(offset, 0);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: pda, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([WRITE, offBuf, Buffer.from(chunk)]),
  });
}

function verifyIx(pda: PublicKey, pk: Uint8Array, msg: Uint8Array): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [{ pubkey: pda, isSigner: false, isWritable: false }],
    data: Buffer.concat([VERIFY, Buffer.from(pk), Buffer.from(msg)]),
  });
}

function parseTopLevelCu(logs: string[] | null, ixIdx = 0): number | null {
  if (!logs) return null;
  let seen = 0;
  for (const l of logs) {
    const m = l.match(/consumed (\d+) of \d+ compute units/);
    if (m) {
      if (seen === ixIdx) return parseInt(m[1], 10);
      seen++;
    }
  }
  return null;
}

/** Count exact WOTS+ chain steps for an SLH-DSA-SHA2-128s signature (for board score normalization). */
function countWotsChainSteps(pk: Uint8Array, msg: Uint8Array, sig: Uint8Array): number {
  const pkSeed = pk.subarray(0, 16);
  const pkRoot = pk.subarray(16, 32);
  const r = sig.subarray(0, 16);
  const inner = sha256(r, pkSeed, pkRoot, new Uint8Array([0, 0]), msg);
  const digest = sha256(r, pkSeed, inner, new Uint8Array(4));

  let curTree = 0n;
  for (let i = 21; i < 28; i++) curTree = (curTree << 8n) | BigInt(digest[i]);
  curTree &= (1n << 54n) - 1n;
  let curLeaf = ((digest[28] << 8) | digest[29]) & 0x1ff;

  const adrs = new Uint8Array(22);
  const zeros48 = new Uint8Array(48);
  const setBe32 = (off: number, v: number) => {
    adrs[off] = (v >>> 24) & 0xff;
    adrs[off + 1] = (v >>> 16) & 0xff;
    adrs[off + 2] = (v >>> 8) & 0xff;
    adrs[off + 3] = v & 0xff;
  };
  const setBe64 = (off: number, v: bigint) => {
    for (let k = 7; k >= 0; k--) {
      adrs[off + k] = Number(v & 0xffn);
      v >>= 8n;
    }
  };
  const hashAdrs = (m: Uint8Array) => sha256(pkSeed, zeros48, adrs, m).subarray(0, 16);

  // FORS
  adrs[0] = 0;
  setBe64(1, curTree);
  adrs[9] = 3;
  setBe32(10, curLeaf);
  const roots = new Uint8Array(14 * 16);
  for (let i = 0; i < 14; i++) {
    const bp = (i >> 1) * 3;
    const idx =
      (i & 1) === 0
        ? (digest[bp] << 4) | (digest[bp + 1] >> 4)
        : ((digest[bp + 1] & 0x0f) << 8) | digest[bp + 2];
    const treeOff = 16 + i * 208;
    let tidx = (i << 12) + idx;
    setBe32(14, 0);
    setBe32(18, tidx);
    let node = hashAdrs(sig.subarray(treeOff, treeOff + 16));
    for (let j = 0; j < 12; j++) {
      const aoff = treeOff + 16 + j * 16;
      tidx >>>= 1;
      setBe32(14, j + 1);
      setBe32(18, tidx);
      const auth = sig.subarray(aoff, aoff + 16);
      node =
        ((idx >>> j) & 1) === 0
          ? hashAdrs(Buffer.concat([node, auth]))
          : hashAdrs(Buffer.concat([auth, node]));
    }
    roots.set(node, i * 16);
  }
  adrs[9] = 4;
  adrs.fill(0, 14, 22);
  let node = hashAdrs(roots);

  let totalSteps = 0;
  for (let layer = 0; layer < 7; layer++) {
    const loff = 2928 + layer * 704;
    const wmsg = new Uint8Array(35);
    let csum = 0;
    for (let b = 0; b < 16; b++) {
      const hi = node[b] >> 4;
      const lo = node[b] & 0xf;
      wmsg[2 * b] = hi;
      wmsg[2 * b + 1] = lo;
      csum += (15 - hi) + (15 - lo);
    }
    wmsg[32] = (csum >> 8) & 0xf;
    wmsg[33] = (csum >> 4) & 0xf;
    wmsg[34] = csum & 0xf;

    adrs[0] = layer;
    setBe64(1, curTree);
    adrs[9] = 0;
    setBe32(10, curLeaf);
    adrs.fill(0, 14, 22);
    const wpk = new Uint8Array(35 * 16);
    for (let c = 0; c < 35; c++) {
      let tmp = sig.subarray(loff + c * 16, loff + (c + 1) * 16);
      setBe32(14, c);
      for (let s = wmsg[c]; s < 15; s++) {
        setBe32(18, s);
        tmp = hashAdrs(tmp);
        totalSteps++;
      }
      wpk.set(tmp, c * 16);
    }
    adrs[9] = 1;
    adrs.fill(0, 14, 22);
    node = hashAdrs(wpk);

    adrs[9] = 2;
    adrs.fill(0, 10, 22);
    let tidx = curLeaf;
    const abase = loff + 35 * 16;
    for (let j = 0; j < 9; j++) {
      const auth = sig.subarray(abase + j * 16, abase + (j + 1) * 16);
      tidx >>>= 1;
      setBe32(14, j + 1);
      setBe32(18, tidx);
      node =
        ((curLeaf >>> j) & 1) === 0
          ? hashAdrs(Buffer.concat([node, auth]))
          : hashAdrs(Buffer.concat([auth, node]));
    }
    curLeaf = Number(curTree & 0x1ffn);
    curTree >>= 9n;
  }
  return totalSteps;
}

async function uploadSignature(sig: Uint8Array): Promise<{ sigs: string[]; slots: number[]; pda: PublicKey }> {
  if (sig.length !== SIG_LEN) throw new Error(`Expected ${SIG_LEN} byte sig, got ${sig.length}`);
  const pda = await bufferPda(payer.publicKey);
  const chunkSizes = [2620, 2620, 2616]; // 3 v1 txs, each ~2.85 KB
  const sigs: string[] = [];
  const slots: number[] = [];
  let offset = 0;
  for (let i = 0; i < chunkSizes.length; i++) {
    const len = chunkSizes[i];
    const chunk = sig.subarray(offset, offset + len);
    const bh = await getBlockhash();
    const tx = buildV1Transaction({
      feePayer: payer,
      recentBlockhash: bh,
      instructions: [writeIx(pda, offset, chunk)],
      computeUnitLimit: 200_000,
    });
    const res = await sendAndConfirmV1(tx);
    console.log(`  write chunk ${i + 1}/3 (offset=${offset}, len=${len}, tx=${tx.length}B): ${res.sig} (slot ${res.slot})`);
    sigs.push(res.sig);
    slots.push(res.slot);
    offset += len;
  }

  // Verify on-chain buffer matches byte for byte
  const acc = await rpcCall("getAccountInfo", [
    pda.toBase58(),
    { encoding: "base64", commitment: "finalized" },
  ]);
  if (!acc.value) throw new Error("Buffer PDA not found after upload");
  if (acc.value.owner !== PROGRAM_ID.toBase58()) throw new Error(`Wrong owner: ${acc.value.owner}`);
  const onchain = Buffer.from(acc.value.data[0], "base64");
  if (onchain.length !== SIG_LEN || !onchain.equals(Buffer.from(sig))) {
    throw new Error("On-chain buffer mismatch!");
  }
  console.log(`  buffer PDA ${pda.toBase58()} verified finalized: owner=${acc.value.owner}, len=${onchain.length}, lamports=${acc.value.lamports}`);
  return { sigs, slots, pda };
}

async function runSelftest() {
  console.log("=== Challenge 9 Live Devnet Judge-Parity Self-Test ===");
  console.log("Program ID:", PROGRAM_ID.toBase58());
  console.log("Owner:", payer.publicKey.toBase58());
  const pda = await bufferPda(payer.publicKey);
  console.log("Buffer PDA:", pda.toBase58());

  // 1. prove x2
  const bh0 = await getBlockhash();
  for (let i = 0; i < 2; i++) {
    const nonce = randomBytes(32);
    const expected = sha256(nonce, keyBytes(payer.publicKey));
    const tx = buildV1Transaction({
      feePayer: payer,
      recentBlockhash: bh0,
      instructions: [proveIx(nonce)],
    });
    const sim = await simulateV1(tx);
    if (sim.err) throw new Error(`prove[${i}] failed: ${JSON.stringify(sim.err)}`);
    const ret = Buffer.from(sim.returnData.data[0], "base64");
    if (!ret.equals(expected)) throw new Error(`prove[${i}] returnData mismatch`);
    console.log(`[PASS] prove[${i}] returnData matched (${parseTopLevelCu(sim.logs)} CU)`);
  }

  // 2. Generate fresh SLH-DSA-SHA2-128s key & signature and upload in 3 v1 txs
  const keys = slh_dsa_sha2_128s.keygen();
  const msg = randomBytes(32);
  const sig = slh_dsa_sha2_128s.sign(msg, keys.secretKey);
  const steps = countWotsChainSteps(keys.publicKey, msg, sig);
  console.log(`Generated test sig: ${steps} WOTS+ chain steps`);

  await uploadSignature(sig);

  const baseAcc = (
    await rpcCall("getAccountInfo", [pda.toBase58(), { encoding: "base64", commitment: "confirmed" }])
  ).value;

  const bh = await getBlockhash();

  // 3. Plain [verify]
  const verifyTx = buildV1Transaction({
    feePayer: payer,
    recentBlockhash: bh,
    instructions: [verifyIx(pda, keys.publicKey, msg)],
  });
  const simV = await simulateV1(verifyTx);
  if (simV.err) {
    console.error(simV.logs);
    throw new Error(`Plain verify failed: ${JSON.stringify(simV.err)}`);
  }
  const verifyCu = parseTopLevelCu(simV.logs, 0)!;
  const normScore = verifyCu - 136 * (steps - 1870);
  console.log(`[PASS] plain [verify]: ${verifyCu} CU (steps=${steps}, normalized board score = ${normScore} CU)`);

  // Also send 1 live verify tx to prove on-chain finality
  const liveRes = await sendAndConfirmV1(verifyTx);
  console.log(`[PASS] live [verify] finalized: ${liveRes.sig} (slot ${liveRes.slot})`);

  // 4. 4 controls: [write(p, same_byte), verify]
  const controlOffsets = [5, 100, 2930, 7200];
  const controlWriteCu = new Map<number, number>();
  for (const pos of controlOffsets) {
    const tx = buildV1Transaction({
      feePayer: payer,
      recentBlockhash: bh,
      instructions: [
        writeIx(pda, pos, new Uint8Array([sig[pos]])),
        verifyIx(pda, keys.publicKey, msg),
      ],
    });
    const sim = await simulateV1(tx);
    if (sim.err) throw new Error(`Control at ${pos} failed: ${JSON.stringify(sim.err)}`);
    const wCu = parseTopLevelCu(sim.logs, 0)!;
    const vCu = parseTopLevelCu(sim.logs, 1)!;
    controlWriteCu.set(pos, wCu);
    console.log(`[PASS] control pos=${pos}: write=${wCu} CU, verify=${vCu} CU`);
  }

  // 5. 10 tampers: R, FORS sk, FORS auth, 7 HT layers (alternating WOTS+ and auth)
  const tamperPositions: [string, number][] = [
    ["R", 5],
    ["FORS sk", 16 + 0 * 208 + 7],
    ["FORS auth", 16 + 5 * 208 + 16 + 4 * 16 + 3],
    ["HT0 WOTS+", 2928 + 0 * 704 + 2],
    ["HT1 auth", 2928 + 1 * 704 + 560 + 3 * 16 + 1],
    ["HT2 WOTS+", 2928 + 2 * 704 + 10 * 16 + 4],
    ["HT3 auth", 2928 + 3 * 704 + 560 + 7 * 16 + 8],
    ["HT4 WOTS+", 2928 + 4 * 704 + 22 * 16 + 9],
    ["HT5 auth", 2928 + 5 * 704 + 560 + 0 * 16 + 11],
    ["HT6 WOTS+", 2928 + 6 * 704 + 34 * 16 + 15],
  ];

  for (const [label, pos] of tamperPositions) {
    const flipped = sig[pos] ^ 0x55;
    // Combined [write, verify] must fail at ix 1
    const tx = buildV1Transaction({
      feePayer: payer,
      recentBlockhash: bh,
      instructions: [
        writeIx(pda, pos, new Uint8Array([flipped])),
        verifyIx(pda, keys.publicKey, msg),
      ],
    });
    const sim = await simulateV1(tx);
    if (!sim.err || !sim.err.InstructionError || sim.err.InstructionError[0] !== 1) {
      throw new Error(`Tamper ${label} (${pos}) did not fail at verify: ${JSON.stringify(sim.err)}`);
    }
    const wCu = parseTopLevelCu(sim.logs, 0)!;
    if (controlWriteCu.has(pos) && controlWriteCu.get(pos) !== wCu) {
      throw new Error(`Write CU mismatch at ${pos}: control=${controlWriteCu.get(pos)} vs tamper=${wCu}`);
    }

    // Write alone: verify buffer bytes, owner, lamports
    const txAlone = buildV1Transaction({
      feePayer: payer,
      recentBlockhash: bh,
      instructions: [writeIx(pda, pos, new Uint8Array([flipped]))],
    });
    const simAlone = await simulateV1(txAlone, [pda.toBase58()]);
    if (simAlone.err) throw new Error(`Write alone failed at ${pos}`);
    const post = simAlone.accounts[0];
    if (post.owner !== baseAcc.owner || post.lamports !== baseAcc.lamports) {
      throw new Error(`Owner/lamports changed at ${pos}`);
    }
    const postData = Buffer.from(post.data[0], "base64");
    const expectedData = Buffer.from(sig);
    expectedData[pos] = flipped;
    if (!postData.equals(expectedData)) {
      throw new Error(`Tampered buffer content mismatch at ${pos}`);
    }
    console.log(`[PASS] tamper ${label} (pos=${pos}): verify rejected, write-alone verified (${wCu} CU)`);
  }

  // 6. Wrong message & wrong public key (same PK.seed, different PK.root)
  const badMsg = Buffer.from(msg);
  badMsg[0] ^= 0xff;
  const simBadMsg = await simulateV1(
    buildV1Transaction({
      feePayer: payer,
      recentBlockhash: bh,
      instructions: [verifyIx(pda, keys.publicKey, badMsg)],
    })
  );
  if (!simBadMsg.err) throw new Error("Wrong message unexpectedly passed!");
  console.log(`[PASS] wrong message rejected: ${JSON.stringify(simBadMsg.err)}`);

  const badPk = Buffer.from(keys.publicKey);
  badPk[31] ^= 0xff;
  const simBadPk = await simulateV1(
    buildV1Transaction({
      feePayer: payer,
      recentBlockhash: bh,
      instructions: [verifyIx(pda, badPk, msg)],
    })
  );
  if (!simBadPk.err) throw new Error("Wrong pk.root unexpectedly passed!");
  console.log(`[PASS] wrong pk.root rejected: ${JSON.stringify(simBadPk.err)}`);

  console.log("\nALL JUDGE-PARITY SELF-TESTS PASSED!");
  console.log(`SUMMARY: verifyCu=${verifyCu}, steps=${steps}, normalizedScore=${normScore} CU`);
}

async function runUpload(pkHex: string, msgHex: string, sigHex: string) {
  const pk = Buffer.from(pkHex.trim(), "hex");
  const msg = Buffer.from(msgHex.trim(), "hex");
  const sig = Buffer.from(sigHex.trim(), "hex");
  if (pk.length !== 32 || msg.length !== 32 || sig.length !== SIG_LEN) {
    throw new Error(`Bad lengths: pk=${pk.length}, msg=${msg.length}, sig=${sig.length}`);
  }
  const steps = countWotsChainSteps(pk, msg, sig);
  console.log(`Uploading judge signature (${steps} WOTS+ chain steps) to PDA ${(await bufferPda(payer.publicKey)).toBase58()}...`);
  const { sigs, slots, pda } = await uploadSignature(sig);
  const bh = await getBlockhash();
  const sim = await simulateV1(
    buildV1Transaction({
      feePayer: payer,
      recentBlockhash: bh,
      instructions: [verifyIx(pda, pk, msg)],
    })
  );
  if (sim.err) {
    console.error(sim.logs);
    throw new Error(`Judge signature verify simulation failed: ${JSON.stringify(sim.err)}`);
  }
  const cu = parseTopLevelCu(sim.logs, 0)!;
  const norm = cu - 136 * (steps - 1870);
  console.log(`[PASS] Judge signature verified on devnet! verifyCu=${cu}, steps=${steps}, normalizedScore=${norm} CU`);
  console.log("Upload tx sigs:", sigs.join(", "));
  console.log("Upload slots:", slots.join(", "));
}

const args = process.argv.slice(2);
if (args[0] === "--selftest") {
  await runSelftest();
} else if (args[0] === "--upload" && args.length === 4) {
  await runUpload(args[1], args[2], args[3]);
} else if (args[0] === "--upload-files" && args.length === 4) {
  const sigHex = readFileSync(args[3], "utf8").trim();
  await runUpload(args[1], args[2], sigHex);
} else {
  console.error("Usage: --selftest | --upload <pkHex> <msgHex> <sigHex> | --upload-files <pkHex> <msgHex> <sigHexFile>");
  process.exit(1);
}
