import { readFileSync } from "node:fs";
import {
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
  assertValidQagrvPool,
  closeAccount,
  createAtaIdempotent,
  fetchCpmmPool,
  findAta,
  getSwapBaseInputInstruction,
  QAGRV_MINT,
  QAGRV_POOL,
  quoteMinimumOut,
  syncNative,
  systemTransferInstruction,
  WSOL_MINT,
} from "./pool.ts";
import {
  buildFalconVectorInstructions,
  deriveFalconVectorAddresses,
} from "./vector.ts";

const RPC = process.env.DEVNET_RPC || "https://api.devnet.solana.com";
const KEY_PATH = (process.env.KEYS_DIR ?? "./keys") + "/quantum-challenges-devnet.json";
const FALCON_PATH = (process.env.KEYS_DIR ?? "./keys") + "/falcon512-qr-challenge2.json";
const AMOUNT_IN = 10_000_000n; // 0.01 SOL
const MIN_REQUIRED_QAGRV = 1_000n; // 0.001 QAGRV
const SLIPPAGE_BPS = 100n; // 1%
const TOPUP_LAMPORTS = 50_000_000n; // 0.05 SOL if wallet needs funding

async function sendAndConfirmV1(rpc: any, wire: string, sig: string) {
  const sent = await rpc
    .sendTransaction(wire, {
      encoding: "base64",
      skipPreflight: false,
      preflightCommitment: "confirmed",
    })
    .send();
  if (sent !== sig) throw new Error("RPC signature mismatch");
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st) {
      if (st.err) throw new Error("Transaction failed on-chain: " + JSON.stringify(st.err));
      if (st.confirmationStatus === "finalized") return;
    }
  }
  throw new Error("Timed out waiting for finalized confirmation: " + sig);
}

async function buildSignedV1(rpc: any, payer: any, instructions: any[], cuLimit: number, ladsLimit: number) {
  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  let msg: any = pipe(
    createTransactionMessage({ version: 1 as any }),
    (m: any) => setTransactionMessageFeePayerSigner(payer, m),
    (m: any) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m: any) => appendTransactionMessageInstructions(instructions, m),
  );
  msg = (kit as any).setTransactionMessageConfig(
    { computeUnitLimit: cuLimit, loadedAccountsDataSizeLimit: ladsLimit },
    msg,
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(signed);
  const wire = getBase64EncodedWireTransaction(signed);
  const sizeBytes = Buffer.from(wire, "base64").length;
  return { signed, sig, wire, sizeBytes };
}

