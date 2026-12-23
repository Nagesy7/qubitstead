// Shared helpers for the Qubitstead birth record tools. Local only: no network except the optional OTS calendar POST.
import { sha256 } from "@noble/hashes/sha2.js";
import { falcon512 } from "@noble/post-quantum/falcon.js";

export const RECORD_VERSION = 1;
export const SIG_DOMAIN = "qubitstead-birth-record-v1:"; // domain separation prefix; signed message = prefix || 32-byte digest
export const PLANNED_PROGRAM_ID = "7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8";
export const PLANNED_PROGRAM_SHA256 = "0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8";
export const SPLIT_KEYS = ["quantum_heist_vault", "training_vault", "bug_bounty", "build_and_running_costs", "offline_reserve"];
export const SPLIT_RULES = { quantum_heist_vault: 35, training_vault: 15, bug_bounty: 20, build_and_running_costs: 20, offline_reserve: 10 };
export const UPGRADE_POLICIES = ["locked_final", "upgradeable_retained"];
export const OTS_CALENDARS = [
  "https://a.pool.opentimestamps.org",
  "https://b.pool.opentimestamps.org",
  "https://a.pool.eternitywall.com",
  "https://ots.btc.catallaxy.com",
];

const enc = new TextEncoder();
export const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, "0")).join("");
export function unhex(s) {
  const t = String(s).trim().replace(/^0x/i, "");
  if (t.length % 2 || /[^0-9a-f]/i.test(t)) throw new Error("not valid hex");
  const out = new Uint8Array(t.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(t.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export const sha256Hex = (u8) => hex(sha256(u8));

// ---- Canonical JSON: sorted keys (UTF-16 order), no whitespace, integers only, no undefined/NaN/floats. ----
export function canonicalize(v) {
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error("canonical JSON allows safe integers only, got " + v);
    return String(v);
  }
  if (Array.isArray(v)) return "[" + v.map(canonicalize).join(",") + "]";
  if (typeof v === "object") {
    return "{" + Object.keys(v).sort().map((k) => {
      if (v[k] === undefined) throw new Error("undefined value at key " + k);
      return JSON.stringify(k) + ":" + canonicalize(v[k]);
    }).join(",") + "}";
  }
  throw new Error("unsupported type " + typeof v);
}
export const canonicalBytes = (record) => enc.encode(canonicalize(record));
export const recordDigest = (record) => sha256(canonicalBytes(record));
export const signedMessage = (digest) => { const m = new Uint8Array(SIG_DOMAIN.length + digest.length); m.set(enc.encode(SIG_DOMAIN)); m.set(digest, SIG_DOMAIN.length); return m; };

// ---- base58 (Solana addresses) ----
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function isSolanaAddress(s) {
  if (typeof s !== "string" || s.length < 32 || s.length > 44) return false;
  let n = 0n;
  for (const c of s) { const i = B58.indexOf(c); if (i < 0) return false; n = n * 58n + BigInt(i); }
  let bytes = 0; while (n > 0n) { n >>= 8n; bytes++; }
  const zeros = s.length - s.replace(/^1+/, "").length;
  return bytes + zeros === 32;
}

// ---- Record building and validation ----
const PLACEHOLDER = /\[PENDING|PLACEHOLDER|TODO|^\s*$/i;
export function buildRecord(meta, { dryRun, falconPubSha256 }) {
  const m = meta;
  const pick = (...ks) => { for (const k of ks) if (m[k] !== undefined) return m[k]; return undefined; };
  const record = {
    record_version: RECORD_VERSION,
    project: pick("project"),
    token: pick("token"),
    network: "solana-mainnet-beta",
    mint_address: pick("mint_address", "mint"),
    creator_vault_pda: pick("creator_vault_pda"),
    vault_program_id: pick("vault_program_id", "program_id"),
    vault_program_sha256: pick("vault_program_sha256", "program_sha256"),
    falcon512_public_key_sha256: falconPubSha256,
    fortnightly_split_percent: pick("fortnightly_split_percent", "split_rules"),
    upgrade_authority_policy: pick("upgrade_authority_policy"),
    created_at_utc: pick("created_at_utc") ?? new Date().toISOString(),
  };
  const note = pick("upgrade_authority_note"); if (note !== undefined) record.upgrade_authority_note = note;
  const audit = pick("audit_status"); if (audit !== undefined) record.audit_status = audit;
  if (dryRun) record.DRY_RUN_TEST_ONLY = true;
  return record;
}

export function validateRecord(r, { live }) {
  const errs = [];
  for (const k of ["project", "token", "mint_address", "creator_vault_pda", "vault_program_id", "vault_program_sha256", "upgrade_authority_policy"]) {
    if (typeof r[k] !== "string" || !r[k]) errs.push("missing " + k);
  }
  const sp = r.fortnightly_split_percent;
  if (!sp || typeof sp !== "object") errs.push("missing fortnightly_split_percent");
  else {
    if (Object.keys(sp).sort().join() !== [...SPLIT_KEYS].sort().join()) errs.push("split keys must be exactly " + SPLIT_KEYS.join(", "));
    for (const k of SPLIT_KEYS) if (sp[k] !== SPLIT_RULES[k]) errs.push("split " + k + " must be " + SPLIT_RULES[k] + " (got " + sp[k] + ")");
  }
  if (!UPGRADE_POLICIES.includes(r.upgrade_authority_policy)) errs.push("upgrade_authority_policy must be one of " + UPGRADE_POLICIES.join(" | "));
  if (!/^[0-9a-f]{64}$/.test(r.falcon512_public_key_sha256 ?? "")) errs.push("falcon512_public_key_sha256 must be 64 hex");
  if (live) {
    if (r.DRY_RUN_TEST_ONLY) errs.push("DRY_RUN_TEST_ONLY set: refusing live signing");
    for (const [k, v] of Object.entries(r)) if (typeof v === "string" && PLACEHOLDER.test(v)) errs.push("placeholder value in " + k);
    if (!isSolanaAddress(r.mint_address)) errs.push("mint_address is not a valid Solana address");
    if (!isSolanaAddress(r.creator_vault_pda)) errs.push("creator_vault_pda is not a valid Solana address");
    if (r.vault_program_id !== PLANNED_PROGRAM_ID) errs.push("vault_program_id must be " + PLANNED_PROGRAM_ID);
    if (r.vault_program_sha256 !== PLANNED_PROGRAM_SHA256) errs.push("vault_program_sha256 must be " + PLANNED_PROGRAM_SHA256);
  }
  return errs;
}

// ---- Falcon-512 ----
export function sign(secretKey, digest) { return falcon512.sign(signedMessage(digest), secretKey); }
export function verify(publicKey, digest, signature) { return falcon512.verify(signature, signedMessage(digest), publicKey); }
export const falconKeygen = () => falcon512.keygen();
export const falconPublic = (sk) => falcon512.getPublicKey(sk);

// ---- Full signed envelope verification (used by verify-birth-record.mjs and tests) ----
export function verifyEnvelope(env) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  try {
    const rec = env.record;
    const digest = recordDigest(rec);
    add("record digest matches record_sha256", hex(digest) === env.record_sha256, hex(digest));
    const pub = unhex(env.signature.falcon512_public_key_hex);
    add("public key sha256 matches record.falcon512_public_key_sha256", sha256Hex(pub) === rec.falcon512_public_key_sha256, sha256Hex(pub));
    add("public key sha256 matches envelope", sha256Hex(pub) === env.signature.falcon512_public_key_sha256);
    add("signed message domain is " + SIG_DOMAIN, env.signature.signed_message_prefix === SIG_DOMAIN);
    let ok = false; try { ok = verify(pub, digest, unhex(env.signature.falcon512_signature_hex)); } catch (e) { /* invalid */ }
    add("Falcon-512 signature verifies", ok);
    add("split is 35/15/20/20/10", SPLIT_KEYS.every((k) => rec.fortnightly_split_percent?.[k] === SPLIT_RULES[k]));
    add("dry-run flag consistent", !!rec.DRY_RUN_TEST_ONLY === !!env.DRY_RUN_TEST_ONLY);
  } catch (e) { add("envelope parses", false, String(e.message)); }
  return { ok: checks.every((c) => c.ok), checks };
}

// ---- OpenTimestamps ----
export const OTS_MAGIC = Uint8Array.from([0x00, ...enc.encode("OpenTimestamps"), 0x00, 0x00, ...enc.encode("Proof"), 0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94]);
function readVarUint(b, p) { let v = 0, s = 0; for (;;) { if (p >= b.length) throw new Error("ots: truncated"); const x = b[p++]; v += (x & 0x7f) * 2 ** s; if (!(x & 0x80)) break; s += 7; } return [v, p]; }
function writeVarUint(n) { const o = []; while (n > 0x7f) { o.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); } o.push(n); return o; }
// Walk one item (attestation or op + child timestamp). Returns end position and the pending calendar URIs found.
function skipItem(b, p, found) {
  const tag = b[p++];
  if (tag === 0x00) { // attestation: 8-byte type, varbytes payload
    const type = hex(b.subarray(p, p + 8)); p += 8;
    let len; [len, p] = readVarUint(b, p);
    const payload = b.subarray(p, p + len); p += len;
    if (type === "83dfe30d2ef90c8e") { let l2, q; [l2, q] = readVarUint(payload, 0); found.push({ kind: "pending", uri: new TextDecoder().decode(payload.subarray(q, q + l2)) }); }
    else if (type === "0588960d73d71901") found.push({ kind: "bitcoin" });
    else found.push({ kind: "other:" + type });
    return p;
  }
  if (tag === 0xf0 || tag === 0xf1) { let len; [len, p] = readVarUint(b, p); p += len; }
  else if (![0x02, 0x03, 0x08, 0x67, 0x09, 0xf2, 0xf3].includes(tag)) throw new Error("ots: unknown op tag 0x" + tag.toString(16));
  return skipTimestamp(b, p, found).end;
}
// Returns {end, items:[[start,end],...]}: top-level items of one timestamp.
export function skipTimestamp(b, p, found = []) {
  const items = [];
  for (;;) {
    if (p >= b.length) throw new Error("ots: truncated");
    if (b[p] === 0xff) { p++; const s = p; p = skipItem(b, p, found); items.push([s, p]); continue; }
    const s = p; p = skipItem(b, p, found); items.push([s, p]); return { end: p, items };
  }
}
export function parseOts(b) {
  for (let i = 0; i < OTS_MAGIC.length; i++) if (b[i] !== OTS_MAGIC[i]) throw new Error("not an .ots file (bad magic)");
  let p = OTS_MAGIC.length; let ver; [ver, p] = readVarUint(b, p);
  if (ver !== 1) throw new Error("unsupported ots version " + ver);
  const op = b[p++]; if (op !== 0x08) throw new Error("ots file hash op is not sha256");
  const digest = hex(b.subarray(p, p + 32)); p += 32;
  const found = []; const { end } = skipTimestamp(b, p, found);
  if (end !== b.length) throw new Error("ots: trailing bytes");
  return { digest, attestations: found };
}
// Build a .ots file from calendar response bodies (each is a serialized timestamp over the digest).
export function buildOts(digest, bodies) {
  const parts = [];
  for (const body of bodies) parts.push(...skipTimestamp(body, 0).items.map(([s, e]) => body.subarray(s, e)));
  if (!parts.length) throw new Error("no calendar responses");
  const out = [...OTS_MAGIC, ...writeVarUint(1), 0x08, ...digest];
  parts.forEach((part, i) => { if (i < parts.length - 1) out.push(0xff); out.push(...part); });
  return Uint8Array.from(out);
}
export async function submitToCalendars(digest, calendars, { timeoutMs = 20000 } = {}) {
  const results = await Promise.allSettled(calendars.map(async (url) => {
    const res = await fetch(url.replace(/\/$/, "") + "/digest", {
      method: "POST", body: digest, signal: AbortSignal.timeout(timeoutMs),
      headers: { Accept: "application/vnd.opentimestamps.v1", "User-Agent": "qubitstead-launch-tools/0.1", "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const body = new Uint8Array(await res.arrayBuffer());
    skipTimestamp(body, 0); // reject malformed
    return { url, body };
  }));
  return calendars.map((url, i) => results[i].status === "fulfilled" ? { url, ok: true, body: results[i].value.body } : { url, ok: false, error: String(results[i].reason?.message ?? results[i].reason) });
}
