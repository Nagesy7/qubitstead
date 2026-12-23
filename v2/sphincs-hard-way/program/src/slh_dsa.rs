//! FIPS 205 SLH-DSA-SHA2-128s (pure, empty context) verifier.
//! Zero heap allocations, < 1 KiB stack frame, optimized for Solana sol_sha256.

pub const PK_LEN: usize = 32;
pub const MSG_LEN: usize = 32;
pub const SIG_LEN: usize = 7_856;

const N: usize = 16;
const D: usize = 7;
const H_PRIME: usize = 9;
const A: usize = 12;
const K: usize = 14;
const WOTS_LEN: usize = 35;

const TYPE_WOTS_HASH: u8 = 0;
const TYPE_WOTS_PK: u8 = 1;
const TYPE_TREE: u8 = 2;
const TYPE_FORS_TREE: u8 = 3;
const TYPE_FORS_ROOTS: u8 = 4;

const FORS_OFFSET: usize = 16;
const FORS_TREE_SIZE: usize = N + A * N; // 208
const HT_OFFSET: usize = FORS_OFFSET + K * FORS_TREE_SIZE; // 2,928
const HT_LAYER_SIZE: usize = WOTS_LEN * N + H_PRIME * N; // 704

#[repr(align(8))]
struct AlignedBuf([u8; 118]);

#[cfg(target_os = "solana")]
#[repr(C)]
struct SolBytes {
    addr: *const u8,
    len: u64,
}

#[cfg(target_os = "solana")]
#[inline(always)]
fn sha256_slices(slices: &[&[u8]], out: &mut [u8; 32]) {
    unsafe {
        pinocchio::syscalls::sol_sha256(
            slices.as_ptr() as *const u8,
            slices.len() as u64,
            out.as_mut_ptr(),
        );
    }
}

/// Hash buf[0..102] using 2 odd-length slices [51, 51] -> 135 CU (85 + 25 + 25),
/// writing the 32-byte digest directly into buf[86..118] (in-place next M1!).
#[cfg(target_os = "solana")]
#[inline(always)]
fn sha256_102_inplace(buf: &mut [u8; 118]) {
    let base = buf.as_mut_ptr();
    let slices = [
        SolBytes { addr: base, len: 51 },
        SolBytes { addr: unsafe { base.add(51) }, len: 51 },
    ];
    unsafe {
        pinocchio::syscalls::sol_sha256(
            slices.as_ptr() as *const u8,
            2,
            base.add(86),
        );
    }
}

/// Hash buf[0..118] using 2 odd-length slices [59, 59] -> 143 CU (85 + 29 + 29).
#[cfg(target_os = "solana")]
#[inline(always)]
fn sha256_118(buf: &[u8; 118], out: &mut [u8; 32]) {
    let base = buf.as_ptr();
    let slices = [
        SolBytes { addr: base, len: 59 },
        SolBytes { addr: unsafe { base.add(59) }, len: 59 },
    ];
    unsafe {
        pinocchio::syscalls::sol_sha256(
            slices.as_ptr() as *const u8,
            2,
            out.as_mut_ptr(),
        );
    }
}

#[cfg(not(target_os = "solana"))]
pub type HostSha256Fn = fn(&[&[u8]], &mut [u8; 32]);

#[cfg(not(target_os = "solana"))]
static mut HOST_SHA256: Option<HostSha256Fn> = None;

#[cfg(not(target_os = "solana"))]
pub fn set_host_sha256(f: HostSha256Fn) {
    unsafe {
        HOST_SHA256 = Some(f);
    }
}

#[cfg(not(target_os = "solana"))]
#[inline(always)]
fn sha256_slices(slices: &[&[u8]], out: &mut [u8; 32]) {
    unsafe {
        HOST_SHA256.expect("call set_host_sha256 first")(slices, out);
    }
}