async function main() {
  const doSend = process.argv.includes("--send");
  const doFund = process.argv.includes("--fund");
  const rpc: any = createSolanaRpc(RPC);

  const payer = await createKeyPairSignerFromBytes(
    new Uint8Array(JSON.parse(readFileSync(KEY_PATH, "utf8"))),
  );
  const fkRaw = JSON.parse(readFileSync(FALCON_PATH, "utf8"));
  const secretKey = Uint8Array.fromHex(fkRaw.secretKey);
  const publicKey = Uint8Array.fromHex(fkRaw.publicKey);
  const { vectorAccount, systemWallet } = await deriveFalconVectorAddresses(publicKey);

  const walletBal = (await rpc.getBalance(systemWallet, { commitment: "confirmed" }).send()).value;
  console.log("Builder:", payer.address);
  console.log("Vector account:", vectorAccount);
  console.log("Vector system wallet:", systemWallet, "balance:", Number(walletBal) / 1e9, "SOL");

  if (walletBal < AMOUNT_IN + 5_000_000n) {
    if (!doFund && !doSend) {
      console.log("Note: Vector wallet needs top-up before live send (current", Number(walletBal) / 1e9, "SOL). Pass --fund or --send.");
    } else {
      console.log("Funding Vector system wallet with", Number(TOPUP_LAMPORTS) / 1e9, "SOL...");
      const fundIx = systemTransferInstruction(payer.address, systemWallet, TOPUP_LAMPORTS);
      const fundTx = await buildSignedV1(rpc, payer, [fundIx], 20_000, 64 * 1024);
      await sendAndConfirmV1(rpc, fundTx.wire, fundTx.sig);
      console.log("Funded! tx:", fundTx.sig);
    }
  }

  const vecInfo = (await rpc.getAccountInfo(vectorAccount, { encoding: "base64", commitment: "confirmed" }).send()).value;
  if (!vecInfo) throw new Error("Vector account not found on devnet");
  const vecData = Uint8Array.from(Buffer.from(vecInfo.data[0], "base64"));
  const nonce = vecData.subarray(0, 32);

  const pool = await fetchCpmmPool(rpc, QAGRV_POOL);
  assertValidQagrvPool(pool);
  const quote = await quoteMinimumOut(rpc, pool, WSOL_MINT, AMOUNT_IN, SLIPPAGE_BPS);
  console.log("Quote:", {
    amountInLamports: AMOUNT_IN.toString(),
    expectedOutQagrv: quote.expectedOut.toString(),
    minimumOutQagrv: quote.minimumOut.toString(),
  });
  if (quote.minimumOut < MIN_REQUIRED_QAGRV) {
    throw new Error("Quote below required 0.001 QAGRV floor");
  }

  const wsolAta = await findAta(systemWallet, WSOL_MINT);
  const qagrvAta = await findAta(systemWallet, QAGRV_MINT);
  const currentSlot = BigInt(await rpc.getSlot({ commitment: "confirmed" }).send());

  const pre = [
    createAtaIdempotent(payer, wsolAta, systemWallet, WSOL_MINT),
    createAtaIdempotent(payer, qagrvAta, systemWallet, QAGRV_MINT),
  ];
  const inner = [
    systemTransferInstruction(systemWallet, wsolAta, AMOUNT_IN),
    syncNative(wsolAta),
    getSwapBaseInputInstruction({
      pool,
      owner: systemWallet,
      inputMint: WSOL_MINT,
      inputAccount: wsolAta,
      outputAccount: qagrvAta,
      amountIn: AMOUNT_IN,
      minimumAmountOut: quote.minimumOut,
    }),
    closeAccount(wsolAta, systemWallet, systemWallet),
  ];

  const built = buildFalconVectorInstructions({
    vectorAccount,
    systemWallet,
    nonce,
    secretKey,
    publicKey,
    feePayer: payer.address,
    validUntil: currentSlot + 160n,
    pre,
    inner,
  });

  const tx = await buildSignedV1(rpc, payer, built.instructions, 320_000, 4 * 1024 * 1024);
  console.log("Built V1 swap tx:", { signature: tx.sig, sizeBytes: tx.sizeBytes });
  if (tx.sizeBytes > 4096) throw new Error("V1 tx exceeds 4096 bytes");

  const sim = (
    await rpc
      .simulateTransaction(tx.wire, {
        encoding: "base64",
        sigVerify: true,
        commitment: "confirmed",
      })
      .send()
  ).value;

  console.log("Simulation:", {
    err: sim.err,
    unitsConsumed: sim.unitsConsumed?.toString(),
    logsCount: sim.logs?.length,
  });
  if (sim.err) {
    console.error("Simulation logs:", sim.logs);
    throw new Error("Simulation failed: " + JSON.stringify(sim.err));
  }

  if (!doSend) {
    console.log("Dry-run simulation PASSED. Re-run with --send to execute live on devnet.");
    return;
  }

  console.log("Sending live Quantum Swap V1 transaction to devnet...");
  await sendAndConfirmV1(rpc, tx.wire, tx.sig);

  const [landed, qagrvBal, builderBalAfter, walletBalAfter] = await Promise.all([
    rpc.getTransaction(tx.sig, { encoding: "base64", maxSupportedTransactionVersion: 1, commitment: "finalized" }).send(),
    rpc.getTokenAccountBalance(qagrvAta, { commitment: "finalized" }).send(),
    rpc.getBalance(payer.address, { commitment: "finalized" }).send(),
    rpc.getBalance(systemWallet, { commitment: "finalized" }).send(),
  ]);

  console.log("FINALIZED RESULT:", JSON.stringify({
    signature: tx.sig,
    explorer: `https://explorer.solana.com/tx/${tx.sig}?cluster=devnet`,
    slot: landed?.slot?.toString(),
    sizeBytes: tx.sizeBytes,
    unitsConsumed: landed?.meta?.computeUnitsConsumed?.toString(),
    feeLamports: landed?.meta?.fee?.toString(),
    err: landed?.meta?.err,
    qagrvReceivedRaw: qagrvBal.value.amount,
    qagrvReceivedUi: qagrvBal.value.uiAmountString,
    qagrvAta,
    wsolAta,
    vectorAccount,
    systemWallet,
    builderRemainingSol: Number(builderBalAfter.value) / 1e9,
    walletRemainingSol: Number(walletBalAfter.value) / 1e9,
  }, null, 2));
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
