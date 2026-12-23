import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  canonicalize,
  createSpendGrant,
  createSplitCommitment,
  DEFAULT_SPLIT_BPS,
  domainHash,
  GRANT_DOMAIN,
  GrantLedger,
  hashGrant,
  hashRequest,
  hashSplitLeaf,
  parseSplitMemo,
  ReasonCode,
  REQUEST_DOMAIN,
  signEd25519,
  verifyGrantAndRequest,
  verifyMerkleProof,
} from "./index.mjs";

const VAULT_PDA = "7QbtYeMNzftEKeRGcRHgryqGfbBj4LdXhwNeQkdDtRoD";
const GRANTEE_PUB = "9ExdVuTestDisposableRelayerPubkey11111111111";

function makeEd25519Pair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spkiBase64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  return { publicKey, privateKey, spkiBase64 };
}

/**
 * Deterministic HMAC-SHA256 helper used ONLY to test the pluggable PQ verifier
 * callback interface (production PQ verification binds to @noble/post-quantum
 * or Blueshift Vector on-chain).
 */
function makePluggableSchemeFixture(label) {
  const secret = crypto.randomBytes(32);
  const pubKeyHex = crypto.createHash("sha256").update(label).update(secret).digest("hex");
  const sign = (digest) =>
    crypto.createHmac("sha256", secret).update(digest).digest("base64");
  const verify = (digest, sigBase64, pub) => {
    if (pub !== pubKeyHex) return false;
    const expected = crypto.createHmac("sha256", secret).update(digest).digest();
    const got = Buffer.from(sigBase64, "base64");
    return got.length === expected.length && crypto.timingSafeEqual(expected, got);
  };
  return { pubKeyHex, sign, verify };
}

test("canonicalize produces identical output regardless of key order", () => {
  const a = { z: 1, a: { d: 4, b: [true, null, "x"] } };
  const b = { a: { b: [true, null, "x"], d: 4 }, z: 1 };
  assert.equal(canonicalize(a), canonicalize(b));
  assert.equal(canonicalize(a), '{"a":{"b":[true,null,"x"],"d":4},"z":1}');
  assert.throws(() => canonicalize({ bad: Number.NaN }), TypeError);
});

test("domain separation prevents cross-domain hash collisions", () => {
  const payload = { x: 1, y: "same" };
  const h1 = domainHash(GRANT_DOMAIN, payload).toString("hex");
  const h2 = domainHash(REQUEST_DOMAIN, payload).toString("hex");
  assert.notEqual(h1, h2);
});

test("happy path: Hybrid Ed25519 + Falcon-512 AND-quorum grant with relayer signature", () => {
  const masterEd = makeEd25519Pair();
  const relayerEd = makeEd25519Pair();
  const falconHook = makePluggableSchemeFixture("falcon-512");
  const now = Date.parse("2026-12-23T08:00:00Z");

  const grant = createSpendGrant({
    vaultPda: VAULT_PDA,
    grantee: GRANTEE_PUB,
    allowedActions: ["claim_creator_fees", "execute_fee_split"],
    splitBps: [...DEFAULT_SPLIT_BPS],
    maxLamportsPerAction: "500000000",
    totalBudgetLamports: "1000000000",
    expiresAt: "2027-01-06T08:00:00Z",
    nonce: "grant-nonce-0001",
    requiredSchemes: ["ed25519", "falcon-512"],
    signers: {
      ed25519: masterEd.spkiBase64,
      "falcon-512": falconHook.pubKeyHex,
    },
  });

  const grantDigest = hashGrant(grant);
  const grantSignatures = {
    ed25519: signEd25519(grantDigest, masterEd.privateKey),
    "falcon-512": falconHook.sign(grantDigest),
  };

  const request = {
    grantHash: grantDigest.toString("hex"),
    vaultPda: VAULT_PDA,
    grantee: GRANTEE_PUB,
    action: "execute_fee_split",
    splitBps: [3500, 1500, 2000, 2000, 1000],
    amountLamports: "400000000",
    nonce: "req-nonce-0001",
  };
  const requestSignature = signEd25519(hashRequest(request), relayerEd.privateKey);
  const ledger = new GrantLedger();

  const res = verifyGrantAndRequest({
    grant,
    grantSignatures,
    request,
    requestSignature,
    granteePublicKey: relayerEd.spkiBase64,
    ledger,
    verifiers: { "falcon-512": falconHook.verify },
    nowMs: now,
  });

  assert.equal(res.ok, true);
  assert.equal(res.remainingBudgetLamports, "600000000");
});

