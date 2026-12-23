import crypto from "node:crypto";

export const GRANT_DOMAIN = "QUBITSTEAD/v2/grant";
export const REQUEST_DOMAIN = "QUBITSTEAD/v2/request";
export const COMMITMENT_DOMAIN = "QUBITSTEAD/v2/split-commitment";
export const MEMO_SPLIT_PREFIX = "qubitstead:v2:split:";

export const SUPPORTED_SCHEMES = Object.freeze([
  "ed25519",
  "falcon-512",
  "ml-dsa-44",
  "xmss",
  "slh-dsa-128s",
]);

export const DEFAULT_SPLIT_BPS = Object.freeze([3500, 1500, 2000, 2000, 1000]);

export const ReasonCode = Object.freeze({
  INVALID_SCHEMA: "INVALID_SCHEMA",
  INVALID_SPLIT_BPS: "INVALID_SPLIT_BPS",
  EXPIRED: "EXPIRED",
  GRANTEE_MISMATCH: "GRANTEE_MISMATCH",
  VAULT_MISMATCH: "VAULT_MISMATCH",
  ACTION_NOT_ALLOWED: "ACTION_NOT_ALLOWED",
  SPLIT_BPS_MISMATCH: "SPLIT_BPS_MISMATCH",
  AMOUNT_EXCEEDS_PER_ACTION_CAP: "AMOUNT_EXCEEDS_PER_ACTION_CAP",
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED",
  NONCE_REUSED: "NONCE_REUSED",
  QUORUM_NOT_MET: "QUORUM_NOT_MET",
  VERIFIER_UNAVAILABLE: "VERIFIER_UNAVAILABLE",
  SIGNATURE_INVALID: "SIGNATURE_INVALID",
});

/**
 * Deterministic canonical JSON serialization (recursive lexicographical key sort).
 * Rejects non-finite numbers, undefined, functions, and symbols so hashes are unambiguous.
 */
export function canonicalize(value) {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Non-finite number not allowed in canonical JSON");
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (t === "string") return JSON.stringify(value);
  if (t === "bigint") {
    throw new TypeError("BigInt not allowed in canonical JSON; encode as decimal string");
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => {
      if (item === undefined) {
        throw new TypeError("undefined array element not allowed in canonical JSON");
      }
      return canonicalize(item);
    });
    return "[" + items.join(",") + "]";
  }
  if (t === "object") {
    const keys = Object.keys(value).sort();
    const parts = [];
    for (const k of keys) {
      const v = value[k];
      if (v === undefined) continue;
      parts.push(JSON.stringify(k) + ":" + canonicalize(v));
    }
    return "{" + parts.join(",") + "}";
  }
  throw new TypeError(`Unsupported type in canonical JSON: ${t}`);
}

/**
 * Domain-separated SHA-256 digest: SHA256(utf8(domain) || 0x00 || utf8(canonicalJson(payload))).
 */
export function domainHash(domain, payload) {
  if (typeof domain !== "string" || domain.length === 0) {
    throw new TypeError("domain must be a non-empty string");
  }
  const canonical = canonicalize(payload);
  return crypto
    .createHash("sha256")
    .update(Buffer.from(domain, "utf8"))
    .update(Buffer.from([0x00]))
    .update(Buffer.from(canonical, "utf8"))
    .digest();
}

export function hashGrant(grant) {
  return domainHash(GRANT_DOMAIN, grant);
}

export function hashRequest(request) {
  return domainHash(REQUEST_DOMAIN, request);
}

function parsePositiveBigInt(v) {
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v) || v <= 0) return null;
    return BigInt(v);
  }
  if (typeof v === "string" && /^[1-9][0-9]*$/.test(v)) {
    return BigInt(v);
  }
  return null;
}

