#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_TARGET="${CARGO_TARGET_DIR:-/tmp/heavy-key-target}"
HOST_TARGET="${HOST_CARGO_TARGET_DIR:-/tmp/heavy-key-target-host}"

echo "==> Building heavy-key SBF v3 program..."
CARGO_TARGET_DIR="$OUT_TARGET" cargo-build-sbf --manifest-path "$ROOT/program/Cargo.toml" --arch v3

SO="$OUT_TARGET/deploy/heavy_key.so"
echo "==> Built: $SO ($(stat -c%s "$SO") bytes, sha256 $(sha256sum "$SO" | awk '{print $1}'))"

echo "==> Running Mollusk host tests (including FIPS 204 & @noble/post-quantum interop)..."
SBF_OUT_DIR="$OUT_TARGET/deploy" CARGO_TARGET_DIR="$HOST_TARGET"   cargo test --manifest-path "$ROOT/host-tests/Cargo.toml" -- --nocapture