test("happy path: Dual-family PQ quorum (Falcon-512 lattice + XMSS hash-based)", () => {
  const falconHook = makePluggableSchemeFixture("falcon-512");
  const xmssHook = makePluggableSchemeFixture("xmss");
  const now = Date.parse("2026-12-23T08:00:00Z");

  const grant = createSpendGrant({
    vaultPda: VAULT_PDA,
    grantee: GRANTEE_PUB,
    allowedActions: ["execute_fee_split"],
    maxLamportsPerAction: "250000000",
    totalBudgetLamports: "500000000",
    expiresAt: "2027-01-06T08:00:00Z",
    nonce: "dual-pq-0001",
    requiredSchemes: ["falcon-512", "xmss"],
    signers: {
      "falcon-512": falconHook.pubKeyHex,
      xmss: xmssHook.pubKeyHex,
    },
  });

  const digest = hashGrant(grant);
  const res = verifyGrantAndRequest({
    grant,
    grantSignatures: {
      "falcon-512": falconHook.sign(digest),
      xmss: xmssHook.sign(digest),
    },
    request: {
      vaultPda: VAULT_PDA,
      grantee: GRANTEE_PUB,
      action: "execute_fee_split",
      splitBps: [...DEFAULT_SPLIT_BPS],
      amountLamports: "250000000",
      nonce: "dual-req-0001",
    },
    verifiers: {
      "falcon-512": falconHook.verify,
      xmss: xmssHook.verify,
    },
    nowMs: now,
  });
  assert.equal(res.ok, true);
  assert.equal(res.remainingBudgetLamports, "250000000");
});

test("fail-closed attack suite: replay, budget overflow, expiry, missing quorum, tampered bps, missing verifier", () => {
  const masterEd = makeEd25519Pair();
  const falconHook = makePluggableSchemeFixture("falcon-512");
  const now = Date.parse("2026-12-23T08:00:00Z");

  const grant = createSpendGrant({
    vaultPda: VAULT_PDA,
    grantee: GRANTEE_PUB,
    allowedActions: ["claim_creator_fees", "execute_fee_split"],
    maxLamportsPerAction: "600000000",
    totalBudgetLamports: "1000000000",
    expiresAt: "2026-12-30T08:00:00Z",
    nonce: "attack-grant-01",
    requiredSchemes: ["ed25519", "falcon-512"],
    signers: {
      ed25519: masterEd.spkiBase64,
      "falcon-512": falconHook.pubKeyHex,
    },
  });
  const grantDigest = hashGrant(grant);
  const grantSignatures = {
    ed25519: signEd25519(grantDigest, masterEd.privateKey),
    "falcon-512": falconHook.sign(grantDigest),
  };
  const verifiers = { "falcon-512": falconHook.verify };
  const baseReq = {
    vaultPda: VAULT_PDA,
    grantee: GRANTEE_PUB,
    action: "execute_fee_split",
    splitBps: [...DEFAULT_SPLIT_BPS],
    amountLamports: "600000000",
    nonce: "req-attack-0001",
  };

  // 1. Expired grant
  const expired = verifyGrantAndRequest({
    grant,
    grantSignatures,
    request: baseReq,
    verifiers,
    nowMs: Date.parse("2026-12-30T08:00:00Z"),
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, ReasonCode.EXPIRED);

  // 2. Missing second PQ scheme in AND-quorum
  const missingQuorum = verifyGrantAndRequest({
    grant,
    grantSignatures: { ed25519: grantSignatures.ed25519 },
    request: baseReq,
    verifiers,
    nowMs: now,
  });
  assert.equal(missingQuorum.ok, false);
  assert.equal(missingQuorum.code, ReasonCode.QUORUM_NOT_MET);

  // 3. Fail-closed when PQ verifier callback is omitted
  const noVerifier = verifyGrantAndRequest({
    grant,
    grantSignatures,
    request: baseReq,
    verifiers: {},
    nowMs: now,
  });
  assert.equal(noVerifier.ok, false);
  assert.equal(noVerifier.code, ReasonCode.VERIFIER_UNAVAILABLE);

  // 4. Tampered splitBps in request
  const tamperedBps = verifyGrantAndRequest({
    grant,
    grantSignatures,
    request: { ...baseReq, splitBps: [9000, 250, 250, 250, 250] },
    verifiers,
    nowMs: now,
  });
  assert.equal(tamperedBps.ok, false);
  assert.equal(tamperedBps.code, ReasonCode.SPLIT_BPS_MISMATCH);

  // 5. Disallowed action
  const badAction = verifyGrantAndRequest({
    grant,
    grantSignatures,
    request: { ...baseReq, action: "sweep_heist_vault" },
    verifiers,
    nowMs: now,
  });
  assert.equal(badAction.ok, false);
  assert.equal(badAction.code, ReasonCode.ACTION_NOT_ALLOWED);

  // 6. Per-action cap exceeded
  const overCap = verifyGrantAndRequest({
    grant,
    grantSignatures,
    request: { ...baseReq, amountLamports: "600000001" },
    verifiers,
    nowMs: now,
  });
  assert.equal(overCap.ok, false);
  assert.equal(overCap.code, ReasonCode.AMOUNT_EXCEEDS_PER_ACTION_CAP);

  // 7. Replay attack & cumulative budget overflow
  const ledger = new GrantLedger();
  const first = verifyGrantAndRequest({ grant, grantSignatures, request: baseReq, ledger, verifiers, nowMs: now });
  assert.equal(first.ok, true);

  const replay = verifyGrantAndRequest({ grant, grantSignatures, request: baseReq, ledger, verifiers, nowMs: now });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, ReasonCode.NONCE_REUSED);

  const overflow = verifyGrantAndRequest({
    grant,
    grantSignatures,
    request: { ...baseReq, nonce: "req-attack-0002", amountLamports: "500000000" },
    ledger,
    verifiers,
    nowMs: now,
  });
  assert.equal(overflow.ok, false);
  assert.equal(overflow.code, ReasonCode.BUDGET_EXCEEDED);

  // 8. Tampered grant after signing -> SIGNATURE_INVALID
  const tamperedGrant = { ...grant, maxLamportsPerAction: "999999999" };
  const badSig = verifyGrantAndRequest({
    grant: tamperedGrant,
    grantSignatures,
    request: baseReq,
    verifiers,
    nowMs: now,
  });
  assert.equal(badSig.ok, false);
  assert.equal(badSig.code, ReasonCode.SIGNATURE_INVALID);
});

