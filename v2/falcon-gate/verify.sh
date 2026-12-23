#!/usr/bin/env bash
# Reproducible build + test for the Challenge 4 Falcon Gate program. DEVNET / LOCAL ONLY. No keys are read or needed.
# Needs: Solana/Agave 4.4+ toolchain (cargo-build-sbf, SBPF v3), Rust, network access for crates.io.
# Build artifacts go to $CARGO_TARGET_DIR (default /tmp/qbtstd-ch4-target), never into this folder.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/qbtstd-ch4-target}"
export PATH="${AGAVE_BIN:-$HOME/.local/share/solana-agave441/active_release/bin}:$PATH"

echo "== build SBF program"
( cd "$HERE/program" && cargo build-sbf )
SO="$CARGO_TARGET_DIR/deploy/falcon_gate.so"
ls -l "$SO"; sha256sum "$SO"
echo "expected deployed sha256: 5845216a7e72294d726dfa07efcb4e18d4b459bf98d2719037158a2d1e71c150 (110104 bytes)"

echo "== Mollusk tests (runs the real .so: prove x2, 3 fresh keys, nonce 0->1, replay, 8 tamper/mismatch cases, edge cases)"
( cd "$HERE/host-tests" && SBF_OUT_DIR="$CARGO_TARGET_DIR/deploy" CARGO_TARGET_DIR="${CARGO_TARGET_DIR}-host" cargo test --release -- --nocapture --test-threads=2 2>&1 | grep -v 'stable_log\|Compiling\|Downloaded\|Downloading' )

cat <<'EOF'

== Optional: live e2e (simulations + real register/fund/transfer txs on devnet)
  cd client && bun install
  RPC_URL=https://api.devnet.solana.com PROGRAM_ID=<program id> PAYER_KEYPAIR=<builder keypair json> bun run e2e.ts --send
  (omit --send to simulate prove only.)
EOF
