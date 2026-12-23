import {
  AccountRole,
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit";

export const CPMM_PROGRAM_ID = address("DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb");
export const TOKEN_PROGRAM_ID = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM_ID = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
export const SYSTEM_PROGRAM_ID = address("11111111111111111111111111111111");
export const WSOL_MINT = address("So11111111111111111111111111111111111111112");
export const QAGRV_MINT = address("87Jbyo23bymo9nD9NrocFPWhjJANps77dpwtkzFQ5tU8");
export const QAGRV_POOL = address("8czgyDbMEvpe3AuPYZDTCf6RAHDDXj26vxB6igoEPRUr");

export const SWAP_BASE_INPUT_DISC = Uint8Array.from([
  0x8f, 0xbe, 0x5a, 0xda, 0xc4, 0x1e, 0x33, 0xde,
]);

export interface CpmmPool {
  programId: Address;
  address: Address;
  ammConfig: Address;
  authority: Address;
  vault0: Address;
  vault1: Address;
  mint0: Address;
  mint1: Address;
  tokenProgram0: Address;
  tokenProgram1: Address;
  observation: Address;
  decimals0: number;
  decimals1: number;
  status: number;
  openTime: bigint;
}

export function decodeCpmmPool(
  programId: Address,
  poolAddress: Address,
  data: Uint8Array,
  authority: Address,
): CpmmPool {
  if (data.length < 381) {
    throw new Error(`${poolAddress} is not a CPMM pool (${data.length} bytes)`);
  }
  const ad = getAddressDecoder();
  const at = (o: number) => ad.decode(data.subarray(o, o + 32));
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return {
    programId,
    address: poolAddress,
    ammConfig: at(8),
    authority,
    vault0: at(72),
    vault1: at(104),
    mint0: at(168),
    mint1: at(200),
    tokenProgram0: at(232),
    tokenProgram1: at(264),
    observation: at(296),
    status: data[329]!,
    decimals0: data[331]!,
    decimals1: data[332]!,
    openTime: view.getBigUint64(373, true),
  };
}

export async function cpmmAuthority(programId: Address = CPMM_PROGRAM_ID): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: programId,
    seeds: [new TextEncoder().encode("vault_and_lp_mint_auth_seed")],
  });
  return pda;
}

export async function fetchCpmmPool(rpc: any, poolAddress: Address): Promise<CpmmPool> {
  const { value } = await rpc
    .getAccountInfo(poolAddress, { encoding: "base64", commitment: "confirmed" })
    .send();
  if (!value) throw new Error(`Pool ${poolAddress} does not exist on devnet`);
  const data = Uint8Array.from(Buffer.from(value.data[0], "base64"));
  return decodeCpmmPool(value.owner, poolAddress, data, await cpmmAuthority(value.owner));
}

export function assertValidQagrvPool(pool: CpmmPool, nowSec: bigint = BigInt(Math.floor(Date.now() / 1000))) {
  const mints = [pool.mint0, pool.mint1];
  if (
    pool.address !== QAGRV_POOL ||
    pool.programId !== CPMM_PROGRAM_ID ||
    !mints.includes(WSOL_MINT) ||
    !mints.includes(QAGRV_MINT) ||
    pool.tokenProgram0 !== TOKEN_PROGRAM_ID ||
    pool.tokenProgram1 !== TOKEN_PROGRAM_ID ||
    (pool.mint0 === WSOL_MINT ? pool.decimals1 : pool.decimals0) !== 6 ||
    (pool.status & 4) !== 0 ||
    pool.openTime > nowSec
  ) {
    throw new Error("Unexpected or disabled devnet CPMM pool");
  }
}

export async function findAta(
  owner: Address,
  mint: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ID,
): Promise<Address> {
  const enc = getAddressEncoder();
  const [ata] = await getProgramDerivedAddress({
    programAddress: ATA_PROGRAM_ID,
    seeds: [enc.encode(owner), enc.encode(tokenProgram), enc.encode(mint)],
  });
  return ata;
}

export function createAtaIdempotent(
  funder: TransactionSigner,
  ata: Address,
  owner: Address,
  mint: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ID,
): Instruction {
  return {
    programAddress: ATA_PROGRAM_ID,
    accounts: [
      { address: funder.address, role: AccountRole.WRITABLE_SIGNER, signer: funder } as never,
      { address: ata, role: AccountRole.WRITABLE },
      { address: owner, role: AccountRole.READONLY },
      { address: mint, role: AccountRole.READONLY },
      { address: SYSTEM_PROGRAM_ID, role: AccountRole.READONLY },
      { address: tokenProgram, role: AccountRole.READONLY },
    ],
    data: Uint8Array.of(1),
  };
}

