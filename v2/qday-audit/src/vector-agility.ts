import { sha256 } from "@noble/hashes/sha2.js";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  AccountRole,
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  isSignerRole,
  isWritableRole,
  type AccountMeta,
  type Address,
  type Instruction,
} from "@solana/kit";
import { SecretKey as XmssSecretKey } from "../vendor/solana-xmss/packages/xmss/src/hazmat.ts";
import { Signature as XmssSignature, VerifyingKey as XmssVerifyingKey } from "../vendor/solana-xmss/packages/xmss/src/index.ts";
import { concatBytes, SYSTEM_PROGRAM_ID, u16LE, u32LE, u64LE } from "./squads-smart.ts";

export const VECTOR_PROGRAM_ID = address("DbtwJUKgyCDmYds6k1137Pq28hX9g12LtfCWLkDHAzib");
export const FALCON_VERIFIER_ID = address("BaBGKiGZxNxfSfeRTFHyYWh15m11bqEj4Dj6eRhhFqfU");
export const MLDSA44_VERIFIER_ID = address("6LoEpAAt7gL7o3QznFTBeCSAhMLWWhUShPsfvy1QjhFh");
export const XMSS_VERIFIER_ID = address("8g1iFffdk1rijdWT6dCTbnAdzB3FSc3bzeLAiUKcTrEp");
export const INSTRUCTIONS_SYSVAR = address("Sysvar1nstructions1111111111111111111111111");

export const FALCON_SIG_LEN = 666;
export const MLDSA44_PK_LEN = 1312;
export const MLDSA44_SK_LEN = 2560;
export const MLDSA44_SIG_LEN = 2420;
export const MLDSA44_EXPANDED_KEY_LEN = 21856;
export const XMSS_VK_LEN = 41;
export const XMSS_IDENTITY_LEN = 45;
export const XMSS_SIG_LEN = 1037;
export const SIGNED_PREFIX = new TextEncoder().encode("vector:");

const enc = getAddressEncoder();
const dec = getAddressDecoder();

// Prepare Falcon-512 897-byte wire public key into 1,024-byte NTT-domain Vector identity
const N = 512;
const Q = 12289;
const powMod = (b: number, e: number) => {
  let r = 1;
  for (; e > 0; e >>= 1) {
    if (e & 1) r = (r * b) % Q;
    b = (b * b) % Q;
  }
  return r;
};
const INDICES = Array.from({ length: N }, (_, i) => i);
const PSI = INDICES.find((p) => powMod(p, N) === Q - 1)!;
const N_INV = powMod(N, Q - 2);
const ROOTS = INDICES.map((i) =>
  powMod(PSI, 2 * parseInt([...i.toString(2).padStart(9, "0")].reverse().join(""), 2) + 1),
);

export function prepareFalconPublicKey(pk: Uint8Array): Uint8Array {
  if (pk.length !== 897 || pk[0] !== 9) {
    throw new Error(`Invalid Falcon-512 public key (len=${pk.length}, header=${pk[0]})`);
  }
  const bits = Array.from(pk.subarray(1), (x) => x.toString(2).padStart(8, "0")).join("");
  const h = INDICES.map((i) => parseInt(bits.slice(14 * i, 14 * i + 14), 2));
  const out = new Uint8Array(1024);
  const dv = new DataView(out.buffer);
  ROOTS.forEach((root, i) => {
    const v = h.reduceRight((s, c) => (s * root + c) % Q, 0);
    dv.setUint16(2 * i, (v * N_INV) % Q, true);
  });
  return out;
}

export async function deriveChallenge8Target(builder: Address): Promise<Address> {
  const [target] = await getProgramDerivedAddress({
    programAddress: SYSTEM_PROGRAM_ID,
    seeds: ["agility-target", enc.encode(builder) as Uint8Array],
  });
  return target;
}

