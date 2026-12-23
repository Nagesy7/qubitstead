import crypto from "node:crypto";
import { canonicalize, domainHash, signEd25519, verifyEd25519 } from "../pq-grants/index.mjs";

export const RECOVERY_DOMAIN = "QUBITSTEAD/v2/pq-recovery-binding";
export const MEMO_BIND_PREFIX = "qubitstead:v2:pq-bind:";

/**
 * Exact public-key byte lengths for supported post-quantum schemes.
 * - falcon-512: 897 bytes (NIST Falcon-512 / Blueshift Vector)
 * - ml-dsa-44: 1312 bytes (NIST FIPS 204 ML-DSA-44 / Blueshift Vector PR #13)
 * - xmss: 41 bytes (Blueshift Vector DKKW25 compact pubkey) or 64 bytes (RFC 8391 root || seed)
 * - slh-dsa-128s: 32 bytes (NIST FIPS 205 SLH-DSA-SHA2-128s / SHAKE-128s)
 */
export const PQ_SCHEME_PUBKEY_LENGTHS = Object.freeze({
  "falcon-512": [897],
  "ml-dsa-44": [1312],
  xmss: [41, 64],
  "slh-dsa-128s": [32],
});

export const RecoveryReasonCode = Object.freeze({
  INVALID_SCHEMA: "INVALID_SCHEMA",
  INVALID_SCHEME: "INVALID_SCHEME",
  INVALID_PUBKEY_LENGTH: "INVALID_PUBKEY_LENGTH",
  KEY_HASH_MISMATCH: "KEY_HASH_MISMATCH",
  WALLET_MISMATCH: "WALLET_MISMATCH",
  SIGNATURE_INVALID: "SIGNATURE_INVALID",
  MEMO_MISMATCH: "MEMO_MISMATCH",
});

/**
 * Deterministic PQ recovery key commitment:
 *   sha256(utf8(scheme) || 0x00 || pqPubkeyBytes)
 */
export function hashPqPublicKey(scheme, pqPubkeyBytes) {
  const allowedLengths = PQ_SCHEME_PUBKEY_LENGTHS[scheme];
  if (!allowedLengths) {
    throw new Error(`Unsupported PQ scheme: ${scheme}`);
  }
  const bytes = Buffer.isBuffer(pqPubkeyBytes)
    ? pqPubkeyBytes
    : pqPubkeyBytes instanceof Uint8Array
      ? Buffer.from(pqPubkeyBytes)
      : Buffer.from(pqPubkeyBytes, "hex");
  if (!allowedLengths.includes(bytes.length)) {
    throw new RangeError(
      `Invalid ${scheme} public key length: got ${bytes.length} bytes, expected ${allowedLengths.join(" or ")}`
    );
  }
  return crypto
    .createHash("sha256")
    .update(Buffer.from(scheme, "utf8"))
    .update(Buffer.from([0x00]))
    .update(bytes)
    .digest("hex");
}

export function buildRecoveryMemo(scheme, pqKeyHashHex) {
  if (!PQ_SCHEME_PUBKEY_LENGTHS[scheme]) {
    throw new Error(`Unsupported PQ scheme: ${scheme}`);
  }
  if (!/^[0-9a-f]{64}$/.test(pqKeyHashHex)) {
    throw new Error("pqKeyHashHex must be a 64-char lowercase hex SHA-256 digest");
  }
  return `${MEMO_BIND_PREFIX}${scheme}:${pqKeyHashHex.slice(0, 16)}`;
}

export function parseRecoveryMemo(memo) {
  if (typeof memo !== "string" || !memo.startsWith(MEMO_BIND_PREFIX)) return null;
  const rest = memo.slice(MEMO_BIND_PREFIX.length);
  const parts = rest.split(":");
  if (parts.length !== 2) return null;
  const [scheme, hash16] = parts;
  if (!PQ_SCHEME_PUBKEY_LENGTHS[scheme]) return null;
  if (!/^[0-9a-f]{16}$/.test(hash16)) return null;
  return { scheme, hash16 };
}

/**
 * Build and sign an Ed25519 -> PQ Recovery Binding statement.
 * Works today on Solana mainnet via SPL Memo as a bridge until Anza's native PQ Key Registry.
 */