#[cfg(not(target_os = "solana"))]
#[inline(always)]
fn sha256_102_inplace(buf: &mut [u8; 118]) {
    let mut tmp = [0u8; 32];
    sha256_slices(&[&buf[0..51], &buf[51..102]], &mut tmp);
    buf[86..118].copy_from_slice(&tmp);
}

#[cfg(not(target_os = "solana"))]
#[inline(always)]
fn sha256_118(buf: &[u8; 118], out: &mut [u8; 32]) {
    sha256_slices(
        &[&buf[0..59], &buf[59..118]],
        out,
    );
}

#[inline(always)]
fn copy16(dst: &mut [u8], src: &[u8]) {
    dst[..16].copy_from_slice(&src[..16]);
}

/// Verify a pure SLH-DSA-SHA2-128s signature (empty context) over a 32-byte message.
#[inline(never)]
pub fn verify_slh_dsa_sha2_128s(
    pk: &[u8; PK_LEN],
    msg: &[u8; MSG_LEN],
    sig: &[u8; SIG_LEN],
) -> bool {
    let pk_seed = &pk[0..16];
    let pk_root = &pk[16..32];
    let r = &sig[0..16];

    // 1. H_msg(R, PK.seed, PK.root, 0x00 || 0x00 || msg) -> 30-byte digest
    let mut inner = [0u8; 32];
    let domain = [0u8, 0u8];
    sha256_slices(&[r, pk_seed, pk_root, &domain, msg], &mut inner);

    let mut digest = [0u8; 32];
    let counter0 = [0u8; 4];
    sha256_slices(&[r, pk_seed, &inner, &counter0], &mut digest);

    // Split digest[0..30]
    let mut tree_bytes = [0u8; 8];
    tree_bytes[1..8].copy_from_slice(&digest[21..28]);
    let mut cur_tree: u64 = u64::from_be_bytes(tree_bytes) & ((1u64 << 54) - 1);
    let mut cur_leaf: u32 = (u16::from_be_bytes([digest[28], digest[29]]) & 0x01FF) as u32;

    let mut aligned = AlignedBuf([0u8; 118]);
    let buf = &mut aligned.0;
    buf[0..16].copy_from_slice(pk_seed);

    let mut out = [0u8; 32];
    let mut scratch = [0u8; WOTS_LEN * N];

    // 2. FORS public key from signature (Algorithm 17)
    buf[64] = 0;
    buf[65..73].copy_from_slice(&cur_tree.to_be_bytes());
    buf[73] = TYPE_FORS_TREE;
    buf[74..78].copy_from_slice(&cur_leaf.to_be_bytes());

    let mut i: usize = 0;
    while i < K {
        let byte_pos = (i >> 1) * 3;
        let idx: u32 = if (i & 1) == 0 {
            ((digest[byte_pos] as u32) << 4) | ((digest[byte_pos + 1] as u32) >> 4)
        } else {
            (((digest[byte_pos + 1] as u32) & 0x0F) << 8) | (digest[byte_pos + 2] as u32)
        };

        let tree_off = FORS_OFFSET + i * FORS_TREE_SIZE;
        let mut tree_idx: u32 = ((i as u32) << A) + idx;

        // Leaf hash: F(pk_seed, adrs, sk_i) -> result in buf[86..102]
        buf[78..82].fill(0);
        buf[82..86].copy_from_slice(&tree_idx.to_be_bytes());
        copy16(&mut buf[86..102], &sig[tree_off..tree_off + N]);
        sha256_102_inplace(buf);
        copy16(&mut out[0..16], &buf[86..102]);

        // Auth path: 12 levels
        let mut j: usize = 0;
        while j < A {
            let auth_off = tree_off + N + j * N;
            tree_idx >>= 1;
            buf[81] = (j + 1) as u8;
            buf[82..86].copy_from_slice(&tree_idx.to_be_bytes());
            if ((idx >> j) & 1) == 0 {
                copy16(&mut buf[86..102], &out[0..16]);
                copy16(&mut buf[102..118], &sig[auth_off..auth_off + N]);
            } else {
                copy16(&mut buf[86..102], &sig[auth_off..auth_off + N]);
                copy16(&mut buf[102..118], &out[0..16]);
            }
            sha256_118(buf, &mut out);
            j += 1;
        }

        copy16(&mut scratch[i * N..(i + 1) * N], &out[0..16]);
        i += 1;
    }

    // FORS root compression: T_14
    buf[73] = TYPE_FORS_ROOTS;
    buf[78..86].fill(0);
    sha256_slices(&[&buf[0..86], &scratch[0..K * N]], &mut out);

    let mut node = [0u8; N];
    node.copy_from_slice(&out[0..16]);

    // 3. Hypertree verification: 7 layers (Algorithms 13, 11, 8)
    let mut wots_msg = [0u8; WOTS_LEN];
    let mut layer: usize = 0;
    while layer < D {
        let layer_off = HT_OFFSET + layer * HT_LAYER_SIZE;

        let mut csum: u32 = 0;
        let mut b: usize = 0;
        while b < N {
            let byte = node[b];
            let hi = byte >> 4;
            let lo = byte & 0x0F;
            wots_msg[2 * b] = hi;
            wots_msg[2 * b + 1] = lo;
            csum += (15 - hi as u32) + (15 - lo as u32);
            b += 1;
        }
        wots_msg[32] = ((csum >> 8) & 0x0F) as u8;
        wots_msg[33] = ((csum >> 4) & 0x0F) as u8;
        wots_msg[34] = (csum & 0x0F) as u8;

        // WOTS+ chains (Algorithm 8)
        buf[64] = layer as u8;
        buf[65..73].copy_from_slice(&cur_tree.to_be_bytes());
        buf[73] = TYPE_WOTS_HASH;
        buf[74..78].copy_from_slice(&cur_leaf.to_be_bytes());
        buf[78..85].fill(0);

        let mut c: usize = 0;
        while c < WOTS_LEN {
            let sig_c_off = layer_off + c * N;
            let start = wots_msg[c];
            if start < 15 {
                buf[81] = c as u8;
                copy16(&mut buf[86..102], &sig[sig_c_off..sig_c_off + N]);
                let mut s = start;
                while s < 15 {
                    buf[85] = s;
                    sha256_102_inplace(buf);
                    s += 1;
                }
                copy16(&mut scratch[c * N..(c + 1) * N], &buf[86..102]);
            } else {
                copy16(&mut scratch[c * N..(c + 1) * N], &sig[sig_c_off..sig_c_off + N]);
            }
            c += 1;
        }

        // WOTS+ public key compression: T_35
        buf[73] = TYPE_WOTS_PK;
        buf[78..86].fill(0);
        sha256_slices(&[&buf[0..86], &scratch[0..WOTS_LEN * N]], &mut out);

        // XMSS Merkle path (Algorithm 11): 9 levels
        buf[73] = TYPE_TREE;
        buf[74..86].fill(0);

        let auth_base = layer_off + WOTS_LEN * N;
        let mut tree_idx = cur_leaf;
        let mut j: usize = 0;
        while j < H_PRIME {
            let auth_off = auth_base + j * N;
            tree_idx >>= 1;
            buf[81] = (j + 1) as u8;
            buf[82..86].copy_from_slice(&tree_idx.to_be_bytes());
            if ((cur_leaf >> j) & 1) == 0 {
                copy16(&mut buf[86..102], &out[0..16]);
                copy16(&mut buf[102..118], &sig[auth_off..auth_off + N]);
            } else {
                copy16(&mut buf[86..102], &sig[auth_off..auth_off + N]);
                copy16(&mut buf[102..118], &out[0..16]);
            }
            sha256_118(buf, &mut out);
            j += 1;
        }

        node.copy_from_slice(&out[0..16]);

        cur_leaf = (cur_tree & 0x01FF) as u32;
        cur_tree >>= H_PRIME;
        layer += 1;
    }

    node == *pk_root
}