export function systemTransferInstruction(from: Address, to: Address, lamports: bigint): Instruction {
  const data = new Uint8Array(12);
  data[0] = 2; // SystemInstruction::Transfer
  new DataView(data.buffer).setBigUint64(4, lamports, true);
  return {
    programAddress: SYSTEM_PROGRAM_ID,
    accounts: [
      { address: from, role: AccountRole.WRITABLE_SIGNER },
      { address: to, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function syncNative(account: Address): Instruction {
  return {
    programAddress: TOKEN_PROGRAM_ID,
    accounts: [{ address: account, role: AccountRole.WRITABLE }],
    data: Uint8Array.of(17),
  };
}

export function closeAccount(account: Address, destination: Address, owner: Address): Instruction {
  return {
    programAddress: TOKEN_PROGRAM_ID,
    accounts: [
      { address: account, role: AccountRole.WRITABLE },
      { address: destination, role: AccountRole.WRITABLE },
      { address: owner, role: AccountRole.READONLY_SIGNER },
    ],
    data: Uint8Array.of(9),
  };
}

export function getSwapBaseInputInstruction(params: {
  pool: CpmmPool;
  owner: Address;
  inputMint: Address;
  inputAccount: Address;
  outputAccount: Address;
  amountIn: bigint;
  minimumAmountOut: bigint;
}): Instruction {
  const { pool } = params;
  const zeroForOne = params.inputMint === pool.mint0;
  if (!zeroForOne && params.inputMint !== pool.mint1) {
    throw new Error(`${params.inputMint} is not in pool ${pool.address}`);
  }
  const data = new Uint8Array(24);
  data.set(SWAP_BASE_INPUT_DISC, 0);
  const view = new DataView(data.buffer);
  view.setBigUint64(8, params.amountIn, true);
  view.setBigUint64(16, params.minimumAmountOut, true);
  const [inVault, outVault, inProg, outProg, inMint, outMint] = zeroForOne
    ? [pool.vault0, pool.vault1, pool.tokenProgram0, pool.tokenProgram1, pool.mint0, pool.mint1]
    : [pool.vault1, pool.vault0, pool.tokenProgram1, pool.tokenProgram0, pool.mint1, pool.mint0];
  return {
    programAddress: pool.programId,
    accounts: [
      { address: params.owner, role: AccountRole.READONLY_SIGNER },
      { address: pool.authority, role: AccountRole.READONLY },
      { address: pool.ammConfig, role: AccountRole.READONLY },
      { address: pool.address, role: AccountRole.WRITABLE },
      { address: params.inputAccount, role: AccountRole.WRITABLE },
      { address: params.outputAccount, role: AccountRole.WRITABLE },
      { address: inVault, role: AccountRole.WRITABLE },
      { address: outVault, role: AccountRole.WRITABLE },
      { address: inProg, role: AccountRole.READONLY },
      { address: outProg, role: AccountRole.READONLY },
      { address: inMint, role: AccountRole.READONLY },
      { address: outMint, role: AccountRole.READONLY },
      { address: pool.observation, role: AccountRole.WRITABLE },
    ],
    data,
  };
}

export function computeQuote(
  reserveIn: bigint,
  reserveOut: bigint,
  tradeFeeRate: bigint,
  amountIn: bigint,
  slippageBps = 100n,
): { expectedOut: bigint; minimumOut: bigint } {
  if (amountIn <= 0n) throw new Error("amountIn must be positive");
  if (reserveIn <= 0n || reserveOut <= 0n) throw new Error("Empty pool reserves");
  if (slippageBps < 0n || slippageBps >= 10_000n) throw new Error("Invalid slippageBps");
  const inAfterFee = amountIn - (amountIn * tradeFeeRate + 999_999n) / 1_000_000n;
  const expectedOut = (inAfterFee * reserveOut) / (reserveIn + inAfterFee);
  const minimumOut = (expectedOut * (10_000n - slippageBps)) / 10_000n;
  return { expectedOut, minimumOut };
}

export async function quoteMinimumOut(
  rpc: any,
  pool: CpmmPool,
  inputMint: Address,
  amountIn: bigint,
  slippageBps = 100n,
): Promise<{ expectedOut: bigint; minimumOut: bigint; reserveIn: bigint; reserveOut: bigint; tradeFeeRate: bigint }> {
  const zeroForOne = inputMint === pool.mint0;
  const bal = async (a: Address) =>
    BigInt((await rpc.getTokenAccountBalance(a, { commitment: "confirmed" }).send()).value.amount);
  const [reserveIn, reserveOut, cfg] = await Promise.all([
    zeroForOne ? bal(pool.vault0) : bal(pool.vault1),
    zeroForOne ? bal(pool.vault1) : bal(pool.vault0),
    rpc.getAccountInfo(pool.ammConfig, { encoding: "base64", commitment: "confirmed" }).send(),
  ]);
  const cfgData = cfg.value
    ? Uint8Array.from(Buffer.from(cfg.value.data[0], "base64"))
    : new Uint8Array(20);
  const tradeFeeRate = new DataView(cfgData.buffer, cfgData.byteOffset).getBigUint64(12, true);
  const { expectedOut, minimumOut } = computeQuote(reserveIn, reserveOut, tradeFeeRate, amountIn, slippageBps);
  return { expectedOut, minimumOut, reserveIn, reserveOut, tradeFeeRate };
}