function parseTimestampMs(v) {
  if (typeof v === "number" && Number.isSafeInteger(v) && v > 0) return v;
  if (typeof v === "string") {
    const parsed = Date.parse(v);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function validateSplitBps(bps) {
  if (!Array.isArray(bps) || bps.length !== 5) return false;
  let sum = 0;
  for (const x of bps) {
    if (!Number.isInteger(x) || x < 0 || x > 10000) return false;
    sum += x;
  }
  return sum === 10000;
}

/**
 * Built-in real Ed25519 verification via Node.js crypto.
 * Accepts SPKI DER base64, PEM string, or crypto.KeyObject.
 */
export function verifyEd25519(digestBytes, signatureBase64, publicKeyInput) {
  try {
    const sig = Buffer.isBuffer(signatureBase64)
      ? signatureBase64
      : Buffer.from(signatureBase64, "base64");
    if (sig.length !== 64) return false;
    let keyObj = publicKeyInput;
    if (typeof publicKeyInput === "string") {
      if (publicKeyInput.includes("BEGIN PUBLIC KEY")) {
        keyObj = crypto.createPublicKey(publicKeyInput);
      } else {
        keyObj = crypto.createPublicKey({
          key: Buffer.from(publicKeyInput, "base64"),
          format: "der",
          type: "spki",
        });
      }
    }
    return crypto.verify(null, digestBytes, keyObj, sig);
  } catch {
    return false;
  }
}

export function signEd25519(digestBytes, privateKeyInput) {
  return crypto.sign(null, digestBytes, privateKeyInput).toString("base64");
}

/**
 * Create a normalized, validated spend-grant object ready for signing.
 */
export function createSpendGrant({
  vaultPda,
  grantee,
  allowedActions,
  splitBps = [...DEFAULT_SPLIT_BPS],
  maxLamportsPerAction,
  totalBudgetLamports,
  expiresAt,
  nonce,
  requiredSchemes,
  signers,
}) {
  const grant = {
    version: 2,
    vaultPda,
    grantee,
    allowedActions: [...allowedActions],
    splitBps: [...splitBps],
    maxLamportsPerAction: String(maxLamportsPerAction),
    totalBudgetLamports: String(totalBudgetLamports),
    expiresAt: typeof expiresAt === "number" ? new Date(expiresAt).toISOString() : expiresAt,
    nonce,
    requiredSchemes: [...requiredSchemes],
    signers: { ...signers },
  };
  const check = validateGrantSchema(grant);
  if (!check.ok) {
    throw new Error(`Invalid spend grant (${check.code}): ${check.reason}`);
  }
  return grant;
}

export function validateGrantSchema(grant) {
  if (!grant || typeof grant !== "object" || grant.version !== 2) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "Grant must be an object with version === 2" };
  }
  if (typeof grant.vaultPda !== "string" || grant.vaultPda.length < 32) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "Missing or invalid vaultPda" };
  }
  if (typeof grant.grantee !== "string" || grant.grantee.length < 32) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "Missing or invalid grantee" };
  }
  if (!Array.isArray(grant.allowedActions) || grant.allowedActions.length === 0) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "allowedActions must be a non-empty array" };
  }
  if (!validateSplitBps(grant.splitBps)) {
    return { ok: false, code: ReasonCode.INVALID_SPLIT_BPS, reason: "splitBps must be 5 non-negative integers summing to 10000" };
  }
  const perAction = parsePositiveBigInt(grant.maxLamportsPerAction);
  const totalBudget = parsePositiveBigInt(grant.totalBudgetLamports);
  if (!perAction || !totalBudget || perAction > totalBudget) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "Invalid lamport caps (require 0 < maxLamportsPerAction <= totalBudgetLamports)" };
  }
  if (!parseTimestampMs(grant.expiresAt)) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "Invalid expiresAt timestamp" };
  }
  if (typeof grant.nonce !== "string" || grant.nonce.length < 8) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "nonce must be a string of at least 8 characters" };
  }
  if (!Array.isArray(grant.requiredSchemes) || grant.requiredSchemes.length === 0) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "requiredSchemes must be a non-empty array" };
  }
  const seen = new Set();
  for (const s of grant.requiredSchemes) {
    if (!SUPPORTED_SCHEMES.includes(s) || seen.has(s)) {
      return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: `Unsupported or duplicate scheme: ${s}` };
    }
    seen.add(s);
    if (!grant.signers || !grant.signers[s]) {
      return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: `Missing signer public key for required scheme: ${s}` };
    }
  }
  return { ok: true };
}

/**
 * In-memory replay & cumulative-budget tracker for a grant relayer.
 */
export class GrantLedger {
  constructor() {
    this.spentByGrant = new Map();
    this.noncesByGrant = new Map();
  }

  getSpent(grantHashHex) {
    return this.spentByGrant.get(grantHashHex) ?? 0n;
  }

  hasNonce(grantHashHex, nonce) {
    const set = this.noncesByGrant.get(grantHashHex);
    return set ? set.has(nonce) : false;
  }

  record(grantHashHex, nonce, amountLamports) {
    let set = this.noncesByGrant.get(grantHashHex);
    if (!set) {
      set = new Set();
      this.noncesByGrant.set(grantHashHex, set);
    }
    set.add(nonce);
    const prev = this.spentByGrant.get(grantHashHex) ?? 0n;
    this.spentByGrant.set(grantHashHex, prev + BigInt(amountLamports));
  }
}

/**
 * Fail-closed verifier for a scoped PQ spend grant AND an individual relayer execution request.
 *
 * Enforces AND-semantics across all grant.requiredSchemes (e.g. ["ed25519", "falcon-512"]
 * or ["falcon-512", "xmss"]). Built-in Ed25519 uses real Node.js crypto; PQ schemes
 * require explicit verifier callbacks in `verifiers` and fail closed if omitted.
 */
