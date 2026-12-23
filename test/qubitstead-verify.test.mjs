// Tests for qubitstead-verify (dual-RPC + offline snapshot). Run: node --test test/
// Zero dependencies (node:test). Live tests read public mainnet RPCs; set QBTSTD_SKIP_LIVE=1 to skip them.
// Scratch files go to $QBTSTD_TMP or <os tmpdir>/qbtstd-verify-test/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const CLI = fileURLToPath(new URL("../bin/qubitstead-verify.mjs", import.meta.url));
const COMMITTED = fileURLToPath(new URL("../vectors/mainnet-snapshot-v1.json", import.meta.url));
const TMP = process.env.QBTSTD_TMP || join(tmpdir(), "qbtstd-verify-test");
mkdirSync(TMP, { recursive: true });
const LIVE = !process.env.QBTSTD_SKIP_LIVE;
const PRIMARY = "https://api.mainnet-beta.solana.com";
const SECONDARY = "https://solana-rpc.publicnode.com";
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const V = JSON.parse(readFileSync(new URL("../vectors/mainnet-v1.json", import.meta.url), "utf8"));

// Run the CLI. env: HELIUS_API_KEY is removed unless asked for, so the keyless default secondary is what gets tested.
function run(args, { env = {}, nodeArgs = [] } = {}) {
  const e = { ...process.env, ...env };
  if (!("HELIUS_API_KEY" in env)) delete e.HELIUS_API_KEY;
  delete e.SOLANA_RPC_URL;
  return new Promise((resolve) => {
    execFile(process.execPath, [...nodeArgs, CLI, ...args], { env: e, maxBuffer: 64 * 1024 * 1024, timeout: 240000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 99) : 0, stdout, stderr });
    });
  });
}
const json = (r) => JSON.parse(r.stdout);

// ----- snapshot helpers (independent re-implementation of the canonical seal, used to forge/modify) -----
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;
const canon = (v) => JSON.stringify(sortKeys(v));
const fileText = (v) => JSON.stringify(sortKeys(v), null, 2) + "\n";
const reseal = (snap) => { const { snapshotSha256, ...rest } = snap; return { ...rest, snapshotSha256: sha256(Buffer.from(canon(rest))) }; };
const load = (p) => JSON.parse(readFileSync(p, "utf8"));

// ----- mock JSON-RPC server that serves accounts out of a snapshot, optionally mutated -----
function mockRpc(snapshotPath, mutate = () => {}, slot = 484000000) {
  const snap = load(snapshotPath);
  const accounts = {};
  for (const [addr, a] of Object.entries(snap.accounts)) accounts[addr] = a.exists ? { data: Buffer.from(a.dataBase64, "base64"), owner: a.owner, lamports: a.lamports, executable: a.executable } : null;
  mutate(accounts);
  const calls = [];
  const server = createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c));
    req.on("end", () => {
      const q = JSON.parse(body); calls.push(q.method);
      const enc = (x) => x && { data: [x.data.toString("base64"), "base64"], executable: x.executable, lamports: x.lamports, owner: x.owner, rentEpoch: 0, space: x.data.length };
      let result;
      if (q.method === "getMultipleAccounts") result = { context: { slot, apiVersion: "mock" }, value: q.params[0].map((a) => enc(accounts[a] ?? null)) };
      else if (q.method === "getAccountInfo") result = { context: { slot, apiVersion: "mock" }, value: enc(accounts[q.params[0]] ?? null) };
      else { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: "method not found" } })); }
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ url: "http://127.0.0.1:" + server.address().port + "/", localhostUrl: "http://localhost:" + server.address().port + "/", calls, close: () => new Promise((r) => server.close(r)) })));
}
async function withMocks(mutA, mutB, fn, base = COMMITTED) {
  const a = await mockRpc(base, mutA, 484000000), b = await mockRpc(base, mutB, 484000002);
  try { return await fn(a, b); } finally { await a.close(); await b.close(); }
}
// dual-RPC run against two mocks; the second is addressed as "localhost" so the two are different hosts.
const dualRun = (a, b, extra = []) => run(["--no-site", "--rpc", a.url, "--rpc-secondary", b.localhostUrl, ...extra]);

