//! Qubitstead v2 crypto-agility test.
//!
//! Runs inside Blueshift Vector's own Mollusk test crate (see ../run.sh), against
//! the real verifier builds in tests/verifiers/ and the vendored verifiable
//! build of the Vector program (crates/testing/vector.so). Local only: no
//! validator, no RPC, no keys other than throwaway test keys generated here.
//!
//! Scenario (per target scheme, in two modes):
//!   1. Create a Falcon-512 vault with a real `Initialize`, fund it.
//!   2. Spend under Falcon-512 (baseline), measure CU + tx size.
//!   3. `Migrate` to ML-DSA-44 / XMSS / Falcon-512(new key) in place:
//!        atomic: Migrate + as many new-key Initialize as fit, then the rest;
//!        split : Migrate alone, check the no-key limbo, then Initialize.
//!   4. Funds, address and system PDA unchanged; old Falcon key (and stale /
//!      landed Falcon signatures) can no longer spend; new key spends.
//! Every measurement is printed as `QBTSTD_METRIC|label|status|cu|v1_bytes|legacy_bytes|ix_data_bytes|n_ix`.

use crate::common::{at, process_transaction};
use crate::keys::{
    any_key, falcon512_identity, signature_len, xmss, Owner, FALCON512, MLDSA44,
    MLDSA44_IDENTITY_LEN, MLDSA44_PUBLIC_KEY_LEN, XMSS,
};
use crate::rotation::fill;
use crate::schemes::SCHEMES;
use fips204::{
    ml_dsa_44,
    traits::{KeyGen, SerDes, Signer},
};
use mollusk_svm::{
    program::{create_program_account_loader_v3, keyed_account_for_system_program},
    result::types::TransactionProgramResult::{self, Failure, Success},
    Mollusk,
};
use pqcrypto_falcon::falcon512;
use pqcrypto_traits::sign::{DetachedSignature, PublicKey as _};
use solana_account::Account;
use solana_address::Address;
use solana_instruction::Instruction;
use solana_message::v1::{Message as V1Message, TransactionConfig, MAX_HEAP_SIZE};
use solana_system_interface::instruction::transfer;
use std::{cell::Cell, rc::Rc};
use vector_signer::{
    create_withdraw_instruction, execute, find_system_pda, signed, Options, VectorAccount,
    ID as VECTOR_PROGRAM,
};
use vector_testing::{outer_signer, AnyKey, NEVER_EXPIRES};

const HEADER: usize = VectorAccount::HEADER_LEN;
const SOL: u64 = 1_000_000_000;
const VAULT_LAMPORTS: u64 = 5 * SOL;
const SYSTEM_PDA_LAMPORTS: u64 = 2 * SOL;
const SPEND: u64 = 1_000_000;

// ---------------------------------------------------------------- key makers

fn falcon_owner() -> Owner<'static> {
    let (public, secret) = falcon512::keypair();
    let identity = falcon512_identity(public.as_bytes().try_into().unwrap());
    Owner::new(any_key(FALCON512, &identity), move |digest| {
        let mut signature = falcon512::detached_sign(&signed(digest), &secret)
            .as_bytes()
            .to_vec();
        signature.resize(signature_len(&FALCON512), 0);
        Ok(signature)
    })
}

fn mldsa44_owner(seed: u8) -> Owner<'static> {
    let (public_key, key) = ml_dsa_44::KG::keygen_from_seed(&[seed; 32]);
    let identity = public_key.into_bytes();
    let any_key = AnyKey {
        identity_len: MLDSA44_IDENTITY_LEN,
        ..AnyKey::new(MLDSA44, &identity, signature_len(&MLDSA44))
    };
    Owner::new(any_key, move |digest| {
        Ok(key
            .try_sign_with_seed(&[0; 32], &signed(digest), &[])?
            .to_vec())
    })
}

