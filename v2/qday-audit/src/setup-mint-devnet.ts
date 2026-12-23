import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import {
  deriveAssociatedTokenAddress,
  getCreateAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMint2Instruction,
  MINT_ACCOUNT_SIZE,
  TOKEN_PROGRAM_ID,
} from "./token.ts";

const RPC = process.env.DEVNET_RPC || "https://api.devnet.solana.com";
const PAYER_PATH = (process.env.KEYS_DIR ?? "./keys") + "/quantum-challenges-devnet.json";
const MULTISIG_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge8-multisig.json";
const MINT_KEY_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge10-mint.json";
const DECIMALS = 6;

async function loadOrCreateMintKeypair(dryRun: boolean) {
  if (existsSync(MINT_KEY_PATH)) {
    const bytes = new Uint8Array(JSON.parse(readFileSync(MINT_KEY_PATH, "utf8")));
    return createKeyPairSignerFromBytes(bytes);
  }
  const kp = await generateKeyPairSigner();
  if (!dryRun) {
    // Export 64-byte Solana CLI keypair format [32-byte private || 32-byte public]
    const privJwk = await crypto.subtle.exportKey("jwk", kp.keyPair.privateKey);
    const pubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.keyPair.publicKey));
    const privRaw = Buffer.from(privJwk.d!, "base64url");
    const full = new Uint8Array(64);
    full.set(privRaw, 0);
    full.set(pubRaw, 32);
    writeFileSync(MINT_KEY_PATH, JSON.stringify(Array.from(full)));
    chmodSync(MINT_KEY_PATH, 0o600);
    console.log("Saved new devnet mint keypair (mode 600):", MINT_KEY_PATH, "->", kp.address);
  }
  return kp;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const rpc: any = createSolanaRpc(RPC);
  const payer = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(PAYER_PATH, "utf8"))));
  const ms = JSON.parse(readFileSync(MULTISIG_PATH, "utf8"));
  const vault0 = address(ms.vault0);

  const mintSigner = await loadOrCreateMintKeypair(dryRun);
  const ata = await deriveAssociatedTokenAddress(vault0, mintSigner.address, TOKEN_PROGRAM_ID);

  const existing = (await rpc.getAccountInfo(mintSigner.address, { encoding: "base64", commitment: "confirmed" }).send()).value;
  if (existing) {
    console.log("Mint already exists on devnet:", mintSigner.address, "ATA:", ata);
    return;
  }

  const rent = await rpc.getMinimumBalanceForRentExemption(MINT_ACCOUNT_SIZE).send();
  const instructions = [
    getCreateAccountInstruction({
      payer: payer.address,
      newAccount: mintSigner.address,
      lamports: rent,
      space: MINT_ACCOUNT_SIZE,
      owner: TOKEN_PROGRAM_ID,
    }),
    getInitializeMint2Instruction({
      mint: mintSigner.address,
      decimals: DECIMALS,
      mintAuthority: vault0,
      freezeAuthority: null,
      tokenProgram: TOKEN_PROGRAM_ID,
    }),
    getCreateAssociatedTokenIdempotentInstruction({
      payer: payer.address,
      ata,
      owner: vault0,
      mint: mintSigner.address,
      tokenProgram: TOKEN_PROGRAM_ID,
    }),
  ];

  // Attach mintSigner to instruction accounts so signTransactionMessageWithSigners signs with it
  instructions[0] = {
    ...instructions[0]!,
    accounts: [
      { address: payer.address, role: 3, signer: payer } as any,
      { address: mintSigner.address, role: 3, signer: mintSigner } as any,
    ],
  };

  const { value: bh } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(bh, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const signed = await signTransactionMessageWithSigners(msg);
  const sig = getSignatureFromTransaction(signed);
  const wire = getBase64EncodedWireTransaction(signed);

  const sim = (await rpc.simulateTransaction(wire, { encoding: "base64", sigVerify: true, commitment: "confirmed" }).send()).value;
  if (sim.err) {
    console.error("Setup simulation FAILED:", JSON.stringify(sim.err), "\nLogs:\n" + (sim.logs ?? []).join("\n"));
    process.exit(1);
  }
  console.log("Setup simulation OK:", {
    sig,
    mint: mintSigner.address,
    ata,
    mintAuthority: vault0,
    freezeAuthority: null,
    cu: sim.unitsConsumed?.toString(),
  });

  if (dryRun) {
    console.log("Dry-run complete.");
    return;
  }

  await rpc.sendTransaction(wire, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }).send();
  console.log("Broadcast setup tx:", sig);

  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st) {
      if (st.err) throw new Error("Setup tx failed: " + JSON.stringify(st.err));
      if (st.confirmationStatus === "finalized") break;
    }
  }
  console.log("FINALIZED SETUP:", { sig, mint: mintSigner.address, ata });
}

main().catch((e) => {
  console.error("SETUP FATAL:", e);
  process.exit(1);
});