// Preload that makes any socket connection or fetch fail and leave a marker file => proves zero network calls.
const MARK = join(TMP, "network-attempted.marker");
const PRELOAD = join(TMP, "block-network.mjs");
writeFileSync(PRELOAD, [
  'import net from "node:net"; import fs from "node:fs";',
  'const mark = () => { fs.writeFileSync(' + JSON.stringify(MARK) + ', "x"); throw new Error("network blocked by test"); };',
  'net.Socket.prototype.connect = mark; net.connect = mark; net.createConnection = mark;',
  'globalThis.fetch = mark;',
].join("\n"));

// ================= unit tests =================
test("unit: --version and --help list the new flags", async () => {
  const v = await run(["--version"]); assert.equal(v.code, 0); assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+$/);
  const h = await run(["--help"]); assert.equal(h.code, 0);
  for (const f of ["--dual-rpc", "--rpc-secondary", "--export-snapshot", "--offline-snapshot", "--rpc", "--vectors", "--no-site", "--json"]) assert.ok(h.stdout.includes(f), f);
});

test("unit: offline vector self-check passes (incl. PDA derivation) with no network", async () => {
  const r = await run(["--vectors", "--json"], { nodeArgs: ["--import", pathToFileURL(PRELOAD).href] });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = json(r); assert.equal(j.mode, "vectors"); assert.equal(j.failed, 0);
  assert.ok(j.results.some((x) => /BondingCurve \+ creator-vault PDAs derive/.test(x.name) && x.status === "PASS"));
  assert.equal(existsSync(MARK), false);
});

test("unit: usage errors exit 2 (same-host secondary, offline + rpc flags, missing values)", async () => {
  assert.equal((await run(["--rpc", "https://solana-rpc.publicnode.com", "--rpc-secondary", "https://solana-rpc.publicnode.com/x"])).code, 2);
  assert.equal((await run(["--offline-snapshot", COMMITTED, "--rpc", PRIMARY])).code, 2);
  assert.equal((await run(["--offline-snapshot", COMMITTED, "--dual-rpc"])).code, 2);
  assert.equal((await run(["--offline-snapshot", COMMITTED, "--export-snapshot", join(TMP, "x.json")])).code, 2);
  assert.equal((await run(["--vectors", "--export-snapshot", join(TMP, "x.json")])).code, 2);
  assert.equal((await run(["--rpc-secondary"])).code, 2);
  assert.equal((await run(["--export-snapshot"])).code, 2);
  assert.equal((await run(["--offline-snapshot", join(TMP, "does-not-exist.json")])).code, 2);
  assert.equal((await run(["--bogus"])).code, 2);
});

