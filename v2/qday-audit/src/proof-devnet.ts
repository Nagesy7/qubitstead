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
import {
  deriveAssociatedTokenAddress,
  getExecuteSyncMintToCheckedInstruction,
  parseSplMint,
  TOKEN_PROGRAM_ID,
} from "./token.ts";
import {
  buildFalconMldsa44AirlockInstructions,
  FALCON_VERIFIER_ID,
  MLDSA44_VERIFIER_ID,
  parseVectorHeader,
} from "./vector-agility.ts";

const RPC = process.env.DEVNET_RPC || "https://api.devnet.solana.com";
const PAYER_PATH = (process.env.KEYS_DIR ?? "./keys") + "/quantum-challenges-devnet.json";
const FALCON_PATH = (process.env.KEYS_DIR ?? "./keys") + "/falcon512-qr-challenge2.json";
const MLDSA_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge8-mldsa44.json";
const MULTISIG_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge8-multisig.json";
const MINT_KEY_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge10-mint.json";
const RECEIPT_PATH = "./receipt-10-proof.json";
const DECIMALS = 6;
const MINT_AMOUNT = 1_000_000n; // 1.000000 token

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const rpc: any = createSolanaRpc(RPC);
  const payer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(PAYER_PATH, "utf8"))));
  const mintKp = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(MINT_KEY_PATH, "utf8"))));
  const mint = mintKp.address;

  const fkRaw = JSON.parse(readFileSync(FALCON_PATH, "utf8"));
  const falconSecretKey = Uint8Array.fromHex(fkRaw.secretKey);
  const falconPublicKey = Uint8Array.fromHex(fkRaw.publicKey);

  const mldsaRaw = JSON.parse(readFileSync(MLDSA_PATH, "utf8"));
  const mldsaSecretKey = Uint8Array.fromHex(mldsaRaw.secretKeyHex);
  const mldsaPublicKey = Uint8Array.fromHex(mldsaRaw.publicKeyHex);

  const ms = JSON.parse(readFileSync(MULTISIG_PATH, "utf8"));
  const falconVector = address(ms.members[0].vectorAccount);
  const falconWallet = address(ms.members[0].systemWallet);
  const mldsaVector = address(ms.members[1].vectorAccount);
  const mldsaWallet = address(ms.members[1].systemWallet);
  const vault0 = address(ms.vault0);
  const ata = await deriveAssociatedTokenAddress(vault0, mint, TOKEN_PROGRAM_ID);

  const [fInfo, mInfo] = await Promise.all([
    rpc.getAccountInfo(falconVector, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getAccountInfo(mldsaVector, { encoding: "base64", commitment: "confirmed" }).send(),
  ]);

  const fHeader = parseVectorHeader(Uint8Array.from(Buffer.from(fInfo.value.data[0], "base64")));
  const mHeader = parseVectorHeader(Uint8Array.from(Buffer.from(mInfo.value.data[0], "base64")));

  if (fHeader.verifier !== FALCON_VERIFIER_ID) throw new Error(`Member 0 verifier mismatch: ${fHeader.verifier}`);
  if (mHeader.verifier !== MLDSA44_VERIFIER_ID) throw new Error(`Member 1 verifier mismatch: ${mHeader.verifier}`);

  const syncIx = getExecuteSyncMintToCheckedInstruction({
    settings: address(ms.settings),
    signers: [falconWallet, mldsaWallet],
    mint,
    destination: ata,
    vault: vault0,
    amount: MINT_AMOUNT,
    decimals: DECIMALS,
    tokenProgram: TOKEN_PROGRAM_ID,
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
    digestMode: ms.verifiedDigestMode ?? "chained",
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
  if (sizeBytes > 4096) throw new Error(`Proof tx too large: ${sizeBytes} > 4096`);

  const sim = (await rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: true, commitment: "confirmed" }).send()).value;
  if (sim.err) {
    console.error("Proof simulation FAILED:", JSON.stringify(sim.err), "\nLogs:\n" + (sim.logs ?? []).join("\n"));
    process.exit(1);
  }
  console.log("Proof pre-send simulation OK:", {
    sig,
    mint,
    ata,
    sizeBytes,
    cu: sim.unitsConsumed?.toString(),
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

  const [landed, mintInfoAfter, builderBalAfter, vaultBalAfter] = await Promise.all([
    rpc.getTransaction(sig, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "finalized" }).send(),
    rpc.getAccountInfo(mint, { encoding: "base64", commitment: "finalized" }).send(),
    rpc.getBalance(payer.address, { commitment: "finalized" }).send(),
    rpc.getBalance(vault0, { commitment: "finalized" }).send(),
  ]);
  const parsedMintAfter = parseSplMint(Uint8Array.from(Buffer.from(mintInfoAfter.value.data[0], "base64")));

  const receipt = {
    mint,
    ata,
    proofSignature: sig,
    explorer: `https://explorer.solana.com/tx/${sig}?cluster=devnet`,
    slot: landed?.slot?.toString(),
    sizeBytes,
    unitsConsumed: landed?.meta?.computeUnitsConsumed?.toString(),
    err: landed?.meta?.err,
    mintAuthority: parsedMintAfter.mintAuthority,
    freezeAuthority: parsedMintAfter.freezeAuthority,
    supply: parsedMintAfter.supply.toString(),
    decimals: parsedMintAfter.decimals,
    multisigSettings: ms.settings,
    multisigVault0: vault0,
    builderRemainingSol: Number(builderBalAfter.value) / 1e9,
    vaultRemainingSol: Number(vaultBalAfter.value) / 1e9,
  };
  writeFileSync(RECEIPT_PATH, JSON.stringify(receipt, null, 2));
  console.log("FINALIZED PROOF RECEIPT:", JSON.stringify(receipt, null, 2));
}

main().catch((e) => {
  console.error("PROOF FATAL:", e);
  process.exit(1);
});
