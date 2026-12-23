//! Solana Quantum Readiness Challenge 4 - Falcon Gate.
//!
//! A program that holds lamports behind a Falcon-512 public key and pays out
//! when presented with a valid Falcon-512 signature over:
//!   sha256("quantum-ready:gate:" || gate || recipient || amount_le || nonce_le)
//! advancing the on-chain u64 nonce on every transfer to prevent replay.
//!
//! Instructions (Anchor-style 8-byte discriminators, raw little-endian args):
//!   prove(nonce: [u8; 32])                         -> return data sha256(nonce || OWNER)
//!   register(public_key: [u8; 897])                accounts: payer(s,w), gate(w), system
//!   transfer(amount: u64, signature: [u8; 666])    accounts: gate(w), recipient(w)
//!
//! Devnet only. solana-falcon512 and this program are unaudited.
#![no_std]

use pinocchio::{
    AccountView, Address, ProgramResult,
    cpi::{Seed, Signer, set_return_data},
    error::ProgramError,
    sysvars::{Sysvar, rent::Rent},
};
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};
use solana_falcon512::{
    FALCON_512_PREPARED_PUBKEY_LEN, FALCON_512_PUBKEY_LEN, FALCON_512_SIGNATURE_LEN,
    Falcon512PreparedPubkey, Falcon512Pubkey, Falcon512Signature,
};

pinocchio::program_entrypoint!(process_instruction, 4);
pinocchio::no_allocator!();
pinocchio::nostd_panic_handler!();

/// The builder key that passed Challenge 1; `prove` binds the program to it.
pub const OWNER: Address = Address::from_str_const("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP");

/// sha256("global:prove")[..8]
pub const PROVE: [u8; 8] = [0x34, 0xf6, 0x1a, 0xa1, 0xd3, 0xaa, 0x56, 0xd7];
/// sha256("global:register")[..8]
pub const REGISTER: [u8; 8] = [0xd3, 0x7c, 0x43, 0x0f, 0xd3, 0xc2, 0xb2, 0xf0];
/// sha256("global:transfer")[..8]
pub const TRANSFER: [u8; 8] = [0xa3, 0x34, 0xc8, 0xe7, 0x8c, 0x03, 0x45, 0xba];

/// Domain prefix of the signed digest (19 ASCII bytes).
pub const MESSAGE_PREFIX: &[u8; 19] = b"quantum-ready:gate:";

/// Gate account layout: prepared_pubkey[1024] (8-byte aligned) | nonce u64 LE (8).
pub const GATE_LEN: usize = FALCON_512_PREPARED_PUBKEY_LEN + 8;
const NONCE_AT: usize = FALCON_512_PREPARED_PUBKEY_LEN;

/// Custom program errors.
#[repr(u32)]
pub enum GateError {
    /// A gate for this Falcon-512 public key already exists.
    AlreadyRegistered = 1,
    /// The Falcon-512 signature does not verify against the gate key and intent.
    BadSignature = 2,
    /// The gate account is malformed.
    BadGate = 3,
}

impl From<GateError> for ProgramError {
    #[inline(always)]
    fn from(e: GateError) -> Self {
        ProgramError::Custom(e as u32)
    }
}

/// SHA-256 over concatenated parts via the `sol_sha256` syscall.
#[inline(always)]
fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut out = [0u8; 32];
    #[cfg(target_os = "solana")]
    // SAFETY: `parts` is a slice of (ptr, len) pairs, the layout the syscall expects.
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

/// Kept out-of-line so `try_prepare_pubkey` (~3 KiB stack) gets its own 4 KiB SBF frame.
#[inline(never)]
fn prepare_pubkey_into(
    pk_bytes: &[u8; FALCON_512_PUBKEY_LEN],
    dst: &mut [u8],
) -> ProgramResult {
    let prepared = Falcon512Pubkey::<false>::from_ref(pk_bytes).try_prepare_pubkey()?;
    dst.copy_from_slice(prepared.as_bytes());
    Ok(())
}

