//! Solana Quantum Readiness Challenge 5 - The Heavy Key.
//!
//! ML-DSA-44 (FIPS 204, pure, empty context, SHAKE128/256) signature verifier
//! with a prepared on-chain key account at PDA ["mldsa", sha256(publicKey)].
//!
//! Instructions (Anchor-style 8-byte discriminators, raw little-endian args):
//!   prove(nonce: [u8; 32])                            -> return data sha256(nonce || OWNER)
//!   init(public_key: [u8; 1312])                      accounts: payer(s,w), key_account(w), system
//!   extend()                                          accounts: key_account(w)
//!   verify(message: [u8; 32], signature: [u8; 2420])  accounts: key_account(r)
//!
//! Devnet only. solana-ml-dsa and this program are unaudited.
#![no_std]

use pinocchio::{
    AccountView, Address, ProgramResult, Resize,
    cpi::{Seed, Signer, set_return_data},
    error::ProgramError,
    sysvars::{Sysvar, rent::Rent},
};
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};
use solana_ml_dsa::ml_dsa_44::{
    PreparedPoly, PreparedVerifyingKey, Signature, VerifyingKey,
};

pinocchio::program_entrypoint!(process_instruction, 4);
pinocchio::no_allocator!();
pinocchio::nostd_panic_handler!();

/// The builder key that passed Challenge 1; `prove` binds the program to it.
pub const OWNER: Address = Address::from_str_const("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP");

/// sha256("global:prove")[..8]
pub const PROVE: [u8; 8] = [0x34, 0xf6, 0x1a, 0xa1, 0xd3, 0xaa, 0x56, 0xd7];
/// sha256("global:verify")[..8]
pub const VERIFY: [u8; 8] = [0x85, 0xa1, 0x8d, 0x30, 0x78, 0xc6, 0x58, 0x96];
/// sha256("global:init")[..8]
pub const INIT: [u8; 8] = [0xdc, 0x3b, 0xcf, 0xec, 0x6c, 0xfa, 0x2f, 0x64];
/// sha256("global:extend")[..8]
pub const EXTEND: [u8; 8] = [0xe4, 0x7f, 0x00, 0x01, 0xf7, 0x9a, 0x12, 0x38];

pub const PUBLIC_KEY_LEN: usize = VerifyingKey::<false>::BYTE_LEN; // 1,312
pub const SIGNATURE_LEN: usize = Signature::BYTE_LEN; // 2,420
pub const PREPARED_KEY_LEN: usize = PreparedVerifyingKey::<false>::BYTE_LEN; // 20,544
pub const POLY_LEN: usize = 1024;
pub const NUM_POLYS: usize = 20;

/// Account layout (21,864 bytes, 8-byte aligned):
///   0..4     magic = b"MLD4"
///   4        state (1 = preparing, 2 = ready)
///   5        polys_done (0..=20)
///   6..8     reserved (0)
///   8..1320  public_key [u8; 1312]
///   1320..21864 prepared_key [u8; 20544]
pub const MAGIC: [u8; 4] = *b"MLD4";
pub const STATE_PREPARING: u8 = 1;
pub const STATE_READY: u8 = 2;
pub const PK_OFFSET: usize = 8;
pub const PREPARED_OFFSET: usize = PK_OFFSET + PUBLIC_KEY_LEN; // 1,320 (8-byte aligned)
pub const KEY_ACCOUNT_LEN: usize = PREPARED_OFFSET + PREPARED_KEY_LEN; // 21,864

pub const CHUNK_SIZE_1: usize = 10_240;
pub const CHUNK_SIZE_2: usize = 20_480;
pub const POLYS_AFTER_INIT: usize = 8;
pub const POLYS_AFTER_EXTEND_1: usize = 18;

#[repr(u32)]
pub enum HeavyKeyError {
    AlreadyRegistered = 1,
    BadSignature = 2,
    BadKeyAccount = 3,
}

impl From<HeavyKeyError> for ProgramError {
    #[inline(always)]
    fn from(e: HeavyKeyError) -> Self {
        ProgramError::Custom(e as u32)
    }
}

#[inline(always)]
fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut out = [0u8; 32];
    #[cfg(target_os = "solana")]
    unsafe {
        pinocchio::syscalls::sol_sha256(
            parts.as_ptr() as *const u8,
            parts.len() as u64,
            out.as_mut_ptr(),
        );
    }
    #[cfg(not(target_os = "solana"))]
    {
        let _ = parts;
        unreachable!("sol_sha256 is only available on chain");
    }
    out
}