export function verifyGrantAndRequest({
  grant,
  grantSignatures,
  request,
  requestSignature = null,
  granteePublicKey = null,
  ledger = null,
  verifiers = {},
  nowMs = Date.now(),
  commitToLedger = true,
}) {
  const schemaCheck = validateGrantSchema(grant);
  if (!schemaCheck.ok) return schemaCheck;

  if (!request || typeof request !== "object") {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "Missing request object" };
  }

  const expiresMs = parseTimestampMs(grant.expiresAt);
  if (nowMs >= expiresMs) {
    return { ok: false, code: ReasonCode.EXPIRED, reason: `Grant expired at ${grant.expiresAt}` };
  }

  if (request.vaultPda !== grant.vaultPda) {
    return { ok: false, code: ReasonCode.VAULT_MISMATCH, reason: "Request vaultPda does not match grant" };
  }
  if (request.grantee !== grant.grantee) {
    return { ok: false, code: ReasonCode.GRANTEE_MISMATCH, reason: "Request grantee does not match grant" };
  }
  if (!grant.allowedActions.includes(request.action)) {
    return { ok: false, code: ReasonCode.ACTION_NOT_ALLOWED, reason: `Action '${request.action}' not permitted by grant` };
  }
  if (request.splitBps !== undefined) {
    if (!validateSplitBps(request.splitBps)) {
      return { ok: false, code: ReasonCode.INVALID_SPLIT_BPS, reason: "Request splitBps invalid" };
    }
    const sameSplit = grant.splitBps.every((v, i) => v === request.splitBps[i]);
    if (!sameSplit) {
      return { ok: false, code: ReasonCode.SPLIT_BPS_MISMATCH, reason: "Request splitBps does not match grant splitBps" };
    }
  }

  const amount = parsePositiveBigInt(request.amountLamports);
  if (!amount) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "Request amountLamports must be a positive integer" };
  }
  const maxPerAction = parsePositiveBigInt(grant.maxLamportsPerAction);
  const totalBudget = parsePositiveBigInt(grant.totalBudgetLamports);
  if (amount > maxPerAction) {
    return {
      ok: false,
      code: ReasonCode.AMOUNT_EXCEEDS_PER_ACTION_CAP,
      reason: `Requested ${amount} exceeds per-action cap ${maxPerAction}`,
    };
  }

  if (typeof request.nonce !== "string" || request.nonce.length < 8) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "Request nonce must be at least 8 characters" };
  }

  const grantDigest = hashGrant(grant);
  const grantHashHex = grantDigest.toString("hex");

  if (request.grantHash && request.grantHash !== grantHashHex) {
    return { ok: false, code: ReasonCode.INVALID_SCHEMA, reason: "Request grantHash does not match grant" };
  }

  // Enforce AND-semantics quorum over every required scheme
  if (!grantSignatures || typeof grantSignatures !== "object") {
    return { ok: false, code: ReasonCode.QUORUM_NOT_MET, reason: "Missing grantSignatures map" };
  }

  const allVerifiers = {
    ed25519: verifyEd25519,
    ...verifiers,
  };

  for (const scheme of grant.requiredSchemes) {
    const sig = grantSignatures[scheme];
    if (!sig) {
      return {
        ok: false,
        code: ReasonCode.QUORUM_NOT_MET,
        reason: `Missing required signature for scheme '${scheme}'`,
      };
    }
    const fn = allVerifiers[scheme];
    if (typeof fn !== "function") {
      return {
        ok: false,
        code: ReasonCode.VERIFIER_UNAVAILABLE,
        reason: `No verifier registered for required scheme '${scheme}' (fail-closed)`,
      };
    }
    let valid = false;
    try {
      valid = fn(grantDigest, sig, grant.signers[scheme]) === true;
    } catch {
      valid = false;
    }
    if (!valid) {
      return {
        ok: false,
        code: ReasonCode.SIGNATURE_INVALID,
        reason: `Grant signature verification failed for scheme '${scheme}'`,
      };
    }
  }

  // Optional relayer Ed25519 request signature verification
  const requestDigest = hashRequest(request);
  if (granteePublicKey !== null || requestSignature !== null) {
    if (!granteePublicKey || !requestSignature) {
      return { ok: false, code: ReasonCode.SIGNATURE_INVALID, reason: "Both granteePublicKey and requestSignature are required" };
    }
    if (!verifyEd25519(requestDigest, requestSignature, granteePublicKey)) {
      return { ok: false, code: ReasonCode.SIGNATURE_INVALID, reason: "Relayer request Ed25519 signature invalid" };
    }
  }

  // Replay & cumulative budget checks
  const alreadySpent = ledger ? ledger.getSpent(grantHashHex) : 0n;
  if (ledger && ledger.hasNonce(grantHashHex, request.nonce)) {
    return {
      ok: false,
      code: ReasonCode.NONCE_REUSED,
      reason: `Request nonce '${request.nonce}' already used for this grant`,
    };
  }
  if (alreadySpent + amount > totalBudget) {
    return {
      ok: false,
      code: ReasonCode.BUDGET_EXCEEDED,
      reason: `Cumulative spend ${alreadySpent + amount} exceeds total budget ${totalBudget}`,
    };
  }

  if (ledger && commitToLedger) {
    ledger.record(grantHashHex, request.nonce, amount);
  }

  return {
    ok: true,
    grantHash: grantHashHex,
    requestHash: requestDigest.toString("hex"),
    remainingBudgetLamports: (totalBudget - (alreadySpent + amount)).toString(),
  };
}

