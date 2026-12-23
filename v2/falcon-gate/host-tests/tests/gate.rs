//! Mollusk end-to-end tests mirroring the Challenge 4 judge (runs the real SBF .so):
//!   SBF_OUT_DIR=<dir with falcon_gate.so> cargo test --release -- --nocapture
use mollusk_svm::{Mollusk, program::keyed_account_for_system_program, result::InstructionResult};
use pqcrypto_falcon::falcon512;
use pqcrypto_traits::sign::{DetachedSignature as _, PublicKey as _};
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};

const PROGRAM_ID: Address = Address::from_str_const("CcjXnd4oeAmMDVfQirbpEHVYCNvxbGjUdp1VLkQXp5dx");
const OWNER: Address = Address::from_str_const("9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP");
const SYSTEM: Address = Address::from_str_const("11111111111111111111111111111111");

const PROVE: [u8; 8] = [0x34, 0xf6, 0x1a, 0xa1, 0xd3, 0xaa, 0x56, 0xd7];
const REGISTER: [u8; 8] = [0xd3, 0x7c, 0x43, 0x0f, 0xd3, 0xc2, 0xb2, 0xf0];
const TRANSFER: [u8; 8] = [0xa3, 0x34, 0xc8, 0xe7, 0x8c, 0x03, 0x45, 0xba];

const PK_LEN: usize = 897;
const SIG_LEN: usize = 666;
const FUND_LAMPORTS: u64 = 30_000_000; // 0.03 SOL (judge F)
const PAY_LAMPORTS: u64 = 10_000_000;  // 0.01 SOL (judge amount)

type Accts = Vec<(Address, Account)>;

fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

fn rand_addr() -> Address {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).unwrap();
    Address::new_from_array(b)
}

fn mollusk() -> Mollusk {
    let mut m = Mollusk::new(&PROGRAM_ID, "falcon_gate");
    m.compute_budget.compute_unit_limit = 1_400_000;
    m
}

fn gate_pda(pk: &[u8; PK_LEN]) -> Address {
    Address::find_program_address(&[b"gate", &sha(&[pk])], &PROGRAM_ID).0
}

fn intent_digest(gate: &Address, recipient: &Address, amount: u64, nonce: u64) -> [u8; 32] {
    sha(&[
        b"quantum-ready:gate:",
        gate.as_ref(),
        recipient.as_ref(),
        &amount.to_le_bytes(),
        &nonce.to_le_bytes(),
    ])
}

/// Produce a Falcon-512 compressed padded signature (666 bytes, header 0x39, zero-padded),
/// matching `@noble/post-quantum` `falcon512padded.sign(message, sk)`.
fn falcon_sign_padded(msg: &[u8; 32], sk: &falcon512::SecretKey) -> ([u8; SIG_LEN], usize) {
    loop {
        let sig = falcon512::detached_sign(msg, sk);
        let raw = sig.as_bytes();
        if raw.len() <= SIG_LEN && raw[0] == 0x39 {
            let mut out = [0u8; SIG_LEN];
            out[..raw.len()].copy_from_slice(raw);
            return (out, raw.len());
        }
    }
}

fn keygen() -> ([u8; PK_LEN], falcon512::SecretKey) {
    let (pk, sk) = falcon512::keypair();
    let pk_arr: [u8; PK_LEN] = pk.as_bytes().try_into().unwrap();
    (pk_arr, sk)
}

fn prove_ix(nonce: &[u8; 32]) -> Instruction {
    let mut d = PROVE.to_vec();
    d.extend_from_slice(nonce);
    Instruction::new_with_bytes(PROGRAM_ID, &d, vec![])
}

fn register_ix(payer: &Address, gate: &Address, pk: &[u8; PK_LEN]) -> Instruction {
    let mut d = REGISTER.to_vec();
    d.extend_from_slice(pk);
    Instruction::new_with_bytes(
        PROGRAM_ID,
        &d,
        vec![
            AccountMeta::new(*payer, true),
            AccountMeta::new(*gate, false),
            AccountMeta::new_readonly(SYSTEM, false),
        ],
    )
}

