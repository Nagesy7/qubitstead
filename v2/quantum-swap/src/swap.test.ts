import { describe, expect, test } from "bun:test";
import { falcon512 } from "@noble/post-quantum/falcon.js";
import { AccountRole, address, getAddressEncoder } from "@solana/kit";
import {
  assertValidQagrvPool,
  computeQuote,
  CPMM_PROGRAM_ID,
  decodeCpmmPool,
  getSwapBaseInputInstruction,
  QAGRV_MINT,
  QAGRV_POOL,
  SWAP_BASE_INPUT_DISC,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
  type CpmmPool,
} from "./pool.ts";
import {
  buildFalconVectorInstructions,
  computeAdvanceMessage,
  deriveFalconVectorAddresses,
  FALCON_SIG_LEN,
  getAdvanceInstruction,
  getPassthroughInstruction,
  prepareFalconPublicKey,
  signFalconVectorMessage,
  verifyFalconVectorMessage,
} from "./vector.ts";

function makeMockPool(overrides: Partial<CpmmPool> = {}): CpmmPool {
  return {
    programId: CPMM_PROGRAM_ID,
    address: QAGRV_POOL,
    ammConfig: address("5MxLgy9oPdTC3YgkiePHqr3EoCRD9uLVYRQS2ANAs7wy"),
    authority: address("7rQ1QFNosMkUCuh7Z7fPbTHvh73b68sQYdirycEzJVuw"),
    vault0: address("BQnfTWtsRNX1EvDCZ291WSnxG4dmvSsdp1xaBr5hqymU"),
    vault1: address("8axAYEqQijwDXtzGow4Ua5Gd7CDoqCt5Vkc5qg4BgyKG"),
    mint0: WSOL_MINT,
    mint1: QAGRV_MINT,
    tokenProgram0: TOKEN_PROGRAM_ID,
    tokenProgram1: TOKEN_PROGRAM_ID,
    observation: address("5Td4X6fnm6TznKBNuJSSQm33FzvfmrudEZ2CDDMsJa3Z"),
    decimals0: 9,
    decimals1: 6,
    status: 0,
    openTime: 1700000000n,
    ...overrides,
  };
}