export function encodeXmssIdentity(verifyingKeyBytes: Uint8Array, nextLeaf: number): Uint8Array {
  if (verifyingKeyBytes.length !== XMSS_VK_LEN) {
    throw new Error(`Invalid XMSS verifying key length: ${verifyingKeyBytes.length}`);
  }
  return concatBytes(verifyingKeyBytes, u32LE(nextLeaf));
}

function roleOf(signer: boolean, writable: boolean): AccountRole {
  if (signer) return writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER;
  return writable ? AccountRole.WRITABLE : AccountRole.READONLY;
}

export function getAdvanceMultiInstruction(vectorAccounts: readonly Address[], validUntil: bigint): Instruction {
  return {
    programAddress: VECTOR_PROGRAM_ID,
    accounts: [
      ...vectorAccounts.map((address) => ({ address, role: AccountRole.WRITABLE })),
      { address: INSTRUCTIONS_SYSVAR, role: AccountRole.READONLY },
    ],
    data: concatBytes(Uint8Array.of(0), u64LE(validUntil)),
  };
}

export interface PassthroughSigner {
  vectorAccount: Address;
  systemWallet: Address;
  asSystem: boolean;
}

export function getPassthroughInstruction(
  signers: readonly PassthroughSigner[],
  inner: readonly Instruction[],
): Instruction {
  const pdaSigners = new Set(
    signers.map((s) => (s.asSystem ? s.systemWallet : s.vectorAccount)),
  );
  const accounts: AccountMeta[] = [
    { address: INSTRUCTIONS_SYSVAR, role: AccountRole.READONLY },
    ...signers.map((s) => ({ address: s.vectorAccount, role: AccountRole.READONLY })),
  ];
  const header = new Uint8Array(3 + signers.length);
  header[0] = 1; // Passthrough discriminator
  header[1] = signers.length;
  for (let i = 0; i < signers.length; i++) header[2 + i] = signers[i].asSystem ? 1 : 0;
  header[2 + signers.length] = inner.length;

  const parts: Uint8Array[] = [header];
  for (const ix of inner) {
    const metas = ix.accounts ?? [];
    const data = ix.data ?? new Uint8Array();
    accounts.push({ address: ix.programAddress, role: AccountRole.READONLY });
    for (const m of metas) {
      const writable = isWritableRole(m.role);
      const signer = isSignerRole(m.role) && !pdaSigners.has(m.address);
      accounts.push({ address: m.address, role: roleOf(signer, writable) });
    }
    const head = new Uint8Array(3);
    head[0] = metas.length;
    head[1] = data.length & 0xff;
    head[2] = (data.length >> 8) & 0xff;
    parts.push(head, Uint8Array.from(data));
  }
  return {
    programAddress: VECTOR_PROGRAM_ID,
    accounts,
    data: concatBytes(...parts),
  };
}

/**
 * Vector instruction 7: Migrate (devnet airlock/multi-repo deployment).
 * data: 7 || newKey
 * accounts: [payer (ws), vectorAccount (ws), systemProgram (ro), newVerifier (ro)]
 */
export function getMigrateInstruction(params: {
  payer: Address;
  vectorAccount: Address;
  newVerifier: Address;
  newKey: Uint8Array;
}): Instruction {
  return {
    programAddress: VECTOR_PROGRAM_ID,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.vectorAccount, role: AccountRole.WRITABLE_SIGNER },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
      { address: params.newVerifier, role: AccountRole.READONLY },
    ],
    data: concatBytes(Uint8Array.of(7), params.newKey),
  };
}

/**
 * Vector instruction 2: Initialize continuation (for ML-DSA-44 key expansion after Migrate).
 * data: [2]
 * accounts: [payer (ws), vectorAccount (w), systemProgram (ro), verifier (ro)]
 */
export function getContinueInitializeInstruction(params: {
  payer: Address;
  vectorAccount: Address;
  verifier: Address;
}): Instruction {
  return {
    programAddress: VECTOR_PROGRAM_ID,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.vectorAccount, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
      { address: params.verifier, role: AccountRole.READONLY },
    ],
    data: Uint8Array.of(2),
  };
}

