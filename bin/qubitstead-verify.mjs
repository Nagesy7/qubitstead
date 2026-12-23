#!/usr/bin/env node
// qubitstead-verify: zero-dependency verifier for the Qubitstead ($QBTSTD) Solana mainnet deployment.
// Node.js 18+ (built-in fetch + crypto). MIT licensed. No keys, no signing, read-only RPC calls.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import { parseCuNumber, runCuMode } from "./cu-gate.mjs";

const VERSION = "1.2.0";
const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";
const DEFAULT_RPC_SECONDARY = "https://solana-rpc.publicnode.com"; // keyless, independent of the default primary
const SITE_URL = "https://qubitstead.com/addresses.json";
const SNAPSHOT_SCHEMA = "qubitstead-mainnet-snapshot/1";
const vectorsUrl = new URL("../vectors/mainnet-v1.json", import.meta.url);

const HELP = `qubitstead-verify ${VERSION}
Independently verify the Qubitstead ($QBTSTD) deployment on Solana mainnet.

Usage: qubitstead-verify [options]
  --json                    machine-readable JSON output
  --rpc <url>               Solana RPC endpoint (default: $SOLANA_RPC_URL or ${DEFAULT_RPC})
  --rpc-secondary <url>     second, independent RPC; every critical fact must match on both (implies --dual-rpc)
  --dual-rpc                cross-check two RPCs; secondary defaults to ${DEFAULT_RPC_SECONDARY}
                            (or Helius if $HELIUS_API_KEY is set; keys are never printed or saved)
  --export-snapshot <path>  after a passing live run, write a sealed offline snapshot (JSON, snapshotSha256)
  --offline-snapshot <path> replay the entire suite from a snapshot with zero network calls
  --vectors                 offline self-check of vectors/mainnet-v1.json and built-in primitives (no network)
  --no-site                 skip fetching ${SITE_URL}

CI compute-unit (CU) budget / regression gate (offline unless --tx is used):
  --max-cu <n>              fail (exit 2) if any checked entry consumed more than <n> CU
  --cu-report <path>        CU measurements to check: a JSON entry, array, { entries: [...] }, a saved
  --receipt <path>          getTransaction response, or an Edgenet receipts file (alias: --receipt)
  --baseline <path>         compare against a saved baseline JSON; fail (exit 2) if any entry regressed
                            by more than --max-cu-delta (entries are matched by name)
  --max-cu-delta <n>        tolerated CU increase over the baseline (default 0)
  --write-baseline <path>   save the current measurements as a baseline JSON for CI
  --tx <signature>          live: read meta.computeUnitsConsumed of a finalized tx from --rpc and gate it
  With no --cu-report/--tx, the bundled Edgenet benchmarks (vectors/cu-benchmarks-v1.json: Falcon-512
  151,393 / 151,465 CU, ML-DSA-44 197,133 / 197,017 / 197,340 CU) are checked. --vectors runs the
  8 offline vector checks first, then the CU gate on those benchmarks.
  -h, --help                show this help
  -v, --version             show version
Exit codes: 0 all checks passed, 1 a check failed (incl. RPC disagreement or snapshot tamper), 2 usage or network error.
CU gate exit codes: 0 pass, 1 verification failure / invalid input file / baseline entry missing / failed tx,
                    2 CU budget exceeded or baseline regression (also usage or RPC error).`;