#[inline(never)]
fn prepare_poly_range(
    pk_bytes: &[u8; PUBLIC_KEY_LEN],
    prepared_area: &mut [u8],
    start: usize,
    end: usize,
) -> ProgramResult {
    let vk = VerifyingKey::<false>::ref_from_bytes(pk_bytes)
        .map_err(|_| ProgramError::from(HeavyKeyError::BadKeyAccount))?;
    let mut i = start;
    while i < end {
        let off = i * POLY_LEN;
        let dst = &mut prepared_area[off..off + POLY_LEN];
        let mut poly = PreparedPoly::ZERO;
        vk.prepare_poly_into(i, &mut poly)
            .map_err(|_| ProgramError::from(HeavyKeyError::BadKeyAccount))?;
        dst.copy_from_slice(poly.as_bytes());
        i += 1;
    }
    Ok(())
}

#[inline(never)]
fn write_tr(pk_bytes: &[u8; PUBLIC_KEY_LEN], tr_dst: &mut [u8]) -> ProgramResult {
    let vk = VerifyingKey::<false>::ref_from_bytes(pk_bytes)
        .map_err(|_| ProgramError::from(HeavyKeyError::BadKeyAccount))?;
    let tr = vk.public_key_hash();
    tr_dst.copy_from_slice(&tr);
    Ok(())
}

#[inline(never)]
fn verify_prepared(
    prepared_bytes: &[u8],
    message: &[u8; 32],
    sig_bytes: &[u8; SIGNATURE_LEN],
) -> ProgramResult {
    let pvk = PreparedVerifyingKey::<false>::ref_from_bytes(prepared_bytes)
        .map_err(|_| ProgramError::from(HeavyKeyError::BadKeyAccount))?;
    let sig = Signature::ref_from_bytes(sig_bytes)
        .map_err(|_| ProgramError::from(HeavyKeyError::BadSignature))?;
    pvk.verify(message, sig)
        .map_err(|_| ProgramError::from(HeavyKeyError::BadSignature))
}