export interface SignerNonceEntry {
  nonce: Uint8Array;
  nextIdentity?: Uint8Array;
}

export function computeAdvanceMessageMulti(params: {
  pre: readonly Instruction[];
  advance: Instruction;
  post: readonly Instruction[];
  signers: readonly SignerNonceEntry[];
  feePayer: Address;
  mode?: "chained" | "flat";
}): Uint8Array {
  const all = [...params.pre, params.advance, ...params.post];
  const advanceIndex = params.pre.length + params.signers.length;
  const flags = new Map<string, number>([[params.feePayer, 3]]);
  for (const ix of all) {
    for (const m of ix.accounts ?? []) {
      const f = (isSignerRole(m.role) ? 1 : 0) | (isWritableRole(m.role) ? 2 : 0);
      flags.set(m.address, (flags.get(m.address) ?? 0) | f);
    }
  }
  const serialized = all.map((ix) => {
    const metas = ix.accounts ?? [];
    const data = ix.data ?? new Uint8Array();
    return concatBytes(
      u16LE(metas.length),
      ...metas.map((m) => concatBytes(Uint8Array.of(flags.get(m.address) ?? 0), enc.encode(m.address) as Uint8Array)),
      enc.encode(ix.programAddress) as Uint8Array,
      u16LE(data.length),
      Uint8Array.from(data),
    );
  });
  const txHash = sha256(concatBytes(...serialized, u16LE(advanceIndex)));
  const mode = params.mode ?? "chained";

  if (mode === "flat") {
    const parts: Uint8Array[] = [txHash];
    for (const s of params.signers) {
      if (s.nonce.length !== 32) throw new Error("Nonce must be 32 bytes");
      parts.push(s.nonce);
      if (s.nextIdentity) parts.push(Uint8Array.of(1), s.nextIdentity);
      else parts.push(Uint8Array.of(0));
    }
    return sha256(concatBytes(...parts));
  }

  let h = txHash;
  for (const s of params.signers) {
    if (s.nonce.length !== 32) throw new Error("Nonce must be 32 bytes");
    if (s.nextIdentity) h = sha256(concatBytes(h, s.nonce, Uint8Array.of(1), s.nextIdentity));
    else h = sha256(concatBytes(h, s.nonce, Uint8Array.of(0)));
  }
  return h;
}

export function signFalconVectorMessage(secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  if (message.length !== 32) throw new Error("Message must be 32 bytes");
  const detached = falcon512.sign(concatBytes(SIGNED_PREFIX, message), secretKey);
  if (detached.length > FALCON_SIG_LEN) {
    throw new Error(`Falcon signature ${detached.length} exceeds 666 bytes`);
  }
  const padded = new Uint8Array(FALCON_SIG_LEN);
  padded.set(detached, 0);
  return padded;
}

export function verifyFalconVectorMessage(publicKey: Uint8Array, message: Uint8Array, sig666: Uint8Array): boolean {
  let end = sig666.length;
  while (end > 0 && sig666[end - 1] === 0) end--;
  try {
    return falcon512.verify(sig666.subarray(0, end), concatBytes(SIGNED_PREFIX, message), publicKey);
  } catch {
    return false;
  }
}

export function signMldsa44VectorMessage(secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  if (message.length !== 32) throw new Error("Message must be 32 bytes");
  const sig = ml_dsa44.sign(concatBytes(SIGNED_PREFIX, message), secretKey);
  if (sig.length !== MLDSA44_SIG_LEN) {
    throw new Error(`Unexpected ML-DSA-44 signature length: ${sig.length}`);
  }
  return sig;
}

export function verifyMldsa44VectorMessage(publicKey: Uint8Array, message: Uint8Array, sig: Uint8Array): boolean {
  if (sig.length !== MLDSA44_SIG_LEN) return false;
  try {
    return ml_dsa44.verify(sig, concatBytes(SIGNED_PREFIX, message), publicKey);
  } catch {
    return false;
  }
}

