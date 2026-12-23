#!/usr/bin/env node
// qubitstead-verify: zero-dependency verifier for the Qubitstead ($QBTSTD) Solana mainnet deployment.
// Node.js 18+ (built-in fetch + crypto). MIT licensed. No keys, no signing, read-only RPC calls.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const VERSION = "1.0.0";
const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";
const SITE_URL = "https://qubitstead.com/addresses.json";
const vectorsUrl = new URL("../vectors/mainnet-v1.json", import.meta.url);

const HELP = `qubitstead-verify ${VERSION}
Independently verify the Qubitstead ($QBTSTD) deployment on Solana mainnet.

Usage: qubitstead-verify [options]
  --json         machine-readable JSON output
  --rpc <url>    Solana RPC endpoint (default: $SOLANA_RPC_URL or ${DEFAULT_RPC})
  --vectors      offline self-check of vectors/mainnet-v1.json and built-in primitives (no network)
  --no-site      skip fetching ${SITE_URL}
  -h, --help     show this help
  -v, --version  show version
Exit codes: 0 all checks passed, 1 a check failed, 2 usage or network error.`;

// ---------- args ----------
const argv = process.argv.slice(2);
const opts = { json: false, rpc: process.env.SOLANA_RPC_URL || DEFAULT_RPC, vectors: false, site: true };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--json") opts.json = true;
  else if (a === "--vectors") opts.vectors = true;
  else if (a === "--no-site") opts.site = false;
  else if (a === "--rpc") { opts.rpc = argv[++i]; if (!opts.rpc) usage("--rpc needs a URL"); }
  else if (a.startsWith("--rpc=")) opts.rpc = a.slice(6);
  else if (a === "-h" || a === "--help") { console.log(HELP); process.exit(0); }
  else if (a === "-v" || a === "--version") { console.log(VERSION); process.exit(0); }
  else usage("unknown option " + a);
}
function usage(msg) { console.error(msg + "\n\n" + HELP); process.exit(2); }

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

// ---------- results ----------
const results = [];
function add(group, name, ok, detail = "") { results.push({ group, name, status: ok ? "PASS" : "FAIL", detail }); }
function info(group, name, detail) { results.push({ group, name, status: "INFO", detail }); }

// ---------- vectors ----------
let V;
try { V = JSON.parse(readFileSync(vectorsUrl, "utf8")); }
catch (e) { console.error("cannot read vectors/mainnet-v1.json: " + e.message); process.exit(2); }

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

// ---------- RPC ----------
async function rpc(method, params, tries = 4) {
  for (let t = 0; t < tries; t++) {
    let res;
    try {
      res = await fetch(opts.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    } catch (e) { if (t === tries - 1) throw new Error("RPC unreachable: " + e.message); await sleep(500 * (t + 1)); continue; }
    if (res.status === 429 || res.status >= 500) { await sleep(800 * (t + 1)); continue; }
    const j = await res.json();
    if (j.error) throw new Error("RPC " + method + ": " + j.error.message);
    return j.result;
  }
  throw new Error("RPC " + method + " failed after retries (rate limited?). Try --rpc <your endpoint>.");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function account(addr) {
  const r = await rpc("getAccountInfo", [addr, { encoding: "base64", commitment: "finalized" }]);
  if (!r.value) return null;
  return { owner: r.value.owner, lamports: r.value.lamports, executable: r.value.executable, data: Buffer.from(r.value.data[0], "base64") };
}
async function balance(addr) { return (await rpc("getBalance", [addr, { commitment: "finalized" }])).value; }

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

async function checkMint() {
  const g = "token", T = V.token;
  const a = await account(T.mint);
  add(g, "mint account exists", !!a, T.mint);
  if (!a) return;
  add(g, "owned by Token-2022 program", a.owner === T.owner, a.owner);
  const m = parseMint(a.data);
  add(g, "initialized mint, 6 decimals", m.initialized && m.decimals === T.decimals, "decimals=" + m.decimals);
  add(g, "supply = 1,000,000,000", m.supply === T.supplyRaw, (Number(m.supply) / 10 ** m.decimals).toLocaleString("en-US"));
  add(g, "mint authority revoked", m.mintAuthority === null, String(m.mintAuthority));
  add(g, "freeze authority revoked", m.freezeAuthority === null, String(m.freezeAuthority));
  add(g, "on-chain metadata name/symbol", !!m.meta && m.meta.name === T.name && m.meta.symbol === T.symbol && m.meta.mint === T.mint, m.meta ? m.meta.name + " / " + m.meta.symbol : "missing");
  add(g, "metadata update authority revoked", !!m.meta && m.meta.updateAuthorityNone);
}

async function checkProgram() {
  const g = "program", P = V.program;
  const [prog, pd] = await Promise.all([account(P.programId), account(P.programData)]);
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
  const vaultAccts = await Promise.all(V.vaults.map((v) => account(v.vaultPda)));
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
    const [vb, sb] = [vaultAccts[i] ? vaultAccts[i].lamports : 0, await balance(v.systemPda)];
    info(g, v.label + " balances", "vault PDA " + sol(vb) + " | system PDA " + sol(sb));
  }
  const pc = await account(V.pumpfunCreatorVault.address);
  add(g, "Pump.fun creator vault PDA exists (system-owned)", !!pc && pc.owner === V.pumpfunCreatorVault.owner, V.pumpfunCreatorVault.address);
  info(g, "Pump.fun creator vault balance", sol(pc ? pc.lamports : 0));
}

async function checkSite() {
  const g = "manifest";
  let j;
  try {
    const res = await fetch(SITE_URL, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error("HTTP " + res.status);
    j = await res.json();
  } catch (e) { add(g, "fetch " + SITE_URL, false, e.message); return; }
  add(g, "fetch " + SITE_URL, true, "status live=" + j.status);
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

// ---------- run ----------
let fatal = null;
try {
  selfCheck();
  if (!opts.vectors) {
    if (opts.site) await checkSite();
    await checkMint();
    await checkProgram();
    await checkVaults();
  }
} catch (e) { fatal = e; }

const failed = results.filter((r) => r.status === "FAIL").length;
const passed = results.filter((r) => r.status === "PASS").length;
const exit = fatal ? 2 : failed ? 1 : 0;
if (opts.json) {
  console.log(JSON.stringify({ tool: "qubitstead-verify", version: VERSION, rpc: opts.vectors ? null : opts.rpc, ok: exit === 0, passed, failed, error: fatal ? fatal.message : null, results }, null, 2));
} else {
  console.log("qubitstead-verify " + VERSION + (opts.vectors ? "  (offline vector self-check)" : "  rpc=" + opts.rpc));
  let grp = "";
  for (const r of results) {
    if (r.group !== grp) { grp = r.group; console.log("\n[" + grp + "]"); }
    console.log("  " + r.status.padEnd(4) + "  " + r.name + (r.detail ? "  — " + r.detail : ""));
  }
  if (fatal) console.log("\nERROR: " + fatal.message);
  console.log("\n" + (exit === 0 ? "ALL CHECKS PASSED" : exit === 1 ? "VERIFICATION FAILED" : "ERROR") + "  (" + passed + " passed, " + failed + " failed)");
}
process.exit(exit);
