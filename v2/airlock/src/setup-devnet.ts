import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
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
  type Address,
} from "@solana/kit";
import * as kit from "@solana/kit";
import { SecretKey as XmssSecretKey } from "../vendor/solana-xmss/packages/xmss/src/hazmat.ts";
import {
  deriveSettingsPda,
  deriveSmartAccountVaultPda,
  fetchSmartAccountProgramConfig,
  getCreateSmartAccountInstruction,
  getExecuteSyncTransferInstruction,
  getSystemTransferInstruction,
  PERMISSION_ALL,
} from "./squads-smart.ts";
import {
  buildFalconXmssAirlockInstructions,
  deriveFalconVectorAddresses,
  deriveXmssVectorAddresses,
  getInitializeXmssInstruction,
} from "./vector-multi.ts";

const RPC = process.env.DEVNET_RPC || "https://api.devnet.solana.com";
const PAYER_PATH = (process.env.KEYS_DIR ?? "./keys") + "/quantum-challenges-devnet.json";
const FALCON_PATH = (process.env.KEYS_DIR ?? "./keys") + "/falcon512-qr-challenge2.json";
const XMSS_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge7-xmss.json";
const MULTISIG_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge7-multisig.json";
const VAULT_FUND_LAMPORTS = 20_000_000n; // 0.02 SOL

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

async function sendAndConfirm(rpc: any, wire: string, sig: string) {
  const sent = await rpc
    .sendTransaction(wire, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" })
    .send();
  if (sent !== sig) throw new Error("RPC signature mismatch");
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const st = (await rpc.getSignatureStatuses([sig]).send()).value[0];
    if (st) {
      if (st.err) throw new Error("Tx failed: " + JSON.stringify(st.err));
      if (st.confirmationStatus === "finalized") return;
    }
  }
  throw new Error("Timed out waiting for finalized: " + sig);
}