describe("Challenge 6: Quantum Swap unit & security tests", () => {
  test("decodeCpmmPool rejects undersized buffers and decodes valid 637-byte state", () => {
    expect(() => decodeCpmmPool(CPMM_PROGRAM_ID, QAGRV_POOL, new Uint8Array(100), WSOL_MINT)).toThrow();
    const buf = new Uint8Array(637);
    const enc = getAddressEncoder();
    const p = makeMockPool();
    buf.set(enc.encode(p.ammConfig), 8);
    buf.set(enc.encode(p.vault0), 72);
    buf.set(enc.encode(p.vault1), 104);
    buf.set(enc.encode(p.mint0), 168);
    buf.set(enc.encode(p.mint1), 200);
    buf.set(enc.encode(p.tokenProgram0), 232);
    buf.set(enc.encode(p.tokenProgram1), 264);
    buf.set(enc.encode(p.observation), 296);
    buf[329] = 0;
    buf[331] = 9;
    buf[332] = 6;
    new DataView(buf.buffer).setBigUint64(373, 1700000000n, true);
    const decoded = decodeCpmmPool(CPMM_PROGRAM_ID, QAGRV_POOL, buf, p.authority);
    expect(decoded).toEqual(p);
  });

  test("assertValidQagrvPool accepts healthy pool and rejects disabled/mismatched/future pools", () => {
    const now = 1800000000n;
    expect(() => assertValidQagrvPool(makeMockPool(), now)).not.toThrow();
    expect(() => assertValidQagrvPool(makeMockPool({ status: 4 }), now)).toThrow();
    expect(() => assertValidQagrvPool(makeMockPool({ decimals1: 9 }), now)).toThrow();
    expect(() => assertValidQagrvPool(makeMockPool({ openTime: now + 10n }), now)).toThrow();
  });

  test("computeQuote calculates constant-product output with 25 bps fee and 1% slippage", () => {
    const { expectedOut, minimumOut } = computeQuote(
      17_511_040_204_395n,
      173_978_258_472n,
      2500n,
      10_000_000n,
      100n,
    );
    expect(expectedOut).toBe(99105n);
    expect(minimumOut).toBe(98113n);
    expect(minimumOut).toBeGreaterThanOrEqual(1000n);
    expect(() => computeQuote(0n, 100n, 2500n, 10n)).toThrow();
    expect(() => computeQuote(100n, 100n, 2500n, 0n)).toThrow();
  });

  test("getSwapBaseInputInstruction encodes Anchor discriminator, amounts, and 13 accounts", () => {
    const pool = makeMockPool();
    const ix = getSwapBaseInputInstruction({
      pool,
      owner: address("2WU3Z2UTj5r446Vm5LhArTqmEpX9hVr58j9Hwm7QKLEa"),
      inputMint: WSOL_MINT,
      inputAccount: address("6wnkJ5WsyR3svwb4ti3CbLYgyojLgi5i735yZjh7qY9B"),
      outputAccount: address("GdT84JvBdekttg2ehokGw2omRZkASi31wjhzfdRuvyRn"),
      amountIn: 10_000_000n,
      minimumAmountOut: 98_113n,
    });
    expect(ix.programAddress).toBe(CPMM_PROGRAM_ID);
    expect(ix.accounts?.length).toBe(13);
    expect(ix.data?.length).toBe(24);
    expect(Array.from(ix.data!.subarray(0, 8))).toEqual(Array.from(SWAP_BASE_INPUT_DISC));
    const dv = new DataView(ix.data!.buffer, ix.data!.byteOffset);
    expect(dv.getBigUint64(8, true)).toBe(10_000_000n);
    expect(dv.getBigUint64(16, true)).toBe(98_113n);
  });

  test("Falcon-512 Vector prepare, sign, verify, and tamper rejection", async () => {
    const kp1 = falcon512.keygen();
    const kp2 = falcon512.keygen();
    expect(prepareFalconPublicKey(kp1.publicKey).length).toBe(1024);
    const addrs = await deriveFalconVectorAddresses(kp1.publicKey);
    const nonce = new Uint8Array(32).fill(7);
    const pool = makeMockPool();
    const swapIx = getSwapBaseInputInstruction({
      pool,
      owner: addrs.systemWallet,
      inputMint: WSOL_MINT,
      inputAccount: address("6wnkJ5WsyR3svwb4ti3CbLYgyojLgi5i735yZjh7qY9B"),
      outputAccount: address("GdT84JvBdekttg2ehokGw2omRZkASi31wjhzfdRuvyRn"),
      amountIn: 10_000_000n,
      minimumAmountOut: 98_113n,
    });

    const built = buildFalconVectorInstructions({
      vectorAccount: addrs.vectorAccount,
      systemWallet: addrs.systemWallet,
      nonce,
      secretKey: kp1.secretKey,
      publicKey: kp1.publicKey,
      feePayer: address("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP"),
      validUntil: 500_000_000n,
      pre: [],
      inner: [swapIx],
    });

    expect(built.signature.length).toBe(FALCON_SIG_LEN);
    expect(built.instructions.length).toBe(3); // verify, advance, passthrough
    expect(verifyFalconVectorMessage(kp1.publicKey, built.message, built.signature)).toBe(true);

    // Tampered signature must fail
    const badSig = Uint8Array.from(built.signature);
    badSig[10] ^= 0xff;
    expect(verifyFalconVectorMessage(kp1.publicKey, built.message, badSig)).toBe(false);

    // Wrong message must fail
    const badMsg = Uint8Array.from(built.message);
    badMsg[0] ^= 0x01;
    expect(verifyFalconVectorMessage(kp1.publicKey, badMsg, built.signature)).toBe(false);

    // Wrong public key must fail
    expect(verifyFalconVectorMessage(kp2.publicKey, built.message, built.signature)).toBe(false);
  });

  test("Passthrough strips Vector system PDA signer role and advanceMessage detects amount tampering", async () => {
    const kp = falcon512.keygen();
    const { vectorAccount, systemWallet } = await deriveFalconVectorAddresses(kp.publicKey);
    const pool = makeMockPool();
    const ixA = getSwapBaseInputInstruction({
      pool,
      owner: systemWallet,
      inputMint: WSOL_MINT,
      inputAccount: address("6wnkJ5WsyR3svwb4ti3CbLYgyojLgi5i735yZjh7qY9B"),
      outputAccount: address("GdT84JvBdekttg2ehokGw2omRZkASi31wjhzfdRuvyRn"),
      amountIn: 10_000_000n,
      minimumAmountOut: 98_113n,
    });
    const ixB = getSwapBaseInputInstruction({
      pool,
      owner: systemWallet,
      inputMint: WSOL_MINT,
      inputAccount: address("6wnkJ5WsyR3svwb4ti3CbLYgyojLgi5i735yZjh7qY9B"),
      outputAccount: address("GdT84JvBdekttg2ehokGw2omRZkASi31wjhzfdRuvyRn"),
      amountIn: 10_000_001n,
      minimumAmountOut: 98_113n,
    });

    const passA = getPassthroughInstruction(vectorAccount, systemWallet, [ixA]);
    // Account 3 is owner (systemWallet) — must NOT be marked signer on outer Passthrough
    expect(passA.accounts![3]!.address).toBe(systemWallet);
    expect(passA.accounts![3]!.role).toBe(AccountRole.READONLY);

    const nonce = new Uint8Array(32).fill(42);
    const adv = getAdvanceInstruction(vectorAccount, 500_000_000n);
    const feePayer = address("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP");
    const msgA = computeAdvanceMessage({ pre: [], advance: adv, post: [passA], nonce, feePayer });
    const passB = getPassthroughInstruction(vectorAccount, systemWallet, [ixB]);
    const msgB = computeAdvanceMessage({ pre: [], advance: adv, post: [passB], nonce, feePayer });
    expect(Buffer.from(msgA).toString("hex")).not.toBe(Buffer.from(msgB).toString("hex"));
  });
});