export function createRecoveryBinding({
  legacyWallet,
  legacyPrivateKey,
  legacyPublicKeySpkiBase64,
  scheme,
  pqPubkeyBytes,
  network = "solana-mainnet-beta",
  createdAt = new Date().toISOString(),
  nonce = crypto.randomBytes(12).toString("hex"),
}) {
  const pqKeyHash = hashPqPublicKey(scheme, pqPubkeyBytes);
  const statement = {
    version: 2,
    network,
    legacyWallet,
    legacyPublicKeySpkiBase64,
    scheme,
    pqKeyHash,
    createdAt,
    nonce,
  };
  const digest = domainHash(RECOVERY_DOMAIN, statement);
  const signature = signEd25519(digest, legacyPrivateKey);
  const memo = buildRecoveryMemo(scheme, pqKeyHash);
  return {
    statement,
    statementCanonical: canonicalize(statement),
    digestHex: digest.toString("hex"),
    signature,
    memo,
  };
}

/**
 * Fail-closed verification of an Ed25519 -> PQ Recovery Binding.
 * Optionally cross-checks raw pqPubkeyBytes and an on-chain SPL Memo payload.
 */
export function verifyRecoveryBinding({
  statement,
  signature,
  expectedLegacyWallet = null,
  pqPubkeyBytes = null,
  memo = null,
}) {
  if (!statement || typeof statement !== "object" || statement.version !== 2) {
    return { ok: false, code: RecoveryReasonCode.INVALID_SCHEMA, reason: "Binding statement must have version === 2" };
  }
  if (!PQ_SCHEME_PUBKEY_LENGTHS[statement.scheme]) {
    return { ok: false, code: RecoveryReasonCode.INVALID_SCHEME, reason: `Unsupported scheme: ${statement.scheme}` };
  }
  if (typeof statement.legacyWallet !== "string" || statement.legacyWallet.length < 32) {
    return { ok: false, code: RecoveryReasonCode.INVALID_SCHEMA, reason: "Invalid legacyWallet" };
  }
  if (expectedLegacyWallet && statement.legacyWallet !== expectedLegacyWallet) {
    return { ok: false, code: RecoveryReasonCode.WALLET_MISMATCH, reason: "Statement legacyWallet does not match expected wallet" };
  }
  if (!/^[0-9a-f]{64}$/.test(statement.pqKeyHash ?? "")) {
    return { ok: false, code: RecoveryReasonCode.INVALID_SCHEMA, reason: "Invalid pqKeyHash format" };
  }
  if (!statement.legacyPublicKeySpkiBase64 || typeof signature !== "string") {
    return { ok: false, code: RecoveryReasonCode.SIGNATURE_INVALID, reason: "Missing legacy public key or signature" };
  }

  // If raw PQ public key bytes are provided, verify exact length and hash commitment
  if (pqPubkeyBytes !== null) {
    let computed;
    try {
      computed = hashPqPublicKey(statement.scheme, pqPubkeyBytes);
    } catch (err) {
      return { ok: false, code: RecoveryReasonCode.INVALID_PUBKEY_LENGTH, reason: err.message };
    }
    if (computed !== statement.pqKeyHash) {
      return { ok: false, code: RecoveryReasonCode.KEY_HASH_MISMATCH, reason: "Provided PQ public key does not match statement.pqKeyHash" };
    }
  }

  // Verify real Ed25519 signature over domain-separated statement digest
  const digest = domainHash(RECOVERY_DOMAIN, statement);
  if (!verifyEd25519(digest, signature, statement.legacyPublicKeySpkiBase64)) {
    return { ok: false, code: RecoveryReasonCode.SIGNATURE_INVALID, reason: "Ed25519 signature over recovery binding is invalid" };
  }

  // Optional SPL Memo cross-check
  const expectedMemo = buildRecoveryMemo(statement.scheme, statement.pqKeyHash);
  if (memo !== null) {
    const parsed = parseRecoveryMemo(memo);
    if (!parsed || parsed.scheme !== statement.scheme || parsed.hash16 !== statement.pqKeyHash.slice(0, 16)) {
      return {
        ok: false,
        code: RecoveryReasonCode.MEMO_MISMATCH,
        reason: `SPL Memo does not match binding (expected ${expectedMemo})`,
      };
    }
  }

  return {
    ok: true,
    digestHex: digest.toString("hex"),
    expectedMemo,
  };
}
