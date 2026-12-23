import { chmodSync, readFileSync, writeFileSync } from "node:fs";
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
import { getExecuteSyncTransferInstruction } from "./squads-smart.ts";
import {
  buildFalconXmssAirlockInstructions,
  deriveFalconVectorAddresses,
  deriveXmssVectorAddresses,
} from "./vector-multi.ts";

const RPC = process.env.DEVNET_RPC || "https://api.devnet.solana.com";
const PAYER_PATH = (process.env.KEYS_DIR ?? "./keys") + "/quantum-challenges-devnet.json";
const FALCON_PATH = (process.env.KEYS_DIR ?? "./keys") + "/falcon512-qr-challenge2.json";
const XMSS_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge7-xmss.json";
const MULTISIG_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge7-multisig.json";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const targetStr = getArg("--target");
  if (!targetStr) {
    console.error("Usage: bun run src/execute-devnet.ts --target <TARGET_PUBKEY> [--lamports <LAMPORTS>] [--dry-run]");
    process.exit(1);
  }
  const target = address(targetStr);
  const lamports = BigInt(getArg("--lamports") ?? "1000000");
  const dryRun = process.argv.includes("--dry-run");

  const rpc: any = createSolanaRpc(RPC);
  const payer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(PAYER_PATH, "utf8"))));
  const fkRaw = JSON.parse(readFileSync(FALCON_PATH, "utf8"));
  const falconSecretKey = Uint8Array.fromHex(fkRaw.secretKey);
  const falconPublicKey = Uint8Array.fromHex(fkRaw.publicKey);
  const falconAddrs = await deriveFalconVectorAddresses(falconPublicKey);

  const xmssData = JSON.parse(readFileSync(XMSS_PATH, "utf8"));
  const xmssSecretKey = XmssSecretKey.fromSecrets(
    Uint8Array.fromHex(xmssData.secretsHex),
    Uint8Array.fromHex(xmssData.parameterHex),
  );
  const xmssVkBytes = Uint8Array.fromHex(xmssData.verifyingKeyHex);
  const xmssAddrs = await deriveXmssVectorAddresses(xmssVkBytes);
  const multisigData = JSON.parse(readFileSync(MULTISIG_PATH, "utf8"));

  const [fInfo, xInfo, targetBalBefore] = await Promise.all([
    rpc.getAccountInfo(falconAddrs.vectorAccount, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getAccountInfo(xmssAddrs.vectorAccount, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getBalance(target, { commitment: "confirmed" }).send(),
  ]);
  const fNonce = Uint8Array.from(Buffer.from(fInfo.value.data[0], "base64")).subarray(0, 32);
  const xBuf = Uint8Array.from(Buffer.from(xInfo.value.data[0], "base64"));
  const xNonce = xBuf.subarray(0, 32);
  const onChainLeaf = new DataView(xBuf.buffer, xBuf.byteOffset + 112 + 41, 4).getUint32(0, true);
  const leaf = Math.max(onChainLeaf, xmssData.nextLeaf ?? 0);

  const syncIx = getExecuteSyncTransferInstruction({
    settings: address(multisigData.settings),
    signers: [falconAddrs.systemWallet, xmssAddrs.systemWallet],
    vault: address(multisigData.vault0),
    target,
    lamports,
  });

  const built = buildFalconXmssAirlockInstructions({
    falcon: {
      vectorAccount: falconAddrs.vectorAccount,
      systemWallet: falconAddrs.systemWallet,
      nonce: fNonce,
      secretKey: falconSecretKey,
      publicKey: falconPublicKey,
    },
    xmss: {
      vectorAccount: xmssAddrs.vectorAccount,
      systemWallet: xmssAddrs.systemWallet,
      nonce: xNonce,
      secretKey: xmssSecretKey,
      verifyingKeyBytes: xmssVkBytes,
      leaf,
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
    { computeUnitLimit: 320_000, loadedAccountsDataSizeLimit: 4 * 1024 * 1024 },
    msg,
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(signed);
  const wire = getBase64EncodedWireTransaction(signed);
  const sizeBytes = Buffer.from(wire, "base64").length;

  const sim = (await rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: true, commitment: "confirmed" }).send()).value;
  if (sim.err) {
    console.error("Simulation failed:", sim.err, sim.logs);
    process.exit(1);
  }
  console.log("Pre-send simulation OK:", { sig, sizeBytes, cu: sim.unitsConsumed?.toString(), leaf });

  if (dryRun) {
    console.log("Dry-run complete.");
    return;
  }

  // Persist leaf increment BEFORE broadcast
  xmssData.nextLeaf = leaf + 1;
  writeFileSync(XMSS_PATH, JSON.stringify(xmssData, null, 2));
  chmodSync(XMSS_PATH, 0o600);

  await rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }).send();
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st) {
      if (st.err) throw new Error("Tx failed: " + JSON.stringify(st.err));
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
    signature: sig,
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
    falconVector: falconAddrs.vectorAccount,
    xmssVector: xmssAddrs.vectorAccount,
    builderRemainingSol: Number(builderBalAfter.value) / 1e9,
    vaultRemainingSol: Number(vaultBalAfter.value) / 1e9,
  };
  writeFileSync("./receipt-07-airlock.json", JSON.stringify(receipt, null, 2));
  console.log("FINALIZED RECEIPT:", JSON.stringify(receipt, null, 2));
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