export function signXmssVectorMessage(
  xmssSecretKey: XmssSecretKey,
  leaf: number,
  message: Uint8Array,
): Uint8Array {
  if (message.length !== 32) throw new Error("Message must be 32 bytes");
  const digest = sha256(concatBytes(SIGNED_PREFIX, message));
  const sig = xmssSecretKey.signAt(leaf, digest, (buf) => crypto.getRandomValues(buf));
  return sig.toBytes();
}

export function verifyXmssVectorMessage(
  verifyingKeyBytes: Uint8Array,
  message: Uint8Array,
  sigBytes: Uint8Array,
): boolean {
  try {
    const vk = XmssVerifyingKey.fromBytes(verifyingKeyBytes);
    const sig = XmssSignature.fromBytes(sigBytes);
    const digest = sha256(concatBytes(SIGNED_PREFIX, message));
    vk.verify(digest, sig);
    return true;
  } catch {
    return false;
  }
}

/**
 * Builds the 1-transaction migration from XMSS to ML-DSA-44:
 * [xmssVerify, advance, passthrough(asSystem=false, [migrate]), init1, init2]
 */
export function buildXmssToMldsa44MigrationInstructions(params: {
  vectorAccount: Address;
  systemWallet: Address;
  xmssNonce: Uint8Array;
  xmssSecretKey: XmssSecretKey;
  xmssVerifyingKeyBytes: Uint8Array;
  xmssLeaf: number;
  newMldsa44PublicKey: Uint8Array;
  feePayer: Address;
  validUntil: bigint;
}): {
  instructions: Instruction[];
  message: Uint8Array;
  xmssSig: Uint8Array;
  nextXmssIdentity: Uint8Array;
} {
  if (params.newMldsa44PublicKey.length !== MLDSA44_PK_LEN) {
    throw new Error(`Invalid ML-DSA-44 public key length: ${params.newMldsa44PublicKey.length}`);
  }
  const nextXmssIdentity = encodeXmssIdentity(params.xmssVerifyingKeyBytes, params.xmssLeaf + 1);
  const advance = getAdvanceMultiInstruction([params.vectorAccount], params.validUntil);
  const migrate = getMigrateInstruction({
    payer: params.feePayer,
    vectorAccount: params.vectorAccount,
    newVerifier: MLDSA44_VERIFIER_ID,
    newKey: params.newMldsa44PublicKey,
  });
  const passthrough = getPassthroughInstruction(
    [{ vectorAccount: params.vectorAccount, systemWallet: params.systemWallet, asSystem: false }],
    [migrate],
  );
  const init1 = getContinueInitializeInstruction({
    payer: params.feePayer,
    vectorAccount: params.vectorAccount,
    verifier: MLDSA44_VERIFIER_ID,
  });
  const init2 = getContinueInitializeInstruction({
    payer: params.feePayer,
    vectorAccount: params.vectorAccount,
    verifier: MLDSA44_VERIFIER_ID,
  });

  const message = computeAdvanceMessageMulti({
    pre: [],
    advance,
    post: [passthrough, init1, init2],
    signers: [{ nonce: params.xmssNonce, nextIdentity: nextXmssIdentity }],
    feePayer: params.feePayer,
    mode: "chained",
  });

  const xmssSig = signXmssVectorMessage(params.xmssSecretKey, params.xmssLeaf, message);
  if (!verifyXmssVectorMessage(params.xmssVerifyingKeyBytes, message, xmssSig)) {
    throw new Error("Local XMSS self-verification failed");
  }

  const msgAddress = dec.decode(message);
  const xmssVerify: Instruction = {
    programAddress: XMSS_VERIFIER_ID,
    accounts: [
      { address: params.vectorAccount, role: AccountRole.READONLY },
      { address: msgAddress, role: AccountRole.READONLY },
    ],
    data: concatBytes(Uint8Array.of(1), nextXmssIdentity, xmssSig),
  };

  return {
    instructions: [xmssVerify, advance, passthrough, init1, init2],
    message,
    xmssSig,
    nextXmssIdentity,
  };
}

