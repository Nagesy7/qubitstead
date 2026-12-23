use fips204::ml_dsa_44;
use fips204::traits::{SerDes, Signer, Verifier};
use mollusk_svm::Mollusk;
use mollusk_svm::program::keyed_account_for_system_program;
use mollusk_svm::result::Check;
use sha2::{Digest, Sha256};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::{AccountMeta, Instruction};

const OWNER_STR: &str = "9ExdVuCSzbeDebDFH8sUbaFNEWgQBEirvyYHqH2S37sP";
const PROVE: [u8; 8] = [0x34, 0xf6, 0x1a, 0xa1, 0xd3, 0xaa, 0x56, 0xd7];
const VERIFY: [u8; 8] = [0x85, 0xa1, 0x8d, 0x30, 0x78, 0xc6, 0x58, 0x96];
const INIT: [u8; 8] = [0xdc, 0x3b, 0xcf, 0xec, 0x6c, 0xfa, 0x2f, 0x64];
const EXTEND: [u8; 8] = [0xe4, 0x7f, 0x00, 0x01, 0xf7, 0x9a, 0x12, 0x38];

const KEY_ACCOUNT_LEN: usize = 21_864;

fn setup_mollusk() -> (Mollusk, Address) {
    let program_id = Address::new_unique();
    let so_dir = std::env::var("SBF_OUT_DIR")
        .unwrap_or_else(|_| "../target/deploy".to_string());
    unsafe { std::env::set_var("SBF_OUT_DIR", &so_dir); }
    let mut mollusk = Mollusk::new(&program_id, "heavy_key");
    mollusk.compute_budget.compute_unit_limit = 1_400_000;
    mollusk.compute_budget.heap_size = 256 * 1024;
    (mollusk, program_id)
}

fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

fn derive_pda(program_id: &Address, pk: &[u8]) -> Address {
    let pk_hash = sha256(&[pk]);
    Address::find_program_address(&[b"mldsa", &pk_hash], program_id).0
}

fn build_init_ix(program_id: Address, payer: Address, key_pda: Address, pk: &[u8]) -> Instruction {
    let mut data = Vec::with_capacity(8 + pk.len());
    data.extend_from_slice(&INIT);
    data.extend_from_slice(pk);
    Instruction::new_with_bytes(
        program_id,
        &data,
        vec![
            AccountMeta::new(payer, true),
            AccountMeta::new(key_pda, false),
            AccountMeta::new_readonly(solana_system_interface::program::ID, false),
        ],
    )
}

fn build_extend_ix(program_id: Address, key_pda: Address) -> Instruction {
    Instruction::new_with_bytes(
        program_id,
        &EXTEND,
        vec![AccountMeta::new(key_pda, false)],
    )
}

fn build_verify_ix(program_id: Address, key_pda: Address, msg: &[u8; 32], sig: &[u8]) -> Instruction {
    let mut data = Vec::with_capacity(8 + 32 + sig.len());
    data.extend_from_slice(&VERIFY);
    data.extend_from_slice(msg);
    data.extend_from_slice(sig);
    Instruction::new_with_bytes(
        program_id,
        &data,
        vec![AccountMeta::new_readonly(key_pda, false)],
    )
}

fn run_setup(mollusk: &Mollusk, program_id: Address, pk: &[u8], prefund: u64) -> (Address, Account, u64) {
    let payer = Address::new_unique();
    let key_pda = derive_pda(&program_id, pk);
    let (sys_id, sys_acc) = keyed_account_for_system_program();
    let accounts = vec![
        (payer, Account::new(5_000_000_000, 0, &sys_id)),
        (key_pda, Account::new(prefund, 0, &sys_id)),
        (sys_id, sys_acc),
    ];

    let ix_init = build_init_ix(program_id, payer, key_pda, pk);
    let ix_ext1 = build_extend_ix(program_id, key_pda);
    let ix_ext2 = build_extend_ix(program_id, key_pda);

    let res = mollusk.process_and_validate_instruction_chain(
        &[
            (&ix_init, &[Check::success()]),
            (&ix_ext1, &[Check::success()]),
            (&ix_ext2, &[Check::success()]),
        ],
        &accounts,
    );
    let total_cu = res.compute_units_consumed;
    let key_acc = res.get_account(&key_pda).expect("key account exists").clone();
    assert_eq!(key_acc.owner, program_id);
    assert_eq!(key_acc.data.len(), KEY_ACCOUNT_LEN);
    assert_eq!(&key_acc.data[0..4], b"MLD4");
    assert_eq!(key_acc.data[4], 2);
    assert_eq!(key_acc.data[5], 20);
    (key_pda, key_acc, total_cu)
}

