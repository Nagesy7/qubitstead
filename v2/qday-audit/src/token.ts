import {
  AccountRole,
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import {
  concatBytes,
  EXECUTE_TRANSACTION_SYNC_DISC,
  SQUADS_SMART_ACCOUNT_PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  u16LE,
  u32LE,
  u64LE,
} from "./squads-smart.ts";
import {
  FALCON_VERIFIER_ID,
  MLDSA44_VERIFIER_ID,
  XMSS_VERIFIER_ID,
} from "./vector-agility.ts";

export const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const TOKEN_2022_PROGRAM_ID = address("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
export const ASSOCIATED_TOKEN_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const BPF_LOADER_UPGRADEABLE_ID = address("BPFLoaderUpgradeab1e11111111111111111111111");

export const MINT_ACCOUNT_SIZE = 82n;

export const PQ_VERIFIERS = new Set<string>([
  FALCON_VERIFIER_ID,
  MLDSA44_VERIFIER_ID,
  XMSS_VERIFIER_ID,
]);

const enc = getAddressEncoder();
const dec = getAddressDecoder();

export async function deriveAssociatedTokenAddress(
  owner: Address,
  mint: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ID,
): Promise<Address> {
  const [ata] = await getProgramDerivedAddress({
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
    seeds: [
      enc.encode(owner) as Uint8Array,
      enc.encode(tokenProgram) as Uint8Array,
      enc.encode(mint) as Uint8Array,
    ],
  });
  return ata;
}

export async function deriveProgramDataAddress(programId: Address): Promise<Address> {
  const [pd] = await getProgramDerivedAddress({
    programAddress: BPF_LOADER_UPGRADEABLE_ID,
    seeds: [enc.encode(programId) as Uint8Array],
  });
  return pd;
}

export function getCreateAccountInstruction(params: {
  payer: Address;
  newAccount: Address;
  lamports: bigint;
  space: bigint;
  owner: Address;
}): Instruction {
  // SystemProgram::CreateAccount = 0u32, lamports: u64, space: u64, owner: Pubkey
  const data = concatBytes(
    u32LE(0),
    u64LE(params.lamports),
    u64LE(params.space),
    enc.encode(params.owner) as Uint8Array,
  );
  return {
    programAddress: SYSTEM_PROGRAM_ID,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.newAccount, role: AccountRole.WRITABLE_SIGNER },
    ],
    data,
  };
}

export function getInitializeMint2Instruction(params: {
  mint: Address;
  decimals: number;
  mintAuthority: Address;
  freezeAuthority: Address | null;
  tokenProgram?: Address;
}): Instruction {
  const freezeBytes = params.freezeAuthority
    ? concatBytes(Uint8Array.of(1), enc.encode(params.freezeAuthority) as Uint8Array)
    : Uint8Array.of(0);
  const data = concatBytes(
    Uint8Array.of(20), // InitializeMint2 = 0x14
    Uint8Array.of(params.decimals),
    enc.encode(params.mintAuthority) as Uint8Array,
    freezeBytes,
  );
  return {
    programAddress: params.tokenProgram ?? TOKEN_PROGRAM_ID,
    accounts: [{ address: params.mint, role: AccountRole.WRITABLE }],
    data,
  };
}