// ---------- args ----------
const argv = process.argv.slice(2);
const opts = { json: false, rpc: process.env.SOLANA_RPC_URL || DEFAULT_RPC, rpcSecondary: null, dual: false, vectors: false, site: true, exportSnapshot: null, offlineSnapshot: null };
const explicit = new Set();
const cu = { maxCu: null, report: null, baseline: null, maxCuDelta: null, writeBaseline: null, tx: null, used: false };
const cuNum = (flag, raw, o) => { const r = parseCuNumber(flag, raw, o); if (r.error) usage(r.error); cu.used = true; return r.value; };
function takeValue(name, i, inline) {
  const v = inline !== undefined ? inline : argv[i + 1];
  if (!v || (inline === undefined && v.startsWith("--"))) usage(name + " needs a value");
  return v;
}
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const eq = a.startsWith("--") && a.includes("=") ? a.indexOf("=") : -1;
  const flag = eq > 0 ? a.slice(0, eq) : a, inline = eq > 0 ? a.slice(eq + 1) : undefined;
  const val = (name) => { const v = takeValue(name, i, inline); if (inline === undefined) i++; explicit.add(name); return v; };
  if (flag === "--json") opts.json = true;
  else if (flag === "--vectors") { opts.vectors = true; explicit.add("--vectors"); }
  else if (flag === "--no-site") opts.site = false;
  else if (flag === "--dual-rpc") { opts.dual = true; explicit.add("--dual-rpc"); }
  else if (flag === "--rpc") { opts.rpc = val("--rpc"); }
  else if (flag === "--rpc-secondary") { opts.rpcSecondary = val("--rpc-secondary"); opts.dual = true; }
  else if (flag === "--export-snapshot") { opts.exportSnapshot = val("--export-snapshot"); }
  else if (flag === "--offline-snapshot") { opts.offlineSnapshot = val("--offline-snapshot"); }
  else if (flag === "--max-cu") { cu.maxCu = cuNum("--max-cu", val("--max-cu"), { allowZero: false }); }
  else if (flag === "--cu-report" || flag === "--receipt") { cu.report = val(flag); cu.used = true; }
  else if (flag === "--baseline") { cu.baseline = val("--baseline"); cu.used = true; }
  else if (flag === "--max-cu-delta") { cu.maxCuDelta = cuNum("--max-cu-delta", val("--max-cu-delta")); }
  else if (flag === "--write-baseline") { cu.writeBaseline = val("--write-baseline"); cu.used = true; }
  else if (flag === "--tx") { cu.tx = val("--tx"); cu.used = true; }
  else if (a === "-h" || a === "--help") { console.log(HELP); process.exit(0); }
  else if (a === "-v" || a === "--version") { console.log(VERSION); process.exit(0); }
  else usage("unknown option " + a);
}
function usage(msg) { console.error(msg + "\n\n" + HELP); process.exit(2); }
if (opts.offlineSnapshot) {
  const bad = ["--rpc", "--rpc-secondary", "--dual-rpc", "--export-snapshot", "--vectors"].filter((f) => explicit.has(f) || (f === "--export-snapshot" && opts.exportSnapshot));
  if (bad.length) usage("--offline-snapshot makes zero network calls and cannot be combined with " + bad.join(", "));
}
if (cu.used) {
  if (cu.maxCuDelta !== null && !cu.baseline) usage("--max-cu-delta needs --baseline <path>");
  if (cu.maxCu === null && !cu.baseline && !cu.writeBaseline) usage("CU gate needs at least one of --max-cu, --baseline or --write-baseline");
  if (cu.maxCuDelta === null) cu.maxCuDelta = 0;
  const bad = ["--offline-snapshot", "--export-snapshot", "--dual-rpc", "--rpc-secondary"].filter((f) => explicit.has(f) || (f === "--offline-snapshot" && opts.offlineSnapshot) || (f === "--export-snapshot" && opts.exportSnapshot));
  if (bad.length) usage("the CU gate cannot be combined with " + bad.join(", "));
  if (explicit.has("--rpc") && !cu.tx) usage("--rpc is only used by the CU gate together with --tx <signature>");
}
if (opts.exportSnapshot && opts.vectors) usage("--export-snapshot needs a live run (cannot be combined with --vectors)");
if (opts.dual && !opts.rpcSecondary) {
  opts.rpcSecondary = process.env.HELIUS_API_KEY ? "https://mainnet.helius-rpc.com/?api-key=" + encodeURIComponent(process.env.HELIUS_API_KEY) : DEFAULT_RPC_SECONDARY;
}
// Never print or store credentials embedded in an RPC URL (query string, userinfo, long token path segments).
function redact(u) {
  try {
    const x = new URL(u);
    const path = x.pathname.split("/").map((s) => (/^[A-Za-z0-9_-]{24,}$/.test(s) ? "***" : s)).join("/");
    return x.protocol + "//" + x.host + (path === "/" ? "" : path);
  } catch { return "<invalid url>"; }
}
if (opts.dual) {
  let hp, hs;
  try { hp = new URL(opts.rpc).hostname; hs = new URL(opts.rpcSecondary).hostname; } catch { usage("invalid RPC url"); }
  if (hp === hs) usage("--rpc and --rpc-secondary must be independent providers (same host: " + hp + ")");
}

// ---------- primitives ----------
const sha256 = (u8) => createHash("sha256").update(u8).digest("hex");
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58decode(s) {
  let n = 0n;
  for (const c of s) { const v = B58.indexOf(c); if (v < 0) throw new Error("bad base58 char in " + s); n = n * 58n + BigInt(v); }
  let hex = n.toString(16); if (hex.length % 2) hex = "0" + hex;
  let bytes = n === 0n ? [] : [...Buffer.from(hex, "hex")];
  for (const c of s) { if (c === "1") bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
}
function b58encode(u8) {
  let n = 0n; for (const b of u8) n = (n << 8n) | BigInt(b);
  let out = ""; while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of u8) { if (b === 0) out = "1" + out; else break; }
  return out;
}
const hex = (u8) => Buffer.from(u8).toString("hex");
const sol = (lamports) => (lamports / 1e9).toFixed(9).replace(/0+$/, "").replace(/\.$/, ".0") + " SOL";

// ed25519 on-curve test + Solana PDA derivation (pure BigInt; PDAs are the 32-byte hashes that are NOT on the curve).
const FP = 2n ** 255n - 19n;
const fpow = (b, e) => { let r = 1n; b %= FP; while (e > 0n) { if (e & 1n) r = (r * b) % FP; b = (b * b) % FP; e >>= 1n; } return r; };
const finv = (x) => fpow(x, FP - 2n);
const ED_D = (((-121665n * finv(121666n)) % FP) + FP) % FP;
function isOnCurve(u8) {
  const b = Buffer.from(u8); if (b.length !== 32) return false;
  b[31] &= 0x7f; let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(b[i]);
  if (y >= FP) return false;
  const y2 = (y * y) % FP, u = (y2 - 1n + FP) % FP, v = (ED_D * y2 + 1n) % FP, x2 = (u * finv(v)) % FP;
  return x2 === 0n || fpow(x2, (FP - 1n) / 2n) === 1n;
}
function findPda(seeds, programId) {
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256");
    for (const s of seeds) h.update(s);
    const d = h.update(Buffer.from([bump])).update(b58decode(programId)).update("ProgramDerivedAddress").digest();
    if (!isOnCurve(d)) return { address: b58encode(d), bump };
  }
  throw new Error("no PDA bump found");
}

// ---------- results ----------
const results = [];
function add(group, name, ok, detail = "") { results.push({ group, name, status: ok ? "PASS" : "FAIL", detail }); }
function info(group, name, detail) { results.push({ group, name, status: "INFO", detail }); }