test("unit: URL credentials are never printed (query keys and long path tokens redacted)", async () => {
  const fakeCredential = "SUPERSECRETKEY1234567890abcdef";
  await withMocks(() => {}, () => {}, async (a, b) => {
    const r = await run(["--no-site", "--json", "--rpc", a.url + "tok" + fakeCredential + "/?api-key=" + fakeCredential, "--rpc-secondary", b.localhostUrl + "?api-key=" + fakeCredential]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(!r.stdout.includes(fakeCredential) && !r.stderr.includes(fakeCredential));
    assert.ok(!r.stdout.includes("api-key"));
  });
});

test("unit: HELIUS_API_KEY default secondary never leaks the key", async () => {
  const key = "HELIUSFAKEKEY1234567890abcdefghij";
  const r = await run(["--dual-rpc", "--no-site", "--json", "--rpc", "http://127.0.0.1:9/"], { env: { HELIUS_API_KEY: key } }); // unreachable primary: fails fast, output still must not contain the key
  assert.ok(!r.stdout.includes(key) && !r.stderr.includes(key));
  assert.ok(r.stdout.includes("mainnet.helius-rpc.com"));
});

// ================= mock dual-RPC tests (hermetic) =================
test("dual-RPC (mock): two agreeing RPCs -> PASS, consensus summary, exit 0", async () => {
  await withMocks(() => {}, () => {}, async (a, b) => {
    const r = await dualRun(a, b, ["--json"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const j = json(r); assert.equal(j.mode, "dual-rpc"); assert.equal(j.failed, 0);
    assert.equal(j.dualRpc.consensus, true); assert.equal(j.dualRpc.accountsCompared, 15); assert.equal(j.dualRpc.diffs.length, 0);
    assert.ok(j.results.some((x) => x.group === "dual-rpc" && /consensus: 15\/15/.test(x.name) && x.status === "PASS"));
  });
});

test("dual-RPC (mock): benign drift (creator-vault lamports, curve reserves, slot lag) is tolerated", async () => {
  await withMocks(() => {}, (acc) => {
    acc[V.pumpfunCreatorVault.address].lamports += 5000;
    acc[V.pumpfun.bondingCurve].data[10] ^= 0x01; // virtual reserves byte
    acc[V.vaults[1].systemPda] && (acc[V.vaults[1].systemPda].lamports += 1);
  }, async (a, b) => {
    const r = await dualRun(a, b, ["--json"]);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    const j = json(r); assert.equal(j.dualRpc.consensus, true); assert.ok(j.dualRpc.toleratedDrift.length >= 2);
    assert.ok(j.results.some((x) => /tolerated drift/.test(x.name) && x.status === "INFO"));
  });
});

const DISAGREE = {
  "ProgramData byte flipped (ELF SHA-256)": [(acc) => { acc[V.program.programData].data[200000] ^= 1; }, /ProgramData.*(dataSha256|elfSha256)/],
  "program no longer executable": [(acc) => { acc[V.program.programId].executable = false; }, /Vector v3 program.*executable/],
  "mint authority re-enabled": [(acc) => { const d = acc[V.token.mint].data; d.writeUInt32LE(1, 0); d.fill(7, 4, 36); }, /Token-2022 mint.*mintAuthority/],
  "freeze authority re-enabled": [(acc) => { const d = acc[V.token.mint].data; d.writeUInt32LE(1, 46); d.fill(9, 50, 82); }, /Token-2022 mint.*freezeAuthority/],
  "Falcon vault data changed": [(acc) => { acc[V.vaults[2].vaultPda].data[500] ^= 0x10; }, /Training Vault vault PDA.*dataSha256/],
  "vault owner changed": [(acc) => { acc[V.vaults[3].vaultPda].owner = V.token.owner; }, /Bug Bounty vault PDA.*owner/],
  "system PDA exists on one RPC only": [(acc) => { acc[V.vaults[4].systemPda] = { data: Buffer.alloc(0), owner: V.pumpfunCreatorVault.owner, lamports: 890880, executable: false }; }, /Offline Reserve system PDA.*exists/],
  "system PDA owner changed": [(acc) => { acc[V.vaults[4].systemPda] = { data: Buffer.alloc(0), owner: V.program.programId, lamports: 0, executable: false }; }, /Offline Reserve system PDA.*(exists|owner)/],
  "bonding_curve.creator changed": [(acc) => { acc[V.pumpfun.bondingCurve].data[60] ^= 0xff; }, /BondingCurve.*creator/],
  "bonding curve missing": [(acc) => { acc[V.pumpfun.bondingCurve] = null; }, /BondingCurve.*exists/],
  "creator vault owner changed": [(acc) => { acc[V.pumpfunCreatorVault.address].owner = V.program.programId; }, /Pump.fun creator vault.*owner/],
};
for (const [name, [mut, pattern]] of Object.entries(DISAGREE)) {
  test("dual-RPC (mock): disagreement -> hard FAIL, exit 1, exact diff: " + name, async () => {
    await withMocks(() => {}, mut, async (a, b) => {
      const r = await dualRun(a, b, ["--json"]);
      assert.equal(r.code, 1, r.stdout + r.stderr);
      const j = json(r);
      assert.equal(j.dualRpc.consensus, false);
      const diffLine = j.results.find((x) => x.status === "FAIL" && x.name.startsWith("DIFF ") && pattern.test(x.name));
      assert.ok(diffLine, "expected a DIFF line matching " + pattern + " in\n" + j.results.filter((x) => x.status === "FAIL").map((x) => x.name).join("\n"));
      assert.match(diffLine.detail, /^primary=.* secondary=/);
      assert.ok(j.results.some((x) => /NO CONSENSUS/.test(x.name) && x.status === "FAIL"));
    });
  });
}

test("dual-RPC (mock): an unreachable secondary is an error (exit 2), never a silent single-RPC pass", async () => {
  const a = await mockRpc(COMMITTED);
  try {
    const r = await run(["--no-site", "--rpc", a.url, "--rpc-secondary", "http://localhost:9/"]);
    assert.equal(r.code, 2, r.stdout); assert.match(r.stdout, /RPC unreachable \(http:\/\/localhost:9\)/);
  } finally { await a.close(); }
});

test("dual-RPC (mock): a failing run does not write a snapshot", async () => {
  await withMocks(() => {}, (acc) => { acc[V.program.programData].data[300000] ^= 1; }, async (a, b) => {
    const out = join(TMP, "should-not-exist.json"); rmSync(out, { force: true });
    const r = await dualRun(a, b, ["--export-snapshot", out]);
    assert.equal(r.code, 1); assert.equal(existsSync(out), false); assert.match(r.stdout, /export skipped/);
  });
});

// ================= snapshot export + offline replay =================
test("snapshot (mock dual): export then offline replay PASSES with zero network calls", async () => {
  const out = join(TMP, "mock-dual-snapshot.json");
  await withMocks(() => {}, (acc) => { acc[V.pumpfunCreatorVault.address].lamports += 77; }, async (a, b) => {
    const ex = await dualRun(a, b, ["--export-snapshot", out, "--json"]);
    assert.equal(ex.code, 0, ex.stdout + ex.stderr);
    const exj = json(ex); assert.equal(exj.snapshotExport.dual, true); assert.equal(exj.snapshotExport.snapshotSha256, load(out).snapshotSha256);
  });
  rmSync(MARK, { force: true });
  const r = await run(["--offline-snapshot", out, "--json"], { nodeArgs: ["--import", pathToFileURL(PRELOAD).href] });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = json(r); assert.equal(j.mode, "offline-snapshot"); assert.equal(j.failed, 0); assert.equal(j.rpc, null);
  assert.equal(j.snapshot.snapshotSha256, load(out).snapshotSha256);
  assert.ok(j.results[0].group === "snapshot" && /snapshotSha256 integrity/.test(j.results[0].name), "snapshot integrity must be the first check");
  assert.ok(j.results.some((x) => /captured dual-RPC consensus replays: 15\/15/.test(x.name) && x.status === "PASS"));
  assert.equal(existsSync(MARK), false, "offline replay attempted a network connection");
});

test("snapshot (committed vectors/mainnet-snapshot-v1.json): offline replay PASSES, zero network", async () => {
  rmSync(MARK, { force: true });
  const r = await run(["--offline-snapshot", COMMITTED, "--json"], { nodeArgs: ["--import", pathToFileURL(PRELOAD).href] });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const j = json(r); assert.equal(j.failed, 0); assert.ok(j.passed >= 50, "passed=" + j.passed);
  for (const g of ["snapshot", "vectors", "manifest", "token", "program", "vaults", "pumpfun", "dual-rpc"]) assert.ok(j.results.some((x) => x.group === g && x.status === "PASS"), "group " + g);
  assert.ok(j.results.some((x) => x.name === "deployed ELF SHA-256 = pinned build" && x.status === "PASS"));
  assert.equal(existsSync(MARK), false);
});

test("snapshot: committed file is canonical, sealed, and contains no secrets", () => {
  const text = readFileSync(COMMITTED, "utf8"), snap = JSON.parse(text);
  assert.equal(text, fileText(snap), "file is not in canonical form");
  assert.equal(snap.snapshotSha256, reseal(snap).snapshotSha256);
  assert.equal(snap.schema, "qubitstead-mainnet-snapshot/1");
  assert.equal(Object.keys(snap.accounts).length, 15);
  assert.equal(snap.accounts[V.program.programData].dataSha256.length, 64);
  assert.ok(snap.rpc.primary && snap.rpc.secondary && snap.crossCheck.consensus === true);
  assert.match(snap.capturedAtUtc, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  // secrets: no env var value that looks like a credential, no key-ish query strings, no key-like byte arrays
  for (const [k, v] of Object.entries(process.env)) if (/KEY|TOKEN|SECRET|PASS|LICENSE|CLIENT/i.test(k) && v && v.length >= 8) assert.ok(!text.includes(v), "snapshot contains the value of $" + k);
  assert.ok(!/api[-_]?key|secret|bearer|authorization|passphrase|private/i.test(text.replace(/\"/g, "")), "snapshot contains a credential-looking word");
  assert.ok(!/\[\s*(\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/.test(text));
  for (const u of [snap.rpc.primary.url, snap.rpc.secondary.url]) assert.ok(!u.includes("?") && !u.includes("@"), u);
});

// 1-byte tamper of the committed snapshot at many positions -> every one must be rejected.
test("snapshot: ANY 1-byte tamper is rejected with exit 1 and a clear error", async () => {
  const bytes = readFileSync(COMMITTED), text = bytes.toString("utf8");
  const spots = {
    "first byte of file": 0,
    "last newline": bytes.length - 1,
    "a ProgramData payload byte (mid base64)": text.indexOf(load(COMMITTED).accounts[V.program.programData].dataBase64.slice(0, 40)) + 20000,
    "snapshotSha256 hex digit": text.indexOf('"snapshotSha256"') + 25,
    "capturedAtUtc digit": text.indexOf('"capturedAtUtc"') + 25,
    "slot number digit": text.indexOf('"slot"') + 9,
    "mint owner string": text.indexOf(V.token.owner) + 3,
    "indentation space": text.indexOf("\n  ") + 1,
    "manifest body byte": text.indexOf('"bodyText"') + 40,
  };
  let n = 0;
  for (const [name, pos] of Object.entries(spots)) {
    const b = Buffer.from(bytes); b[pos] = b[pos] === 0x41 ? 0x42 : (b[pos] ^ 0x01) || 0x20; // flip to a different byte
    assert.notDeepEqual(b, bytes, name);
    const p = join(TMP, "tampered-" + n++ + ".json"); writeFileSync(p, b);
    const r = await run(["--offline-snapshot", p]);
    assert.equal(r.code, 1, name + "\n" + r.stdout + r.stderr);
    assert.match(r.stdout, /SNAPSHOT REJECTED/, name);
    assert.match(r.stdout, /FAIL\s+(snapshotSha256 integrity|snapshot file bytes are in canonical form|snapshot is valid JSON)/, name);
  }
});

test("snapshot: truncated, empty, and non-snapshot files are rejected (exit 1)", async () => {
  const bytes = readFileSync(COMMITTED);
  for (const [name, content] of [["truncated", bytes.subarray(0, bytes.length - 10)], ["empty object", "{}"], ["array", "[]"], ["null", "null"]]) {
    const p = join(TMP, "bad-" + name.replace(/ /g, "-") + ".json"); writeFileSync(p, content);
    const r = await run(["--offline-snapshot", p]); assert.equal(r.code, 1, name + r.stdout); assert.match(r.stdout, /SNAPSHOT REJECTED/);
  }
});

test("snapshot: tamper error names the sealed vs computed hash", async () => {
  const snap = load(COMMITTED); snap.slot += 1;
  const p = join(TMP, "slot-bump.json"); writeFileSync(p, fileText(snap)); // valid JSON, canonical, but seal not updated
  const r = await run(["--offline-snapshot", p]);
  assert.equal(r.code, 1); assert.match(r.stdout, /TAMPERED: sealed [0-9a-f]{64} but content hashes to [0-9a-f]{64}/);
  assert.ok(!/\[vectors\]|\[token\]/.test(r.stdout), "nothing inside a tampered snapshot may be replayed");
});

// A forger who recomputes snapshotSha256 still fails: replay re-derives every cryptographic/authority/hash check from the raw payloads.
test("snapshot: a RE-SEALED forgery (valid hash, bad content) still fails the replayed checks", async () => {
  const forge = async (name, edit, expectFail) => {
    const snap = load(COMMITTED); edit(snap);
    const p = join(TMP, "forged-" + name + ".json"); writeFileSync(p, fileText(reseal(snap)));
    const r = await run(["--offline-snapshot", p, "--json"]);
    assert.equal(r.code, 1, name + r.stdout.slice(0, 500));
    assert.ok(json(r).results.some((x) => x.status === "FAIL" && expectFail.test(x.name + " " + x.detail)), name);
  };
  const setData = (snap, addr, fn) => { const a = snap.accounts[addr], d = Buffer.from(a.dataBase64, "base64"); fn(d); a.dataBase64 = d.toString("base64"); a.dataSha256 = sha256(d); };
  await forge("elf", (s) => setData(s, V.program.programData, (d) => { d[100000] ^= 1; }), /ELF SHA-256|dual-rpc|DIFF/);
  await forge("mint-auth", (s) => setData(s, V.token.mint, (d) => { d.writeUInt32LE(1, 0); d.fill(3, 4, 36); }), /mint authority revoked|DIFF/);
  await forge("curve-creator", (s) => setData(s, V.pumpfun.bondingCurve, (d) => { d[55] ^= 1; }), /bonding_curve.creator|DIFF/);
  await forge("manifest", (s) => { const m = JSON.parse(s.manifest.bodyText); m.tokenContract = V.vaults[0].vaultPda; s.manifest.bodyText = JSON.stringify(m); }, /token contract matches pinned mint/);
  await forge("vault-owner", (s) => { s.accounts[V.vaults[1].vaultPda].owner = V.token.owner; }, /owned by Vector v3|DIFF/);
});

// ================= supply cap tests (hermetic mock RPC + offline snapshot) =================
const SUPPLY_CHECK = /^0 < supply <= 1,000,000,000 \(non-inflationary cap\)$/;
const setSupply = (raw) => (acc) => { acc[V.token.mint].data.writeBigUInt64LE(BigInt(raw), 36); };
const supplyRow = (j) => j.results.find((x) => x.group === "token" && SUPPLY_CHECK.test(x.name));
const supplyCases = [
  // [raw supply, expected status, expected detail fragment]
  ["1000000000000000", "PASS", "current supply 1,000,000,000; burned 0"],
  ["998645065072103", "PASS", "current supply 998,645,065.072103; burned 1,354,934.927897"],
  ["1", "PASS", "current supply 0.000001; burned 999,999,999.999999"],
  ["1000000000000001", "FAIL", "current supply 1,000,000,000.000001"],
  ["0", "FAIL", "current supply 0; burned 1,000,000,000"],
];
for (const [raw, status, frag] of supplyCases) {
  test("supply cap (mock): raw " + raw + " -> " + status + ", reports current + burned supply", async () => {
    await withMocks(setSupply(raw), setSupply(raw), async (a, b) => {
      const single = await run(["--no-site", "--json", "--rpc", a.url]);
      assert.equal(single.code, status === "PASS" ? 0 : 1, single.stdout.slice(0, 2000));
      const row = supplyRow(json(single)); assert.ok(row, "supply check present"); assert.equal(row.status, status); assert.ok(row.detail.includes(frag), row.detail);
      const dual = await dualRun(a, b, ["--json"]);
      assert.equal(dual.code, status === "PASS" ? 0 : 1, dual.stdout.slice(0, 2000));
      const drow = supplyRow(json(dual)); assert.ok(drow); assert.equal(drow.status, status); assert.ok(drow.detail.includes(frag), drow.detail);
    });
  });
}

test("supply cap (offline snapshot): committed snapshot (1B at capture) passes and reports burned 0", async () => {
  const r = await run(["--offline-snapshot", COMMITTED, "--json"], { nodeArgs: ["--import", pathToFileURL(PRELOAD).href] });
  assert.equal(r.code, 0, r.stdout.slice(0, 2000));
  const row = supplyRow(json(r)); assert.ok(row); assert.equal(row.status, "PASS"); assert.ok(row.detail.includes("current supply 1,000,000,000; burned 0"), row.detail);
});

test("supply cap (offline snapshot): a re-sealed snapshot with burned supply passes; supply above 1B fails", async () => {
  const mk = (raw, name) => {
    const snap = load(COMMITTED); const a = snap.accounts[V.token.mint], d = Buffer.from(a.dataBase64, "base64");
    d.writeBigUInt64LE(BigInt(raw), 36); a.dataBase64 = d.toString("base64"); a.dataSha256 = sha256(d);
    if (a.secondary) { a.secondary.strict.dataSha256 = a.dataSha256; a.secondary.strict.supply = String(raw); } // keep the captured dual-RPC consensus consistent
    const p = join(TMP, "supply-" + name + ".json"); writeFileSync(p, fileText(reseal(snap))); return p;
  };
  const ok = await run(["--offline-snapshot", mk("998645065072103", "burned"), "--json"]);
  assert.equal(ok.code, 0, ok.stdout.slice(0, 2000));
  const okRow = supplyRow(json(ok)); assert.equal(okRow.status, "PASS"); assert.ok(okRow.detail.includes("burned 1,354,934.927897"), okRow.detail);
  const bad = await run(["--offline-snapshot", mk("1000000000000001", "inflated"), "--json"]);
  assert.equal(bad.code, 1, bad.stdout.slice(0, 2000));
  assert.equal(supplyRow(json(bad)).status, "FAIL");
});

// ================= live mainnet tests (read-only RPC) =================
const live = { skip: LIVE ? false : "QBTSTD_SKIP_LIVE set" };

test("live: single-RPC verify (all existing checks still pass)", live, async () => {
  const r = await run(["--json"]);
  assert.equal(r.code, 0, r.stdout.slice(0, 3000) + r.stderr);
  const j = json(r); assert.equal(j.mode, "single-rpc"); assert.equal(j.rpc, PRIMARY); assert.equal(j.rpcSecondary, null); assert.equal(j.failed, 0);
  const names = j.results.filter((x) => x.status === "PASS").map((x) => x.name);
  for (const must of ["mint authority revoked", "freeze authority revoked", "deployed ELF SHA-256 = pinned build", "Vector v3 program exists, executable, upgradeable-loader owned", "creator vault stores pinned Falcon-512 key hash on-chain", "all 5 vault PDAs match", "Falcon-512 public key SHA-256 = pinned fingerprint", "bonding_curve.creator = Creator Fee Vault system PDA"]) assert.ok(names.includes(must), must);
  assert.ok(j.passed >= 49, "passed=" + j.passed);
  assert.equal(j.results.filter((x) => x.group === "dual-rpc").length, 0);
  const sup = supplyRow(j); assert.ok(sup, "supply cap check present"); assert.equal(sup.status, "PASS"); assert.match(sup.detail, /^current supply [\d,.]+; burned [\d,.]+ \(cap 1,000,000,000\)$/);
  console.log("# live single-RPC: " + j.passed + " passed, " + j.failed + " failed via " + j.rpc + "; " + sup.detail);
});

test("live: dual-RPC verify (two independent real mainnet RPCs agree) + export snapshot", live, async () => {
  const out = join(TMP, "live-snapshot.json");
  const r = await run(["--dual-rpc", "--export-snapshot", out, "--json"]);
  assert.equal(r.code, 0, r.stdout.slice(0, 3000) + r.stderr);
  const j = json(r);
  assert.equal(j.mode, "dual-rpc"); assert.equal(j.rpc, PRIMARY); assert.equal(j.rpcSecondary, SECONDARY);
  assert.equal(j.failed, 0); assert.equal(j.dualRpc.consensus, true); assert.equal(j.dualRpc.diffs.length, 0); assert.equal(j.dualRpc.accountsCompared, 15);
  assert.ok(j.results.some((x) => x.group === "dual-rpc" && /consensus: 15\/15/.test(x.name) && x.status === "PASS"));
  for (const label of ["Vector v3 executable flag + ProgramData SHA-256", "Token-2022 mint authorities", "Falcon-512 vault PDAs", "System PDAs", "BondingCurve PDA", "creator vault PDA"]) assert.ok(j.results.some((x) => x.group === "dual-rpc" && x.name.includes(label) && x.status === "PASS"), label);
  const dsup = supplyRow(j); assert.ok(dsup, "supply cap check present"); assert.equal(dsup.status, "PASS");
  console.log("# live dual-RPC: " + j.passed + " passed, " + j.failed + " failed; " + j.rpc + " + " + j.rpcSecondary + "; slots " + j.dualRpc.primarySlot + " / " + j.dualRpc.secondarySlot);
  // the freshly exported live snapshot replays offline
  assert.equal(json(r).snapshotExport.path, out);
  rmSync(MARK, { force: true });
  const off = await run(["--offline-snapshot", out, "--json"], { nodeArgs: ["--import", pathToFileURL(PRELOAD).href] });
  assert.equal(off.code, 0, off.stdout.slice(0, 3000));
  const oj = json(off); assert.equal(oj.failed, 0); assert.equal(existsSync(MARK), false);
  console.log("# live snapshot offline replay: " + oj.passed + " passed, " + oj.failed + " failed");
});