export function getCreateAssociatedTokenIdempotentInstruction(params: {
  payer: Address;
  ata: Address;
  owner: Address;
  mint: Address;
  tokenProgram?: Address;
}): Instruction {
  return {
    programAddress: ASSOCIATED_TOKEN_PROGRAM_ID,
    accounts: [
      { address: params.payer, role: AccountRole.WRITABLE_SIGNER },
      { address: params.ata, role: AccountRole.WRITABLE },
      { address: params.owner, role: AccountRole.READONLY },
      { address: params.mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
      { address: params.tokenProgram ?? TOKEN_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data: Uint8Array.of(1), // CreateIdempotent
  };
}

export function encodeMintToCheckedData(amount: bigint, decimals: number): Uint8Array {
  return concatBytes(Uint8Array.of(0x0e), u64LE(amount), Uint8Array.of(decimals));
}

/**
 * Build Squads Smart Account executeTransactionSync instruction that invokes
 * SPL Token MintToChecked with vault 0 as the signing mint authority.
 */
export function getExecuteSyncMintToCheckedInstruction(params: {
  settings: Address;
  signers: readonly Address[];
  mint: Address;
  destination: Address;
  vault: Address;
  amount: bigint;
  decimals: number;
  tokenProgram?: Address;
  accountIndex?: number;
}): Instruction {
  const n = params.signers.length;
  const tokenProgram = params.tokenProgram ?? TOKEN_PROGRAM_ID;

  // Remaining accounts after [settings, program]:
  // 0..n-1: signers (READONLY_SIGNER)
  // n: mint (WRITABLE)
  // n+1: destination ATA (WRITABLE)
  // n+2: vault (READONLY — Squads signs with vault PDA in CPI)
  // n+3: tokenProgram (READONLY)
  const mintIdx = n;
  const destIdx = n + 1;
  const vaultIdx = n + 2;
  const tokenProgIdx = n + 3;

  const mintData = encodeMintToCheckedData(params.amount, params.decimals);
  const compiledInstructions = concatBytes(
    Uint8Array.of(1), // 1 compiled instruction
    Uint8Array.of(tokenProgIdx), // program_id_index
    Uint8Array.of(3, mintIdx, destIdx, vaultIdx), // account_indexes: [mint, dest, authority]
    u16LE(mintData.length),
    mintData,
  );

  const data = concatBytes(
    EXECUTE_TRANSACTION_SYNC_DISC,
    Uint8Array.of(params.accountIndex ?? 0),
    Uint8Array.of(n),
    u32LE(compiledInstructions.length),
    compiledInstructions,
  );

  return {
    programAddress: SQUADS_SMART_ACCOUNT_PROGRAM_ID,
    accounts: [
      { address: params.settings, role: AccountRole.READONLY },
      { address: SQUADS_SMART_ACCOUNT_PROGRAM_ID, role: AccountRole.READONLY },
      ...params.signers.map((s) => ({ address: s, role: AccountRole.READONLY_SIGNER })),
      { address: params.mint, role: AccountRole.WRITABLE },
      { address: params.destination, role: AccountRole.WRITABLE },
      { address: params.vault, role: AccountRole.READONLY },
      { address: tokenProgram, role: AccountRole.READONLY },
    ],
    data,
  };
}

export interface ParsedMint {
  mintAuthority: Address | null;
  supply: bigint;
  decimals: number;
  isInitialized: boolean;
  freezeAuthority: Address | null;
}

export function parseSplMint(buf: Uint8Array): ParsedMint {
  if (buf.length < 82) throw new Error(`Mint account too short: ${buf.length}`);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const mintAuthTag = dv.getUint32(0, true);
  const mintAuthority = mintAuthTag === 1 ? dec.decode(buf.subarray(4, 36)) : null;
  const supply = dv.getBigUint64(36, true);
  const decimals = buf[44]!;
  const isInitialized = buf[45] === 1;
  const freezeAuthTag = dv.getUint32(46, true);
  const freezeAuthority = freezeAuthTag === 1 ? dec.decode(buf.subarray(50, 82)) : null;
  return { mintAuthority, supply, decimals, isInitialized, freezeAuthority };
}

export interface ParsedProgramData {
  tag: number;
  slot: bigint;
  upgradeAuthority: Address | null;
}

export function parseProgramDataHeader(buf: Uint8Array): ParsedProgramData {
  if (buf.length < 45) throw new Error(`ProgramData too short: ${buf.length}`);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = dv.getUint32(0, true); // 3 = ProgramData
  const slot = dv.getBigUint64(4, true);
  const hasAuth = buf[12] === 1;
  const auth = hasAuth ? dec.decode(buf.subarray(13, 45)) : null;
  // Note: System Program as authority is treated as immutable by Challenge 10 judge
  const upgradeAuthority = auth && auth !== SYSTEM_PROGRAM_ID ? auth : null;
  return { tag, slot, upgradeAuthority };
}

export interface AuditCheckInput {
  pqAuthorities: Set<string>;
  mint: ParsedMint;
  programData: ParsedProgramData;
  multisig: {
    threshold: number;
    settingsAuthority: Address | null;
    memberVerifiers: string[];
  };
}

export function evaluateQDayAudit(input: AuditCheckInput): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!input.mint.isInitialized) errors.push("Mint is not initialized");
  if (!input.mint.mintAuthority || !input.pqAuthorities.has(input.mint.mintAuthority)) {
    errors.push(`Mint authority is not a PQ authority: ${input.mint.mintAuthority}`);
  }
  if (input.mint.freezeAuthority && !input.pqAuthorities.has(input.mint.freezeAuthority)) {
    errors.push(`Freeze authority is not unset or PQ authority: ${input.mint.freezeAuthority}`);
  }
  if (input.mint.supply < 1n) {
    errors.push(`Mint supply must be >= 1, got ${input.mint.supply}`);
  }
  if (input.programData.tag !== 3) {
    errors.push(`ProgramData tag expected 3, got ${input.programData.tag}`);
  }
  if (!input.programData.upgradeAuthority || !input.pqAuthorities.has(input.programData.upgradeAuthority)) {
    errors.push(`Challenge 3 program upgrade authority is not a PQ authority: ${input.programData.upgradeAuthority}`);
  }
  if (input.multisig.threshold < 2) {
    errors.push(`Multisig threshold < 2: ${input.multisig.threshold}`);
  }
  if (input.multisig.settingsAuthority !== null) {
    errors.push(`Multisig settings authority must be unset, got ${input.multisig.settingsAuthority}`);
  }
  if (input.multisig.memberVerifiers.length < 2) {
    errors.push("Multisig must have at least 2 members");
  }
  for (let i = 0; i < input.multisig.memberVerifiers.length; i++) {
    const v = input.multisig.memberVerifiers[i]!;
    if (!PQ_VERIFIERS.has(v)) {
      errors.push(`Multisig member ${i} verifier is not PQ: ${v}`);
    }
  }
  return { ok: errors.length === 0, errors };
}