#[test]
fn test_01_prove_two_nonces() {
    let (mollusk, program_id) = setup_mollusk();
    let owner = OWNER_STR.parse::<Address>().unwrap();

    for i in 0u8..2 {
        let nonce = [0xA0 + i; 32];
        let mut data = Vec::with_capacity(40);
        data.extend_from_slice(&PROVE);
        data.extend_from_slice(&nonce);
        let ix = Instruction::new_with_bytes(program_id, &data, vec![]);
        let expected = sha256(&[&nonce, owner.as_ref()]);
        let res = mollusk.process_and_validate_instruction(
            &ix,
            &[],
            &[Check::success(), Check::return_data(&expected)],
        );
        println!("prove[{}] CU: {}", i, res.compute_units_consumed);
    }

    // Wrong length fails
    let bad_ix = Instruction::new_with_bytes(program_id, &PROVE, vec![]);
    let bad_res = mollusk.process_instruction(&bad_ix, &[]); assert!(bad_res.program_result.is_err());
}

#[test]
fn test_02_setup_and_verify_three_fresh_messages() {
    let (mollusk, program_id) = setup_mollusk();
    let (pk, sk) = ml_dsa_44::try_keygen().unwrap();
    let pk_bytes = pk.clone().into_bytes();

    let (key_pda, key_acc, setup_cu) = run_setup(&mollusk, program_id, &pk_bytes, 0);
    println!("setup [init, extend, extend] total CU: {}", setup_cu);
    assert!(setup_cu < 1_400_000, "setup must fit in one 1.4M CU tx");

    let mut max_verify_cu = 0u64;
    for i in 0u8..3 {
        let msg = sha256(&[b"fresh-msg", &[i]]);
        let sig = sk.try_sign(&msg, &[]).unwrap();
        assert!(pk.verify(&msg, &sig, &[]));
        let ix = build_verify_ix(program_id, key_pda, &msg, &sig);
        let res = mollusk.process_and_validate_instruction(
            &ix,
            &[(key_pda, key_acc.clone())],
            &[Check::success()],
        );
        println!("verify[{}] CU: {}", i, res.compute_units_consumed);
        max_verify_cu = max_verify_cu.max(res.compute_units_consumed);
    }
    println!("MAX verify CU: {}", max_verify_cu);
}

#[test]
fn test_03_all_five_judge_tamper_cases_rejected() {
    let (mollusk, program_id) = setup_mollusk();
    let (pk, sk) = ml_dsa_44::try_keygen().unwrap();
    let pk_bytes = pk.into_bytes();
    let (key_pda, key_acc, _) = run_setup(&mollusk, program_id, &pk_bytes, 0);

    let msg = sha256(&[b"tamper-test-msg"]);
    let sig = sk.try_sign(&msg, &[]).unwrap();
    assert_eq!(sig.len(), 2420);

    // 1. Flip one byte of c_tilde (0..32)
    let mut bad_c = sig;
    bad_c[13] ^= 0x01;
    let res = mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &bad_c), &[(key_pda, key_acc.clone())]);
    assert!(res.program_result.is_err(), "flipped c_tilde must fail");

    // 2. Flip one byte of z (32..2336)
    let mut bad_z = sig;
    bad_z[500] ^= 0x04;
    let res = mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &bad_z), &[(key_pda, key_acc.clone())]);
    assert!(res.program_result.is_err(), "flipped z must fail");

    // 3. Flip one byte of hint (count byte at 2416..2420 or used index)
    let mut bad_hint = sig;
    bad_hint[2419] ^= 0x01;
    let res = mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &bad_hint), &[(key_pda, key_acc.clone())]);
    assert!(res.program_result.is_err(), "flipped hint count must fail");

    // 4. Unused hint index byte set to nonzero (hint indices are 2336..2416; used count is sig[2419] <= 80)
    let used_count = sig[2419] as usize;
    assert!(used_count < 80, "expected unused hint slot");
    let mut bad_unused = sig;
    bad_unused[2336 + used_count] = 0x01;
    let res = mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &bad_unused), &[(key_pda, key_acc.clone())]);
    assert!(res.program_result.is_err(), "nonzero unused hint byte must fail");

    // 5. Valid signature with a different message
    let mut other_msg = msg;
    other_msg[0] ^= 0x80;
    let res = mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &other_msg, &sig), &[(key_pda, key_acc.clone())]);
    assert!(res.program_result.is_err(), "different message must fail");
}