// ---------- vectors ----------
let V;
try { V = JSON.parse(readFileSync(vectorsUrl, "utf8")); }
catch (e) { console.error("cannot read vectors/mainnet-v1.json: " + e.message); process.exit(2); }
const pumpPdas = () => {
  const F = V.pumpfun;
  const bc = findPda([Buffer.from("bonding-curve"), b58decode(V.token.mint)], F.programId);
  const cv = findPda([Buffer.from("creator-vault"), b58decode(F.creator)], F.programId);
  return { bc, cv };
};

function selfCheck() {
  const g = "vectors";
  const ka = V.knownAnswers;
  add(g, "SHA-256 known answers (abc, empty)", sha256(Buffer.from("abc")) === ka.sha256_abc && sha256(Buffer.alloc(0)) === ka.sha256_empty);
  let bad = [];
  for (const [k, h] of Object.entries(ka.base58DecodeHex)) {
    const addr = allAddresses()[k];
    try { const d = b58decode(addr); if (hex(d) !== h || b58encode(d) !== addr || d.length !== 32) bad.push(k); } catch { bad.push(k); }
  }
  add(g, "base58 decode/encode round-trips (" + Object.keys(ka.base58DecodeHex).length + " addresses)", bad.length === 0, bad.join(","));
  const bps = V.feeSplit.bps; const total = Object.values(bps).reduce((a, b) => a + b, 0);
  add(g, "fee split bps sum to 10000 (3500/1500/2000/2000/1000)", total === 10000 && bps.quantumHeistVault === 3500 && bps.trainingVault === 1500 && bps.bugBountyVault === 2000 && bps.buildAndRunningCosts === 2000 && bps.reserveVault === 1000, JSON.stringify(bps));
  add(g, "vault list has 5 distinct vault + system PDAs", V.vaults.length === 5 && new Set(V.vaults.flatMap((v) => [v.vaultPda, v.systemPda])).size === 10);
  add(g, "vault split bps match feeSplit", V.vaults.slice(1).every((v) => v.splitBps === bps[v.id]));
  add(g, "hash fields are 64 hex", [V.program.elfSha256, V.falcon512.publicKeySha256].every((h) => /^[0-9a-f]{64}$/.test(h)));
  add(g, "vectors contain no keypair-like byte arrays", !/\[\s*(\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/.test(JSON.stringify(V)));
  let pdaOk = false, pdaDetail = "";
  try {
    const { bc, cv } = pumpPdas();
    pdaOk = bc.address === V.pumpfun.bondingCurve && bc.bump === V.pumpfun.bondingCurveBump && cv.address === V.pumpfunCreatorVault.address && cv.bump === V.pumpfun.creatorVaultBump
      && isOnCurve(b58decode(V.token.mint)) && !isOnCurve(b58decode(bc.address)) && V.pumpfun.creator === V.vaults[0].systemPda;
    pdaDetail = "bondingCurve=" + bc.address + " creatorVault=" + cv.address;
  } catch (e) { pdaDetail = e.message; }
  add(g, "Pump.fun BondingCurve + creator-vault PDAs derive to pinned addresses (ed25519 off-curve)", pdaOk, pdaDetail);
}
function allAddresses() {
  const m = {
    tokenMint: V.token.mint, vectorProgram: V.program.programId, vectorProgramData: V.program.programData,
    pumpfunCreatorVault: V.pumpfunCreatorVault.address, token2022Program: V.token.owner,
    upgradeableLoader: V.program.loader, systemProgram: V.pumpfunCreatorVault.owner,
  };
  for (const v of V.vaults) { m[v.id + ".vaultPda"] = v.vaultPda; m[v.id + ".systemPda"] = v.systemPda; }
  m.creatorWsolAta = "FG8kuiDWjYaREFhRzjniFRTnxXFXv2dw7U9SPfcqVCmF";
  return m;
}

// ---------- account plan: every on-chain account the suite reads, with how strictly two RPCs must agree ----------
// mint/program/programdata = every field byte-for-byte (incl. lamports); vault/balance = all but lamports; curve = owner/size/discriminator/creator only.
function buildPlan() {
  const P = V.program, plan = [];
  plan.push({ addr: V.token.mint, role: "Token-2022 mint", group: "mint", kind: "mint" });
  plan.push({ addr: P.programId, role: "Vector v3 program", group: "program", kind: "program" });
  plan.push({ addr: P.programData, role: "Vector v3 ProgramData", group: "program", kind: "programdata" });
  for (const v of V.vaults) plan.push({ addr: v.vaultPda, role: v.label + " vault PDA", group: "vaults", kind: "vault", falcon: v.id === "creatorFeeVault" });
  for (const v of V.vaults) plan.push({ addr: v.systemPda, role: v.label + " system PDA", group: "systemPdas", kind: "balance" });
  plan.push({ addr: V.pumpfun.bondingCurve, role: "Pump.fun BondingCurve", group: "bondingCurve", kind: "curve" });
  plan.push({ addr: V.pumpfunCreatorVault.address, role: "Pump.fun creator vault", group: "creatorVault", kind: "balance" });
  return plan;
}
const GROUP_LABEL = {
  program: "Vector v3 executable flag + ProgramData SHA-256 (ELF and full account)",
  mint: "Token-2022 mint authorities (mint / freeze / metadata-update) + account bytes",
  vaults: "5 Falcon-512 vault PDAs (owner, size, data SHA-256, pinned key hash)",
  systemPdas: "5 companion System PDAs (owner, executable, size)",
  bondingCurve: "Pump.fun BondingCurve PDA + bonding_curve.creator",
  creatorVault: "Pump.fun creator vault PDA (owner, executable, size)",
};

// Comparable facts for one account. strict = must be identical on both RPCs; drift = may differ by a slot.
function describe(e, rec) {
  if (!rec) return { strict: { exists: "false" }, drift: {} };
  const d = rec.data, strict = { exists: "true", owner: rec.owner, executable: String(rec.executable), dataLength: String(d.length) }, drift = {};
  if (e.kind === "curve") {
    strict.discriminator = hex(d.subarray(0, 8));
    strict.creator = d.length >= 81 ? b58encode(d.subarray(49, 81)) : "<short>";
    drift.lamports = String(rec.lamports); drift.dataSha256 = sha256(d);
    return { strict, drift };
  }
  strict.dataSha256 = sha256(d);
  if (e.kind === "vault" || e.kind === "balance") drift.lamports = String(rec.lamports); else strict.lamports = String(rec.lamports);
  try {
    if (e.kind === "mint") { const m = parseMint(d); strict.mintAuthority = String(m.mintAuthority); strict.freezeAuthority = String(m.freezeAuthority); strict.metadataUpdateAuthorityNone = String(!!m.meta && m.meta.updateAuthorityNone); strict.supply = m.supply; }
    if (e.kind === "program") strict.programDataPointer = d.length === 36 ? b58encode(d.subarray(4, 36)) : "<short>";
    if (e.kind === "programdata") { strict.elfSha256 = sha256(d.subarray(V.program.programDataHeaderBytes)); strict.upgradeAuthorityPresent = String(d[12] === 1); }
    if (e.kind === "vault" && e.falcon) strict.falconKeyHashOnChain = String(d.includes(Buffer.from(V.falcon512.publicKeySha256, "hex")));
  } catch (err) { strict.parseError = err.message; }
  return { strict, drift };
}
function diffFacts(e, a, b) { // a = primary, b = secondary
  const diffs = [], drift = [];
  for (const k of new Set([...Object.keys(a.strict), ...Object.keys(b.strict)])) if (a.strict[k] !== b.strict[k]) diffs.push({ role: e.role, group: e.group, address: e.addr, field: k, primary: a.strict[k] ?? null, secondary: b.strict[k] ?? null });
  for (const k of new Set([...Object.keys(a.drift), ...Object.keys(b.drift)])) if (a.drift[k] !== b.drift[k]) drift.push({ role: e.role, group: e.group, address: e.addr, field: k, primary: a.drift[k] ?? null, secondary: b.drift[k] ?? null });
  return { diffs, drift };
}

// ---------- RPC ----------
async function rpc(url, method, params, tries = 4) {
  const who = redact(url);
  for (let t = 0; t < tries; t++) {
    let res;
    try {
      res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30000) });
    } catch (e) { if (t === tries - 1) throw new Error("RPC unreachable (" + who + "): " + e.message); await sleep(500 * (t + 1)); continue; }
    if (res.status === 429 || res.status >= 500) { await sleep(800 * (t + 1)); continue; }
    let j;
    try { j = await res.json(); } catch { throw new Error("RPC " + method + " (" + who + "): HTTP " + res.status + " with non-JSON body"); }
    if (j.error) throw new Error("RPC " + method + " (" + who + "): " + j.error.message);
    return j.result;
  }
  throw new Error("RPC " + method + " (" + who + ") failed after retries (rate limited?). Try --rpc <your endpoint>.");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// getMultipleAccounts in chunks of 10 (the lowest limit among free public RPCs); each account records the slot it was read at.
