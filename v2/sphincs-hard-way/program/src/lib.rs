#![cfg_attr(target_os = "solana", no_std)]

pub mod slh_dsa;

#[cfg(target_os = "solana")]
mod onchain {
    use pinocchio::{
        cpi::{set_return_data, Seed, Signer},
        error::ProgramError,
        no_allocator, nostd_panic_handler, program_entrypoint,
        sysvars::{rent::Rent, Sysvar},
        AccountView, Address, ProgramResult,
    };
    use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};

    use crate::slh_dsa::{verify_slh_dsa_sha2_128s, MSG_LEN, PK_LEN, SIG_LEN};

    program_entrypoint!(process_instruction);
    no_allocator!();
    nostd_panic_handler!();

    /// Builder key (9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP)
    pub const OWNER: [u8; 32] = [
        122, 112, 242, 55, 86, 190, 73, 33, 169, 246, 121, 94, 192, 127, 207, 92,
        136, 2, 176, 39, 95, 120, 143, 91, 151, 211, 112, 169, 255, 32, 180, 194,
    ];

    /// Anchor discriminators: sha256("global:<name>")[0..8]
    pub const PROVE: [u8; 8] = [0x34, 0xf6, 0x1a, 0xa1, 0xd3, 0xaa, 0x56, 0xd7];
    pub const WRITE: [u8; 8] = [0xeb, 0x74, 0x5b, 0xc8, 0xce, 0xaa, 0x90, 0x78];
    pub const VERIFY: [u8; 8] = [0x85, 0xa1, 0x8d, 0x30, 0x78, 0xc6, 0x58, 0x96];

    #[repr(u32)]
    pub enum SphincsError {
        BadSignature = 1,
        BadBuffer = 2,
        WriteOutOfBounds = 3,
    }

    impl From<SphincsError> for ProgramError {
        #[inline(always)]
        fn from(e: SphincsError) -> Self {
            ProgramError::Custom(e as u32)
        }
    }

    #[inline(always)]
    fn sha256(parts: &[&[u8]]) -> [u8; 32] {
        let mut out = [0u8; 32];
        unsafe {
            pinocchio::syscalls::sol_sha256(
                parts.as_ptr() as *const u8,
                parts.len() as u64,
                out.as_mut_ptr(),
            );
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
            VERIFY => verify(program_id, accounts, args),
            WRITE => write_buf(program_id, accounts, args),
            PROVE => prove(args),
            _ => Err(ProgramError::InvalidInstructionData),
        }
    }

    fn prove(args: &[u8]) -> ProgramResult {
        if args.len() != 32 {
            return Err(ProgramError::InvalidInstructionData);
        }
        let digest = sha256(&[args, &OWNER]);
        set_return_data(&digest);
        Ok(())
    }

    fn write_buf(
        program_id: &Address,
        accounts: &mut [AccountView],
        args: &[u8],
    ) -> ProgramResult {
        let Some((offset_bytes, payload)) = args.split_first_chunk::<4>() else {
            return Err(ProgramError::InvalidInstructionData);
        };
        let offset = u32::from_le_bytes(*offset_bytes) as usize;
        let end = offset
            .checked_add(payload.len())
            .ok_or(ProgramError::from(SphincsError::WriteOutOfBounds))?;
        if end > SIG_LEN {
            return Err(SphincsError::WriteOutOfBounds.into());
        }

        let [owner, buffer, system_program, ..] = accounts else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        if !owner.is_signer() {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if !owner.is_writable() || !buffer.is_writable() {
            return Err(ProgramError::InvalidArgument);
        }
        if system_program.address() != &pinocchio_system::ID {
            return Err(ProgramError::IncorrectProgramId);
        }

        let (expected_pda, bump) =
            Address::find_program_address(&[b"sig", owner.address().as_ref()], program_id);
        if buffer.address() != &expected_pda {
            return Err(ProgramError::InvalidSeeds);
        }

        if !buffer.owned_by(program_id) {
            if !buffer.owned_by(&pinocchio_system::ID) || buffer.data_len() != 0 {
                return Err(SphincsError::BadBuffer.into());
            }
            let required_lamports = Rent::get()?.try_minimum_balance(SIG_LEN)?;
            let bump_slice = [bump];
            let seeds = [
                Seed::from(b"sig".as_slice()),
                Seed::from(owner.address().as_ref()),
                Seed::from(bump_slice.as_slice()),
            ];
            let signer = [Signer::from(&seeds)];

            let current_lamports = buffer.lamports();
            if current_lamports == 0 {
                CreateAccount {
                    from: owner,
                    to: buffer,
                    lamports: required_lamports,
                    space: SIG_LEN as u64,
                    owner: program_id,
                }
                .invoke_signed(&signer)?;
            } else {
                if current_lamports < required_lamports {
                    Transfer {
                        from: owner,
                        to: buffer,
                        lamports: required_lamports - current_lamports,
                    }
                    .invoke()?;
                }
                Allocate {
                    account: buffer,
                    space: SIG_LEN as u64,
                }
                .invoke_signed(&signer)?;
                Assign {
                    account: buffer,
                    owner: program_id,
                }
                .invoke_signed(&signer)?;
            }
        } else if buffer.data_len() != SIG_LEN {
            return Err(SphincsError::BadBuffer.into());
        }

        let mut data = buffer.try_borrow_mut()?;
        data[offset..end].copy_from_slice(payload);
        Ok(())
    }

    fn verify(
        program_id: &Address,
        accounts: &mut [AccountView],
        args: &[u8],
    ) -> ProgramResult {
        if args.len() != PK_LEN + MSG_LEN {
            return Err(ProgramError::InvalidInstructionData);
        }
        let [buffer] = accounts else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        if !buffer.owned_by(program_id) || buffer.data_len() != SIG_LEN {
            return Err(SphincsError::BadBuffer.into());
        }

        let pk: &[u8; PK_LEN] = args[0..PK_LEN].try_into().unwrap();
        let msg: &[u8; MSG_LEN] = args[PK_LEN..PK_LEN + MSG_LEN].try_into().unwrap();

        let data = buffer.try_borrow()?;
        let sig: &[u8; SIG_LEN] = (&*data)
            .try_into()
            .map_err(|_| ProgramError::from(SphincsError::BadBuffer))?;

        if verify_slh_dsa_sha2_128s(pk, msg, sig) {
            Ok(())
        } else {
            Err(SphincsError::BadSignature.into())
        }
    }
}