/// An XMSS owner whose leaf can be steered: the owner signs at `leaf`.
fn xmss_owner(seed: u8) -> (Owner<'static>, Rc<Cell<u32>>) {
    let leaf = Rc::new(Cell::new(0u32));
    let l = leaf.clone();
    let mut state = u64::from(seed);
    let key = solana_xmss::hazmat::SecretKey::generate(fill(&mut state)).unwrap();
    let owner = xmss(&key.verifying_key().to_bytes(), 0, move |digest| {
        Ok(key
            .sign_at(l.get(), digest, fill(&mut state))?
            .as_bytes()
            .to_vec())
    });
    (owner, leaf)
}

/// `owner`'s key, at the vault at `vector`, which migrates to it.
fn at_vector(mut owner: Owner<'_>, vector: Address) -> Owner<'_> {
    owner.account = vector_signer::Account::from_address(vector, owner.account.key().clone());
    owner
}

// ------------------------------------------------------------------- sizing

/// (V1 tx bytes, legacy tx bytes, total instruction data bytes).
fn sizes(payer: &Address, ixs: &[Instruction]) -> (usize, usize, usize) {
    let limits = TransactionConfig::empty()
        .with_priority_fee(u64::MAX)
        .with_compute_unit_limit(u32::MAX)
        .with_loaded_accounts_data_size_limit(u32::MAX)
        .with_heap_size(MAX_HEAP_SIZE);
    let m = V1Message::try_compile_with_config(payer, ixs, solana_hash::Hash::default(), limits)
        .expect("compiles as V1");
    let sigs = usize::from(m.header.num_required_signatures);
    let v1 = 1 + m.size() + 64 * sigs;
    let legacy_msg = solana_message::Message::new(ixs, Some(payer));
    let legacy = 1 + 64 * usize::from(legacy_msg.header.num_required_signatures)
        + legacy_msg.serialize().len();
    let data = ixs.iter().map(|i| i.data.len()).sum();
    (v1, legacy, data)
}

// -------------------------------------------------------------------- world

struct Vault {
    mollusk: Mollusk,
    payer: Address,
    receiver: Address,
    vector: Address,
    system_pda: Address,
    accounts: Vec<(Address, Account)>,
}

impl Vault {
    /// A real `Initialize` of `owner`'s key at slot 4, funded, then warped to slot 10.
    fn create(owner: &Owner, label: &str) -> Self {
        let mut mollusk = at(4);
        mollusk.compute_budget.compute_unit_limit = 1_400_000;
        let payer = outer_signer();
        let receiver = Address::new_unique();
        let vector = owner.account.address();
        let (system_pda, _) = find_system_pda(&vector);
        let mut accounts = vec![
            (payer, Account::new(1_000 * SOL, 0, &Address::default())),
            (receiver, Account::new(SOL, 0, &Address::default())),
            (vector, Account::default()),
            (system_pda, Account::new(SYSTEM_PDA_LAMPORTS, 0, &Address::default())),
            keyed_account_for_system_program(),
        ];
        for (_, verifier) in SCHEMES {
            accounts.push((verifier, create_program_account_loader_v3(&verifier)));
        }
        let mut vault = Self { mollusk, payer, receiver, vector, system_pda, accounts };
        let calls = owner.account.initialize(&payer).unwrap();
        for (i, initialize) in calls.iter().enumerate() {
            let r = vault.send(&format!("{label}:initialize[{i}]"), std::slice::from_ref(initialize));
            assert_eq!(r, Success, "{label} initialize[{i}]");
        }
        // Deposit into the vault PDA.
        vault.account_mut(&vector).lamports += VAULT_LAMPORTS;
        vault.mollusk.warp_to_slot(10);
        vault
    }

    fn account(&self, a: &Address) -> &Account {
        &self.accounts.iter().find(|(k, _)| k == a).unwrap().1
    }
    fn account_mut(&mut self, a: &Address) -> &mut Account {
        &mut self.accounts.iter_mut().find(|(k, _)| k == a).unwrap().1
    }
    fn lamports(&self, a: &Address) -> u64 {
        self.account(a).lamports
    }
    fn nonce(&self) -> [u8; 32] {
        self.account(&self.vector).data[..32].try_into().unwrap()
    }

    fn run_tx(&self, label: &str, ixs: &[Instruction]) -> (TransactionProgramResult, Vec<(Address, Account)>) {
        let r = process_transaction(&self.mollusk, ixs, &self.accounts, &[]);
        let (v1, legacy, data) = sizes(&self.payer, ixs);
        let status = if r.program_result == Success {
            "ok".to_string()
        } else {
            format!("fail({:?})", r.program_result).replace('|', "/")
        };
        println!(
            "QBTSTD_METRIC|{label}|{status}|{}|{v1}|{legacy}|{data}|{}",
            r.compute_units_consumed,
            ixs.len()
        );
        (r.program_result, r.resulting_accounts)
    }

    /// Send and commit on success.
    fn send(&mut self, label: &str, ixs: &[Instruction]) -> TransactionProgramResult {
        let (result, resulting) = self.run_tx(label, ixs);
        if result == Success {
            for (k, a) in resulting {
                match self.accounts.iter_mut().find(|(x, _)| *x == k) {
                    Some(slot) => slot.1 = a,
                    None => self.accounts.push((k, a)),
                }
            }
        }
        result
    }

    /// Measure without committing.
    fn dry(&self, label: &str, ixs: &[Instruction]) -> TransactionProgramResult {
        self.run_tx(label, ixs).0
    }

    fn try_run(
        &self,
        signer: &mut Owner,
        instructions: &[Instruction],
        after: &[Instruction],
    ) -> Result<Vec<Instruction>, vector_signer::SignError> {
        let options = Options { after, ..NEVER_EXPIRES };
        Ok(execute(&mut [signer.at(self.nonce())], &self.payer, instructions, &options)?.instructions)
    }

    fn run(&self, s: &mut Owner, ix: &[Instruction], after: &[Instruction]) -> Vec<Instruction> {
        self.try_run(s, ix, after).unwrap()
    }

    fn withdraw(&self, s: &mut Owner) -> Vec<Instruction> {
        let ix = create_withdraw_instruction(&self.vector, &self.receiver, SPEND);
        self.run(s, &[ix], &[])
    }

    /// A System transfer out of the vault's *system* PDA (where SOL / tokens
    /// "controlled by" the vector account live).
    fn system_spend(&self, s: &mut Owner) -> Vec<Instruction> {
        let ix = transfer(&self.system_pda, &self.receiver, SPEND);
        self.run(s, &[ix], &[])
    }
}

fn is_fail_at(r: &TransactionProgramResult, idx: usize) -> bool {
    matches!(r, Failure(i, _) if *i == idx)
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Atomic,
    Split,
}

enum Target {
    MlDsa44,
    Xmss,
    Falcon512,
}

impl Target {
    fn name(&self) -> &'static str {
        match self {
            Target::MlDsa44 => "mldsa44",
            Target::Xmss => "xmss",
            Target::Falcon512 => "falcon512",
        }
    }
}

