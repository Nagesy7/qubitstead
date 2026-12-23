//! Mollusk end-to-end tests mirroring the Challenge 3 judge (run against the built SBF .so):
//!   SBF_OUT_DIR=<dir with winternitz_vault.so> cargo test --release -- --nocapture
use mollusk_svm::{Mollusk, program::keyed_account_for_system_program, result::InstructionResult};
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};
use solana_winternitz::{
    SigningError,
    hazmat::SecretKey,
};

const PROGRAM_ID: Address = Address::from_str_const("7e6dnJozQKxLveHW1Rd2gepXj5sSVRdJswWn117316Nz");
const OWNER: Address = Address::from_str_const("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP");
const SYSTEM: Address = Address::from_str_const("11111111111111111111111111111111");
const PROVE: [u8; 8] = [0x34, 0xf6, 0x1a, 0xa1, 0xd3, 0xaa, 0x56, 0xd7];
const OPEN: [u8; 8] = [0xe4, 0xdc, 0x9b, 0x47, 0xc7, 0xbd, 0x3c, 0x2d];
const SPEND: [u8; 8] = [0xf2, 0xcd, 0xff, 0x57, 0x65, 0xd9, 0xf5, 0x39];

type Accts = Vec<(Address, Account)>;

fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}
fn fill(b: &mut [u8]) -> Result<(), SigningError> {
    getrandom::fill(b).map_err(SigningError::Random)
}
fn rand_addr() -> Address {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).unwrap();
    Address::new_from_array(b)
}
fn mollusk() -> Mollusk {
    let mut m = Mollusk::new(&PROGRAM_ID, "winternitz_vault");
    m.compute_budget.compute_unit_limit = 1_400_000;
    m
}
fn vault_pda(pk: &[u8; 41]) -> Address {
    Address::find_program_address(&[b"vault", &sha(&[pk])], &PROGRAM_ID).0
}
fn digest(vault: &Address, recipient: &Address) -> [u8; 32] {
    sha(&[b"quantum-ready:vault:", vault.as_ref(), recipient.as_ref()])
}
fn open_ix(payer: &Address, vault: &Address, pk: &[u8; 41], amount: u64) -> Instruction {
    let mut d = OPEN.to_vec();
    d.extend_from_slice(pk);
    d.extend_from_slice(&amount.to_le_bytes());
    Instruction::new_with_bytes(
        PROGRAM_ID,
        &d,
        vec![AccountMeta::new(*payer, true), AccountMeta::new(*vault, false), AccountMeta::new_readonly(SYSTEM, false)],
    )
}
fn spend_ix(vault: &Address, recipient: &Address, sig: &[u8; 849]) -> Instruction {
    let mut d = SPEND.to_vec();
    d.extend_from_slice(sig);
    Instruction::new_with_bytes(
        PROGRAM_ID,
        &d,
        vec![AccountMeta::new(*vault, false), AccountMeta::new(*recipient, false)],
    )
}
fn transfer_ix(from: &Address, to: &Address, lamports: u64) -> Instruction {
    let mut d = 2u32.to_le_bytes().to_vec();
    d.extend_from_slice(&lamports.to_le_bytes());
    Instruction::new_with_bytes(SYSTEM, &d, vec![AccountMeta::new(*from, true), AccountMeta::new(*to, false)])
}
fn get(accts: &Accts, a: &Address) -> Account {
    accts.iter().find(|(k, _)| k == a).map(|(_, v)| v.clone()).unwrap_or_default()
}
fn put(accts: &mut Accts, a: &Address, acc: Account) {
    if let Some(e) = accts.iter_mut().find(|(k, _)| k == a) {
        e.1 = acc;
    } else {
        accts.push((*a, acc));
    }
}
/// Run one instruction; on success merge resulting accounts into the world (like one tx).
fn step(m: &Mollusk, world: &mut Accts, ix: &Instruction) -> InstructionResult {
    let input: Accts = ix
        .accounts
        .iter()
        .map(|am| {
            if am.pubkey == SYSTEM { keyed_account_for_system_program() } else { (am.pubkey, get(world, &am.pubkey)) }
        })
        .collect();
    let res = m.process_instruction(ix, &input);
    if res.raw_result.is_ok() {
        for (k, v) in res.resulting_accounts.iter() {
            put(world, k, v.clone());
        }
    }
    res
}
struct Fix {
    payer: Address,
    sk: SecretKey,
    pk: [u8; 41],
    vault: Address,
    recipient: Address,
    amount: u64,
    world: Accts,
}
fn fix() -> Fix {
    let sk = SecretKey::generate(fill).unwrap();
    let pk = sk.verifying_key().to_bytes();
    let payer = rand_addr();
    let mut world: Accts = vec![(payer, Account::new(10_000_000_000, 0, &SYSTEM))];
    let recipient = rand_addr();
    put(&mut world, &recipient, Account::default());
    let vault = vault_pda(&pk);
    put(&mut world, &vault, Account::default());
    let mut b = [0u8; 8];
    getrandom::fill(&mut b).unwrap();
    let amount = 1_000_000 + (u64::from_le_bytes(b) % 1_000_001);
    Fix { payer, sk, pk, vault, recipient, amount, world }
}
fn sign(f: &Fix, recipient: &Address) -> [u8; 849] {
    // One key, one signature: callers sign exactly once per fixture.
    f.sk.sign_at(0, &digest(&f.vault, recipient), fill).unwrap().to_bytes()
}
fn opened(f: &mut Fix, m: &Mollusk) {
    let r = step(m, &mut f.world, &open_ix(&f.payer, &f.vault, &f.pk, f.amount));
    assert!(r.raw_result.is_ok(), "open failed: {:?}", r.raw_result);
}

