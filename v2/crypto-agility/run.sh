#!/usr/bin/env bash
# Reproducible local-only crypto-agility test of Blueshift Vector (Migrate / XMSS / ML-DSA-44 / Falcon-512).
# Everything (clone, build artifacts, scratch) lives in /tmp. Nothing here touches any network
# beyond `git clone`/crates.io, any Solana cluster, any wallet or any key.
#
#   ./run.sh            # clone (if needed), run upstream suite + Qubitstead harness, write report
#   SKIP_UPSTREAM=1 ./run.sh   # only the Qubitstead harness
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="${QBTSTD_WORK:-/tmp/qbtstd-pr13}"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/qbtstd-pr13-target}"
REPO_URL="https://github.com/blueshift-gg/vector.git"
# Upstream master at the time of testing (contains PR #13 = 9a4d926, PR #37 Migrate, verifier-program refactor).
PIN="07d7ca379268e9fad099725ae10c0f5ec957e1af"

mkdir -p "$WORK"
if [ ! -d "$WORK/vector/.git" ]; then git clone "$REPO_URL" "$WORK/vector"; fi
cd "$WORK/vector"
git fetch --quiet origin || true
git checkout --quiet --detach "$PIN"
git reset --quiet --hard "$PIN"
git clean -qfd -e target
echo "vector @ $(git rev-parse HEAD)"

# The program under test: Blueshift's committed verifiable build (see README for why not rebuilt here).
mkdir -p target/deploy
cp crates/testing/vector.so target/deploy/vector_program.so
sha256sum crates/testing/vector.so tests/verifiers/*.so | tee "$WORK/artifact-sha256.txt"

# Overlay the Qubitstead harness onto the upstream test crate (a scratch clone only).
cp "$HERE/harness/qbtstd_crypto_agility.rs" tests/qbtstd_crypto_agility.rs
grep -q qbtstd_crypto_agility tests/lib.rs || printf '\n#[cfg(test)]\nmod qbtstd_crypto_agility;\n' >> tests/lib.rs
python3 - <<'PY'
import re
p='tests/Cargo.toml'
s=open(p).read()
add='solana-message = "4.6.0"\nsolana-hash = "4.7.0"\n'
if 'solana-hash' not in s:
    s=s.replace('[dev-dependencies]\n','[dev-dependencies]\n'+add,1)
    open(p,'w').write(s)
PY

if [ -z "${SKIP_UPSTREAM:-}" ]; then
  echo "== upstream suite (cargo test --workspace, harness module excluded by filter) =="
  RUST_LOG=off cargo test --workspace --no-fail-fast -- --skip qbtstd_ 2>&1 | grep -E '^(test result|running|test .*(FAILED|failed))' | tee "$WORK/upstream-summary.txt"
fi

echo "== Qubitstead crypto-agility harness =="
RUST_LOG=off cargo test -p vector-tests qbtstd_ -- --nocapture --test-threads=1 2>&1 | tee "$WORK/qbtstd-harness-full.log" \
  | grep -E 'QBTSTD_|^test |^running|^test result' | cut -c1-400 > "$WORK/qbtstd-harness.txt"
grep -E '^test result' "$WORK/qbtstd-harness.txt"

python3 "$HERE/make_report.py" "$WORK/qbtstd-harness.txt" "$HERE/BENCHMARK_REPORT.md" "$HERE/results.json" "$WORK/upstream-summary.txt" "$WORK/artifact-sha256.txt"
echo "report: $HERE/BENCHMARK_REPORT.md"


