import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  createRecoveryBinding,
  hashPqPublicKey,
  parseRecoveryMemo,
  PQ_SCHEME_PUBKEY_LENGTHS,
  RecoveryReasonCode,
  verifyRecoveryBinding,
} from "./index.mjs";

const LEGACY_WALLET = "9ExdVuTestLegacySolanaWallet1111111111111111";

function makeEd25519Pair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const spkiBase64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  return { publicKey, privateKey, spkiBase64 };
}

test("creates and verifies Ed25519 -> PQ recovery bindings for all 4 schemes", () => {
  const wallet = makeEd25519Pair();
  const cases = [
    ["falcon-512", 897],
    ["ml-dsa-44", 1312],
    ["xmss", 41],
    ["slh-dsa-128s", 32],
  ];

  for (const [scheme, len] of cases) {
    const pqPubkey = crypto.randomBytes(len);
    const binding = createRecoveryBinding({
      legacyWallet: LEGACY_WALLET,
      legacyPrivateKey: wallet.privateKey,
      legacyPublicKeySpkiBase64: wallet.spkiBase64,
      scheme,
      pqPubkeyBytes: pqPubkey,
    });

    const parsed = parseRecoveryMemo(binding.memo);
    assert.ok(parsed);
    assert.equal(parsed.scheme, scheme);
    assert.equal(parsed.hash16, binding.statement.pqKeyHash.slice(0, 16));

    const verified = verifyRecoveryBinding({
      statement: binding.statement,
      signature: binding.signature,
      expectedLegacyWallet: LEGACY_WALLET,
      pqPubkeyBytes: pqPubkey,
      memo: binding.memo,
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.expectedMemo, binding.memo);
  }
});

test("rejects wrong PQ public key byte lengths", () => {
  assert.throws(() => hashPqPublicKey("falcon-512", crypto.randomBytes(896)), RangeError);
  assert.throws(() => hashPqPublicKey("ml-dsa-44", crypto.randomBytes(1311)), RangeError);
  assert.throws(() => hashPqPublicKey("xmss", crypto.randomBytes(32)), RangeError);
  assert.throws(() => hashPqPublicKey("slh-dsa-128s", crypto.randomBytes(64)), RangeError);
  assert.deepEqual(PQ_SCHEME_PUBKEY_LENGTHS["falcon-512"], [897]);
});

test("fail-closed attack checks: tampered statement, wrong PQ key, mismatched memo, forged sig", () => {
  const wallet = makeEd25519Pair();
  const attacker = makeEd25519Pair();
  const pqPubkey = crypto.randomBytes(897);
  const otherPqPubkey = crypto.randomBytes(897);

  const binding = createRecoveryBinding({
    legacyWallet: LEGACY_WALLET,
    legacyPrivateKey: wallet.privateKey,
    legacyPublicKeySpkiBase64: wallet.spkiBase64,
    scheme: "falcon-512",
    pqPubkeyBytes: pqPubkey,
  });

  // Wrong PQ public key bytes
  const wrongKey = verifyRecoveryBinding({
    statement: binding.statement,
    signature: binding.signature,
    pqPubkeyBytes: otherPqPubkey,
  });
  assert.equal(wrongKey.ok, false);
  assert.equal(wrongKey.code, RecoveryReasonCode.KEY_HASH_MISMATCH);

  // Tampered statement after signing
  const tampered = verifyRecoveryBinding({
    statement: { ...binding.statement, nonce: "tampered-nonce-9999" },
    signature: binding.signature,
  });
  assert.equal(tampered.ok, false);
  assert.equal(tampered.code, RecoveryReasonCode.SIGNATURE_INVALID);

  // Signature from wrong Ed25519 key
  const wrongSigner = verifyRecoveryBinding({
    statement: { ...binding.statement, legacyPublicKeySpkiBase64: attacker.spkiBase64 },
    signature: binding.signature,
  });
  assert.equal(wrongSigner.ok, false);
  assert.equal(wrongSigner.code, RecoveryReasonCode.SIGNATURE_INVALID);

  // Mismatched SPL Memo
  const badMemo = verifyRecoveryBinding({
    statement: binding.statement,
    signature: binding.signature,
    memo: "qubitstead:v2:pq-bind:falcon-512:0000000000000000",
  });
  assert.equal(badMemo.ok, false);
  assert.equal(badMemo.code, RecoveryReasonCode.MEMO_MISMATCH);

  // Wallet mismatch
  const wrongWallet = verifyRecoveryBinding({
    statement: binding.statement,
    signature: binding.signature,
    expectedLegacyWallet: "OtherWalletAddress11111111111111111111111111",
  });
  assert.equal(wrongWallet.ok, false);
  assert.equal(wrongWallet.code, RecoveryReasonCode.WALLET_MISMATCH);
});