fn transfer_ix(gate: &Address, recipient: &Address, amount: u64, sig: &[u8; SIG_LEN]) -> Instruction {
    let mut d = TRANSFER.to_vec();
    d.extend_from_slice(&amount.to_le_bytes());
    d.extend_from_slice(sig);
    Instruction::new_with_bytes(
        PROGRAM_ID,
        &d,
        vec![
            AccountMeta::new(*gate, false),
            AccountMeta::new(*recipient, false),
        ],
    )
}

fn sys_transfer_ix(from: &Address, to: &Address, lamports: u64) -> Instruction {
    let mut d = 2u32.to_le_bytes().to_vec();
    d.extend_from_slice(&lamports.to_le_bytes());
    Instruction::new_with_bytes(
        SYSTEM,
        &d,
        vec![AccountMeta::new(*from, true), AccountMeta::new(*to, false)],
    )
}

fn get(accts: &Accts, a: &Address) -> Account {
    accts.iter().find(|(k, _)| k == a).map(|(_, v)| v.clone()).unwrap_or_default()
}

fn apply(accts: &mut Accts, res: &InstructionResult) {
    for (k, v) in &res.resulting_accounts {
        if let Some(e) = accts.iter_mut().find(|(addr, _)| addr == k) {
            e.1 = v.clone();
        } else {
            accts.push((*k, v.clone()));
        }
    }
}

fn base_accts(payer: Address) -> Accts {
    vec![
        (payer, Account::new(10_000_000_000, 0, &SYSTEM)),
        keyed_account_for_system_program(),
    ]
}

fn setup_funded_gate(m: &Mollusk, accts: &mut Accts, payer: &Address, pk: &[u8; PK_LEN]) -> (Address, u64) {
    let gate = gate_pda(pk);
    accts.push((gate, Account::default()));

    let r1 = m.process_instruction(&register_ix(payer, &gate, pk), accts);
    assert!(r1.program_result.is_ok(), "register failed: {:?}", r1.program_result);
    apply(accts, &r1);

    let r2 = m.process_instruction(&sys_transfer_ix(payer, &gate, FUND_LAMPORTS), accts);
    assert!(r2.program_result.is_ok(), "fund failed: {:?}", r2.program_result);
    apply(accts, &r2);

    (gate, r1.compute_units_consumed)
}

#[test]
fn judge_1_prove_twice() {
    let m = mollusk();
    for i in 0u8..2 {
        let mut nonce = [0u8; 32];
        nonce.fill(0x40 + i);
        let r = m.process_instruction(&prove_ix(&nonce), &[]);
        assert!(r.program_result.is_ok(), "prove failed: {:?}", r.program_result);
        assert_eq!(r.return_data.as_slice(), &sha(&[&nonce, OWNER.as_ref()]));
        println!("prove[{}] CU = {}", i, r.compute_units_consumed);
    }
    // Wrong nonce length must fail
    let bad = Instruction::new_with_bytes(PROGRAM_ID, &PROVE, vec![]);
    assert!(m.process_instruction(&bad, &[]).program_result.is_err());
}

#[test]
fn judge_2_three_fresh_keys_register_fund_transfer() {
    let m = mollusk();
    let mut max_transfer_cu = 0u64;
    for i in 0..3 {
        let payer = rand_addr();
        let recipient = rand_addr();
        let mut accts = base_accts(payer);
        accts.push((recipient, Account::default()));
        let (pk, sk) = keygen();

        let (gate, reg_cu) = setup_funded_gate(&m, &mut accts, &payer, &pk);
        let msg = intent_digest(&gate, &recipient, PAY_LAMPORTS, 0);
        let (sig, _) = falcon_sign_padded(&msg, &sk);

        let r = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &sig), &accts);
        assert!(r.program_result.is_ok(), "transfer[{}] failed: {:?}", i, r.program_result);
        apply(&mut accts, &r);

        assert_eq!(get(&accts, &recipient).lamports, PAY_LAMPORTS);
        let gate_data = get(&accts, &gate).data;
        let nonce = u64::from_le_bytes(gate_data[1024..1032].try_into().unwrap());
        assert_eq!(nonce, 1);

        println!("fresh[{}] register CU = {}, transfer CU = {}", i, reg_cu, r.compute_units_consumed);
        max_transfer_cu = max_transfer_cu.max(r.compute_units_consumed);
    }
    println!("max transfer CU (3 fresh keys) = {}", max_transfer_cu);
}