/**
 * Builds the Challenge 8 proof transaction: Falcon-512 + ML-DSA-44 2-of-2 Squads Smart Account transfer.
 */
export function buildFalconMldsa44AirlockInstructions(params: {
  falcon: {
    vectorAccount: Address;
    systemWallet: Address;
    nonce: Uint8Array;
    secretKey: Uint8Array;
    publicKey: Uint8Array;
  };
  mldsa44: {
    vectorAccount: Address;
    systemWallet: Address;
    nonce: Uint8Array;
    secretKey: Uint8Array;
    publicKey: Uint8Array;
  };
  feePayer: Address;
  validUntil: bigint;
  inner: readonly Instruction[];
  digestMode?: "chained" | "flat";
}): {
  instructions: Instruction[];
  message: Uint8Array;
  falconSig: Uint8Array;
  mldsaSig: Uint8Array;
} {
  const advance = getAdvanceMultiInstruction(
    [params.falcon.vectorAccount, params.mldsa44.vectorAccount],
    params.validUntil,
  );
  const passthrough = getPassthroughInstruction(
    [
      { vectorAccount: params.falcon.vectorAccount, systemWallet: params.falcon.systemWallet, asSystem: true },
      { vectorAccount: params.mldsa44.vectorAccount, systemWallet: params.mldsa44.systemWallet, asSystem: true },
    ],
    params.inner,
  );
  const message = computeAdvanceMessageMulti({
    pre: [],
    advance,
    post: [passthrough],
    signers: [
      { nonce: params.falcon.nonce },
      { nonce: params.mldsa44.nonce },
    ],
    feePayer: params.feePayer,
    mode: params.digestMode ?? "chained",
  });

  const falconSig = signFalconVectorMessage(params.falcon.secretKey, message);
  if (!verifyFalconVectorMessage(params.falcon.publicKey, message, falconSig)) {
    throw new Error("Local Falcon-512 self-verification failed");
  }
  const mldsaSig = signMldsa44VectorMessage(params.mldsa44.secretKey, message);
  if (!verifyMldsa44VectorMessage(params.mldsa44.publicKey, message, mldsaSig)) {
    throw new Error("Local ML-DSA-44 self-verification failed");
  }

  const msgAddress = dec.decode(message);
  const falconVerify: Instruction = {
    programAddress: FALCON_VERIFIER_ID,
    accounts: [
      { address: params.falcon.vectorAccount, role: AccountRole.READONLY },
      { address: msgAddress, role: AccountRole.READONLY },
    ],
    data: concatBytes(Uint8Array.of(0), falconSig),
  };
  const mldsaVerify: Instruction = {
    programAddress: MLDSA44_VERIFIER_ID,
    accounts: [
      { address: params.mldsa44.vectorAccount, role: AccountRole.READONLY },
      { address: msgAddress, role: AccountRole.READONLY },
    ],
    data: concatBytes(Uint8Array.of(0), mldsaSig),
  };

  return {
    instructions: [falconVerify, mldsaVerify, advance, passthrough],
    message,
    falconSig,
    mldsaSig,
  };
}

export function parseVectorHeader(data: Uint8Array): {
  nonce: Uint8Array;
  seed: Uint8Array;
  verifier: Address;
  createdSlot: bigint;
  bump: number;
  systemBump: number;
  keyLen: number;
} {
  if (data.length < 112) throw new Error(`Vector account too short: ${data.length}`);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    nonce: data.slice(0, 32),
    seed: data.slice(32, 64),
    verifier: dec.decode(data.subarray(64, 96)),
    createdSlot: dv.getBigUint64(96, true),
    bump: data[104],
    systemBump: data[105],
    keyLen: dv.getUint16(106, true),
  };
}
