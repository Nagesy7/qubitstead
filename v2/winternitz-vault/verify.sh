#!/usr/bin/env bash
# Reproducible build + test for the Challenge 3 Winternitz vault. DEVNET / LOCAL ONLY. No keys are read or needed.
# Needs: Solana/Agave 4.4+ toolchain (cargo-build-sbf, SBPF v3), Rust, network access for crates.io.
# Build artifacts go to $CARGO_TARGET_DIR (default /tmp/qbtstd-ch3-target), never into this folder.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/qbtstd-ch3-target}"
export PATH="${AGAVE_BIN:-$HOME/.local/share/solana-agave441/active_release/bin}:$PATH"

echo "== build SBF program"
( cd "$HERE/program" && cargo build-sbf )
SO="$CARGO_TARGET_DIR/deploy/winternitz_vault.so"
ls -l "$SO"; sha256sum "$SO"
echo "expected deployed sha256: 39169f2574c61c5c64ef2a808f34693500c5956e90b7907abdbe00230e381352 (16296 bytes)"

echo "== Mollusk tests (runs the real .so: prove, open+spend x3, wrong recipient, 4 flipped bytes, double spend, top-up then spend, re-open, prefund)"
( cd "$HERE/host-tests" && SBF_OUT_DIR="$CARGO_TARGET_DIR/deploy" CARGO_TARGET_DIR="${CARGO_TARGET_DIR}-host" cargo test --release -- --nocapture --test-threads=2 2>&1 | grep -v 'stable_log\|Compiling\|Downloaded\|Downloading' )

cat <<'EOF'

== Optional: live e2e (simulations of the judge cases + one real open+spend tx), local validator or devnet
  cd client && bun install
  RPC_URL=https://api.devnet.solana.com PROGRAM_ID=<program id> PAYER_KEYPAIR=<builder keypair json> bun run e2e.ts --send
  (omit --send to simulate only. Each Winternitz key is one-time: the script generates fresh keys per run.)
EOF
