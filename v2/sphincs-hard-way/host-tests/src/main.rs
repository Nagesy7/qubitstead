#[path = "../../program/src/slh_dsa.rs"]
mod slh_dsa;

use serde::Deserialize;
use sha2::{Digest, Sha256};
use slh_dsa::{set_host_sha256, verify_slh_dsa_sha2_128s, MSG_LEN, PK_LEN, SIG_LEN};
#[derive(Deserialize)]
struct Vector {
    #[serde(rename = "publicKey")]
    public_key: String,
    message: String,
    signature: String,
}

fn host_sha256(slices: &[&[u8]], out: &mut [u8; 32]) {
    let mut h = Sha256::new();
    for s in slices {
        h.update(s);
    }
    out.copy_from_slice(&h.finalize());
}

fn main() {
    set_host_sha256(host_sha256);

    let raw = std::fs::read_to_string("./vectors.json")
        .expect("read vectors.json");
    let vectors: Vec<Vector> = serde_json::from_str(&raw).expect("parse vectors.json");

    let mut passed = 0usize;
    let mut failed = 0usize;

    let mut check = |name: &str, cond: bool| {
        if cond {
            passed += 1;
        } else {
            eprintln!("FAIL: {}", name);
            failed += 1;
        }
    };

    for (vi, v) in vectors.iter().enumerate() {
        let pk: [u8; PK_LEN] = hex::decode(&v.public_key).unwrap().try_into().unwrap();
        let msg: [u8; MSG_LEN] = hex::decode(&v.message).unwrap().try_into().unwrap();
        let sig: [u8; SIG_LEN] = hex::decode(&v.signature).unwrap().try_into().unwrap();

        // Positive verification
        check(&format!("vec[{}] valid signature", vi), verify_slh_dsa_sha2_128s(&pk, &msg, &sig));

        if vi == 0 {
            // Wrong message
            let mut bad_msg = msg;
            bad_msg[0] ^= 0x01;
            check("tamper message[0]", !verify_slh_dsa_sha2_128s(&pk, &bad_msg, &sig));

            // Wrong PK.root (same PK.seed)
            let mut bad_pk_root = pk;
            bad_pk_root[31] ^= 0x80;
            check("tamper pk.root", !verify_slh_dsa_sha2_128s(&bad_pk_root, &msg, &sig));

            // Wrong PK.seed
            let mut bad_pk_seed = pk;
            bad_pk_seed[0] ^= 0x01;
            check("tamper pk.seed", !verify_slh_dsa_sha2_128s(&bad_pk_seed, &msg, &sig));

            // Tamper R (0..16)
            let mut bad_sig = sig;
            bad_sig[7] ^= 0x40;
            check("tamper R", !verify_slh_dsa_sha2_128s(&pk, &msg, &bad_sig));

            // Tamper FORS secret value (tree 0 and tree 13)
            for &t in &[0usize, 13] {
                let mut s = sig;
                s[16 + t * 208 + 5] ^= 0x10;
                check(&format!("tamper FORS sk tree {}", t), !verify_slh_dsa_sha2_128s(&pk, &msg, &s));
            }

            // Tamper FORS auth path (tree 3 level 0 and tree 11 level 11)
            for &(t, lvl) in &[(3usize, 0usize), (11, 11)] {
                let mut s = sig;
                s[16 + t * 208 + 16 + lvl * 16 + 3] ^= 0x08;
                check(&format!("tamper FORS auth tree {} lvl {}", t, lvl), !verify_slh_dsa_sha2_128s(&pk, &msg, &s));
            }

            // Tamper every single one of the 7 hypertree layers (both WOTS+ and XMSS auth path!)
            for layer in 0..7usize {
                let base = 2928 + layer * 704;
                let mut s_wots = sig;
                s_wots[base + (layer * 5 % 35) * 16 + 2] ^= 0x04;
                check(&format!("tamper HT layer {} WOTS+", layer), !verify_slh_dsa_sha2_128s(&pk, &msg, &s_wots));

                let mut s_auth = sig;
                s_auth[base + 35 * 16 + (layer % 9) * 16 + 9] ^= 0x02;
                check(&format!("tamper HT layer {} auth", layer), !verify_slh_dsa_sha2_128s(&pk, &msg, &s_auth));
            }
        }
    }

    println!("HOST TESTS: {} passed, {} failed", passed, failed);
    assert_eq!(failed, 0, "Some host tests failed!");
}