async function fetchAccounts(url, addrs) {
  const recs = new Map(), slots = new Map(); let apiVersion = null, slot = 0;
  for (let i = 0; i < addrs.length; i += 10) {
    const chunk = addrs.slice(i, i + 10);
    const r = await rpc(url, "getMultipleAccounts", [chunk, { encoding: "base64", commitment: "finalized" }]);
    if (!r || !Array.isArray(r.value) || r.value.length !== chunk.length) throw new Error("RPC getMultipleAccounts (" + redact(url) + "): unexpected response");
    chunk.forEach((a, j) => { const v = r.value[j]; slots.set(a, r.context.slot); recs.set(a, v ? { owner: v.owner, lamports: v.lamports, executable: v.executable, data: Buffer.from(v.data[0], "base64") } : null); });
    slot = Math.max(slot, r.context.slot); apiVersion = r.context.apiVersion || apiVersion;
  }
  return { url: redact(url), slot, slots, apiVersion, recs };
}

// ---------- account store (live primary, dual-RPC, or offline snapshot) ----------
let recs = new Map();
let capture = null; // {primary, secondary, cmp, manifest} when running live
function account(addr) {
  if (!recs.has(addr)) throw new Error("internal: account " + addr + " was not loaded");
  return recs.get(addr);
}
const balance = (addr) => { const a = account(addr); return a ? a.lamports : 0; };

// Token-2022 mint (raw layout, not RPC-parsed): 36 mintAuthority(COption<Pubkey>), 36..44 supply, 44 decimals, 45 init, 46 freezeAuthority(COption)
function parseMint(d) {
  const opt = (off) => (d.readUInt32LE(off) === 1 ? b58encode(d.subarray(off + 4, off + 36)) : null);
  const m = { mintAuthority: opt(0), supply: d.readBigUInt64LE(36).toString(), decimals: d[44], initialized: d[45] === 1, freezeAuthority: opt(46), meta: null };
  if (d.length > 166 && d[165] === 1) { // account type = Mint, then TLV extensions
    let p = 166;
    while (p + 4 <= d.length) {
      const type = d.readUInt16LE(p), len = d.readUInt16LE(p + 2), body = d.subarray(p + 4, p + 4 + len); p += 4 + len;
      if (type === 19) { // TokenMetadata
        let q = 64; const str = () => { const n = body.readUInt32LE(q); const s = body.subarray(q + 4, q + 4 + n).toString("utf8"); q += 4 + n; return s; };
        m.meta = { updateAuthorityNone: body.subarray(0, 32).every((b) => b === 0), mint: b58encode(body.subarray(32, 64)), name: str(), symbol: str(), uri: str() };
      }
    }
  }
  return m;
}