test("salted Merkle split commitment builds verifiable proofs and SPL Memo anchor", () => {
  const payouts = [
    { recipient: "6yLnvZin3EFE5UrDDXzgAAtk2Go6jEQKj6UgKnFRqX8J", bps: 3500, lamports: "350000000" },
    { recipient: "2robpNSSn1CCLTZCvsngAtLpC1GYgDYt4YacemXwro5n", bps: 1500, lamports: "150000000" },
    { recipient: "DTFxPpXTAKSnsQHafQecxQWAvVBNetanG9BMkYaAUHRG", bps: 2000, lamports: "200000000" },
    { recipient: "7QbtYeMNzftEKeRGcRHgryqGfbBj4LdXhwNeQkdDtRoD", bps: 2000, lamports: "200000000" },
    { recipient: "Bxn3SKTKVda4fxSGqs9tvn1jtxaVUZTmQ5WDKuDjZ85g", bps: 1000, lamports: "100000000" },
  ];

  const commitment = createSplitCommitment({
    epoch: "2026-W52",
    vaultPda: VAULT_PDA,
    payouts,
    saltHex: "00112233445566778899aabbccddeeff",
  });

  assert.equal(commitment.memo, `qubitstead:v2:split:${commitment.root}`);
  assert.equal(commitment.memo.length, 84);
  assert.deepEqual(parseSplitMemo(commitment.memo), { root: commitment.root });

  // Verify every payout leaf against root
  for (let i = 0; i < payouts.length; i++) {
    const leaf = hashSplitLeaf({
      epoch: "2026-W52",
      vaultPda: VAULT_PDA,
      index: i,
      ...payouts[i],
      saltHex: commitment.saltHex,
    });
    assert.equal(verifyMerkleProof(leaf, commitment.proofs[i], commitment.root), true);
  }

  // Tampered payout lamports fails Merkle proof
  const tamperedLeaf = hashSplitLeaf({
    epoch: "2026-W52",
    vaultPda: VAULT_PDA,
    index: 0,
    ...payouts[0],
    lamports: "350000001",
    saltHex: commitment.saltHex,
  });
  assert.equal(verifyMerkleProof(tamperedLeaf, commitment.proofs[0], commitment.root), false);
});