/// The whole Falcon-512 -> `target` crypto-agility scenario.
fn scenario(target: Target, mode: Mode) {
    let tag = format!(
        "falcon512->{}:{}",
        target.name(),
        if mode == Mode::Atomic { "atomic" } else { "split" }
    );
    // ---- 1. Falcon-512 vault, exactly as Initialize creates it.
    let mut old = falcon_owner();
    let mut vault = Vault::create(&old, &tag);
    let vector = vault.vector;
    assert_eq!(vault.account(&vector).owner, VECTOR_PROGRAM);
    let data_len_before = vault.account(&vector).data.len();

    // ---- 2. Falcon-512 baseline spends (committed): Withdraw and system-PDA transfer.
    let w = vault.withdraw(&mut old);
    assert_eq!(vault.send(&format!("{tag}:falcon512-withdraw"), &w), Success);
    let s = vault.system_spend(&mut old);
    assert_eq!(vault.send(&format!("{tag}:falcon512-system-transfer"), &s), Success);
    // A Falcon spend signed now, never sent, and the one that already landed:
    // neither may work after the migration.
    let stale_unsent = vault.withdraw(&mut old);
    let landed = w.clone();

    let vault_before = vault.lamports(&vector);
    let system_before = vault.lamports(&vault.system_pda);
    let receiver_before = vault.lamports(&vault.receiver);

    // ---- 3. The new key.
    let mut xmss_leaf: Option<Rc<Cell<u32>>> = None;
    let mut new = match target {
        Target::MlDsa44 => at_vector(mldsa44_owner(42), vector),
        Target::Xmss => {
            let (o, leaf) = xmss_owner(43);
            xmss_leaf = Some(leaf);
            at_vector(o, vector)
        }
        Target::Falcon512 => at_vector(falcon_owner(), vector),
    };
    let calls = new.account.migrate(&vault.payer, new.account.key()).unwrap();
    println!("QBTSTD_INFO|{tag}|migrate_calls|{}", calls.len());

    match mode {
        Mode::Atomic => {
            // Migrate + as many Initialize as the V1 size limit allows.
            let mut sent = 1;
            for take in (1..=calls.len()).rev() {
                if let Ok(ixs) = vault.try_run(&mut old, &calls[..1], &calls[1..take]) {
                    let r = vault.send(&format!("{tag}:migrate+initialize x{}", take - 1), &ixs);
                    assert_eq!(r, Success, "{tag} atomic migrate");
                    sent = take;
                    break;
                }
            }
            println!("QBTSTD_INFO|{tag}|atomic_calls_in_first_tx|{sent}");
            for (i, initialize) in calls[sent..].iter().enumerate() {
                let r = vault.send(&format!("{tag}:initialize-later[{i}]"), std::slice::from_ref(initialize));
                assert_eq!(r, Success, "{tag} later initialize");
            }
        }
        Mode::Split => {
            let ixs = vault.run(&mut old, &calls[..1], &[]);
            assert_eq!(vault.send(&format!("{tag}:migrate-only"), &ixs), Success);
            // Limbo: nonce is zero and nothing acts for the vault.
            assert_eq!(vault.nonce(), [0; 32], "{tag}: nonce cleared by Migrate");
            // The SDK will not sign at a zero nonce, so sign at an arbitrary one.
            let ix = create_withdraw_instruction(&vault.vector, &vault.receiver, SPEND);
            let options = Options { after: &[], ..NEVER_EXPIRES };
            let w = execute(&mut [old.at([1; 32])], &vault.payer, &[ix.clone()], &options)
                .unwrap()
                .instructions;
            let r = vault.dry(&format!("{tag}:LIMBO-old-falcon-withdraw"), &w);
            assert!(is_fail_at(&r, 0), "{tag}: old key refused in limbo: {r:?}");
            for (name, ixs) in [("stale-unsent", &stale_unsent), ("already-landed-replay", &landed)] {
                let r = vault.dry(&format!("{tag}:LIMBO-old-falcon-{name}"), ixs);
                assert!(matches!(r, Failure(..)), "{tag}: limbo {name} refused: {r:?}");
            }
            for (i, initialize) in calls[1..].iter().enumerate() {
                assert_eq!(vault.nonce(), [0; 32]);
                let r = vault.send(&format!("{tag}:initialize[{i}]"), std::slice::from_ref(initialize));
                assert_eq!(r, Success, "{tag} initialize[{i}]");
            }
        }
    }

    // ---- 4. Same address, same funds, new key stored.
    assert_eq!(vault.account(&vector).owner, VECTOR_PROGRAM);
    let after_len = vault.account(&vector).data.len();
    let vault_after = vault.lamports(&vector);
    assert!(vault_after >= vault_before, "{tag}: vault lamports never decrease");
    assert_eq!(vault.lamports(&vault.system_pda), system_before, "{tag}: system PDA untouched");
    assert_eq!(vault.lamports(&vault.receiver), receiver_before, "{tag}: nothing left the vault");
    println!(
        "QBTSTD_INFO|{tag}|vault_lamports_before|{vault_before}|after|{vault_after}|rent_topup|{}",
        vault_after - vault_before
    );
    println!("QBTSTD_INFO|{tag}|vector_account_bytes|before|{data_len_before}|after|{after_len}");
    assert_eq!(
        vault.account(&vector).data[64..96],
        match target {
            Target::MlDsa44 => MLDSA44.to_bytes(),
            Target::Xmss => XMSS.to_bytes(),
            Target::Falcon512 => FALCON512.to_bytes(),
        },
        "{tag}: stored verifier is the new scheme's"
    );
    if matches!(target, Target::MlDsa44) {
        assert_eq!(after_len, HEADER + MLDSA44_IDENTITY_LEN);
        assert_eq!(
            vault.account(&vector).data[HEADER..][..MLDSA44_PUBLIC_KEY_LEN],
            new.account.key().identity[..]
        );
    }

    // ---- 5. The old Falcon key can no longer authorize anything.
    // (a) fresh Falcon-signed spend at the vault's current nonce
    let w = vault.withdraw(&mut old);
    let r = vault.dry(&format!("{tag}:OLD-falcon-withdraw-after-migrate"), &w);
    assert!(is_fail_at(&r, 0), "{tag}: old Falcon withdraw refused: {r:?}");
    let s = vault.system_spend(&mut old);
    let r = vault.dry(&format!("{tag}:OLD-falcon-system-transfer-after-migrate"), &s);
    assert!(matches!(r, Failure(..)), "{tag}: old Falcon system spend refused: {r:?}");
    // (b) Falcon could try to migrate the vault away again
    {
        let attacker = at_vector(mldsa44_owner(99), vector);
        let calls = attacker.account.migrate(&vault.payer, attacker.account.key()).unwrap();
        let ixs = vault.run(&mut old, &calls[..1], &[]);
        let r = vault.dry(&format!("{tag}:OLD-falcon-re-migrate-after-migrate"), &ixs);
        assert!(matches!(r, Failure(..)), "{tag}: old Falcon re-migrate refused: {r:?}");
    }
    // (c) a Falcon signature made before the migration, never sent, and the one that landed
    for (name, ixs) in [("stale-unsent", &stale_unsent), ("already-landed-replay", &landed)] {
        let r = vault.dry(&format!("{tag}:OLD-falcon-{name}-after-migrate"), ixs);
        assert!(matches!(r, Failure(..)), "{tag}: {name} Falcon tx refused: {r:?}");
    }

    // ---- 6. The new key spends.
    let w = vault.withdraw(&mut new);
    let before = vault.lamports(&vault.receiver);
    assert_eq!(vault.send(&format!("{tag}:NEW-{}-withdraw", target.name()), &w), Success);
    assert_eq!(vault.lamports(&vault.receiver), before + SPEND);
    if let (Target::Xmss, Some(leaf)) = (&target, &xmss_leaf) {
        // XMSS state moved on: leaf 1 next; leaf 0 can never sign again.
        leaf.set(1);
        new.update = 2u32.to_le_bytes().to_vec();
    }
    let s = vault.system_spend(&mut new);
    let before = vault.lamports(&vault.receiver);
    assert_eq!(vault.send(&format!("{tag}:NEW-{}-system-transfer", target.name()), &s), Success);
    assert_eq!(vault.lamports(&vault.receiver), before + SPEND);
    assert_eq!(vault.lamports(&vault.system_pda), system_before - SPEND);

    // Same signature bytes, replayed, no longer land (nonce moved).
    let r = vault.dry(&format!("{tag}:NEW-replay-of-landed-tx"), &w);
    assert!(matches!(r, Failure(..)), "{tag}: replay refused: {r:?}");

    if let (Target::Xmss, Some(leaf)) = (&target, &xmss_leaf) {
        // Re-using leaf 0 (below the stored lowest-allowed leaf) is refused.
        leaf.set(0);
        new.update = 1u32.to_le_bytes().to_vec();
        let reuse = vault.withdraw(&mut new);
        let r = vault.dry(&format!("{tag}:NEW-xmss-leaf-reuse"), &reuse);
        assert!(matches!(r, Failure(..)), "{tag}: XMSS leaf reuse refused: {r:?}");
        // Positive control: the same transaction shape at the next fresh leaf (2) lands.
        leaf.set(2);
        new.update = 3u32.to_le_bytes().to_vec();
        let fresh = vault.withdraw(&mut new);
        assert_eq!(vault.send(&format!("{tag}:NEW-xmss-withdraw-leaf2-control"), &fresh), Success);
    }
}