#[test]
fn judge_3_two_consecutive_transfers_nonce_0_and_1() {
    let m = mollusk();
    let payer = rand_addr();
    let r0 = rand_addr();
    let r1 = rand_addr();
    let mut accts = base_accts(payer);
    accts.push((r0, Account::default()));
    accts.push((r1, Account::default()));
    let (pk, sk) = keygen();

    let (gate, _) = setup_funded_gate(&m, &mut accts, &payer, &pk);

    let (sig0, _) = falcon_sign_padded(&intent_digest(&gate, &r0, PAY_LAMPORTS, 0), &sk);
    let res0 = m.process_instruction(&transfer_ix(&gate, &r0, PAY_LAMPORTS, &sig0), &accts);
    assert!(res0.program_result.is_ok(), "nonce 0 failed: {:?}", res0.program_result);
    apply(&mut accts, &res0);

    let (sig1, _) = falcon_sign_padded(&intent_digest(&gate, &r1, PAY_LAMPORTS, 1), &sk);
    let res1 = m.process_instruction(&transfer_ix(&gate, &r1, PAY_LAMPORTS, &sig1), &accts);
    assert!(res1.program_result.is_ok(), "nonce 1 failed: {:?}", res1.program_result);
    apply(&mut accts, &res1);

    assert_eq!(get(&accts, &r0).lamports, PAY_LAMPORTS);
    assert_eq!(get(&accts, &r1).lamports, PAY_LAMPORTS);
    let nonce = u64::from_le_bytes(get(&accts, &gate).data[1024..1032].try_into().unwrap());
    assert_eq!(nonce, 2);
}

#[test]
fn judge_4_replay_rejected() {
    let m = mollusk();
    let payer = rand_addr();
    let recipient = rand_addr();
    let mut accts = base_accts(payer);
    accts.push((recipient, Account::default()));
    let (pk, sk) = keygen();

    let (gate, _) = setup_funded_gate(&m, &mut accts, &payer, &pk);
    let (sig, _) = falcon_sign_padded(&intent_digest(&gate, &recipient, PAY_LAMPORTS, 0), &sk);

    let r1 = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &sig), &accts);
    assert!(r1.program_result.is_ok());
    apply(&mut accts, &r1);

    // Replay same signature must fail with Custom(2) BadSignature (not OOC).
    let r2 = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &sig), &accts);
    assert!(r2.program_result.is_err(), "replay should have failed");
    assert!(r2.compute_units_consumed < 500_000, "replay should fail cleanly, not OOC");
}