async function main() {
  const rpc: any = createSolanaRpc(RPC);
  const payer = await createKeyPairSignerFromBytes(
    new Uint8Array(JSON.parse(readFileSync(PAYER_PATH, "utf8"))),
  );

  // 1. Load existing Falcon-512 Vector wallet
  const fkRaw = JSON.parse(readFileSync(FALCON_PATH, "utf8"));
  const falconSecretKey = Uint8Array.fromHex(fkRaw.secretKey);
  const falconPublicKey = Uint8Array.fromHex(fkRaw.publicKey);
  const falconAddrs = await deriveFalconVectorAddresses(falconPublicKey);
  console.log("Builder:", payer.address);
  console.log("Falcon Vector:", falconAddrs.vectorAccount, "Wallet:", falconAddrs.systemWallet);

  // 2. Load or generate XMSS keypair
  let xmssData: any;
  let xmssSecretKey: XmssSecretKey;
  if (existsSync(XMSS_PATH)) {
    xmssData = JSON.parse(readFileSync(XMSS_PATH, "utf8"));
    xmssSecretKey = XmssSecretKey.fromSecrets(
      Uint8Array.fromHex(xmssData.secretsHex),
      Uint8Array.fromHex(xmssData.parameterHex),
    );
  } else {
    xmssSecretKey = XmssSecretKey.generate((b) => crypto.getRandomValues(b));
    const vkBytes = xmssSecretKey.verifyingKey().toBytes();
    const xAddrs = await deriveXmssVectorAddresses(vkBytes);
    xmssData = {
      scheme: "xmss-256",
      secretsHex: Buffer.from(xmssSecretKey.secrets).toString("hex"),
      parameterHex: Buffer.from(xmssSecretKey.parameter).toString("hex"),
      verifyingKeyHex: Buffer.from(vkBytes).toString("hex"),
      nextLeaf: 0,
      vectorAccount: xAddrs.vectorAccount,
      systemWallet: xAddrs.systemWallet,
    };
    writeFileSync(XMSS_PATH, JSON.stringify(xmssData, null, 2));
    chmodSync(XMSS_PATH, 0o600);
    console.log("Generated new XMSS keypair ->", XMSS_PATH);
  }
  const xmssVkBytes = Uint8Array.fromHex(xmssData.verifyingKeyHex);
  const xmssAddrs = await deriveXmssVectorAddresses(xmssVkBytes);
  console.log("XMSS Vector:", xmssAddrs.vectorAccount, "Wallet:", xmssAddrs.systemWallet);

  // 3. Initialize XMSS Vector account on devnet if needed
  let xmssInitTx: string | null = xmssData.initTx ?? null;
  const xmssInfo = (await rpc.getAccountInfo(xmssAddrs.vectorAccount, { encoding: "base64", commitment: "confirmed" }).send()).value;
  if (!xmssInfo) {
    console.log("Initializing XMSS Vector account on devnet...");
    const initIx = getInitializeXmssInstruction({
      payer: payer.address,
      vectorAccount: xmssAddrs.vectorAccount,
      verifyingKeyBytes: xmssVkBytes,
    });
    const tx = await buildSignedV1(rpc, payer, [initIx], 50_000, 128 * 1024);
    await sendAndConfirm(rpc, tx.wire, tx.sig);
    xmssInitTx = tx.sig;
    xmssData.initTx = xmssInitTx;
    writeFileSync(XMSS_PATH, JSON.stringify(xmssData, null, 2));
    chmodSync(XMSS_PATH, 0o600);
    console.log("XMSS Vector initialized! tx:", xmssInitTx);
  } else {
    console.log("XMSS Vector account already exists on devnet (len=" + Buffer.from(xmssInfo.data[0], "base64").length + ")");
  }

  // 4. Create autonomous 2-of-2 Squads Smart Account if needed
  let multisigData: any = existsSync(MULTISIG_PATH) ? JSON.parse(readFileSync(MULTISIG_PATH, "utf8")) : null;
  if (!multisigData) {
    console.log("Creating autonomous 2-of-2 Squads Smart Account (Falcon-512 + XMSS) on devnet...");
    // Retry up to 3 times in case smart_account_index advances concurrently on devnet
    for (let attempt = 0; attempt < 3; attempt++) {
      const cfg = await fetchSmartAccountProgramConfig(rpc);
      const nextSeed = cfg.smartAccountIndex + 1n;
      const settings = await deriveSettingsPda(nextSeed);
      const vault0 = await deriveSmartAccountVaultPda(settings, 0);
      const createIx = getCreateSmartAccountInstruction({
        programConfig: cfg.address,
        treasury: cfg.treasury,
        creator: payer.address,
        settings,
        signers: [
          { key: falconAddrs.systemWallet, permissions: PERMISSION_ALL },
          { key: xmssAddrs.systemWallet, permissions: PERMISSION_ALL },
        ],
        threshold: 2,
        timeLock: 0,
      });
      const fundVaultIx = getSystemTransferInstruction(payer.address, vault0, VAULT_FUND_LAMPORTS);
      const tx = await buildSignedV1(rpc, payer, [createIx, fundVaultIx], 150_000, 4 * 1024 * 1024);
      try {
        await sendAndConfirm(rpc, tx.wire, tx.sig);
        multisigData = {
          program: "SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG",
          seed: nextSeed.toString(),
          settings,
          vault0,
          threshold: 2,
          timeLock: 0,
          settingsAuthority: null,
          members: [
            { scheme: "falcon512", vectorAccount: falconAddrs.vectorAccount, systemWallet: falconAddrs.systemWallet, permissions: PERMISSION_ALL },
            { scheme: "xmss", vectorAccount: xmssAddrs.vectorAccount, systemWallet: xmssAddrs.systemWallet, permissions: PERMISSION_ALL },
          ],
          createAndFundTx: tx.sig,
          initialVaultLamports: VAULT_FUND_LAMPORTS.toString(),
        };
        writeFileSync(MULTISIG_PATH, JSON.stringify(multisigData, null, 2));
        chmodSync(MULTISIG_PATH, 0o600);
        console.log("Created & funded Smart Account! tx:", tx.sig, "settings:", settings, "vault0:", vault0);
        break;
      } catch (e: any) {
        console.warn("Attempt", attempt + 1, "failed:", e?.message ?? e);
        if (attempt === 2) throw e;
      }
    }
  } else {
    console.log("Multisig already exists:", multisigData.settings, "vault0:", multisigData.vault0);
  }

  // 5. Simulate the full 2,428-byte Falcon-512 + XMSS executeTransactionSync V1 transfer on live devnet!
  const [fInfo, xInfo, vaultBal, builderBal] = await Promise.all([
    rpc.getAccountInfo(falconAddrs.vectorAccount, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getAccountInfo(xmssAddrs.vectorAccount, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getBalance(address(multisigData.vault0), { commitment: "confirmed" }).send(),
    rpc.getBalance(payer.address, { commitment: "confirmed" }).send(),
  ]);
  const fNonce = Uint8Array.from(Buffer.from(fInfo.value.data[0], "base64")).subarray(0, 32);
  const xBuf = Uint8Array.from(Buffer.from(xInfo.value.data[0], "base64"));
  const xNonce = xBuf.subarray(0, 32);
  const onChainLeaf = new DataView(xBuf.buffer, xBuf.byteOffset + 112 + 41, 4).getUint32(0, true);
  console.log("On-chain XMSS leaf:", onChainLeaf, "Vault0 SOL:", Number(vaultBal.value) / 1e9, "Builder SOL:", Number(builderBal.value) / 1e9);

  const syncIx = getExecuteSyncTransferInstruction({
    settings: address(multisigData.settings),
    signers: [falconAddrs.systemWallet, xmssAddrs.systemWallet],
    vault: address(multisigData.vault0),
    target: payer.address, // dummy target for simulation only (never broadcast)
    lamports: 1_000_000n,
  });

  // Test both digest modes via simulateTransaction (no state mutated on-chain)
  for (const digestMode of ["chained", "flat"] as const) {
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
        leaf: onChainLeaf,
      },
      feePayer: payer.address,
      validUntil: 18446744073709551615n,
      inner: [syncIx],
      digestMode,
    });
    const tx = await buildSignedV1(rpc, payer, built.instructions, 320_000, 4 * 1024 * 1024);
    const sim = (await rpc.simulateTransaction(tx.wire, { encoding: "base64", sigVerify: true, commitment: "confirmed" }).send()).value;
    console.log(`SIMULATION [${digestMode}]: sizeBytes=${tx.sizeBytes} err=${JSON.stringify(sim.err)} cu=${sim.unitsConsumed?.toString()}`);
    if (!sim.err) {
      multisigData.verifiedDigestMode = digestMode;
      multisigData.simulatedWireBytes = tx.sizeBytes;
      multisigData.simulatedCu = sim.unitsConsumed?.toString();
      writeFileSync(MULTISIG_PATH, JSON.stringify(multisigData, null, 2));
      chmodSync(MULTISIG_PATH, 0o600);
      console.log("SUCCESS! Live devnet simulation passed with digestMode =", digestMode);
      break;
    } else {
      console.log("  logs:", sim.logs?.slice(-6));
    }
  }
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