#[test]
fn qbtstd_falcon512_to_mldsa44_atomic() {
    scenario(Target::MlDsa44, Mode::Atomic)
}
#[test]
fn qbtstd_falcon512_to_mldsa44_split() {
    scenario(Target::MlDsa44, Mode::Split)
}
#[test]
fn qbtstd_falcon512_to_xmss_atomic() {
    scenario(Target::Xmss, Mode::Atomic)
}
#[test]
fn qbtstd_falcon512_to_xmss_split() {
    scenario(Target::Xmss, Mode::Split)
}
#[test]
fn qbtstd_falcon512_to_new_falcon512_key_rotation() {
    scenario(Target::Falcon512, Mode::Atomic)
}

/// Falcon-512 verification cost depends on each (randomised) signature:
/// measure several.
#[test]
fn qbtstd_falcon512_cu_variance() {
    let mut old = falcon_owner();
    let vault = Vault::create(&old, "falcon-variance");
    for i in 0..8 {
        let w = vault.withdraw(&mut old);
        assert_eq!(vault.dry(&format!("falcon-variance:withdraw#{i}"), &w), Success);
    }
}

/// Per-scheme fresh-vault Initialize cost and a first spend, for the cost table.
#[test]
fn qbtstd_fresh_vault_cost_per_scheme() {
    let (mut mldsa, _) = (mldsa44_owner(7), ());
    let vault = Vault::create(&mldsa, "fresh-mldsa44");
    let w = vault.withdraw(&mut mldsa);
    assert_eq!(vault.dry("fresh-mldsa44:withdraw", &w), Success);
    let (mut x, _leaf) = xmss_owner(8);
    let vault = Vault::create(&x, "fresh-xmss");
    let w = vault.withdraw(&mut x);
    assert_eq!(vault.dry("fresh-xmss:withdraw", &w), Success);
}



