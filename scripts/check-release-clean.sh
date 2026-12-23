#!/usr/bin/env bash
# Verify the Qubitstead public release pack is free of secrets/local paths and that CHECKSUMS.sha256 matches.
# Usage: scripts/check-release-clean.sh [optional path to a rebuilt vector.so to compare against the pinned hash]
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 2
fail=0
ok()  { printf 'PASS  %s\n' "$1"; }
bad() { printf 'FAIL  %s\n' "$1"; fail=1; }

# Forbidden strings are assembled from pieces so this script does not match itself.
P1="/work"; P1="${P1}space/"
P2="/ho";   P2="${P2}me/box"
P3="/Us";   P3="${P3}ers/"

scan() { # label, grep args...
  local label="$1"; shift
  local hits
  hits="$(grep -rIn --exclude-dir=.git "$@" . 2>/dev/null)"
  if [ -n "$hits" ]; then bad "$label"; printf '%s\n' "$hits" | sed 's/^/      /'; else ok "$label"; fi
}

echo "== Qubitstead release pack clean check: $ROOT"

scan "no local build paths" -F -e "$P1" -e "$P2" -e "$P3"
scan "no PEM private key blocks" -E -- '-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----'
scan "no OpenSSH/PGP private key blocks" -E -- 'BEGIN (OPENSSH|PGP) PRIVAT[E] KEY'
scan "no seed-phrase / mnemonic assignments" -i -E -- '(mnemonic|seed[ _-]?phrase|passphrase)["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"']?[a-z]+( [a-z]+){11,}'
scan "no secret assignments with values" -i -E -- '(api[_-]?key|secret[_-]?key|private[_-]?key|auth[_-]?token|password)[[:space:]]*[:=][[:space:]]*["'"'"'][A-Za-z0-9+/=_-]{16,}'
scan "no GitHub/Slack/AWS style tokens" -E -- '(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})'

# Solana CLI keypair JSON: an array of 64 byte values.
kp=""
while IFS= read -r f; do
  if grep -qE '^[[:space:]]*\[[[:space:]]*([0-9]{1,3}[[:space:]]*,[[:space:]]*){63}[0-9]{1,3}[[:space:]]*\][[:space:]]*$' "$f"; then kp="$kp$f"$"\n"; fi
done < <(find . -type f -name '*.json' -not -path './.git/*')
if [ -n "$kp" ]; then bad "no 64-byte keypair JSON arrays"; printf '%b' "$kp" | sed 's/^/      /'; else ok "no 64-byte keypair JSON arrays"; fi

# Forbidden file names.
names="$(find . -not -path './.git/*' \( -name '.env' -o -name '.env.*' -o -name '*keypair*.json' -o -name '*.pem' -o -name '*.key' -o -name 'id.json' -o -name '*.so' \) )"
if [ -n "$names" ]; then bad "no secret/binary file names (.env, keypair, .pem, .key, .so)"; printf '%s\n' "$names" | sed 's/^/      /'; else ok "no secret/binary file names (.env, keypair, .pem, .key, .so)"; fi

links="$(find . -type l -not -path './.git/*')"
if [ -n "$links" ]; then bad "no symlinks"; printf '%s\n' "$links" | sed 's/^/      /'; else ok "no symlinks"; fi

# Checksums.
PIN="0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8"
if [ ! -f CHECKSUMS.sha256 ]; then bad "CHECKSUMS.sha256 present"; else
  if grep -qE "^${PIN}[[:space:]]+\*?vector\.so$" CHECKSUMS.sha256; then ok "CHECKSUMS.sha256 pins vector.so = ${PIN}"; else bad "CHECKSUMS.sha256 pins vector.so = ${PIN}"; fi
  out="$(sha256sum -c CHECKSUMS.sha256 --ignore-missing 2>&1)"; rc=$?
  printf '%s\n' "$out" | sed 's/^/      /'
  if [ $rc -eq 0 ]; then ok "included files match CHECKSUMS.sha256"; else bad "included files match CHECKSUMS.sha256"; fi
  for req in patches/vector-v3-patch.diff tools/verify-birth-record.mjs; do
    if grep -qE "[[:space:]]\*?(./)?${req}$" CHECKSUMS.sha256 && [ -f "$req" ]; then ok "checksum listed for $req"; else bad "checksum listed for $req"; fi
  done
fi

if [ "$#" -ge 1 ]; then
  if [ -f "$1" ]; then
    h="$(sha256sum "$1" | cut -d' ' -f1)"; sz="$(stat -c %s "$1")"
    if [ "$h" = "$PIN" ] && [ "$sz" = "570992" ]; then ok "supplied vector.so matches pinned hash and size ($sz B)"; else bad "supplied vector.so matches pinned hash and size (got $h, $sz B)"; fi
  else bad "supplied vector.so path exists"; fi
fi

echo
if [ $fail -eq 0 ]; then echo "RESULT: CLEAN"; exit 0; else echo "RESULT: NOT CLEAN"; exit 1; fi