#[test]
fn test_04_owner_and_state_and_prefund_guards() {
    let (mollusk, program_id) = setup_mollusk();
    let (pk, sk) = ml_dsa_44::try_keygen().unwrap();
    let pk_bytes = pk.into_bytes();

    // Pre-funded PDA works cleanly
    let (key_pda, key_acc, _) = run_setup(&mollusk, program_id, &pk_bytes, 1_000_000);
    let msg = sha256(&[b"guard-test"]);
    let sig = sk.try_sign(&msg, &[]).unwrap();

    // Wrong owner (attacker-owned account with identical prepared key bytes!) MUST fail
    let mut forged = key_acc.clone();
    forged.owner = Address::new_unique();
    let res = mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &sig), &[(key_pda, forged)]);
    assert!(res.program_result.is_err(), "wrong owner account must fail");

    // Executable account MUST fail
    let mut exec_acc = key_acc.clone();
    exec_acc.executable = true;
    let res = mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &sig), &[(key_pda, exec_acc)]);
    assert!(res.program_result.is_err(), "executable account must fail");

    // Unready (state = 1) account MUST fail
    let mut unready = key_acc.clone();
    unready.data[4] = 1;
    let res = mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &sig), &[(key_pda, unready)]);
    assert!(res.program_result.is_err(), "unready account must fail");

    // Re-init already-registered account MUST fail
    let payer = Address::new_unique();
    let (sys_id, sys_acc) = keyed_account_for_system_program();
    let reinit = build_init_ix(program_id, payer, key_pda, &pk_bytes);
    let res = mollusk.process_instruction(
        &reinit,
        &[
            (payer, Account::new(5_000_000_000, 0, &sys_id)),
            (key_pda, key_acc.clone()),
            (sys_id, sys_acc),
        ],
    );
    assert!(res.program_result.is_err(), "re-init must fail");
}


fn hex_decode(s: &str) -> Vec<u8> {
    let b = s.as_bytes();
    assert_eq!(b.len() % 2, 0);
    (0..b.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(std::str::from_utf8(&b[i..i + 2]).unwrap(), 16).unwrap())
        .collect()
}

fn extract_json_hex_values(json: &str, key: &str) -> Vec<String> {
    let needle = format!("\"{}\": \"", key);
    let mut out = Vec::new();
    let mut rest = json;
    while let Some(pos) = rest.find(&needle) {
        let after = &rest[pos + needle.len()..];
        let end = after.find('"').unwrap();
        out.push(after[..end].to_string());
        rest = &after[end + 1..];
    }
    out
}

#[test]
fn test_05_noble_post_quantum_071_interop() {
    let path = std::env::var("NOBLE_VECTORS")
        .unwrap_or_else(|_| "../noble-vectors.json".to_string());
    let Ok(json) = std::fs::read_to_string(&path) else {
        println!("Skipping noble interop (no vector file at {})", path);
        return;
    };
    let pk_hex = extract_json_hex_values(&json, "publicKeyHex").remove(0);
    let pk = hex_decode(&pk_hex);
    assert_eq!(pk.len(), 1312);

    let msgs = extract_json_hex_values(&json, "messageHex");
    let sigs = extract_json_hex_values(&json, "signatureHex");
    assert_eq!(msgs.len(), 3);
    assert_eq!(sigs.len(), 3);

    let (mollusk, program_id) = setup_mollusk();
    let (key_pda, key_acc, setup_cu) = run_setup(&mollusk, program_id, &pk, 0);
    println!("noble[0.7.1] setup CU: {}", setup_cu);

    let mut max_cu = 0u64;
    for i in 0..3 {
        let msg: [u8; 32] = hex_decode(&msgs[i]).try_into().unwrap();
        let sig = hex_decode(&sigs[i]);
        assert_eq!(sig.len(), 2420);
        let res = mollusk.process_and_validate_instruction(
            &build_verify_ix(program_id, key_pda, &msg, &sig),
            &[(key_pda, key_acc.clone())],
            &[Check::success()],
        );
        println!("noble[0.7.1] verify[{}] CU: {}", i, res.compute_units_consumed);
        max_cu = max_cu.max(res.compute_units_consumed);
    }
    println!("noble[0.7.1] MAX verify CU: {}", max_cu);

    // Also verify all 5 tamper rejections on a real noble 0.7.1 signature
    let msg: [u8; 32] = hex_decode(&msgs[0]).try_into().unwrap();
    let sig = hex_decode(&sigs[0]);
    let mut bad_c = sig.clone(); bad_c[0] ^= 1;
    assert!(mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &bad_c), &[(key_pda, key_acc.clone())]).program_result.is_err());
    let mut bad_z = sig.clone(); bad_z[1000] ^= 1;
    assert!(mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &bad_z), &[(key_pda, key_acc.clone())]).program_result.is_err());
    let mut bad_h = sig.clone(); bad_h[2416] ^= 1;
    assert!(mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &bad_h), &[(key_pda, key_acc.clone())]).program_result.is_err());
    let used = sig[2419] as usize;
    let mut bad_u = sig.clone(); bad_u[2336 + used] = 1;
    assert!(mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &msg, &bad_u), &[(key_pda, key_acc.clone())]).program_result.is_err());
    let mut bad_m = msg; bad_m[31] ^= 1;
    assert!(mollusk.process_instruction(&build_verify_ix(program_id, key_pda, &bad_m, &sig), &[(key_pda, key_acc.clone())]).program_result.is_err());
}