// Format a raw token amount (BigInt) with `decimals` places, trailing zeros trimmed, thousands separators.
function fmtUnits(raw, decimals) {
  const base = 10n ** BigInt(decimals), whole = (raw / base).toLocaleString("en-US");
  const frac = decimals ? (raw % base).toString().padStart(decimals, "0").replace(/0+$/, "") : "";
  return frac ? whole + "." + frac : whole;
}

async function checkMint() {
  const g = "token", T = V.token;
  const a = account(T.mint);
  add(g, "mint account exists", !!a, T.mint);
  if (!a) return;
  add(g, "owned by Token-2022 program", a.owner === T.owner, a.owner);
  const m = parseMint(a.data);
  add(g, "initialized mint, 6 decimals", m.initialized && m.decimals === T.decimals, "decimals=" + m.decimals);
  // Non-inflationary supply cap: $QBTSTD launched with 1,000,000,000 and on-chain burns only reduce it (mint authority revoked).
  const cap = BigInt(T.supplyRaw), cur = BigInt(m.supply), burned = cap > cur ? cap - cur : 0n;
  add(g, "0 < supply <= 1,000,000,000 (non-inflationary cap)", cur > 0n && cur <= cap, "current supply " + fmtUnits(cur, m.decimals) + "; burned " + fmtUnits(burned, m.decimals) + " (cap " + fmtUnits(cap, m.decimals) + ")");
  add(g, "mint authority revoked", m.mintAuthority === null, String(m.mintAuthority));
  add(g, "freeze authority revoked", m.freezeAuthority === null, String(m.freezeAuthority));
  add(g, "on-chain metadata name/symbol", !!m.meta && m.meta.name === T.name && m.meta.symbol === T.symbol && m.meta.mint === T.mint, m.meta ? m.meta.name + " / " + m.meta.symbol : "missing");
  add(g, "metadata update authority revoked", !!m.meta && m.meta.updateAuthorityNone);
}

async function checkProgram() {
  const g = "program", P = V.program;
  const [prog, pd] = [account(P.programId), account(P.programData)];
  add(g, "Vector v3 program exists, executable, upgradeable-loader owned", !!prog && prog.executable && prog.owner === P.loader, P.programId);
  if (prog) add(g, "program points at pinned ProgramData", prog.data.length === 36 && prog.data.readUInt32LE(0) === 2 && b58encode(prog.data.subarray(4, 36)) === P.programData, P.programData);
  add(g, "ProgramData account exists, loader owned", !!pd && pd.owner === P.loader && pd.data.readUInt32LE(0) === 3, P.programData);
  if (!pd) return;
  const elf = pd.data.subarray(P.programDataHeaderBytes);
  const h = sha256(elf);
  add(g, "ELF length " + P.elfLength + " bytes", elf.length === P.elfLength, String(elf.length));
  add(g, "deployed ELF SHA-256 = pinned build", h === P.elfSha256, h);
  // Header: tag(4) slot(8) Option<Pubkey>(1+32). The address itself is intentionally not printed.
  const hasAuth = pd.data[12] === 1;
  info(g, "upgrade authority", hasAuth ? "still set (temporary; burn scheduled, see docs/UPGRADE_POLICY.md)" : "none (program is immutable)");
}

async function checkVaults() {
  const g = "vaults", P = V.program.programId;
  const vaultAccts = V.vaults.map((v) => account(v.vaultPda));
  for (let i = 0; i < V.vaults.length; i++) {
    const v = V.vaults[i], a = vaultAccts[i];
    add(g, v.label + " vault PDA owned by Vector v3", !!a && a.owner === P, v.vaultPda);
    if (a) add(g, v.label + " vault account size " + v.vaultAccountDataLength, a.data.length === v.vaultAccountDataLength, String(a.data.length));
    if (v.id === "creatorFeeVault" && a) {
      const fp = Buffer.from(V.falcon512.publicKeySha256, "hex");
      add(g, "creator vault stores pinned Falcon-512 key hash on-chain", a.data.includes(fp), V.falcon512.publicKeySha256.slice(0, 16) + "…");
    }
  }
  for (let i = 0; i < V.vaults.length; i++) {
    const v = V.vaults[i];
    const [vb, sb] = [vaultAccts[i] ? vaultAccts[i].lamports : 0, balance(v.systemPda)];
    info(g, v.label + " balances", "vault PDA " + sol(vb) + " | system PDA " + sol(sb));
  }
  const pc = account(V.pumpfunCreatorVault.address);
  add(g, "Pump.fun creator vault PDA exists (system-owned)", !!pc && pc.owner === V.pumpfunCreatorVault.owner, V.pumpfunCreatorVault.address);
  info(g, "Pump.fun creator vault balance", sol(pc ? pc.lamports : 0));
}

