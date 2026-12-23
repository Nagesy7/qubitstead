import { describe, expect, test } from "bun:test";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { AccountRole, address, isSignerRole, isWritableRole } from "@solana/kit";
import { SecretKey as XmssSecretKey } from "../vendor/solana-xmss/packages/xmss/src/hazmat.ts";
import { getExecuteSyncTransferInstruction, SYSTEM_PROGRAM_ID } from "./squads-smart.ts";
import {
  buildFalconMldsa44AirlockInstructions,
  buildXmssToMldsa44MigrationInstructions,
  deriveChallenge8Target,
  FALCON_VERIFIER_ID,
  MLDSA44_PK_LEN,
  MLDSA44_SIG_LEN,
  MLDSA44_VERIFIER_ID,
  signFalconVectorMessage,
  signMldsa44VectorMessage,
  VECTOR_PROGRAM_ID,
  verifyFalconVectorMessage,
  verifyMldsa44VectorMessage,
  verifyXmssVectorMessage,
  XMSS_VERIFIER_ID,
} from "./vector-agility.ts";

describe("Challenge 8 Crypto Agility unit tests", () => {
  test("derives deterministic Challenge 8 target PDA", async () => {
    const builder = address("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP");
    const target = await deriveChallenge8Target(builder);
    expect(target).toBe(address("HYLV9oiefC9RcXEXMSMqapz7hCreLghBFdV95XvHGdNk"));
    expect(target).not.toBe(address("FZ2hc9r3gQ5wymdeYPJjuXxCWPeJMnLXDSrNcMDdy7xC"));
  });

  test("ML-DSA-44 sign/verify roundtrip and tamper rejection", () => {
    const { publicKey, secretKey } = ml_dsa44.keygen();
    expect(publicKey.length).toBe(MLDSA44_PK_LEN);
    const msg = new Uint8Array(32).fill(0x42);
    const sig = signMldsa44VectorMessage(secretKey, msg);
    expect(sig.length).toBe(MLDSA44_SIG_LEN);
    expect(verifyMldsa44VectorMessage(publicKey, msg, sig)).toBe(true);

    // Tampered message rejected
    const badMsg = new Uint8Array(msg);
    badMsg[0] ^= 0x01;
    expect(verifyMldsa44VectorMessage(publicKey, badMsg, sig)).toBe(false);

    // Tampered signature rejected
    const badSig = new Uint8Array(sig);
    badSig[100] ^= 0x80;
    expect(verifyMldsa44VectorMessage(publicKey, msg, badSig)).toBe(false);
  });

  test("XMSS -> ML-DSA-44 migration instruction layout (asSystem=false + 2 Initialize)", () => {
    const xmssSk = XmssSecretKey.generate((b) => crypto.getRandomValues(b));
    const xmssVk = xmssSk.verifyingKey().toBytes();
    const mldsa = ml_dsa44.keygen();

    const vectorAccount = address("8ddMvwertQhrt4m19nLJwtW17vjBXiV4J8RdZfj7LGZY");
    const systemWallet = address("2kDL6SdJpJSqoTvryAKgDavoQM6VAWT1CjsMomE8F3Gr");
    const feePayer = address("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP");
    const nonce = new Uint8Array(32).fill(7);

    const built = buildXmssToMldsa44MigrationInstructions({
      vectorAccount,
      systemWallet,
      xmssNonce: nonce,
      xmssSecretKey: xmssSk,
      xmssVerifyingKeyBytes: xmssVk,
      xmssLeaf: 1,
      newMldsa44PublicKey: mldsa.publicKey,
      feePayer,
      validUntil: 18446744073709551615n,
    });

    // Must be exactly 5 instructions: [xmssVerify, advance, passthrough, init1, init2]
    expect(built.instructions.length).toBe(5);
    const [verify, advance, passthrough, init1, init2] = built.instructions;

    expect(verify.programAddress).toBe(XMSS_VERIFIER_ID);
    expect(verify.data!.length).toBe(1 + 45 + 1037);
    expect(verify.data![0]).toBe(1);

    expect(advance.programAddress).toBe(VECTOR_PROGRAM_ID);
    expect(advance.data![0]).toBe(0);

    // Passthrough header: [disc=1, nSigners=1, asSystem=0 (false!), numIxs=1]
    expect(passthrough.programAddress).toBe(VECTOR_PROGRAM_ID);
    expect(passthrough.data![0]).toBe(1);
    expect(passthrough.data![1]).toBe(1);
    expect(passthrough.data![2]).toBe(0); // asSystem = false!
    expect(passthrough.data![3]).toBe(1);

    // Inside Passthrough accounts, vectorAccount must NOT be an outer signer, payer MUST be writable signer
    const ptAccounts = passthrough.accounts!;
    const payerMeta = ptAccounts.find((a) => a.address === feePayer)!;
    expect(isSignerRole(payerMeta.role)).toBe(true);
    expect(isWritableRole(payerMeta.role)).toBe(true);
    const vecInInner = ptAccounts.slice(2).find((a) => a.address === vectorAccount)!;
    expect(isSignerRole(vecInInner.role)).toBe(false);
    expect(isWritableRole(vecInInner.role)).toBe(true);

    // Two continuation Initialize calls after Passthrough
    for (const init of [init1, init2]) {
      expect(init.programAddress).toBe(VECTOR_PROGRAM_ID);
      expect(Array.from(init.data!)).toEqual([2]);
      expect(init.accounts!.length).toBe(4);
      expect(init.accounts![0]).toEqual({ address: feePayer, role: AccountRole.WRITABLE_SIGNER });
      expect(init.accounts![1]).toEqual({ address: vectorAccount, role: AccountRole.WRITABLE });
      expect(init.accounts![2]).toEqual({ address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY });
      expect(init.accounts![3]).toEqual({ address: MLDSA44_VERIFIER_ID, role: AccountRole.READONLY });
    }

    // XMSS signature verifies locally, and tampered digest fails
    expect(verifyXmssVectorMessage(xmssVk, built.message, built.xmssSig)).toBe(true);
    const bad = new Uint8Array(built.message);
    bad[31] ^= 1;
    expect(verifyXmssVectorMessage(xmssVk, bad, built.xmssSig)).toBe(false);
  });

  test("Falcon-512 + ML-DSA-44 2-of-2 proof instructions layout and tamper rejection", () => {
    const fk = falcon512.keygen();
    const mldsa = ml_dsa44.keygen();
    const fVec = address("27M8D5SuDNe1zoD1q8qZTAR55wwtdfUBPpEvdv8vbtGm");
    const fWal = address("2WU3Z2UTj5r446Vm5LhArTqmEpX9hVr58j9Hwm7QKLEa");
    const mVec = address("8ddMvwertQhrt4m19nLJwtW17vjBXiV4J8RdZfj7LGZY");
    const mWal = address("2kDL6SdJpJSqoTvryAKgDavoQM6VAWT1CjsMomE8F3Gr");
    const feePayer = address("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP");

    const syncIx = getExecuteSyncTransferInstruction({
      settings: address("GTD6WmASosk8nuYndexyQRyYhTu4ADu2doWZiEiyRUtC"),
      signers: [fWal, mWal],
      vault: address("9WE1Hhumpa334HqX7cyjJzARDUVYaNCXtCwVAPr95QR1"),
      target: address("HYLV9oiefC9RcXEXMSMqapz7hCreLghBFdV95XvHGdNk"),
      lamports: 1_000_000n,
    });

    const built = buildFalconMldsa44AirlockInstructions({
      falcon: {
        vectorAccount: fVec,
        systemWallet: fWal,
        nonce: new Uint8Array(32).fill(1),
        secretKey: fk.secretKey,
        publicKey: fk.publicKey,
      },
      mldsa44: {
        vectorAccount: mVec,
        systemWallet: mWal,
        nonce: new Uint8Array(32).fill(2),
        secretKey: mldsa.secretKey,
        publicKey: mldsa.publicKey,
      },
      feePayer,
      validUntil: 18446744073709551615n,
      inner: [syncIx],
    });

    expect(built.instructions.length).toBe(4);
    const [fVerify, mVerify, advance, passthrough] = built.instructions;
    expect(fVerify.programAddress).toBe(FALCON_VERIFIER_ID);
    expect(fVerify.data!.length).toBe(667);
    expect(fVerify.data![0]).toBe(0);

    expect(mVerify.programAddress).toBe(MLDSA44_VERIFIER_ID);
    expect(mVerify.data!.length).toBe(2421);
    expect(mVerify.data![0]).toBe(0);

    expect(advance.programAddress).toBe(VECTOR_PROGRAM_ID);
    // Passthrough header: [disc=1, nSigners=2, asSystem=1, asSystem=1, numIxs=1]
    expect(Array.from(passthrough.data!.subarray(0, 5))).toEqual([1, 2, 1, 1, 1]);

    // Both signatures verify locally and reject tampered messages
    expect(verifyFalconVectorMessage(fk.publicKey, built.message, built.falconSig)).toBe(true);
    expect(verifyMldsa44VectorMessage(mldsa.publicKey, built.message, built.mldsaSig)).toBe(true);
    const bad = new Uint8Array(built.message);
    bad[0] ^= 0xff;
    expect(verifyFalconVectorMessage(fk.publicKey, bad, built.falconSig)).toBe(false);
    expect(verifyMldsa44VectorMessage(mldsa.publicKey, bad, built.mldsaSig)).toBe(false);

    // Sanity check Falcon helper independently
    const fSig2 = signFalconVectorMessage(fk.secretKey, built.message);
    expect(verifyFalconVectorMessage(fk.publicKey, built.message, fSig2)).toBe(true);
  });
});
