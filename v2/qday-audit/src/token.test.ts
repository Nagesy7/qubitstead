import { describe, expect, test } from "bun:test";
import { address, getAddressEncoder } from "@solana/kit";
import {
  deriveAssociatedTokenAddress,
  deriveProgramDataAddress,
  encodeMintToCheckedData,
  evaluateQDayAudit,
  getExecuteSyncMintToCheckedInstruction,
  getInitializeMint2Instruction,
  parseProgramDataHeader,
  parseSplMint,
  TOKEN_PROGRAM_ID,
} from "./token.ts";
import { EXECUTE_TRANSACTION_SYNC_DISC, SYSTEM_PROGRAM_ID } from "./squads-smart.ts";
import { FALCON_VERIFIER_ID, MLDSA44_VERIFIER_ID } from "./vector-agility.ts";

const enc = getAddressEncoder();
const VAULT = address("9WE1Hhumpa334HqX7cyjJzARDUVYaNCXtCwVAPr95QR1");
const C2_WALLET = address("2WU3Z2UTj5r446Vm5LhArTqmEpX9hVr58j9Hwm7QKLEa");
const SETTINGS = address("GTD6WmASosk8nuYndexyQRyYhTu4ADu2doWZiEiyRUtC");
const MEMBER2 = address("2kDL6SdJpJSqoTvryAKgDavoQM6VAWT1CjsMomE8F3Gr");
const C3_PROGRAM = address("7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz");
const ED25519_VERIFIER = "HDNyTFV8Z7UKeyDiYbPGtcZu6GcpnXyhVvgDJ3tdvnEM";

describe("Challenge 10 Q-Day Audit helpers", () => {
  test("derives exact ProgramData PDA for Challenge 3 program", async () => {
    const pd = await deriveProgramDataAddress(C3_PROGRAM);
    expect(pd).toBe("AdWfyZygHHkDDqZ8cMfDCej7VEVhTQHXpLrZi9L6zUnK");
  });

  test("derives deterministic ATA and encodes InitializeMint2 & MintToChecked", async () => {
    const ata = await deriveAssociatedTokenAddress(VAULT, C3_PROGRAM);
    expect(ata.length).toBeGreaterThan(32);

    const initIx = getInitializeMint2Instruction({
      mint: C3_PROGRAM,
      decimals: 6,
      mintAuthority: VAULT,
      freezeAuthority: null,
    });
    expect(initIx.programAddress).toBe(TOKEN_PROGRAM_ID);
    expect(initIx.data![0]).toBe(20);
    expect(initIx.data![1]).toBe(6);
    expect(initIx.data![34]).toBe(0); // freezeAuthority = None

    const mintData = encodeMintToCheckedData(1_000_000n, 6);
    expect(mintData.length).toBe(10);
    expect(mintData[0]).toBe(0x0e);
    expect(mintData[9]).toBe(6);
  });

  test("builds executeTransactionSync wrapping MintToChecked with exact accounts and discriminator", () => {
    const ix = getExecuteSyncMintToCheckedInstruction({
      settings: SETTINGS,
      signers: [C2_WALLET, MEMBER2],
      mint: C3_PROGRAM,
      destination: VAULT,
      vault: VAULT,
      amount: 1_000_000n,
      decimals: 6,
    });
    expect(ix.accounts![0]!.address).toBe(SETTINGS);
    expect(ix.accounts!.length).toBe(2 + 2 + 4);
    expect(ix.data!.subarray(0, 8)).toEqual(EXECUTE_TRANSACTION_SYNC_DISC);
    expect(ix.data![8]).toBe(0); // vault index 0
    expect(ix.data![9]).toBe(2); // 2 signers
  });

  test("parses SPL Mint and ProgramData headers cleanly", () => {
    const mintBuf = new Uint8Array(82);
    const dv = new DataView(mintBuf.buffer);
    dv.setUint32(0, 1, true);
    mintBuf.set(enc.encode(VAULT) as Uint8Array, 4);
    dv.setBigUint64(36, 1_000_000n, true);
    mintBuf[44] = 6;
    mintBuf[45] = 1;
    dv.setUint32(46, 0, true);
    const parsed = parseSplMint(mintBuf);
    expect(parsed.mintAuthority).toBe(VAULT);
    expect(parsed.supply).toBe(1_000_000n);
    expect(parsed.decimals).toBe(6);
    expect(parsed.isInitialized).toBe(true);
    expect(parsed.freezeAuthority).toBeNull();

    const pdBuf = new Uint8Array(45);
    const pdv = new DataView(pdBuf.buffer);
    pdv.setUint32(0, 3, true);
    pdv.setBigUint64(4, 536193868n, true);
    pdBuf[12] = 1;
    pdBuf.set(enc.encode(VAULT) as Uint8Array, 13);
    const pd = parseProgramDataHeader(pdBuf);
    expect(pd.tag).toBe(3);
    expect(pd.upgradeAuthority).toBe(VAULT);

    // System program authority treated as immutable (null)
    pdBuf.set(enc.encode(SYSTEM_PROGRAM_ID) as Uint8Array, 13);
    expect(parseProgramDataHeader(pdBuf).upgradeAuthority).toBeNull();
  });

  test("evaluateQDayAudit passes valid PQ stack and rejects classical/immutable faults", () => {
    const pqAuthorities = new Set<string>([VAULT, C2_WALLET]);
    const good = evaluateQDayAudit({
      pqAuthorities,
      mint: { mintAuthority: VAULT, supply: 1_000_000n, decimals: 6, isInitialized: true, freezeAuthority: null },
      programData: { tag: 3, slot: 1n, upgradeAuthority: VAULT },
      multisig: { threshold: 2, settingsAuthority: null, memberVerifiers: [FALCON_VERIFIER_ID, MLDSA44_VERIFIER_ID] },
    });
    expect(good.ok).toBe(true);
    expect(good.errors).toEqual([]);

    // Reject Ed25519 member
    const badMember = evaluateQDayAudit({
      pqAuthorities,
      mint: { mintAuthority: VAULT, supply: 1n, decimals: 6, isInitialized: true, freezeAuthority: null },
      programData: { tag: 3, slot: 1n, upgradeAuthority: VAULT },
      multisig: { threshold: 2, settingsAuthority: null, memberVerifiers: [FALCON_VERIFIER_ID, ED25519_VERIFIER] },
    });
    expect(badMember.ok).toBe(false);

    // Reject immutable Challenge 3 program
    const badImmutable = evaluateQDayAudit({
      pqAuthorities,
      mint: { mintAuthority: VAULT, supply: 1n, decimals: 6, isInitialized: true, freezeAuthority: null },
      programData: { tag: 3, slot: 1n, upgradeAuthority: null },
      multisig: { threshold: 2, settingsAuthority: null, memberVerifiers: [FALCON_VERIFIER_ID, MLDSA44_VERIFIER_ID] },
    });
    expect(badImmutable.ok).toBe(false);

    // Reject zero supply
    const badSupply = evaluateQDayAudit({
      pqAuthorities,
      mint: { mintAuthority: VAULT, supply: 0n, decimals: 6, isInitialized: true, freezeAuthority: null },
      programData: { tag: 3, slot: 1n, upgradeAuthority: VAULT },
      multisig: { threshold: 2, settingsAuthority: null, memberVerifiers: [FALCON_VERIFIER_ID, MLDSA44_VERIFIER_ID] },
    });
    expect(badSupply.ok).toBe(false);
  });
});
