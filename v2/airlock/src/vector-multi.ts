import { sha256 } from "@noble/hashes/sha2.js";
import { falcon512 } from "@noble/post-quantum/falcon.js";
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
export const XMSS_VERIFIER_ID = address("8g1iFffdk1rijdWT6dCTbnAdzB3FSc3bzeLAiUKcTrEp");
export const INSTRUCTIONS_SYSVAR = address("Sysvar1nstructions1111111111111111111111111");

export const FALCON_SIG_LEN = 666;
export const XMSS_VK_LEN = 41;
export const XMSS_IDENTITY_LEN = 45; // 41-byte VerifyingKey + 4-byte nextLeaf u32 LE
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

export async function deriveVectorAddresses(verifier: Address, initialIdentity: Uint8Array): Promise<{
  vectorAccount: Address;
  systemWallet: Address;
}> {
  const seed = sha256(concatBytes(enc.encode(verifier) as Uint8Array, initialIdentity));
  const [vectorAccount] = await getProgramDerivedAddress({
    programAddress: VECTOR_PROGRAM_ID,
    seeds: ["vector", seed],
  });
  const [systemWallet] = await getProgramDerivedAddress({
    programAddress: VECTOR_PROGRAM_ID,
    seeds: [enc.encode(vectorAccount) as Uint8Array],
  });
  return { vectorAccount, systemWallet };
}

export async function deriveFalconVectorAddresses(publicKey: Uint8Array) {
  const prepared = prepareFalconPublicKey(publicKey);
  const addrs = await deriveVectorAddresses(FALCON_VERIFIER_ID, prepared);
  return { prepared, ...addrs };
}

export function encodeXmssIdentity(verifyingKeyBytes: Uint8Array, nextLeaf: number): Uint8Array {
  if (verifyingKeyBytes.length !== XMSS_VK_LEN) {
    throw new Error(`Invalid XMSS verifying key length: ${verifyingKeyBytes.length}`);
  }
  return concatBytes(verifyingKeyBytes, u32LE(nextLeaf));
}

export async function deriveXmssVectorAddresses(verifyingKeyBytes: Uint8Array) {
  const initialIdentity = encodeXmssIdentity(verifyingKeyBytes, 0);
  const addrs = await deriveVectorAddresses(XMSS_VERIFIER_ID, initialIdentity);
  return { initialIdentity, ...addrs };
}

export function getInitializeXmssInstruction(params: {
  payer: Address;
  vectorAccount: Address;
  verifyingKeyBytes: Uint8Array;
}): Instruction {
  const initialIdentity = encodeXmssIdentity(params.verifyingKeyBytes, 0);
  return {
    programAddress: VECTOR_PROGRAM_ID,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.vectorAccount, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
      { address: XMSS_VERIFIER_ID, role: AccountRole.READONLY },
    ],
    data: concatBytes(Uint8Array.of(2), initialIdentity),
  };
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

