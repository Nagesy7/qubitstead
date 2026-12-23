import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { sha256 } from "@noble/hashes/sha2.js";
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
import { SecretKey as XmssSecretKey } from "../vendor/solana-xmss/packages/xmss/src/hazmat.ts";
import {
  buildXmssToMldsa44MigrationInstructions,
  MLDSA44_EXPANDED_KEY_LEN,
  MLDSA44_PK_LEN,
  MLDSA44_SK_LEN,
  MLDSA44_VERIFIER_ID,
  parseVectorHeader,
  SIGNED_PREFIX,
  signMldsa44VectorMessage,
  verifyMldsa44VectorMessage,
  XMSS_VERIFIER_ID,
} from "./vector-agility.ts";
import { concatBytes } from "./squads-smart.ts";

const RPC = process.env.DEVNET_RPC || "https://api.devnet.solana.com";
const PAYER_PATH = (process.env.KEYS_DIR ?? "./keys") + "/quantum-challenges-devnet.json";
const XMSS_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge7-xmss.json";
const MLDSA_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge8-mldsa44.json";
const MULTISIG_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge7-multisig.json";
const RECEIPT_PATH = "./receipt-08-rotation.json";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function loadOrCreateMldsa44Key(vectorAccount: string, systemWallet: string): {
  publicKey: Uint8Array;
  secretKey: Uint8Array;
} {
  if (!existsSync(MLDSA_PATH)) {
    const kp = ml_dsa44.keygen();
    const record = {
      scheme: "ml-dsa-44",
      publicKeyHex: Buffer.from(kp.publicKey).toString("hex"),
      secretKeyHex: Buffer.from(kp.secretKey).toString("hex"),
      vectorAccount,
      systemWallet,
      createdAt: new Date().toISOString(),
    };
    writeFileSync(MLDSA_PATH, JSON.stringify(record, null, 2));
    chmodSync(MLDSA_PATH, 0o600);
    console.log("Generated and saved new ML-DSA-44 keypair to", MLDSA_PATH);
  }
  // Always read back from disk and self-verify before ever migrating!
  const raw = JSON.parse(readFileSync(MLDSA_PATH, "utf8"));
  const publicKey = Uint8Array.fromHex(raw.publicKeyHex);
  const secretKey = Uint8Array.fromHex(raw.secretKeyHex);
  if (publicKey.length !== MLDSA44_PK_LEN || secretKey.length !== MLDSA44_SK_LEN) {
    throw new Error(`Invalid ML-DSA-44 key lengths on disk: pk=${publicKey.length}, sk=${secretKey.length}`);
  }
  const testMsg = sha256(new TextEncoder().encode("challenge8-mldsa44-self-test"));
  const testSig = signMldsa44VectorMessage(secretKey, testMsg);
  if (!verifyMldsa44VectorMessage(publicKey, testMsg, testSig)) {
    throw new Error("ML-DSA-44 read-back self-verification FAILED! Aborting migration.");
  }
  console.log("ML-DSA-44 keypair read back from disk and self-verified OK (pk=1312B, sk=2560B, sig=2420B).");
  return { publicKey, secretKey };
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const validUntilArg = getArg("--valid-until");
  const validUntil = validUntilArg ? BigInt(validUntilArg) : 18446744073709551615n;

  const rpc: any = createSolanaRpc(RPC);
  const payer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(PAYER_PATH, "utf8"))));
  const xmssData = JSON.parse(readFileSync(XMSS_PATH, "utf8"));
  const multisigData = JSON.parse(readFileSync(MULTISIG_PATH, "utf8"));

  const xmssMember = multisigData.members.find((m: any) => m.scheme === "xmss");
  if (!xmssMember) throw new Error("No xmss member found in challenge7-multisig.json");
  const vectorAccount = address(xmssMember.vectorAccount);
  const systemWallet = address(xmssMember.systemWallet);

  const mldsa = loadOrCreateMldsa44Key(vectorAccount, systemWallet);

  const xmssSecretKey = XmssSecretKey.fromSecrets(
    Uint8Array.fromHex(xmssData.secretsHex),
    Uint8Array.fromHex(xmssData.parameterHex),
  );
  const xmssVkBytes = Uint8Array.fromHex(xmssData.verifyingKeyHex);

  const [accInfo, payerBalBefore] = await Promise.all([
    rpc.getAccountInfo(vectorAccount, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getBalance(payer.address, { commitment: "confirmed" }).send(),
  ]);
  if (!accInfo.value) throw new Error("XMSS Vector account not found on devnet");

  const xBuf = Uint8Array.from(Buffer.from(accInfo.value.data[0], "base64"));
  const header = parseVectorHeader(xBuf);
  if (header.verifier !== XMSS_VERIFIER_ID) {
    throw new Error(`Vector account ${vectorAccount} is NOT on XMSS verifier (currently ${header.verifier})`);
  }
  const onChainLeaf = new DataView(xBuf.buffer, xBuf.byteOffset + 112 + 41, 4).getUint32(0, true);
  const leaf = Math.max(onChainLeaf, xmssData.nextLeaf ?? 0);
  console.log("XMSS Vector state:", { vectorAccount, onChainLeaf, localNextLeaf: xmssData.nextLeaf, usingLeaf: leaf });

  const built = buildXmssToMldsa44MigrationInstructions({
    vectorAccount,
    systemWallet,
    xmssNonce: header.nonce,
    xmssSecretKey,
    xmssVerifyingKeyBytes: xmssVkBytes,
    xmssLeaf: leaf,
    newMldsa44PublicKey: mldsa.publicKey,
    feePayer: payer.address,
    validUntil,
  });

  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  let msg: any = pipe(
    createTransactionMessage({ version: 1 as any }),
    (m: any) => setTransactionMessageFeePayerSigner(payer, m),
    (m: any) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m: any) => appendTransactionMessageInstructions(built.instructions, m),
  );
  msg = (kit as any).setTransactionMessageConfig(
    { computeUnitLimit: 1_300_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024 },
    msg,
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(signed);
  const wire = getBase64EncodedWireTransaction(signed);
  const sizeBytes = Buffer.from(wire, "base64").length;
  if (sizeBytes > 4096) {
    throw new Error(`Migration transaction too large: ${sizeBytes} > 4096 bytes`);
  }

  const sim = (await rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: true, commitment: "confirmed" }).send()).value;
  if (sim.err) {
    console.error("Simulation FAILED:", JSON.stringify(sim.err), "\nLogs:\n" + (sim.logs ?? []).join("\n"));
    process.exit(1);
  }
  const digest = sha256(concatBytes(SIGNED_PREFIX, built.message));
  let nibbleSum = 0;
  for (const b of digest) nibbleSum += (b >> 4) + (b & 0xf);
  console.log("Pre-send simulation OK:", {
    sig,
    sizeBytes,
    cu: sim.unitsConsumed?.toString(),
    leaf,
    validUntil: validUntil.toString(),
    nibbleSum,
  });

  if (dryRun) {
    console.log("Dry-run complete (no broadcast, nextLeaf unchanged).");
    return;
  }

  // Persist leaf increment BEFORE broadcast
  xmssData.nextLeaf = leaf + 1;
  xmssData.migratedToMldsa44At = new Date().toISOString();
  writeFileSync(XMSS_PATH, JSON.stringify(xmssData, null, 2));
  chmodSync(XMSS_PATH, 0o600);

  await rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }).send();
  console.log("Broadcast rotation tx:", sig);

  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st) {
      if (st.err) throw new Error("Rotation tx failed on-chain: " + JSON.stringify(st.err));
      if (st.confirmationStatus === "finalized") break;
    }
  }

  const [landed, postInfo, payerBalAfter] = await Promise.all([
    rpc.getTransaction(sig, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "finalized" }).send(),
    rpc.getAccountInfo(vectorAccount, { encoding: "base64", commitment: "finalized" }).send(),
    rpc.getBalance(payer.address, { commitment: "finalized" }).send(),
  ]);

  const postBuf = Uint8Array.from(Buffer.from(postInfo.value.data[0], "base64"));
  const postHeader = parseVectorHeader(postBuf);
  const nonceAllZero = postHeader.nonce.every((b) => b === 0);
  if (postHeader.verifier !== MLDSA44_VERIFIER_ID || postHeader.keyLen !== MLDSA44_EXPANDED_KEY_LEN || nonceAllZero) {
    throw new Error(`Unexpected post-migration Vector state: verifier=${postHeader.verifier}, keyLen=${postHeader.keyLen}, nonceZero=${nonceAllZero}`);
  }

  const receipt = {
    rotationSignature: sig,
    explorer: `https://explorer.solana.com/tx/${sig}?cluster=devnet`,
    slot: landed?.slot?.toString(),
    sizeBytes,
    unitsConsumed: landed?.meta?.computeUnitsConsumed?.toString(),
    err: landed?.meta?.err,
    vectorAccount,
    systemWallet,
    oldVerifier: XMSS_VERIFIER_ID,
    newVerifier: postHeader.verifier,
    newAccountLen: postBuf.length,
    newKeyLen: postHeader.keyLen,
    newNonceHex: Buffer.from(postHeader.nonce).toString("hex"),
    xmssLeafUsed: leaf,
    rentAndFeeLamports: (payerBalBefore.value - payerBalAfter.value).toString(),
    builderRemainingSol: Number(payerBalAfter.value) / 1e9,
  };
  writeFileSync(RECEIPT_PATH, JSON.stringify(receipt, null, 2));
  console.log("FINALIZED ROTATION RECEIPT:", JSON.stringify(receipt, null, 2));
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