/// Kept out-of-line so Falcon-512 verification gets its own SBF stack frame.
#[inline(never)]
fn verify_signature(
    message: &[u8; 32],
    sig_bytes: &[u8; FALCON_512_SIGNATURE_LEN],
    prepared: &Falcon512PreparedPubkey<false>,
) -> bool {
    Falcon512Signature::from_ref(sig_bytes).verify_with_prepared(message, prepared)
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
        TRANSFER => transfer(program_id, accounts, args),
        REGISTER => register(program_id, accounts, args),
        PROVE => prove(args),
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

fn register(program_id: &Address, accounts: &mut [AccountView], args: &[u8]) -> ProgramResult {
    let pk_bytes: &[u8; FALCON_512_PUBKEY_LEN] = args
        .try_into()
        .map_err(|_| ProgramError::InvalidInstructionData)?;
    let [payer, gate, system_program, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !payer.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if !payer.is_writable() || !gate.is_writable() {
        return Err(ProgramError::InvalidArgument);
    }
    if system_program.address() != &pinocchio_system::ID {
        return Err(ProgramError::IncorrectProgramId);
    }

    // Gate PDA: ["gate", sha256(public_key)].
    let key_hash = sha256(&[pk_bytes]);
    let (pda, bump) = Address::find_program_address(&[b"gate", &key_hash], program_id);
    if gate.address() != &pda {
        return Err(ProgramError::InvalidSeeds);
    }
    // Never overwrite an existing gate (prevents resetting nonce or hijacking a funded gate).
    if gate.owned_by(program_id) || !gate.is_data_empty() {
        return Err(GateError::AlreadyRegistered.into());
    }

    let required = Rent::get()?.try_minimum_balance(GATE_LEN)?;
    let bump = [bump];
    let seeds = [
        Seed::from(b"gate".as_slice()),
        Seed::from(key_hash.as_slice()),
        Seed::from(bump.as_slice()),
    ];
    let signer = [Signer::from(&seeds)];

    let have = gate.lamports();
    if have == 0 {
        CreateAccount {
            from: payer,
            to: gate,
            lamports: required,
            space: GATE_LEN as u64,
            owner: program_id,
        }
        .invoke_signed(&signer)?;
    } else {
        // Handle pre-funded system-owned PDA without failing CreateAccount.
        if have < required {
            Transfer {
                from: payer,
                to: gate,
                lamports: required - have,
            }
            .invoke()?;
        }
        Allocate {
            account: gate,
            space: GATE_LEN as u64,
        }
        .invoke_signed(&signer)?;
        Assign {
            account: gate,
            owner: program_id,
        }
        .invoke_signed(&signer)?;
    }

    let mut state = gate.try_borrow_mut()?;
    prepare_pubkey_into(pk_bytes, &mut state[..FALCON_512_PREPARED_PUBKEY_LEN])?;
    state[NONCE_AT..GATE_LEN].copy_from_slice(&0u64.to_le_bytes());
    Ok(())
}

fn transfer(program_id: &Address, accounts: &mut [AccountView], args: &[u8]) -> ProgramResult {
    if args.len() != 8 + FALCON_512_SIGNATURE_LEN {
        return Err(ProgramError::InvalidInstructionData);
    }
    let [gate, recipient, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !gate.is_writable() || !recipient.is_writable() {
        return Err(ProgramError::InvalidArgument);
    }
    // Only this program can create accounts it owns, and only `register` does,
    // storing a validated prepared key at offset 0.
    if !gate.owned_by(program_id) {
        return Err(ProgramError::IncorrectProgramId);
    }
    if gate.address() == recipient.address() {
        return Err(ProgramError::InvalidArgument);
    }
    if gate.data_len() != GATE_LEN {
        return Err(GateError::BadGate.into());
    }

    let (amount_bytes, sig_slice) = args.split_at(8);
    let amount = u64::from_le_bytes(amount_bytes.try_into().unwrap());
    let sig_bytes: &[u8; FALCON_512_SIGNATURE_LEN] = sig_slice.try_into().unwrap();

    let next_nonce = {
        let state = gate.try_borrow()?;
        let nonce_bytes = &state[NONCE_AT..GATE_LEN];
        let nonce = u64::from_le_bytes(nonce_bytes.try_into().unwrap());
        let message = sha256(&[
            MESSAGE_PREFIX,
            gate.address().as_ref(),
            recipient.address().as_ref(),
            amount_bytes,
            nonce_bytes,
        ]);

        let pk_slice: &[u8; FALCON_512_PREPARED_PUBKEY_LEN] =
            state[..FALCON_512_PREPARED_PUBKEY_LEN].try_into().unwrap();
        if (pk_slice.as_ptr() as usize) & 1 != 0 {
            return Err(GateError::BadGate.into());
        }
        // SAFETY: `state` is 8-byte aligned on Solana (verified 2-byte aligned above),
        // and only `register` writes `program_id`-owned accounts using `try_prepare_pubkey()`.
        let prepared = unsafe { Falcon512PreparedPubkey::<false>::from_ref(pk_slice) };
        if !verify_signature(&message, sig_bytes, prepared) {
            return Err(GateError::BadSignature.into());
        }
        nonce.checked_add(1).ok_or(ProgramError::ArithmeticOverflow)?
    };

    // Advance nonce before moving lamports.
    gate.try_borrow_mut()?[NONCE_AT..GATE_LEN].copy_from_slice(&next_nonce.to_le_bytes());

    let min_balance = Rent::get()?.try_minimum_balance(GATE_LEN)?;
    let gate_after = gate
        .lamports()
        .checked_sub(amount)
        .ok_or(ProgramError::InsufficientFunds)?;
    if gate_after < min_balance {
        return Err(ProgramError::InsufficientFunds);
    }
    let recipient_after = recipient
        .lamports()
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    gate.set_lamports(gate_after);
    recipient.set_lamports(recipient_after);
    Ok(())
}