export function getPassthroughMultiInstruction(
  signers: readonly { vectorAccount: Address; systemWallet: Address }[],
  inner: readonly Instruction[],
): Instruction {
  const walletSet = new Set(signers.map((s) => s.systemWallet));
  const accounts: AccountMeta[] = [
    { address: INSTRUCTIONS_SYSVAR, role: AccountRole.READONLY },
    ...signers.map((s) => ({ address: s.vectorAccount, role: AccountRole.READONLY })),
  ];
  // Header: [disc=1, nSigners, asSystem[0..n-1] = 1, numIxs]
  const header = new Uint8Array(3 + signers.length);
  header[0] = 1;
  header[1] = signers.length;
  for (let i = 0; i < signers.length; i++) header[2 + i] = 1;
  header[2 + signers.length] = inner.length;

  const parts: Uint8Array[] = [header];
  for (const ix of inner) {
    const metas = ix.accounts ?? [];
    const data = ix.data ?? new Uint8Array();
    accounts.push({ address: ix.programAddress, role: AccountRole.READONLY });
    for (const m of metas) {
      const writable = isWritableRole(m.role);
      const signer = isSignerRole(m.role) && !walletSet.has(m.address);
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

export interface SignerNonceEntry {
  nonce: Uint8Array;
  nextIdentity?: Uint8Array; // undefined for stateless (Falcon), 45 bytes for XMSS
}

/**
 * Computes the 32-byte digest every signer signs for a multi-signer Vector Advance.
 * mode "chained": h = txHash; for each signer: h = sha256(h || nonce || (next ? 1||next : 0))
 * mode "flat":    h = sha256(txHash || concat(nonce || (next ? 1||next : 0)))
 */
export function computeAdvanceMessageMulti(params: {
  pre: readonly Instruction[];
  advance: Instruction;
  post: readonly Instruction[];
  signers: readonly SignerNonceEntry[];
  feePayer: Address;
  mode?: "chained" | "flat";
}): Uint8Array {
  const all = [...params.pre, params.advance, ...params.post];
  const advanceIndex = params.pre.length + params.signers.length; // N Verify instructions precede Advance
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
      if (s.nextIdentity) {
        parts.push(Uint8Array.of(1), s.nextIdentity);
      } else {
        parts.push(Uint8Array.of(0));
      }
    }
    return sha256(concatBytes(...parts));
  }

  let h = txHash;
  for (const s of params.signers) {
    if (s.nonce.length !== 32) throw new Error("Nonce must be 32 bytes");
    if (s.nextIdentity) {
      h = sha256(concatBytes(h, s.nonce, Uint8Array.of(1), s.nextIdentity));
    } else {
      h = sha256(concatBytes(h, s.nonce, Uint8Array.of(0)));
    }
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

export function buildFalconXmssAirlockInstructions(params: {
  falcon: {
    vectorAccount: Address;
    systemWallet: Address;
    nonce: Uint8Array;
    secretKey: Uint8Array;
    publicKey: Uint8Array;
  };
  xmss: {
    vectorAccount: Address;
    systemWallet: Address;
    nonce: Uint8Array;
    secretKey: XmssSecretKey;
    verifyingKeyBytes: Uint8Array;
    leaf: number;
  };
  feePayer: Address;
  validUntil: bigint;
  inner: readonly Instruction[];
  digestMode?: "chained" | "flat";
}): { instructions: Instruction[]; message: Uint8Array; falconSig: Uint8Array; xmssSig: Uint8Array; nextXmssIdentity: Uint8Array } {
  const nextXmssIdentity = encodeXmssIdentity(params.xmss.verifyingKeyBytes, params.xmss.leaf + 1);
  const advance = getAdvanceMultiInstruction(
    [params.falcon.vectorAccount, params.xmss.vectorAccount],
    params.validUntil,
  );
  const passthrough = getPassthroughMultiInstruction(
    [
      { vectorAccount: params.falcon.vectorAccount, systemWallet: params.falcon.systemWallet },
      { vectorAccount: params.xmss.vectorAccount, systemWallet: params.xmss.systemWallet },
    ],
    params.inner,
  );
  const message = computeAdvanceMessageMulti({
    pre: [],
    advance,
    post: [passthrough],
    signers: [
      { nonce: params.falcon.nonce },
      { nonce: params.xmss.nonce, nextIdentity: nextXmssIdentity },
    ],
    feePayer: params.feePayer,
    mode: params.digestMode ?? "chained",
  });

  const falconSig = signFalconVectorMessage(params.falcon.secretKey, message);
  if (!verifyFalconVectorMessage(params.falcon.publicKey, message, falconSig)) {
    throw new Error("Local Falcon-512 self-verification failed");
  }
  const xmssSig = signXmssVectorMessage(params.xmss.secretKey, params.xmss.leaf, message);
  if (!verifyXmssVectorMessage(params.xmss.verifyingKeyBytes, message, xmssSig)) {
    throw new Error("Local XMSS self-verification failed");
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
  const xmssVerify: Instruction = {
    programAddress: XMSS_VERIFIER_ID,
    accounts: [
      { address: params.xmss.vectorAccount, role: AccountRole.READONLY },
      { address: msgAddress, role: AccountRole.READONLY },
    ],
    data: concatBytes(Uint8Array.of(1), nextXmssIdentity, xmssSig),
  };

  return {
    instructions: [falconVerify, xmssVerify, advance, passthrough],
    message,
    falconSig,
    xmssSig,
    nextXmssIdentity,
  };
}