// BondingCurve layout: disc(8) 5*u64 reserves/supply(40) complete(1) creator(32) -> creator at byte 49.
async function checkPumpfun() {
  const g = "pumpfun", F = V.pumpfun;
  const { bc, cv } = pumpPdas();
  add(g, "BondingCurve PDA derives from pinned mint (seeds 'bonding-curve'+mint)", bc.address === F.bondingCurve, bc.address + " bump " + bc.bump);
  const a = account(F.bondingCurve);
  add(g, "BondingCurve account exists, owned by Pump.fun program", !!a && a.owner === F.programId, F.bondingCurve);
  if (a) {
    add(g, "BondingCurve discriminator + size " + F.bondingCurveDataLength, hex(a.data.subarray(0, 8)) === F.bondingCurveDiscriminatorHex && a.data.length === F.bondingCurveDataLength, hex(a.data.subarray(0, 8)) + " / " + a.data.length);
    const creator = a.data.length >= 81 ? b58encode(a.data.subarray(49, 81)) : "";
    add(g, "bonding_curve.creator = Creator Fee Vault system PDA", creator === F.creator, creator);
    info(g, "BondingCurve state", "complete=" + (a.data[48] === 1) + " real SOL reserves " + sol(Number(a.data.readBigUInt64LE(32))));
  }
  add(g, "creator vault PDA derives from creator (seeds 'creator-vault'+creator)", cv.address === V.pumpfunCreatorVault.address, cv.address + " bump " + cv.bump);
}

async function checkSite(m) {
  const g = "manifest";
  let j = m && m.json;
  if (!j) {
    try {
      const res = await fetch(SITE_URL, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const text = await res.text();
      j = JSON.parse(text);
      if (capture) capture.manifest = { url: SITE_URL, bodyText: text, bodySha256: sha256(Buffer.from(text, "utf8")) };
    } catch (e) { add(g, "fetch " + SITE_URL, false, e.message); return; }
  }
  add(g, (m ? "snapshot manifest " : "fetch ") + SITE_URL, true, "status live=" + j.status);
  add(g, "network is solana-mainnet-beta", j.network === V.network);
  add(g, "program id matches pinned", j.programId === V.program.programId);
  add(g, "manifest program SHA-256 matches pinned ELF hash", j.vectorSha256 === V.program.elfSha256);
  add(g, "token contract matches pinned mint", j.tokenContract === V.token.mint);
  add(g, "Pump.fun creator vault matches", j.pumpfunCreatorVault === V.pumpfunCreatorVault.address);
  add(g, "all 5 vault PDAs match", V.vaults.every((v) => j.vaults && j.vaults[v.manifestKey] === v.vaultPda));
  add(g, "all 5 system PDAs match", V.vaults.every((v) => j.companionSystemPdas && j.companionSystemPdas[v.manifestKey] === v.systemPda));
  const sp = j.splitsPercent || {}, bps = V.feeSplit.bps;
  add(g, "fee split 35/15/20/20/10 = pinned bps", Object.keys(bps).every((k) => sp[k] * 100 === bps[k]) && Object.keys(sp).length === Object.keys(bps).length, JSON.stringify(sp));
  const pkHex = j.signature && j.signature.publicKeyHex;
  const pkOk = typeof pkHex === "string" && /^[0-9a-f]+$/.test(pkHex) && pkHex.length / 2 === V.falcon512.publicKeyBytes;
  add(g, "Falcon-512 public key present (897 bytes)", pkOk);
  const fp = pkOk ? sha256(Buffer.from(pkHex, "hex")) : "";
  add(g, "Falcon-512 public key SHA-256 = pinned fingerprint", fp === V.falcon512.publicKeySha256, fp);
  info(g, "Falcon-512 signature", "present=" + !!(j.signature && j.signature.signatureHex) + "; not verified here (zero-dependency CLI has no Falcon-512 verifier)");
}

// ---------- dual-RPC cross-check ----------
async function loadDual(plan) {
  const addrs = plan.map((e) => e.addr);
  let p, s, cmp;
  for (let attempt = 0; ; attempt++) {
    [p, s] = await Promise.all([fetchAccounts(opts.rpc, addrs), fetchAccounts(opts.rpcSecondary, addrs)]);
    cmp = { diffs: [], drift: [] };
    for (const e of plan) { const r = diffFacts(e, describe(e, p.recs.get(e.addr)), describe(e, s.recs.get(e.addr))); cmp.diffs.push(...r.diffs); cmp.drift.push(...r.drift); }
    if (cmp.diffs.length === 0 || attempt >= 1) break;
    await sleep(1500); // one lagging node is not a disagreement: re-read both once before failing
  }
  recs = p.recs;
  return { p, s, cmp };
}
function reportDual(plan, d, slotsLabel) {
  const g = "dual-rpc";
  const byGroup = {};
  for (const e of plan) (byGroup[e.group] = byGroup[e.group] || []).push(e);
  for (const grp of Object.keys(GROUP_LABEL)) {
    const bad = d.diffs.filter((x) => x.group === grp);
    add(g, GROUP_LABEL[grp] + " identical on both RPCs", bad.length === 0, bad.length ? bad.length + " field(s) differ" : (byGroup[grp] || []).length + " account(s)");
  }
  for (const x of d.diffs) add(g, "DIFF " + x.role + " " + x.address + " ." + x.field, false, "primary=" + x.primary + " secondary=" + x.secondary);
  for (const x of d.drift) info(g, "tolerated drift " + x.role + " ." + x.field, "primary=" + x.primary + " secondary=" + x.secondary);
  const n = plan.length;
  add(g, "dual-RPC consensus: " + (d.diffs.length ? "NO CONSENSUS" : n + "/" + n + " accounts agree on every immutable/authority/hash field"), d.diffs.length === 0, slotsLabel);
}

// ---------- snapshot ----------
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]); return o; }
  return v;
}
const canonical = (v) => JSON.stringify(sortKeys(v));
const snapshotText = (v) => JSON.stringify(sortKeys(v), null, 2) + "\n";
function seal(body) { const { snapshotSha256, ...rest } = body; return { ...rest, snapshotSha256: sha256(Buffer.from(canonical(rest), "utf8")) }; }
const accountRecord = (rec, slot) => rec
  ? { exists: true, owner: rec.owner, executable: rec.executable, lamports: rec.lamports, space: rec.data.length, slot, dataSha256: sha256(rec.data), dataBase64: rec.data.toString("base64") }
  : { exists: false, slot };

