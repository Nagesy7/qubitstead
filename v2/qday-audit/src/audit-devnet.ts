import { existsSync, readFileSync } from "node:fs";
import { address, createKeyPairSignerFromBytes, createSolanaRpc, getAddressDecoder } from "@solana/kit";
import {
  deriveAssociatedTokenAddress,
  deriveProgramDataAddress,
  evaluateQDayAudit,
  parseProgramDataHeader,
  parseSplMint,
  PQ_VERIFIERS,
  TOKEN_PROGRAM_ID,
} from "./token.ts";
import { parseVectorHeader } from "./vector-agility.ts";
import { SQUADS_SMART_ACCOUNT_PROGRAM_ID, SYSTEM_PROGRAM_ID } from "./squads-smart.ts";

const RPC = process.env.DEVNET_RPC || "https://api.devnet.solana.com";
const MULTISIG_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge8-multisig.json";
const MINT_KEY_PATH = (process.env.KEYS_DIR ?? "./keys") + "/challenge10-mint.json";
const C3_PROGRAM = address("7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz");
const dec = getAddressDecoder();

// Squads Smart Account Settings layout (Anchor 8-byte disc):
// 0..8: disc
// 8..24: seed u128
// 24..56: settings_authority Pubkey (all-zero = None)
// 56..58: threshold u16
// 58..62: time_lock u32
// 62..70: transaction_index u64
// 70..78: stale_transaction_index u64
// 78..79: arch_bump? / rent_collector Option<Pubkey> ...
// Let's decode settings_authority (24..56) and threshold (56..58) carefully.
function parseSmartAccountSettings(buf: Uint8Array) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const authBytes = buf.subarray(24, 56);
  const isZero = authBytes.every((b) => b === 0);
  const authAddr = isZero ? null : dec.decode(authBytes);
  const settingsAuthority = authAddr && authAddr !== SYSTEM_PROGRAM_ID ? authAddr : null;
  const threshold = dv.getUint16(56, true);
  const timeLock = dv.getUint32(58, true);
  return { settingsAuthority, threshold, timeLock };
}

async function main() {
  const rpc: any = createSolanaRpc(RPC);
  const ms = JSON.parse(readFileSync(MULTISIG_PATH, "utf8"));
  const fVec = address(ms.members[0].vectorAccount);
  const mVec = address(ms.members[1].vectorAccount);
  const settingsAddr = address(ms.settings);
  const vault0 = address(ms.vault0);
  const c2Wallet = address(ms.members[0].systemWallet);
  const c3Pd = await deriveProgramDataAddress(C3_PROGRAM);

  let mintAddr: ReturnType<typeof address> | null = null;
  if (existsSync(MINT_KEY_PATH)) {
    const kp = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(MINT_KEY_PATH, "utf8"))));
    mintAddr = kp.address;
  }

  const [fInfo, mInfo, sInfo, pdInfo, mintInfo] = await Promise.all([
    rpc.getAccountInfo(fVec, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getAccountInfo(mVec, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getAccountInfo(settingsAddr, { encoding: "base64", commitment: "confirmed" }).send(),
    rpc.getAccountInfo(c3Pd, { encoding: "base64", commitment: "confirmed" }).send(),
    mintAddr ? rpc.getAccountInfo(mintAddr, { encoding: "base64", commitment: "confirmed" }).send() : Promise.resolve({ value: null }),
  ]);

  const fHeader = parseVectorHeader(Uint8Array.from(Buffer.from(fInfo.value.data[0], "base64")));
  const mHeader = parseVectorHeader(Uint8Array.from(Buffer.from(mInfo.value.data[0], "base64")));
  const sParsed = parseSmartAccountSettings(Uint8Array.from(Buffer.from(sInfo.value.data[0], "base64")));
  const pdParsed = parseProgramDataHeader(Uint8Array.from(Buffer.from(pdInfo.value.data[0], "base64")));

  const mintParsed = mintInfo?.value
    ? parseSplMint(Uint8Array.from(Buffer.from(mintInfo.value.data[0], "base64")))
    : null;

  const pqAuthorities = new Set<string>([vault0, c2Wallet]);

  const report: Record<string, unknown> = {
    pqAuthorities: {
      challenge2Wallet: c2Wallet,
      challenge7Vault: vault0,
    },
    vectors: {
      member0Falcon: {
        address: fVec,
        verifier: fHeader.verifier,
        isPQ: PQ_VERIFIERS.has(fHeader.verifier),
        initialized: !fHeader.nonce.every((b) => b === 0),
      },
      member1Mldsa44: {
        address: mVec,
        verifier: mHeader.verifier,
        isPQ: PQ_VERIFIERS.has(mHeader.verifier),
        initialized: !mHeader.nonce.every((b) => b === 0),
      },
    },
    multisig: {
      settings: settingsAddr,
      ownerMatchesSquads: sInfo.value.owner === SQUADS_SMART_ACCOUNT_PROGRAM_ID,
      vault0,
      threshold: sParsed.threshold,
      timeLock: sParsed.timeLock,
      settingsAuthority: sParsed.settingsAuthority,
    },
    challenge3Program: {
      programId: C3_PROGRAM,
      programData: c3Pd,
      upgradeAuthority: pdParsed.upgradeAuthority,
      isPQ: pdParsed.upgradeAuthority ? pqAuthorities.has(pdParsed.upgradeAuthority) : false,
    },
    challenge10Mint: mintAddr
      ? {
          mint: mintAddr,
          ata: await deriveAssociatedTokenAddress(vault0, mintAddr, TOKEN_PROGRAM_ID),
          owner: mintInfo?.value?.owner ?? null,
          parsed: mintParsed
            ? {
                ...mintParsed,
                supply: mintParsed.supply.toString(),
              }
            : null,
        }
      : null,
  };

  if (mintParsed) {
    report.auditResult = evaluateQDayAudit({
      pqAuthorities,
      mint: mintParsed,
      programData: pdParsed,
      multisig: {
        threshold: sParsed.threshold,
        settingsAuthority: sParsed.settingsAuthority,
        memberVerifiers: [fHeader.verifier, mHeader.verifier],
      },
    });
  } else {
    report.auditResult = { ok: false, errors: ["Mint not created yet"] };
  }

  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error("AUDIT FATAL:", e);
  process.exit(1);
});
