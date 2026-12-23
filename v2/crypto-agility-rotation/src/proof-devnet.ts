import { readFileSync, writeFileSync } from "node:fs";
import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import * as kit from "@solana/kit";
import { getExecuteSyncTransferInstruction } from "./squads-smart.ts";
import {
  buildFalconMldsa44AirlockInstructions,
  deriveChallenge8Target,
  FALCON_VERIFIER_ID,
  MLDSA44_VERIFIER_ID,
  parseVectorHeader,
} from "./vector-agility.ts";

const RPC = process.env.DEVNET_RPC || "https://api.devnet.solana.com";
const PAYER_PATH = (process.env.KEYS_DIR ?? "./keys") + "/quantum-challenges-devnet.json";
const FALCON_PATH = (process.env.KEYS_DIR ?? "./keys") + "/falcon512-qr-challenge2.json";
const MLDSA_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge8-mldsa44.json";
const MULTISIG_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge7-multisig.json";
const RECEIPT_PATH = "./receipt-08-proof.json";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const lamports = BigInt(getArg("--lamports") ?? "1000000");

  const rpc: any = createSolanaRpc(RPC);
  const payer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(PAYER_PATH, "utf8"))));
  const target = getArg("--target") ? address(getArg("--target")!) : await deriveChallenge8Target(payer.address);

  const fkRaw = JSON.parse(readFileSync(FALCON_PATH, "utf8"));
  const falconSecretKey = Uint8Array.fromHex(fkRaw.secretKey);
  const falconPublicKey = Uint8Array.fromHex(fkRaw.publicKey);

  const mldsaRaw = JSON.parse(readFileSync(MLDSA_PATH, "utf8"));
  const mldsaSecretKey = Uint8Array.fromHex(mldsaRaw.secretKeyHex);
  const mldsaPublicKey = Uint8Array.fromHex(mldsaRaw.publicKeyHex);

  const multisigData = JSON.parse(readFileSync(MULTISIG_PATH, "utf8"));
  const fMember = multisigData.members[0];
  const mMember = multisigData.members[1];
  const falconVector = address(fMember.vectorAccount);
  const falconWallet = address(fMember.systemWallet);
  const mldsaVector = address(mMember.vectorAccount);
  const mldsaWallet = address(mMember.systemWallet);

  const [fInfo, mInfo, targetBalBefore] = await Promise.all([
    rpc.getAccountInfo(falconVector, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getAccountInfo(mldsaVector, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getBalance(target, { commitment: "confirmed" }).send(),
  ]);

  const fHeader = parseVectorHeader(Uint8Array.from(Buffer.from(fInfo.value.data[0], "base64")));
  const mHeader = parseVectorHeader(Uint8Array.from(Buffer.from(mInfo.value.data[0], "base64")));

  if (fHeader.verifier !== FALCON_VERIFIER_ID) {
    throw new Error(`Member 0 verifier mismatch: ${fHeader.verifier}`);
  }
  if (mHeader.verifier !== MLDSA44_VERIFIER_ID) {
    throw new Error(`Member 1 verifier is NOT ML-DSA-44 yet (currently ${mHeader.verifier}). Run rotation first.`);
  }
  if (mHeader.nonce.every((b) => b === 0)) {
    throw new Error("Member 1 nonce is zero (Initialize not complete).");
  }

  const syncIx = getExecuteSyncTransferInstruction({
    settings: address(multisigData.settings),
    signers: [falconWallet, mldsaWallet],
    vault: address(multisigData.vault0),
    target,
    lamports,
  });

  const built = buildFalconMldsa44AirlockInstructions({
    falcon: {
      vectorAccount: falconVector,
      systemWallet: falconWallet,
      nonce: fHeader.nonce,
      secretKey: falconSecretKey,
      publicKey: falconPublicKey,
    },
    mldsa44: {
      vectorAccount: mldsaVector,
      systemWallet: mldsaWallet,
      nonce: mHeader.nonce,
      secretKey: mldsaSecretKey,
      publicKey: mldsaPublicKey,
    },
    feePayer: payer.address,
    validUntil: 18446744073709551615n,
    inner: [syncIx],
    digestMode: multisigData.verifiedDigestMode ?? "chained",
  });

  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  let msg: any = pipe(
    createTransactionMessage({ version: 1 as any }),
    (m: any) => setTransactionMessageFeePayerSigner(payer, m),
    (m: any) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m: any) => appendTransactionMessageInstructions(built.instructions, m),
  );
  msg = (kit as any).setTransactionMessageConfig(
    { computeUnitLimit: 600_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024 },
    msg,
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(signed);
  const wire = getBase64EncodedWireTransaction(signed);
  const sizeBytes = Buffer.from(wire, "base64").length;
  if (sizeBytes > 4096) {
    throw new Error(`Proof transaction too large: ${sizeBytes} > 4096 bytes`);
  }

  const sim = (await rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: true, commitment: "confirmed" }).send()).value;
  if (sim.err) {
    console.error("Proof simulation FAILED:", JSON.stringify(sim.err), "\nLogs:\n" + (sim.logs ?? []).join("\n"));
    process.exit(1);
  }
  console.log("Proof pre-send simulation OK:", {
    sig,
    sizeBytes,
    cu: sim.unitsConsumed?.toString(),
    target,
    lamports: lamports.toString(),
  });

  if (dryRun) {
    console.log("Dry-run complete.");
    return;
  }

  await rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }).send();
  console.log("Broadcast proof tx:", sig);

  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st) {
      if (st.err) throw new Error("Proof tx failed on-chain: " + JSON.stringify(st.err));
      if (st.confirmationStatus === "finalized") break;
    }
  }

  const [landed, targetBalAfter, builderBalAfter, vaultBalAfter] = await Promise.all([
    rpc.getTransaction(sig, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "finalized" }).send(),
    rpc.getBalance(target, { commitment: "finalized" }).send(),
    rpc.getBalance(payer.address, { commitment: "finalized" }).send(),
    rpc.getBalance(address(multisigData.vault0), { commitment: "finalized" }).send(),
  ]);

  const receipt = {
    proofSignature: sig,
    explorer: `https://explorer.solana.com/tx/${sig}?cluster=devnet`,
    slot: landed?.slot?.toString(),
    sizeBytes,
    unitsConsumed: landed?.meta?.computeUnitsConsumed?.toString(),
    err: landed?.meta?.err,
    target,
    lamportsSent: lamports.toString(),
    targetDeltaLamports: (targetBalAfter.value - targetBalBefore.value).toString(),
    multisigSettings: multisigData.settings,
    multisigVault0: multisigData.vault0,
    falconVector,
    mldsa44Vector: mldsaVector,
    builderRemainingSol: Number(builderBalAfter.value) / 1e9,
    vaultRemainingSol: Number(vaultBalAfter.value) / 1e9,
  };
  writeFileSync(RECEIPT_PATH, JSON.stringify(receipt, null, 2));
  console.log("FINALIZED PROOF RECEIPT:", JSON.stringify(receipt, null, 2));
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