#[test]
fn prove_returns_sha256_nonce_owner() {
    let m = mollusk();
    for _ in 0..2 {
        let mut nonce = [0u8; 32];
        getrandom::fill(&mut nonce).unwrap();
        let mut d = PROVE.to_vec();
        d.extend_from_slice(&nonce);
        let ix = Instruction::new_with_bytes(PROGRAM_ID, &d, vec![]);
        let r = m.process_instruction(&ix, &[]);
        assert!(r.raw_result.is_ok());
        assert_eq!(r.return_data, sha(&[&nonce, OWNER.as_ref()]).to_vec());
    }
}

#[test]
fn valid_open_spend_three_fresh_keys_and_cu() {
    let m = mollusk();
    let mut max_cu = 0;
    for _ in 0..3 {
        let mut f = fix();
        let o = step(&m, &mut f.world, &open_ix(&f.payer, &f.vault, &f.pk, f.amount));
        assert!(o.raw_result.is_ok(), "{:?}", o.raw_result);
        let v = get(&f.world, &f.vault);
        assert_eq!(v.owner, PROGRAM_ID);
        let rent_min = m.sysvars.rent.minimum_balance(v.data.len());
        assert_eq!(v.lamports, rent_min + f.amount);
        let sig = sign(&f, &f.recipient);
        let s = step(&m, &mut f.world, &spend_ix(&f.vault, &f.recipient, &sig));
        assert!(s.raw_result.is_ok(), "spend failed: {:?}", s.raw_result);
        println!("spend CU = {}", s.compute_units_consumed);
        max_cu = max_cu.max(s.compute_units_consumed);
        assert_eq!(get(&f.world, &f.recipient).lamports, f.amount);
        let v = get(&f.world, &f.vault);
        assert_eq!(v.owner, PROGRAM_ID);
        assert_eq!(v.lamports, rent_min);
    }
    println!("max spend CU over 3 keys = {max_cu}");
}