/// Cost of `Migrate` itself: the source key is Ed25519 (about 5K CU to verify),
/// so migrate-only minus a plain Ed25519 spend is the Migrate overhead.
fn ed25519_source(target: Target) {
    use ed25519_dalek::SigningKey;
    let tag = format!("ed25519->{}", target.name());
    let key = SigningKey::from_bytes(&[5; 32]);
    let mut old = crate::keys::ed25519(&key);
    let mut vault = Vault::create(&old, &tag);
    let vector = vault.vector;
    let w = vault.withdraw(&mut old);
    assert_eq!(vault.dry(&format!("{tag}:ed25519-withdraw"), &w), Success);
    let new = match target {
        Target::MlDsa44 => at_vector(mldsa44_owner(11), vector),
        Target::Xmss => at_vector(xmss_owner(12).0, vector),
        Target::Falcon512 => at_vector(falcon_owner(), vector),
    };
    let calls = new.account.migrate(&vault.payer, new.account.key()).unwrap();
    let ixs = vault.run(&mut old, &calls[..1], &[]);
    assert_eq!(vault.send(&format!("{tag}:migrate-only"), &ixs), Success);
    for (i, initialize) in calls[1..].iter().enumerate() {
        let r = vault.send(&format!("{tag}:initialize[{i}]"), std::slice::from_ref(initialize));
        assert_eq!(r, Success);
    }
}

#[test]
fn qbtstd_migrate_overhead_from_ed25519_to_mldsa44() {
    ed25519_source(Target::MlDsa44)
}
#[test]
fn qbtstd_migrate_overhead_from_ed25519_to_xmss() {
    ed25519_source(Target::Xmss)
}
#[test]
fn qbtstd_migrate_overhead_from_ed25519_to_falcon512() {
    ed25519_source(Target::Falcon512)
}

