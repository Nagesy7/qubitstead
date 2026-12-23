//! Solana Quantum Readiness Challenge 3 - One-Time Vault.
//!
//! A vault that pays out exactly once against a Winternitz one-time signature
//! (solana-winternitz 0.3.0: DKKW25 target-sum Winternitz over Keccak-256),
//! then burns the key for good. No Ed25519 key authorises the payout.
//!
//! Instructions (Anchor-style 8-byte discriminators, raw little-endian args):
//!   prove(nonce: [u8; 32])                      -> return data sha256(nonce || OWNER)
//!   open(public_key: [u8; 41], amount: u64)     accounts: payer(s,w), vault(w), system
//!   spend(signature: [u8; 849])                 accounts: vault(w), recipient(w)
//!
//! Devnet only. The Winternitz crate and this program are unaudited.
#![no_std]

use pinocchio::{
    AccountView, Address, ProgramResult,
    cpi::{Seed, Signer, set_return_data},
    error::ProgramError,
    sysvars::{Sysvar, rent::Rent},
};
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};
use solana_winternitz::{PUBLIC_KEY_LEN, SIGNATURE_LEN, Signature, VerifyingKey};

pinocchio::program_entrypoint!(process_instruction, 4);
pinocchio::no_allocator!();
pinocchio::nostd_panic_handler!();

/// The builder key that passed Challenge 1; `prove` binds the program to it.
pub const OWNER: Address = Address::from_str_const("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP");

/// sha256("global:prove")[..8]
pub const PROVE: [u8; 8] = [0x34, 0xf6, 0x1a, 0xa1, 0xd3, 0xaa, 0x56, 0xd7];
/// sha256("global:open")[..8]
pub const OPEN: [u8; 8] = [0xe4, 0xdc, 0x9b, 0x47, 0xc7, 0xbd, 0x3c, 0x2d];
/// sha256("global:spend")[..8]
pub const SPEND: [u8; 8] = [0xf2, 0xcd, 0xff, 0x57, 0x65, 0xd9, 0xf5, 0x39];

/// Domain prefix of the signed digest (20 ASCII bytes).
pub const MESSAGE_PREFIX: &[u8; 20] = b"quantum-ready:vault:";

/// Vault account layout: public_key[41] | amount u64 LE | spent u8.
pub const VAULT_LEN: usize = PUBLIC_KEY_LEN + 8 + 1;
const AMOUNT_AT: usize = PUBLIC_KEY_LEN;
const SPENT_AT: usize = PUBLIC_KEY_LEN + 8;

/// Custom program errors.
#[repr(u32)]
pub enum VaultError {
    /// The vault was already opened (open or spent). A burned key stays burned.
    AlreadyOpened = 1,
    /// The vault is already spent.
    AlreadySpent = 2,
    /// The Winternitz signature does not verify.
    BadSignature = 3,
    /// The vault account is malformed.
    BadVault = 4,
}

impl From<VaultError> for ProgramError {
    #[inline(always)]
    fn from(e: VaultError) -> Self {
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
        pinocchio::syscalls::sol_sha256(parts.as_ptr() as *const u8, parts.len() as u64, out.as_mut_ptr());
    }
    #[cfg(not(target_os = "solana"))]
    {
        let _ = parts;
        unreachable!("sol_sha256 is only available on chain");
    }
    out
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
        SPEND => spend(program_id, accounts, args),
        OPEN => open(program_id, accounts, args),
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

fn open(program_id: &Address, accounts: &mut [AccountView], args: &[u8]) -> ProgramResult {
    if args.len() != PUBLIC_KEY_LEN + 8 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let [payer, vault, system_program, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !payer.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if !payer.is_writable() || !vault.is_writable() {
        return Err(ProgramError::InvalidArgument);
    }
    if system_program.address() != &pinocchio_system::ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    let (public_key, amount) = args.split_at(PUBLIC_KEY_LEN);
    let amount = u64::from_le_bytes(amount.try_into().unwrap());

    // Vault PDA: ["vault", sha256(public_key)].
    let key_hash = sha256(&[public_key]);
    let (pda, bump) = Address::find_program_address(&[b"vault", &key_hash], program_id);
    if vault.address() != &pda {
        return Err(ProgramError::InvalidSeeds);
    }
    // Open or spent vaults are owned by this program: never re-open, so a burned key stays burned.
    if vault.owned_by(program_id) || !vault.is_data_empty() {
        return Err(VaultError::AlreadyOpened.into());
    }

    let required = Rent::get()?
        .try_minimum_balance(VAULT_LEN)?
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    let bump = [bump];
    let seeds = [Seed::from(b"vault".as_slice()), Seed::from(key_hash.as_slice()), Seed::from(bump.as_slice())];
    let signer = [Signer::from(&seeds)];

    let have = vault.lamports();
    if have == 0 {
        CreateAccount { from: payer, to: vault, lamports: required, space: VAULT_LEN as u64, owner: program_id }
            .invoke_signed(&signer)?;
    } else {
        // Someone pre-funded the (system-owned) PDA: CreateAccount would fail, so top up, allocate, assign.
        if have < required {
            Transfer { from: payer, to: vault, lamports: required - have }.invoke()?;
        }
        Allocate { account: vault, space: VAULT_LEN as u64 }.invoke_signed(&signer)?;
        Assign { account: vault, owner: program_id }.invoke_signed(&signer)?;
    }

    let mut state = vault.try_borrow_mut()?;
    state[..PUBLIC_KEY_LEN].copy_from_slice(public_key);
    state[AMOUNT_AT..SPENT_AT].copy_from_slice(&amount.to_le_bytes());
    state[SPENT_AT] = 0;
    Ok(())
}

fn spend(program_id: &Address, accounts: &mut [AccountView], args: &[u8]) -> ProgramResult {
    if args.len() != SIGNATURE_LEN {
        return Err(ProgramError::InvalidInstructionData);
    }
    let [vault, recipient, ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !vault.is_writable() || !recipient.is_writable() {
        return Err(ProgramError::InvalidArgument);
    }
    // Only this program can create accounts it owns, and only `open` does, at the vault PDA.
    if !vault.owned_by(program_id) {
        return Err(ProgramError::IncorrectProgramId);
    }
    if vault.address() == recipient.address() {
        return Err(ProgramError::InvalidArgument);
    }
    if vault.data_len() != VAULT_LEN {
        return Err(VaultError::BadVault.into());
    }

    let amount = {
        let state = vault.try_borrow()?;
        if state[SPENT_AT] != 0 {
            return Err(VaultError::AlreadySpent.into());
        }
        let digest = sha256(&[MESSAGE_PREFIX, vault.address().as_ref(), recipient.address().as_ref()]);
        let key = VerifyingKey::ref_from_bytes(&state[..PUBLIC_KEY_LEN]).map_err(|_| VaultError::BadVault)?;
        let sig = Signature::ref_from_bytes(args).map_err(|_| ProgramError::InvalidInstructionData)?;
        key.verify(&digest, sig).map_err(|_| VaultError::BadSignature)?;
        u64::from_le_bytes(state[AMOUNT_AT..SPENT_AT].try_into().unwrap())
    };

    // Burn the key first, then pay. The vault account (and its rent) stays.
    vault.try_borrow_mut()?[SPENT_AT] = 1;
    let vault_after = vault.lamports().checked_sub(amount).ok_or(ProgramError::InsufficientFunds)?;
    let recipient_after = recipient.lamports().checked_add(amount).ok_or(ProgramError::ArithmeticOverflow)?;
    vault.set_lamports(vault_after);
    recipient.set_lamports(recipient_after);
    Ok(())
}