#[test]
fn signature_for_another_recipient_fails() {
    let m = mollusk();
    let mut f = fix();
    opened(&mut f, &m);
    let other = rand_addr();
    let sig = sign(&f, &other);
    let r = step(&m, &mut f.world, &spend_ix(&f.vault, &f.recipient, &sig));
    assert!(r.raw_result.is_err());
    assert_eq!(get(&f.world, &f.recipient).lamports, 0);
}

#[test]
fn flipped_byte_fails_salt_first_middle_last() {
    let m = mollusk();
    // salt[21] | 36 x 23-byte chain values
    for (name, idx) in [("salt", 5usize), ("first chain", 21 + 3), ("middle chain", 21 + 18 * 23 + 7), ("last chain", 849 - 2)] {
        let mut f = fix();
        opened(&mut f, &m);
        let mut sig = sign(&f, &f.recipient);
        sig[idx] ^= 0x01;
        let r = step(&m, &mut f.world, &spend_ix(&f.vault, &f.recipient, &sig));
        assert!(r.raw_result.is_err(), "flipped {name} accepted");
        assert_eq!(get(&f.world, &f.recipient).lamports, 0);
    }
}

#[test]
fn double_spend_and_topup_then_spend_fail() {
    let m = mollusk();
    let mut f = fix();
    opened(&mut f, &m);
    let sig = sign(&f, &f.recipient);
    assert!(step(&m, &mut f.world, &spend_ix(&f.vault, &f.recipient, &sig)).raw_result.is_ok());
    // [open, spend, spend]
    assert!(step(&m, &mut f.world, &spend_ix(&f.vault, &f.recipient, &sig)).raw_result.is_err());
    // [open, spend, System transfer into vault, spend]
    assert!(step(&m, &mut f.world, &transfer_ix(&f.payer, &f.vault, f.amount)).raw_result.is_ok());
    assert!(step(&m, &mut f.world, &spend_ix(&f.vault, &f.recipient, &sig)).raw_result.is_err());
    assert_eq!(get(&f.world, &f.recipient).lamports, f.amount, "recipient paid exactly once");
}

#[test]
fn reopen_after_spend_and_double_open_fail() {
    let m = mollusk();
    let mut f = fix();
    opened(&mut f, &m);
    // open twice (not yet spent)
    assert!(step(&m, &mut f.world, &open_ix(&f.payer, &f.vault, &f.pk, f.amount)).raw_result.is_err());
    let sig = sign(&f, &f.recipient);
    assert!(step(&m, &mut f.world, &spend_ix(&f.vault, &f.recipient, &sig)).raw_result.is_ok());
    // [open, spend, open]
    assert!(step(&m, &mut f.world, &open_ix(&f.payer, &f.vault, &f.pk, f.amount)).raw_result.is_err());
}

#[test]
fn prefunded_vault_can_still_be_opened() {
    let m = mollusk();
    let mut f = fix();
    // griefing attempt: someone sends lamports to the (still system-owned) vault PDA first
    let mut v = get(&f.world, &f.vault);
    v.lamports = 5_000;
    put(&mut f.world, &f.vault, v);
    opened(&mut f, &m);
    let sig = sign(&f, &f.recipient);
    assert!(step(&m, &mut f.world, &spend_ix(&f.vault, &f.recipient, &sig)).raw_result.is_ok());
    assert_eq!(get(&f.world, &f.recipient).lamports, f.amount);
}

#[test]
fn spend_rejects_foreign_vault_and_self_recipient() {
    let m = mollusk();
    let mut f = fix();
    opened(&mut f, &m);
    let sig = sign(&f, &f.vault);
    assert!(step(&m, &mut f.world, &spend_ix(&f.vault, &f.vault, &sig)).raw_result.is_err());
    // account not owned by the program
    let fake = rand_addr();
    put(&mut f.world, &fake, Account::new(1_000_000, 50, &SYSTEM));
    let sig = [0u8; 849];
    assert!(step(&m, &mut f.world, &spend_ix(&fake, &f.recipient, &sig)).raw_result.is_err());
}