pub fn process_instruction(
    program_id: &Address,
    accounts: &mut [AccountView],
    data: &[u8],
) -> ProgramResult {
    let Some((disc, args)) = data.split_first_chunk::<8>() else {
        return Err(ProgramError::InvalidInstructionData);
    };
    match *disc {
        VERIFY => verify(program_id, accounts, args),
        PROVE => prove(args),
        INIT => init(program_id, accounts, args),
        EXTEND => extend(program_id, accounts, args),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn prove(args: &[u8]) -> ProgramResult {
    if args.len() != 32 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let digest = sha256(&[args, OWNER.as_ref()]);
    set_return_data(&digest);
    Ok(())
}

fn init(program_id: &Address, accounts: &mut [AccountView], args: &[u8]) -> ProgramResult {
    let pk_bytes: &[u8; PUBLIC_KEY_LEN] = args
        .try_into()
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    let [payer, key_account, system_program, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !payer.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if !payer.is_writable() || !key_account.is_writable() {
        return Err(ProgramError::InvalidArgument);
    }
    if system_program.address() != &pinocchio_system::ID {
        return Err(ProgramError::IncorrectProgramId);
    }

    let pk_hash = sha256(&[pk_bytes]);
    let (expected_pda, bump) = Address::find_program_address(&[b"mldsa", &pk_hash], program_id);
    if key_account.address() != &expected_pda {
        return Err(ProgramError::InvalidSeeds);
    }
    if key_account.owned_by(program_id) {
        return Err(HeavyKeyError::AlreadyRegistered.into());
    }
    if !key_account.owned_by(&pinocchio_system::ID) || key_account.data_len() != 0 {
        return Err(HeavyKeyError::BadKeyAccount.into());
    }

    // Pay full rent-exempt minimum for final 21,864-byte size upfront so extend needs no CPI.
    let required_lamports = Rent::get()?.try_minimum_balance(KEY_ACCOUNT_LEN)?;
    let bump_slice = [bump];
    let seeds = [
        Seed::from(b"mldsa".as_slice()),
        Seed::from(pk_hash.as_slice()),
        Seed::from(bump_slice.as_slice()),
    ];
    let signer = [Signer::from(&seeds)];

    let current_lamports = key_account.lamports();
    if current_lamports == 0 {
        CreateAccount {
            from: payer,
            to: key_account,
            lamports: required_lamports,
            space: CHUNK_SIZE_1 as u64,
            owner: program_id,
        }
        .invoke_signed(&signer)?;
    } else {
        if current_lamports < required_lamports {
            Transfer {
                from: payer,
                to: key_account,
                lamports: required_lamports - current_lamports,
            }
            .invoke()?;
        }
        Allocate {
            account: key_account,
            space: CHUNK_SIZE_1 as u64,
        }
        .invoke_signed(&signer)?;
        Assign {
            account: key_account,
            owner: program_id,
        }
        .invoke_signed(&signer)?;
    }

    let mut data = key_account.try_borrow_mut()?;
    data[0..4].copy_from_slice(&MAGIC);
    data[4] = STATE_PREPARING;
    data[5] = 0;
    data[6] = 0;
    data[7] = 0;
    data[PK_OFFSET..PREPARED_OFFSET].copy_from_slice(pk_bytes);

    prepare_poly_range(pk_bytes, &mut data[PREPARED_OFFSET..], 0, POLYS_AFTER_INIT)?;
    data[5] = POLYS_AFTER_INIT as u8;
    Ok(())
}

fn extend(program_id: &Address, accounts: &mut [AccountView], args: &[u8]) -> ProgramResult {
    if !args.is_empty() {
        return Err(ProgramError::InvalidInstructionData);
    }
    let [key_account, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !key_account.is_writable() || !key_account.owned_by(program_id) || key_account.executable() {
        return Err(HeavyKeyError::BadKeyAccount.into());
    }

    let (cur_len, state, polys_done) = {
        let data = key_account.try_borrow()?;
        if data.len() < CHUNK_SIZE_1 || data[0..4] != MAGIC {
            return Err(HeavyKeyError::BadKeyAccount.into());
        }
        (data.len(), data[4], data[5] as usize)
    };

    if state != STATE_PREPARING {
        return Err(HeavyKeyError::BadKeyAccount.into());
    }

    if cur_len == CHUNK_SIZE_1 && polys_done == POLYS_AFTER_INIT {
        key_account.resize(CHUNK_SIZE_2)?;
        let mut data = key_account.try_borrow_mut()?;
        let (head, prepared_area) = data.split_at_mut(PREPARED_OFFSET);
        let pk_bytes: &[u8; PUBLIC_KEY_LEN] = head[PK_OFFSET..PREPARED_OFFSET]
            .try_into()
            .map_err(|_| ProgramError::from(HeavyKeyError::BadKeyAccount))?;
        prepare_poly_range(pk_bytes, prepared_area, POLYS_AFTER_INIT, POLYS_AFTER_EXTEND_1)?;
        head[5] = POLYS_AFTER_EXTEND_1 as u8;
        Ok(())
    } else if cur_len == CHUNK_SIZE_2 && polys_done == POLYS_AFTER_EXTEND_1 {
        key_account.resize(KEY_ACCOUNT_LEN)?;
        let mut data = key_account.try_borrow_mut()?;
        let (head, prepared_area) = data.split_at_mut(PREPARED_OFFSET);
        let pk_bytes: &[u8; PUBLIC_KEY_LEN] = head[PK_OFFSET..PREPARED_OFFSET]
            .try_into()
            .map_err(|_| ProgramError::from(HeavyKeyError::BadKeyAccount))?;
        prepare_poly_range(pk_bytes, prepared_area, POLYS_AFTER_EXTEND_1, NUM_POLYS)?;
        write_tr(
            pk_bytes,
            &mut prepared_area[PreparedVerifyingKey::<false>::PUBLIC_KEY_HASH_OFFSET..PREPARED_KEY_LEN],
        )?;
        head[5] = NUM_POLYS as u8;
        head[4] = STATE_READY;
        Ok(())
    } else {
        Err(HeavyKeyError::BadKeyAccount.into())
    }
}

fn verify(program_id: &Address, accounts: &mut [AccountView], args: &[u8]) -> ProgramResult {
    if args.len() != 32 + SIGNATURE_LEN {
        return Err(ProgramError::InvalidInstructionData);
    }
    let [key_account, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !key_account.owned_by(program_id) || key_account.executable() {
        return Err(HeavyKeyError::BadKeyAccount.into());
    }
    let data = key_account.try_borrow()?;
    if data.len() != KEY_ACCOUNT_LEN || data[0..4] != MAGIC || data[4] != STATE_READY {
        return Err(HeavyKeyError::BadKeyAccount.into());
    }
    let (msg_slice, sig_slice) = args.split_at(32);
    let message: &[u8; 32] = msg_slice
        .try_into()
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    let sig_bytes: &[u8; SIGNATURE_LEN] = sig_slice
        .try_into()
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    verify_prepared(&data[PREPARED_OFFSET..KEY_ACCOUNT_LEN], message, sig_bytes)
}
