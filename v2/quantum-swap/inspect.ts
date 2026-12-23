
import { readFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  address, createKeyPairSignerFromBytes, createSolanaRpc,
  getAddressDecoder, getAddressEncoder, getProgramDerivedAddress,
} from "@solana/kit";

const RPC = "https://api.devnet.solana.com";
const VECTOR = address("DbtwJUKgyCDmYds6k1137Pq28hX9g12LtfCWLkDHAzib");
const VERIFIER = address("BaBGKiGZxNxfSfeRTFHyYWh15m11bqEj4Dj6eRhhFqfU");
const CPMM_PROGRAM_ID = address("DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb");
const QAGRV_POOL = address("8czgyDbMEvpe3AuPYZDTCf6RAHDDXj26vxB6igoEPRUr");
const WSOL_MINT = address("So11111111111111111111111111111111111111112");
const QAGRV_MINT = address("87Jbyo23bymo9nD9NrocFPWhjJANps77dpwtkzFQ5tU8");
const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

const enc = getAddressEncoder(), dec = getAddressDecoder();
const concat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };

const N = 512, Q = 12289;
const pow = (b: number, e: number) => { let r = 1; for (; e > 0; e >>= 1) { if (e & 1) r = (r * b) % Q; b = (b * b) % Q; } return r; };
const idx = Array.from({ length: N }, (_, i) => i);
const PSI = idx.find((p) => pow(p, N) === Q - 1)!;
const N_INV = pow(N, Q - 2);
const ROOTS = idx.map((i) => pow(PSI, 2 * parseInt([...i.toString(2).padStart(9, "0")].reverse().join(""), 2) + 1));
function prepare(pk: Uint8Array): Uint8Array {
  const bits = Array.from(pk.subarray(1), (x) => x.toString(2).padStart(8, "0")).join("");
  const h = idx.map((i) => parseInt(bits.slice(14 * i, 14 * i + 14), 2));
  const out = new Uint8Array(1024); const dv = new DataView(out.buffer);
  ROOTS.forEach((root, i) => { const v = h.reduceRight((s, c) => (s * root + c) % Q, 0); dv.setUint16(2 * i, (v * N_INV) % Q, true); });
  return out;
}

const payer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync((process.env.KEYS_DIR ?? "./keys") + "/quantum-challenges-devnet.json", "utf8"))));
const fk = JSON.parse(readFileSync((process.env.KEYS_DIR ?? "./keys") + "/falcon512-qr-challenge2.json", "utf8"));
const prepared = prepare(Uint8Array.fromHex(fk.publicKey));
const seed = sha256(concat(enc.encode(VERIFIER) as Uint8Array, prepared));
const [vecAcct] = await getProgramDerivedAddress({ programAddress: VECTOR, seeds: ["vector", seed] });
const [wallet] = await getProgramDerivedAddress({ programAddress: VECTOR, seeds: [enc.encode(vecAcct) as Uint8Array] });
const [wsolAta] = await getProgramDerivedAddress({ programAddress: ATA_PROGRAM_ID, seeds: [enc.encode(wallet) as Uint8Array, enc.encode(TOKEN_PROGRAM_ID) as Uint8Array, enc.encode(WSOL_MINT) as Uint8Array] });
const [qagrvAta] = await getProgramDerivedAddress({ programAddress: ATA_PROGRAM_ID, seeds: [enc.encode(wallet) as Uint8Array, enc.encode(TOKEN_PROGRAM_ID) as Uint8Array, enc.encode(QAGRV_MINT) as Uint8Array] });

const rpc: any = createSolanaRpc(RPC);
const [builderBal, walletBal, vecInfo, poolInfo, atas] = await Promise.all([
  rpc.getBalance(payer.address).send(),
  rpc.getBalance(wallet).send(),
  rpc.getAccountInfo(vecAcct, { encoding: "base64" }).send(),
  rpc.getAccountInfo(QAGRV_POOL, { encoding: "base64" }).send(),
  rpc.getMultipleAccounts([wsolAta, qagrvAta], { encoding: "base64" }).send(),
]);

const poolData = Uint8Array.fromBase64(poolInfo.value.data[0]);
const at = (o: number) => dec.decode(poolData.subarray(o, o + 32));
const dv = new DataView(poolData.buffer, poolData.byteOffset, poolData.byteLength);
const pool = {
  owner: poolInfo.value.owner,
  ammConfig: at(8),
  vault0: at(72),
  vault1: at(104),
  mint0: at(168),
  mint1: at(200),
  tokenProgram0: at(232),
  tokenProgram1: at(264),
  observation: at(296),
  status: poolData[329],
  decimals0: poolData[331],
  decimals1: poolData[332],
  openTime: dv.getBigUint64(373, true).toString(),
};
const [v0Bal, v1Bal, cfgInfo] = await Promise.all([
  rpc.getTokenAccountBalance(pool.vault0).send(),
  rpc.getTokenAccountBalance(pool.vault1).send(),
  rpc.getAccountInfo(pool.ammConfig, { encoding: "base64" }).send(),
]);
const cfgData = Uint8Array.fromBase64(cfgInfo.value.data[0]);
const tradeFeeRate = new DataView(cfgData.buffer, cfgData.byteOffset).getBigUint64(12, true);
const zeroForOne = WSOL_MINT === pool.mint0;
const reserveIn = BigInt(zeroForOne ? v0Bal.value.amount : v1Bal.value.amount);
const reserveOut = BigInt(zeroForOne ? v1Bal.value.amount : v0Bal.value.amount);
const amountIn = 10_000_000n;
const inAfterFee = amountIn - (amountIn * tradeFeeRate + 999_999n) / 1_000_000n;
const expectedOut = (inAfterFee * reserveOut) / (reserveIn + inAfterFee);

console.log(JSON.stringify({
  builder: payer.address,
  builderSol: Number(builderBal.value) / 1e9,
  vecAcct,
  vecExists: !!vecInfo.value,
  vecLen: vecInfo.value ? Uint8Array.fromBase64(vecInfo.value.data[0]).length : 0,
  wallet,
  walletSol: Number(walletBal.value) / 1e9,
  wsolAta,
  wsolAtaExists: !!atas.value[0],
  qagrvAta,
  qagrvAtaExists: !!atas.value[1],
  pool,
  reserveIn: reserveIn.toString(),
  reserveOut: reserveOut.toString(),
  tradeFeeRate: tradeFeeRate.toString(),
  expectedOutFor001Sol: expectedOut.toString(),
  minimumOut1PctSlippage: ((expectedOut * 9900n) / 10000n).toString(),
}, null, 2));
