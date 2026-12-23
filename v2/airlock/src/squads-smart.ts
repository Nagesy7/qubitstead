import {
  AccountRole,
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";

export const SQUADS_SMART_ACCOUNT_PROGRAM_ID = address("SMRTzfY6DfH5ik3TKiyLFfXexV8uSG3d2UksSCYdunG");
export const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");

// Anchor discriminators
export const CREATE_SMART_ACCOUNT_DISC = Uint8Array.from([0xc5, 0x66, 0xfd, 0xe7, 0x4d, 0x54, 0x32, 0x11]);
export const EXECUTE_TRANSACTION_SYNC_DISC = Uint8Array.from([0x2b, 0x66, 0xf8, 0x59, 0xe7, 0x61, 0x68, 0x86]);

// Permission flags: 1 = Initiate, 2 = Vote, 4 = Execute
export const PERMISSION_ALL = 7;

const enc = getAddressEncoder();
const dec = getAddressDecoder();

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export const u16LE = (n: number): Uint8Array => Uint8Array.of(n & 0xff, (n >> 8) & 0xff);
export const u32LE = (n: number): Uint8Array => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n, true);
  return out;
};
export const u64LE = (n: bigint): Uint8Array => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n, true);
  return out;
};
export const u128LE = (n: bigint): Uint8Array => {
  const out = new Uint8Array(16);
  const dv = new DataView(out.buffer);
  dv.setBigUint64(0, n & 0xffffffffffffffffn, true);
  dv.setBigUint64(8, n >> 64n, true);
  return out;
};

export async function deriveProgramConfigPda(): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: SQUADS_SMART_ACCOUNT_PROGRAM_ID,
    seeds: ["smart_account", "program_config"],
  });
  return pda;
}

export async function deriveSettingsPda(seed: bigint): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: SQUADS_SMART_ACCOUNT_PROGRAM_ID,
    seeds: ["smart_account", "settings", u128LE(seed)],
  });
  return pda;
}

export async function deriveSmartAccountVaultPda(settings: Address, accountIndex = 0): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: SQUADS_SMART_ACCOUNT_PROGRAM_ID,
    seeds: ["smart_account", enc.encode(settings) as Uint8Array, "smart_account", Uint8Array.of(accountIndex)],
  });
  return pda;
}

export interface SmartAccountProgramConfig {
  address: Address;
  smartAccountIndex: bigint;
  treasury: Address;
}

export async function fetchSmartAccountProgramConfig(rpc: any): Promise<SmartAccountProgramConfig> {
  const cfgAddr = await deriveProgramConfigPda();
  const info = (await rpc.getAccountInfo(cfgAddr, { encoding: "base64", commitment: "confirmed" }).send()).value;
  if (!info) throw new Error("Squads Smart Account program_config not found on devnet");
  const buf = Uint8Array.from(Buffer.from(info.data[0], "base64"));
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const lo = dv.getBigUint64(8, true);
  const hi = dv.getBigUint64(16, true);
  const smartAccountIndex = lo + (hi << 64n);
  const treasury = dec.decode(buf.subarray(64, 96));
  return { address: cfgAddr, smartAccountIndex, treasury };
}

export function getCreateSmartAccountInstruction(params: {
  programConfig: Address;
  treasury: Address;
  creator: Address;
  settings: Address;
  signers: { key: Address; permissions: number }[];
  threshold: number;
  timeLock?: number;
}): Instruction {
  const signerBytes = params.signers.map((s) =>
    concatBytes(enc.encode(s.key) as Uint8Array, Uint8Array.of(s.permissions)),
  );
  const data = concatBytes(
    CREATE_SMART_ACCOUNT_DISC,
    Uint8Array.of(0), // settings_authority: None (autonomous!)
    u16LE(params.threshold),
    u32LE(params.signers.length),
    ...signerBytes,
    u32LE(params.timeLock ?? 0),
    Uint8Array.of(0), // rent_collector: None
    Uint8Array.of(0), // memo: None
  );
  return {
    programAddress: SQUADS_SMART_ACCOUNT_PROGRAM_ID,
    accounts: [
      { address: params.programConfig, role: AccountRole.WRITABLE },
      { address: params.treasury, role: AccountRole.WRITABLE },
      { address: params.creator, role: AccountRole.WRITABLE_SIGNER },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
      { address: SQUADS_SMART_ACCOUNT_PROGRAM_ID, role: AccountRole.READONLY },
      { address: params.settings, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

/**
 * Build Squads Smart Account executeTransactionSync instruction that transfers
 * lamports from vault index 0 to target via System Program.
 */
export function getExecuteSyncTransferInstruction(params: {
  settings: Address;
  signers: readonly Address[]; // member wallet addresses (signers)
  vault: Address;
  target: Address;
  lamports: bigint;
  accountIndex?: number;
}): Instruction {
  const n = params.signers.length;
  // Remaining accounts after settings & program:
  // 0..n-1: signers (members)
  // n: vault (writable, not signing)
  // n+1: target (writable)
  // n+2: System Program (readonly)
  const vaultIdx = n;
  const targetIdx = n + 1;
  const sysProgIdx = n + 2;

  const transferData = concatBytes(u32LE(2), u64LE(params.lamports)); // SystemProgram::Transfer
  const compiledInstructions = concatBytes(
    Uint8Array.of(1), // 1 compiled instruction
    Uint8Array.of(sysProgIdx), // program_id_index
    Uint8Array.of(2, vaultIdx, targetIdx), // account_indexes: [vault, target]
    u16LE(transferData.length),
    transferData,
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
      { address: params.vault, role: AccountRole.WRITABLE },
      { address: params.target, role: AccountRole.WRITABLE },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
    ],
    data,
  };
}

export function getSystemTransferInstruction(from: Address, to: Address, lamports: bigint): Instruction {
  return {
    programAddress: SYSTEM_PROGRAM_ID,
    accounts: [
      { address: from, role: AccountRole.WRITABLE_SIGNER },
      { address: to, role: AccountRole.WRITABLE },
    ],
    data: concatBytes(u32LE(2), u64LE(lamports)),
  };
}
