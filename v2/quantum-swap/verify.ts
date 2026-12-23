
import { createSolanaRpc, address } from "@solana/kit";
import { writeFileSync } from "node:fs";

const rpc: any = createSolanaRpc("https://api.devnet.solana.com");
const sig = "2KLdEL16kk3NHnmrWfq5H2xQjcW3fBZ7gyw8Um3t29S3aGMVYSa9QBm9NL1BJEBpfSqePMqqb8pHYVE2ioXyi92E";
const wsolAta = address("6wnkJ5WsyR3svwb4ti3CbLYgyojLgi5i735yZjh7qY9B");
const qagrvAta = address("GdT84JvBdekttg2ehokGw2omRZkASi31wjhzfdRuvyRn");

const [tx, wsolInfo, qagrvBal] = await Promise.all([
  rpc.getTransaction(sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: "finalized" }).send(),
  rpc.getAccountInfo(wsolAta, { encoding: "base64", commitment: "finalized" }).send(),
  rpc.getTokenAccountBalance(qagrvAta, { commitment: "finalized" }).send(),
]);

const innerProgs = (tx.meta.innerInstructions || []).flatMap((g: any) => g.instructions.map((ix: any) => ix.programId));
const hasRaydiumCpmm = innerProgs.includes("DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb");
const hasFalconVerifier = tx.transaction.message.instructions.some((ix: any) => ix.programId === "BaBGKiGZxNxfSfeRTFHyYWh15m11bqEj4Dj6eRhhFqfU");
const hasVector = tx.transaction.message.instructions.some((ix: any) => ix.programId === "DbtwJUKgyCDmYds6k1137Pq28hX9g12LtfCWLkDHAzib");

const summary = {
  signature: sig,
  slot: tx.slot.toString(),
  version: tx.version,
  err: tx.meta.err,
  computeUnitsConsumed: tx.meta.computeUnitsConsumed.toString(),
  fee: tx.meta.fee.toString(),
  hasFalconVerifier,
  hasVector,
  hasRaydiumCpmm,
  wsolAtaClosed: wsolInfo.value === null,
  qagrvBalanceRaw: qagrvBal.value.amount,
  qagrvBalanceUi: qagrvBal.value.uiAmountString,
};
writeFileSync("./receipt-06-swap.json", JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