function buildSnapshot(plan, cap) {
  const accounts = {};
  for (const e of plan) {
    const a = accountRecord(cap.primary.recs.get(e.addr), cap.primary.slots.get(e.addr));
    if (cap.secondary) a.secondary = { slot: cap.secondary.slots.get(e.addr), ...describe(e, cap.secondary.recs.get(e.addr)) };
    accounts[e.addr] = a;
  }
  const pd = cap.primary.recs.get(V.program.programData);
  const meta = (c) => ({ url: c.url, slot: c.slot, apiVersion: c.apiVersion });
  return seal({
    schema: SNAPSHOT_SCHEMA,
    tool: { name: "qubitstead-verify", version: VERSION },
    capturedAtUtc: new Date().toISOString(),
    network: V.network,
    slot: cap.primary.slot,
    rpc: { primary: meta(cap.primary), secondary: cap.secondary ? meta(cap.secondary) : null },
    programData: { address: V.program.programData, elfLength: pd ? pd.data.length - V.program.programDataHeaderBytes : null, elfSha256: pd ? sha256(pd.data.subarray(V.program.programDataHeaderBytes)) : null },
    accounts,
    manifest: cap.manifest || null,
    crossCheck: cap.secondary ? { mode: "dual-rpc", accountsCompared: plan.length, consensus: cap.cmp.diffs.length === 0, toleratedDrift: cap.cmp.drift } : null,
  });
}

// Integrity (snapshotSha256) is checked before anything inside the snapshot is trusted. Returns the snapshot or null.
function openSnapshot(path) {
  const g = "snapshot";
  let text;
  try { text = readFileSync(path, "utf8"); } catch (e) { console.error("cannot read snapshot: " + e.message); process.exit(2); }
  let snap;
  try { snap = JSON.parse(text); } catch (e) { add(g, "snapshot is valid JSON", false, e.message); return null; }
  if (!snap || typeof snap !== "object" || typeof snap.snapshotSha256 !== "string") { add(g, "snapshot carries snapshotSha256", false, "missing"); return null; }
  const { snapshotSha256, ...rest } = snap;
  const calc = sha256(Buffer.from(canonical(rest), "utf8"));
  add(g, "snapshotSha256 integrity (canonical JSON seal)", calc === snapshotSha256, calc === snapshotSha256 ? snapshotSha256 : "TAMPERED: sealed " + snapshotSha256 + " but content hashes to " + calc);
  if (calc !== snapshotSha256) return null;
  const canonicalOk = text === snapshotText(snap);
  add(g, "snapshot file bytes are in canonical form (no whitespace/byte edits)", canonicalOk, canonicalOk ? "" : "file differs from its canonical serialization");
  if (!canonicalOk) return null;
  const okSchema = snap.schema === SNAPSHOT_SCHEMA && snap.network === V.network && !!snap.accounts && typeof snap.accounts === "object" && !!snap.rpc && !!snap.rpc.primary;
  add(g, "schema " + SNAPSHOT_SCHEMA + ", network " + V.network, okSchema, String(snap.schema));
  if (!okSchema) return null;
  const plan = buildPlan(), loaded = new Map(); let badHash = [], missing = [];
  for (const e of plan) {
    const a = snap.accounts[e.addr];
    if (!a) { missing.push(e.addr); continue; }
    if (!a.exists) { loaded.set(e.addr, null); continue; }
    const data = Buffer.from(String(a.dataBase64), "base64");
    if (data.toString("base64") !== a.dataBase64 || sha256(data) !== a.dataSha256 || data.length !== a.space) badHash.push(e.addr);
    loaded.set(e.addr, { owner: a.owner, lamports: a.lamports, executable: a.executable, data });
  }
  add(g, "all " + plan.length + " account payloads present", missing.length === 0, missing.join(","));
  add(g, "every account payload matches its recorded SHA-256 and length", badHash.length === 0, badHash.join(","));
  if (missing.length || badHash.length) return null;
  recs = loaded;
  return snap;
}
function replayCapturedConsensus(plan, snap) {
  const g = "dual-rpc";
  if (!snap.crossCheck || !snap.rpc.secondary) { info(g, "snapshot was captured from a single RPC", snap.rpc.primary.url); return; }
  const diffs = [];
  for (const e of plan) { const sec = snap.accounts[e.addr].secondary; if (!sec) { diffs.push({ role: e.role, address: e.addr, field: "secondary", primary: "present", secondary: "missing" }); continue; } diffs.push(...diffFacts(e, describe(e, recs.get(e.addr)), sec).diffs); }
  for (const x of diffs) add(g, "DIFF " + x.role + " " + x.address + " ." + x.field, false, "primary=" + x.primary + " secondary=" + x.secondary);
  add(g, "captured dual-RPC consensus replays: " + plan.length + "/" + plan.length + " accounts agree (" + snap.rpc.primary.url + " + " + snap.rpc.secondary.url + ")", diffs.length === 0 && snap.crossCheck.consensus === true, "slots " + snap.rpc.primary.slot + " / " + snap.rpc.secondary.slot);
}