// --- Salted-Commitment & Merkle-Root SPL Memo Anchor ---

function sha256Pair(leftBuf, rightBuf) {
  return crypto
    .createHash("sha256")
    .update(Buffer.from([0x01]))
    .update(leftBuf)
    .update(rightBuf)
    .digest();
}

export function hashSplitLeaf({ epoch, vaultPda, index, recipient, bps, lamports, saltHex }) {
  return domainHash(COMMITMENT_DOMAIN, {
    epoch,
    vaultPda,
    index,
    recipient,
    bps,
    lamports: String(lamports),
    saltHex,
  });
}

export function buildMerkleTree(leaves) {
  if (!Array.isArray(leaves) || leaves.length === 0) {
    throw new Error("Merkle tree requires at least one leaf");
  }
  const layers = [leaves.map((l) => (Buffer.isBuffer(l) ? l : Buffer.from(l, "hex")))];
  while (layers[layers.length - 1].length > 1) {
    const prev = layers[layers.length - 1];
    const next = [];
    for (let i = 0; i < prev.length; i += 2) {
      const left = prev[i];
      const right = i + 1 < prev.length ? prev[i + 1] : prev[i];
      next.push(sha256Pair(left, right));
    }
    layers.push(next);
  }
  return {
    root: layers[layers.length - 1][0].toString("hex"),
    layers,
  };
}

export function getMerkleProof(layers, leafIndex) {
  if (leafIndex < 0 || leafIndex >= layers[0].length) {
    throw new RangeError("leafIndex out of bounds");
  }
  const proof = [];
  let idx = leafIndex;
  for (let level = 0; level < layers.length - 1; level++) {
    const layer = layers[level];
    const isRight = idx % 2 === 1;
    const siblingIdx = isRight ? idx - 1 : idx + 1 < layer.length ? idx + 1 : idx;
    proof.push({
      position: isRight ? "left" : "right",
      hash: layer[siblingIdx].toString("hex"),
    });
    idx = Math.floor(idx / 2);
  }
  return proof;
}

export function verifyMerkleProof(leafHash, proof, expectedRootHex) {
  let acc = Buffer.isBuffer(leafHash) ? leafHash : Buffer.from(leafHash, "hex");
  for (const step of proof) {
    const sibling = Buffer.from(step.hash, "hex");
    acc = step.position === "left" ? sha256Pair(sibling, acc) : sha256Pair(acc, sibling);
  }
  const expected = Buffer.from(expectedRootHex, "hex");
  return acc.length === expected.length && crypto.timingSafeEqual(acc, expected);
}

/**
 * Create a salted Merkle commitment and SPL Memo anchor for a fortnightly fee split.
 */
export function createSplitCommitment({ epoch, vaultPda, payouts, saltHex }) {
  if (!Array.isArray(payouts) || payouts.length === 0) {
    throw new Error("payouts must be a non-empty array");
  }
  const salt = saltHex ?? crypto.randomBytes(16).toString("hex");
  const leaves = payouts.map((p, index) =>
    hashSplitLeaf({
      epoch,
      vaultPda,
      index,
      recipient: p.recipient,
      bps: p.bps,
      lamports: p.lamports,
      saltHex: salt,
    })
  );
  const { root, layers } = buildMerkleTree(leaves);
  const proofs = payouts.map((_, index) => getMerkleProof(layers, index));
  const memo = `${MEMO_SPLIT_PREFIX}${root}`;
  return {
    epoch,
    vaultPda,
    saltHex: salt,
    root,
    memo,
    leaves: leaves.map((l) => l.toString("hex")),
    proofs,
  };
}

export function parseSplitMemo(memo) {
  if (typeof memo !== "string" || !memo.startsWith(MEMO_SPLIT_PREFIX)) return null;
  const root = memo.slice(MEMO_SPLIT_PREFIX.length);
  if (!/^[0-9a-f]{64}$/.test(root)) return null;
  return { root };
}
