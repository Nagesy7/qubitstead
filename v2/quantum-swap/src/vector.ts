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

export const VECTOR_PROGRAM_ID = address("DbtwJUKgyCDmYds6k1137Pq28hX9g12LtfCWLkDHAzib");
export const FALCON_VERIFIER_ID = address("BaBGKiGZxNxfSfeRTFHyYWh15m11bqEj4Dj6eRhhFqfU");
export const INSTRUCTIONS_SYSVAR = address("Sysvar1nstructions1111111111111111111111111");
export const FALCON_SIG_LEN = 666;
export const SIGNED_PREFIX = new TextEncoder().encode("vector:");

const enc = getAddressEncoder();
const dec = getAddressDecoder();

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export const u16LE = (n: number): Uint8Array => Uint8Array.of(n & 0xff, (n >> 8) & 0xff);
export const u64LE = (n: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
};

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

export async function deriveFalconVectorAddresses(publicKey: Uint8Array): Promise<{
  prepared: Uint8Array;
  vectorAccount: Address;
  systemWallet: Address;
}> {
  const prepared = prepareFalconPublicKey(publicKey);
  const seed = sha256(concatBytes(enc.encode(FALCON_VERIFIER_ID) as Uint8Array, prepared));
  const [vectorAccount] = await getProgramDerivedAddress({
    programAddress: VECTOR_PROGRAM_ID,
    seeds: ["vector", seed],
  });
  const [systemWallet] = await getProgramDerivedAddress({
    programAddress: VECTOR_PROGRAM_ID,
    seeds: [enc.encode(vectorAccount) as Uint8Array],
  });
  return { prepared, vectorAccount, systemWallet };
}

function roleOf(signer: boolean, writable: boolean): AccountRole {
  if (signer) return writable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER;
  return writable ? AccountRole.WRITABLE : AccountRole.READONLY;
}

export function getAdvanceInstruction(vectorAccount: Address, validUntil: bigint): Instruction {
  return {
    programAddress: VECTOR_PROGRAM_ID,
    accounts: [
      { address: vectorAccount, role: AccountRole.WRITABLE },
      { address: INSTRUCTIONS_SYSVAR, role: AccountRole.READONLY },
    ],
    data: concatBytes(Uint8Array.of(0), u64LE(validUntil)),
  };
}

export function getPassthroughInstruction(
  vectorAccount: Address,
  systemWallet: Address,
  inner: readonly Instruction[],
): Instruction {
  const accounts: AccountMeta[] = [
    { address: INSTRUCTIONS_SYSVAR, role: AccountRole.READONLY },
    { address: vectorAccount, role: AccountRole.READONLY },
  ];
  const parts: Uint8Array[] = [Uint8Array.of(1, 1, 1, inner.length)]; // [disc=1, nSigners=1, asSystem=1, numIxs]
  for (const ix of inner) {
    const metas = ix.accounts ?? [];
    const data = ix.data ?? new Uint8Array();
    accounts.push({ address: ix.programAddress, role: AccountRole.READONLY });
    for (const m of metas) {
      const writable = isWritableRole(m.role);
      const signer = isSignerRole(m.role) && m.address !== systemWallet;
      const meta: AccountMeta = { address: m.address, role: roleOf(signer, writable) };
      if (signer && "signer" in m) {
        (meta as AccountMeta & { signer: unknown }).signer = (m as { signer: unknown }).signer;
      }
      accounts.push(meta);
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

export function computeAdvanceMessage(params: {
  pre: readonly Instruction[];
  advance: Instruction;
  post: readonly Instruction[];
  nonce: Uint8Array;
  feePayer: Address;
}): Uint8Array {
  if (params.nonce.length !== 32) throw new Error("Vector nonce must be 32 bytes");
  const all = [...params.pre, params.advance, ...params.post];
  const advanceIndex = params.pre.length + 1; // 1 Verify instruction precedes Advance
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
  return sha256(concatBytes(txHash, params.nonce, Uint8Array.of(0)));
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

export function buildFalconVectorInstructions(params: {
  vectorAccount: Address;
  systemWallet: Address;
  nonce: Uint8Array;
  secretKey: Uint8Array;
  publicKey: Uint8Array;
  feePayer: Address;
  validUntil: bigint;
  pre: readonly Instruction[];
  inner: readonly Instruction[];
}): { instructions: Instruction[]; message: Uint8Array; signature: Uint8Array } {
  const advance = getAdvanceInstruction(params.vectorAccount, params.validUntil);
  const passthrough = getPassthroughInstruction(params.vectorAccount, params.systemWallet, params.inner);
  const message = computeAdvanceMessage({
    pre: params.pre,
    advance,
    post: [passthrough],
    nonce: params.nonce,
    feePayer: params.feePayer,
  });
  const signature = signFalconVectorMessage(params.secretKey, message);
  if (!verifyFalconVectorMessage(params.publicKey, message, signature)) {
    throw new Error("Local Falcon-512 self-verification failed");
  }
  const verify: Instruction = {
    programAddress: FALCON_VERIFIER_ID,
    accounts: [
      { address: params.vectorAccount, role: AccountRole.READONLY },
      { address: dec.decode(message), role: AccountRole.READONLY },
    ],
    data: concatBytes(Uint8Array.of(0), signature),
  };
  return {
    instructions: [...params.pre, verify, advance, passthrough],
    message,
    signature,
  };
}
