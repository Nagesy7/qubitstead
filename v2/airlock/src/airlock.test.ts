import { describe, expect, test } from "bun:test";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import * as kit from "@solana/kit";
import { SecretKey as XmssSecretKey } from "../vendor/solana-xmss/packages/xmss/src/hazmat.ts";
import {
  deriveProgramConfigPda,
  deriveSettingsPda,
  deriveSmartAccountVaultPda,
  getCreateSmartAccountInstruction,
  getExecuteSyncTransferInstruction,
  PERMISSION_ALL,
} from "./squads-smart.ts";
import {
  buildFalconXmssAirlockInstructions,
  deriveFalconVectorAddresses,
  deriveXmssVectorAddresses,
  getPassthroughMultiInstruction,
  verifyFalconVectorMessage,
  verifyXmssVectorMessage,
} from "./vector-multi.ts";

describe("Challenge 7 Airlock (Falcon-512 + XMSS on Squads Smart Account)", () => {
  test("Squads Smart Account program_config PDA matches devnet", async () => {
    const cfg = await deriveProgramConfigPda();
    expect(cfg).toBe(address("GmY9kVi3FhrCUn2MJkzzpE6C5618YoHuGsgqHU78cKus"));
  });

  test("createSmartAccount instruction bytes match live devnet reference exactly (87 bytes)", () => {
    const ix = getCreateSmartAccountInstruction({
      programConfig: address("GmY9kVi3FhrCUn2MJkzzpE6C5618YoHuGsgqHU78cKus"),
      treasury: address("BrQAbGdWQ9YUHmWWgKFdFe4miTURH71jkYFPXfaosqDv"),
      creator: address("8BpYDZzcVuSnHh3gGSGzMPAFVBDBuG6psmA4YkXJCnEU"),
      settings: address("7J4CrAbJ8Vb2kWKB1LaobPzr5R7wwyQudJt2rFJVyMGz"),
      signers: [
        { key: address("2UaTjVK5TepzjNDvhWMm6MK1WjZfcVqLFyve6pzvdNaB"), permissions: PERMISSION_ALL },
        { key: address("5g3FSDtZTgAfexjfos53qDpCUa5AYhHiDsoUx7an2Buo"), permissions: PERMISSION_ALL },
      ],
      threshold: 2,
      timeLock: 0,
    });
    const hex = Buffer.from(ix.data!).toString("hex");
    expect(ix.data!.length).toBe(87);
    expect(hex).toBe(
      "c566fde74d5432110002000200000015ec3400e2f4e7f2fc31b976975d89b427e89a486dffc9814c123dabf11aaf4807456ef12bac9704cd8305c71ae8e69d005115e8596fdd1e8063fb5ac772ae44f607000000000000",
    );
  });

  test("Passthrough + executeTransactionSync bytes match live devnet 2,428-byte tx exactly (41 bytes)", () => {
    const syncIx = getExecuteSyncTransferInstruction({
      settings: address("7J4CrAbJ8Vb2kWKB1LaobPzr5R7wwyQudJt2rFJVyMGz"),
      signers: [
        address("2UaTjVK5TepzjNDvhWMm6MK1WjZfcVqLFyve6pzvdNaB"),
        address("5g3FSDtZTgAfexjfos53qDpCUa5AYhHiDsoUx7an2Buo"),
      ],
      vault: address("rJUk1ahwLE3CRyP7puxFbCAMz3QfJpAzDQSDtrYKsAb"),
      target: address("AsQRrt3UftF4uSMCoMrPBPQedTgMEDVPX3ez1n3f5enW"),
      lamports: 1_000_000n,
    });
    const passthrough = getPassthroughMultiInstruction(
      [
        {
          vectorAccount: address("CqGZkJkjQLBe72AHEZBsaWtYyEvgF3BRxUAcbQsXZwhC"),
          systemWallet: address("2UaTjVK5TepzjNDvhWMm6MK1WjZfcVqLFyve6pzvdNaB"),
        },
        {
          vectorAccount: address("BVnucq2DEn5LrVGLZzkXUTYL1xd7U6MREL8LN4o2Ytae"),
          systemWallet: address("5g3FSDtZTgAfexjfos53qDpCUa5AYhHiDsoUx7an2Buo"),
        },
      ],
      [syncIx],
    );
    expect(passthrough.accounts!.length).toBe(11);
    expect(passthrough.data!.length).toBe(41);
    expect(Buffer.from(passthrough.data!).toString("hex")).toBe(
      "01020101010721002b66f859e761688600021300000001040202030c000200000040420f0000000000",
    );
  });

  test("Full Falcon-512 + XMSS V1 transaction builds to exactly 2,428 bytes and rejects tampered sigs/messages", async () => {
    const fk = falcon512.keygen();
    const xk = XmssSecretKey.generate((b) => crypto.getRandomValues(b));
    const xvk = xk.verifyingKey().toBytes();

    const fAddrs = await deriveFalconVectorAddresses(fk.publicKey);
    const xAddrs = await deriveXmssVectorAddresses(xvk);
    const settings = await deriveSettingsPda(999999n);
    const vault = await deriveSmartAccountVaultPda(settings, 0);

    const payerBytes = new Uint8Array(64);
    crypto.getRandomValues(payerBytes);
    // Use a valid ed25519 keypair via WebCrypto
    const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
    const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
    const rawPriv = pkcs8.subarray(pkcs8.length - 32);
    const payer = await createKeyPairSignerFromBytes(new Uint8Array([...rawPriv, ...rawPub]));

    const target = address("AsQRrt3UftF4uSMCoMrPBPQedTgMEDVPX3ez1n3f5enW");
    const syncIx = getExecuteSyncTransferInstruction({
      settings,
      signers: [fAddrs.systemWallet, xAddrs.systemWallet],
      vault,
      target,
      lamports: 1_000_000n,
    });

    const built = buildFalconXmssAirlockInstructions({
      falcon: {
        vectorAccount: fAddrs.vectorAccount,
        systemWallet: fAddrs.systemWallet,
        nonce: new Uint8Array(32).fill(1),
        secretKey: fk.secretKey,
        publicKey: fk.publicKey,
      },
      xmss: {
        vectorAccount: xAddrs.vectorAccount,
        systemWallet: xAddrs.systemWallet,
        nonce: new Uint8Array(32).fill(2),
        secretKey: xk,
        verifyingKeyBytes: xvk,
        leaf: 0,
      },
      feePayer: payer.address,
      validUntil: 18446744073709551615n,
      inner: [syncIx],
    });

    // Positive verification
    expect(verifyFalconVectorMessage(fk.publicKey, built.message, built.falconSig)).toBe(true);
    expect(verifyXmssVectorMessage(xvk, built.message, built.xmssSig)).toBe(true);

    // Negative / tamper checks
    const badMsg = built.message.slice();
    badMsg[0] ^= 0x01;
    expect(verifyFalconVectorMessage(fk.publicKey, badMsg, built.falconSig)).toBe(false);
    expect(verifyXmssVectorMessage(xvk, badMsg, built.xmssSig)).toBe(false);

    const badFalconSig = built.falconSig.slice();
    badFalconSig[10] ^= 0x80;
    expect(verifyFalconVectorMessage(fk.publicKey, built.message, badFalconSig)).toBe(false);

    const badXmssSig = built.xmssSig.slice();
    badXmssSig[100] ^= 0x80;
    expect(verifyXmssVectorMessage(xvk, built.message, badXmssSig)).toBe(false);

    // Compile SIMD-0385 Transaction V1 and verify exact 2,428-byte wire size!
    let msg: any = pipe(
      createTransactionMessage({ version: 1 as any }),
      (m: any) => setTransactionMessageFeePayerSigner(payer, m),
      (m: any) =>
        setTransactionMessageLifetimeUsingBlockhash(
          { blockhash: "11111111111111111111111111111111" as any, lastValidBlockHeight: 100n },
          m,
        ),
      (m: any) => appendTransactionMessageInstructions(built.instructions, m),
    );
    msg = (kit as any).setTransactionMessageConfig(
      { computeUnitLimit: 350_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024 },
      msg,
    );
    const signed = await signTransactionMessageWithSigners(msg);
    const wire = getBase64EncodedWireTransaction(signed);
    const wireLen = Buffer.from(wire, "base64").length;
    expect(wireLen).toBe(2428);
  });
});