// ---------- run ----------
let fatal = null, stop = false, exportInfo = null, snapMeta = null, dualMeta = null;
try {
  const plan = cu.used ? [] : buildPlan();
  if (cu.used && !opts.vectors) {
    // CU gate without --vectors: no deployment checks, no network unless --tx
  } else if (opts.offlineSnapshot) {
    globalThis.fetch = () => { throw new Error("network access is disabled in --offline-snapshot mode"); };
    const snap = openSnapshot(opts.offlineSnapshot);
    if (!snap) stop = true;
    else {
      snapMeta = { path: opts.offlineSnapshot, snapshotSha256: snap.snapshotSha256, capturedAtUtc: snap.capturedAtUtc, slot: snap.slot, rpc: snap.rpc };
      info("snapshot", "captured", snap.capturedAtUtc + " at slot " + snap.slot + " via " + snap.rpc.primary.url + (snap.rpc.secondary ? " + " + snap.rpc.secondary.url : ""));
      selfCheck();
      if (snap.manifest) await checkSite({ json: JSON.parse(snap.manifest.bodyText) }); else info("manifest", "site manifest not in snapshot", "captured with --no-site");
      await checkMint(); await checkProgram(); await checkVaults(); await checkPumpfun();
      replayCapturedConsensus(plan, snap);
    }
  } else {
    selfCheck();
    if (!opts.vectors) {
      const addrs = plan.map((e) => e.addr);
      capture = { primary: null, secondary: null, cmp: null, manifest: null };
      if (opts.dual) {
        const d = await loadDual(plan);
        capture.primary = d.p; capture.secondary = d.s; capture.cmp = d.cmp;
        dualMeta = { primary: d.p.url, secondary: d.s.url, primarySlot: d.p.slot, secondarySlot: d.s.slot, accountsCompared: plan.length, consensus: d.cmp.diffs.length === 0, diffs: d.cmp.diffs, toleratedDrift: d.cmp.drift };
      } else { capture.primary = await fetchAccounts(opts.rpc, addrs); recs = capture.primary.recs; }
      if (opts.site) await checkSite();
      await checkMint(); await checkProgram(); await checkVaults(); await checkPumpfun();
      if (opts.dual) reportDual(plan, capture.cmp, "slots " + capture.primary.slot + " / " + capture.secondary.slot + " (delta " + Math.abs(capture.primary.slot - capture.secondary.slot) + ")  " + capture.primary.url + " + " + capture.secondary.url);
    }
  }
} catch (e) { fatal = e; }

let failed = results.filter((r) => r.status === "FAIL").length;
if (!fatal && !stop && !opts.vectors && !opts.offlineSnapshot && opts.exportSnapshot) {
  if (failed) { info("snapshot", "export skipped", "not writing a snapshot of a failing run"); }
  else {
    try {
      const snap = buildSnapshot(buildPlan(), capture);
      mkdirSync(dirname(opts.exportSnapshot), { recursive: true });
      const text = snapshotText(snap);
      writeFileSync(opts.exportSnapshot, text);
      exportInfo = { path: opts.exportSnapshot, snapshotSha256: snap.snapshotSha256, slot: snap.slot, dual: !!snap.crossCheck, bytes: Buffer.byteLength(text) };
      info("snapshot", "exported", opts.exportSnapshot + "  snapshotSha256=" + snap.snapshotSha256);
    } catch (e) { fatal = e; }
  }
}
if (cu.used) {
  const code = await runCuMode(cu, { version: VERSION, json: opts.json, vectors: opts.vectors, vectorResults: results, vectorFatal: fatal, rpc: opts.rpc, redact });
  process.exit(code);
}
failed = results.filter((r) => r.status === "FAIL").length;
const passed = results.filter((r) => r.status === "PASS").length;
const exit = fatal ? 2 : failed ? 1 : 0;
const mode = opts.offlineSnapshot ? "offline-snapshot" : opts.vectors ? "vectors" : opts.dual ? "dual-rpc" : "single-rpc";
if (opts.json) {
  console.log(JSON.stringify({ tool: "qubitstead-verify", version: VERSION, mode, rpc: opts.vectors || opts.offlineSnapshot ? null : redact(opts.rpc), rpcSecondary: opts.dual ? redact(opts.rpcSecondary) : null, dualRpc: dualMeta, snapshot: snapMeta, snapshotExport: exportInfo, ok: exit === 0, passed, failed, error: fatal ? fatal.message : null, results }, null, 2));
} else {
  const head = opts.vectors ? "  (offline vector self-check)" : opts.offlineSnapshot ? "  (offline snapshot replay, zero network: " + opts.offlineSnapshot + ")" : "  rpc=" + redact(opts.rpc) + (opts.dual ? "  rpc-secondary=" + redact(opts.rpcSecondary) + "  (dual-RPC cross-check)" : "");
  console.log("qubitstead-verify " + VERSION + head);
  let grp = "";
  for (const r of results) {
    if (r.group !== grp) { grp = r.group; console.log("\n[" + grp + "]"); }
    console.log("  " + r.status.padEnd(4) + "  " + r.name + (r.detail ? "  — " + r.detail : ""));
  }
  if (fatal) console.log("\nERROR: " + fatal.message);
  const label = exit === 0 ? "ALL CHECKS PASSED" : exit === 1 ? (stop ? "SNAPSHOT REJECTED" : "VERIFICATION FAILED") : "ERROR";
  console.log("\n" + label + "  (" + passed + " passed, " + failed + " failed)");
}
process.exit(exit);