#[test]
fn judge_5_tampered_and_mismatched_signatures_rejected() {
    let m = mollusk();
    let payer = rand_addr();
    let recipient = rand_addr();
    let other_recipient = rand_addr();
    let mut accts = base_accts(payer);
    accts.push((recipient, Account::default()));
    accts.push((other_recipient, Account::default()));
    let (pk, sk) = keygen();
    let (_other_pk, other_sk) = keygen();

    let (gate, _) = setup_funded_gate(&m, &mut accts, &payer, &pk);
    let (valid_sig, raw_len) = falcon_sign_padded(&intent_digest(&gate, &recipient, PAY_LAMPORTS, 0), &sk);

    // 1. Different recipient
    let (sig_other_rcpt, _) = falcon_sign_padded(&intent_digest(&gate, &other_recipient, PAY_LAMPORTS, 0), &sk);
    let r = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &sig_other_rcpt), &accts);
    assert!(r.program_result.is_err(), "wrong recipient must fail");

    // 2. Different amount
    let (sig_other_amt, _) = falcon_sign_padded(&intent_digest(&gate, &recipient, PAY_LAMPORTS + 1, 0), &sk);
    let r = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &sig_other_amt), &accts);
    assert!(r.program_result.is_err(), "wrong amount must fail");

    // 3. Different key
    let (sig_other_key, _) = falcon_sign_padded(&intent_digest(&gate, &recipient, PAY_LAMPORTS, 0), &other_sk);
    let r = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &sig_other_key), &accts);
    assert!(r.program_result.is_err(), "wrong key must fail");

    // 4. Flipped byte in salt (byte 1..41)
    let mut bad_salt = valid_sig;
    bad_salt[10] ^= 0x01;
    let r = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &bad_salt), &accts);
    assert!(r.program_result.is_err(), "flipped salt byte must fail");

    // 5. Flipped byte in first half of compressed coefficients
    let mut bad_c1 = valid_sig;
    bad_c1[100] ^= 0x01;
    let r = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &bad_c1), &accts);
    assert!(r.program_result.is_err(), "flipped coeff first half must fail");

    // 6. Flipped byte in second half of compressed coefficients
    let mut bad_c2 = valid_sig;
    bad_c2[raw_len.saturating_sub(50).max(350)] ^= 0x01;
    let r = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &bad_c2), &accts);
    assert!(r.program_result.is_err(), "flipped coeff second half must fail");

    // 7. Flipped byte in zero padding (trailing byte)
    if raw_len < SIG_LEN {
        let mut bad_pad = valid_sig;
        bad_pad[SIG_LEN - 1] ^= 0x01;
        let r = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &bad_pad), &accts);
        assert!(r.program_result.is_err(), "non-zero padding byte must fail");
    }

    // 8. Wrong header byte
    let mut bad_hdr = valid_sig;
    bad_hdr[0] = 0x49;
    let r = m.process_instruction(&transfer_ix(&gate, &recipient, PAY_LAMPORTS, &bad_hdr), &accts);
    assert!(r.program_result.is_err(), "wrong header byte must fail");
}

#[test]
fn edge_cases_double_register_prefund_self_transfer_and_rent_guard() {
    let m = mollusk();
    let payer = rand_addr();
    let recipient = rand_addr();
    let mut accts = base_accts(payer);
    accts.push((recipient, Account::default()));
    let (pk, sk) = keygen();
    let gate = gate_pda(&pk);

    // Pre-fund gate PDA before register (must succeed and preserve lamports).
    accts.push((gate, Account::new(50_000_000, 0, &SYSTEM)));
    let r_reg = m.process_instruction(&register_ix(&payer, &gate, &pk), &accts);
    assert!(r_reg.program_result.is_ok(), "prefunded register failed: {:?}", r_reg.program_result);
    apply(&mut accts, &r_reg);

    // Re-register same key must fail.
    let r_dup = m.process_instruction(&register_ix(&payer, &gate, &pk), &accts);
    assert!(r_dup.program_result.is_err(), "duplicate register must fail");

    // Self-transfer (recipient == gate) must fail.
    let (sig_self, _) = falcon_sign_padded(&intent_digest(&gate, &gate, 1_000, 0), &sk);
    let r_self = m.process_instruction(&transfer_ix(&gate, &gate, 1_000, &sig_self), &accts);
    assert!(r_self.program_result.is_err(), "self-transfer must fail");

    // Draining below rent-exempt minimum must fail.
    let gate_lamports = get(&accts, &gate).lamports;
    let (sig_drain, _) = falcon_sign_padded(&intent_digest(&gate, &recipient, gate_lamports, 0), &sk);
    let r_drain = m.process_instruction(&transfer_ix(&gate, &recipient, gate_lamports, &sig_drain), &accts);
    assert!(r_drain.program_result.is_err(), "draining rent must fail");

    // Invalid pubkey header in register must fail.
    let mut bad_pk = pk;
    bad_pk[0] = 0x00;
    let bad_gate = gate_pda(&bad_pk);
    accts.push((bad_gate, Account::default()));
    let r_bad_pk = m.process_instruction(&register_ix(&payer, &bad_gate, &bad_pk), &accts);
    assert!(r_bad_pk.program_result.is_err(), "bad pubkey header must fail");
}
