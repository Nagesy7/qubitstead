// Tests for the qubitstead-verify CI compute-unit (CU) budget / regression gate. Run: node --test test/
// Zero dependencies. Scratch files go to /tmp/qbtstd-cu-test/.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../bin/qubitstead-verify.mjs", import.meta.url));
const BENCH = JSON.parse(readFileSync(new URL("../vectors/cu-benchmarks-v1.json", import.meta.url), "utf8"));
const TMP = "/tmp/qbtstd-cu-test";
mkdirSync(TMP, { recursive: true });

function run(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { maxBuffer: 16 * 1024 * 1024, timeout: 60000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 99) : 0, stdout, stderr });
    });
  });
}
const json = (r) => JSON.parse(r.stdout);
const write = (name, v) => { const p = join(TMP, name); writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v, null, 2)); return p; };

test("cu: package + CLI are 1.2.0 and --help documents the CU flags and exit codes", async () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "1.2.0"); assert.equal(pkg.dependencies, undefined);
  assert.equal((await run(["--version"])).stdout.trim(), "1.2.0");
  const h = await run(["--help"]);
  for (const f of ["--max-cu", "--cu-report", "--receipt", "--baseline", "--max-cu-delta", "--write-baseline", "--tx", "CU gate exit codes"]) assert.ok(h.stdout.includes(f), f);
});

test("cu: bundled benchmarks carry the exact verified Edgenet numbers", () => {
  assert.deepEqual(BENCH.entries.map((e) => [e.scheme, e.computeUnitsConsumed]), [["falcon-512", 151393], ["falcon-512", 151465], ["ml-dsa-44", 197133], ["ml-dsa-44", 197017], ["ml-dsa-44", 197340]]);
  for (const e of BENCH.entries) assert.match(e.signature, /^[1-9A-HJ-NP-Za-km-z]{80,90}$/);
});

test("cu: --vectors --max-cu 200000 passes (exit 0) and keeps all 8/8 vector checks", async () => {
  const r = await run(["--vectors", "--max-cu", "200000"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const vec = r.stdout.slice(r.stdout.indexOf("[vectors]"), r.stdout.indexOf("[cu]"));
  assert.equal((vec.match(/^  PASS  /gm) || []).length, 8);
  assert.equal((r.stdout.slice(r.stdout.indexOf("[cu]")).match(/  PASS$/gm) || []).length, 5);
  assert.match(r.stdout, /ALL|CU GATE PASSED  \(5 checked, 5 passed/);
  const j = json(await run(["--vectors", "--max-cu", "200000", "--json"]));
  assert.equal(j.mode, "cu-gate"); assert.equal(j.ok, true); assert.equal(j.exitCode, 0);
  assert.deepEqual(j.vectorsSummary, { passed: 8, failed: 0 });
});

test("cu: --vectors --max-cu 100000 fails CI with exit 2", async () => {
  const r = await run(["--vectors", "--max-cu", "100000"]);
  assert.equal(r.code, 2, r.stdout); assert.match(r.stdout, /CU REGRESSION \/ BUDGET EXCEEDED/); assert.match(r.stdout, /OVER  exceeds --max-cu 100,000/);
  const j = json(await run(["--vectors", "--max-cu", "100000", "--json"]));
  assert.equal(j.ok, false); assert.equal(j.exitCode, 2); assert.equal(j.summary.overBudget, 5);
});

test("cu: --max-cu boundary is inclusive (197340 passes, 197339 fails)", async () => {
  assert.equal((await run(["--max-cu", "197340"])).code, 0);
  assert.equal((await run(["--max-cu", "197339"])).code, 2);
  assert.equal((await run(["--max-cu", "197,340"])).code, 0);
});

test("cu: --cu-report accepts object, array, {entries}, string CU, getTransaction response and Edgenet receipts layout", async () => {
  const a = write("obj.json", { name: "one", scheme: "falcon-512", cu: 1000 });
  const b = write("arr.json", [{ name: "one", computeUnitsConsumed: 1000 }, { label: "two", computeUnitsConsumed: "1500", signature: "sig", cluster: "devnet" }]);
  const c = write("wrap.json", { entries: [{ name: "one", txComputeUnits: 1000 }] });
  const d = write("gettx.json", { jsonrpc: "2.0", result: { slot: 1, meta: { err: null, computeUnitsConsumed: 1000 }, transaction: { signatures: ["abc"] } } });
  const e = write("edgenet.json", { cluster: { name: "edgenet" }, falcon512: { txs: [{ label: "t0", signature: "s0", txComputeUnits: 151393 }] }, mldsa44: { txs: [{ label: "m0", signature: "s1", txComputeUnits: 197133 }] } });
  for (const p of [a, b, c, d]) { const r = await run(["--cu-report", p, "--max-cu", "1500"]); assert.equal(r.code, 0, p + r.stdout); }
  const r2 = await run(["--receipt", e, "--max-cu", "200000", "--json"]); assert.equal(r2.code, 0, r2.stdout);
  const j = json(r2); assert.equal(j.entries.length, 2); assert.equal(j.entries[0].scheme, "falcon-512"); assert.equal(j.entries[1].scheme, "ml-dsa-44");
  assert.equal((await run(["--receipt", e, "--max-cu", "160000"])).code, 2);
});

test("cu: a report entry marked unverified / failed fails with exit 1 (before CU verdict)", async () => {
  const p = write("unverified.json", [{ name: "x", cu: 999999, verified: false }]);
  const r = await run(["--cu-report", p, "--max-cu", "10"]);
  assert.equal(r.code, 1, r.stdout); assert.match(r.stdout, /verification failed: verified=false/);
  const q = write("txerr.json", { meta: { err: { InstructionError: [0, "Custom"] }, computeUnitsConsumed: 5 } });
  assert.equal((await run(["--cu-report", q, "--max-cu", "10"])).code, 1);
});

test("cu: invalid report files exit 1; usage errors exit 2", async () => {
  assert.equal((await run(["--cu-report", join(TMP, "missing.json"), "--max-cu", "10"])).code, 1);
  assert.equal((await run(["--cu-report", write("bad.json", "{nope"), "--max-cu", "10"])).code, 1);
  assert.equal((await run(["--cu-report", write("nocu.json", [{ name: "x" }]), "--max-cu", "10"])).code, 1);
  assert.equal((await run(["--cu-report", write("neg.json", [{ name: "x", cu: -1 }]), "--max-cu", "10"])).code, 1);
  assert.equal((await run(["--cu-report", write("dup.json", [{ name: "x", cu: 1 }, { name: "x", cu: 2 }]), "--max-cu", "10"])).code, 1);
  for (const args of [["--max-cu", "abc"], ["--max-cu", "-5"], ["--max-cu", "0"], ["--max-cu"], ["--max-cu-delta", "5", "--max-cu", "5"], ["--cu-report", join(TMP, "obj.json")], ["--vectors", "--max-cu", "5", "--dual-rpc"], ["--max-cu", "5", "--rpc", "https://example.com"], ["--vectors", "--max-cu", "5", "--export-snapshot", join(TMP, "s.json")]]) {
    const r = await run(args); assert.equal(r.code, 2, args.join(" ") + "\n" + r.stdout + r.stderr);
  }
});

test("cu: --write-baseline saves a clean baseline; --baseline passes when unchanged", async () => {
  const b = join(TMP, "baseline.json"); rmSync(b, { force: true });
  const w = await run(["--vectors", "--write-baseline", b]); assert.equal(w.code, 0, w.stdout); assert.ok(existsSync(b));
  const doc = JSON.parse(readFileSync(b, "utf8"));
  assert.equal(doc.schema, "qubitstead-cu-baseline/1"); assert.equal(doc.entries.length, 5);
  assert.deepEqual(doc.entries.map((e) => e.computeUnitsConsumed), BENCH.entries.map((e) => e.computeUnitsConsumed));
  const r = await run(["--vectors", "--baseline", b]); assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /151,393 -> 151,393 \(\+0, \+0\.00%\)/);
});

test("cu: baseline regression fails with exit 2; --max-cu-delta tolerance; improvements pass", async () => {
  const base = BENCH.entries.map((e) => ({ name: e.name, computeUnitsConsumed: e.computeUnitsConsumed }));
  const lower = base.map((e, i) => (i === 2 ? { ...e, computeUnitsConsumed: e.computeUnitsConsumed - 500 } : e));
  const p = write("lower.json", { schema: "qubitstead-cu-baseline/1", entries: lower });
  const r = await run(["--vectors", "--baseline", p]); assert.equal(r.code, 2, r.stdout);
  assert.match(r.stdout, /REGRESSION  regressed by 500 CU > --max-cu-delta 0/); assert.match(r.stdout, /196,633 -> 197,133 \(\+500, \+0\.25%\)/);
  assert.equal((await run(["--vectors", "--baseline", p, "--max-cu-delta", "499"])).code, 2);
  assert.equal((await run(["--vectors", "--baseline", p, "--max-cu-delta", "500"])).code, 0);
  const j = json(await run(["--vectors", "--baseline", p, "--json"]));
  assert.equal(j.exitCode, 2); assert.equal(j.summary.regressions, 1); assert.equal(j.maxCuDelta, 0); assert.equal(j.entries[2].baseline.delta, 500);
  const higher = base.map((e) => ({ ...e, computeUnitsConsumed: e.computeUnitsConsumed + 1000 }));
  const h = await run(["--vectors", "--baseline", write("higher.json", higher)]); assert.equal(h.code, 0, h.stdout); assert.match(h.stdout, /improved by 1,000 CU/);
});

test("cu: baseline + --max-cu apply together; missing baseline entry exits 1; new entries are noted", async () => {
  const b = join(TMP, "baseline.json");
  assert.equal((await run(["--vectors", "--baseline", b, "--max-cu", "100000"])).code, 2);
  const rep = write("subset.json", [{ name: BENCH.entries[0].name, cu: 151393 }, { name: "brand new", cu: 10 }]);
  const r = await run(["--cu-report", rep, "--baseline", b]); assert.equal(r.code, 1, r.stdout); assert.match(r.stdout, /baseline entries missing from current results/);
  const full = write("plus.json", [...BENCH.entries.map((e) => ({ name: e.name, cu: e.computeUnitsConsumed })), { name: "brand new", cu: 10 }]);
  const r2 = await run(["--cu-report", full, "--baseline", b]); assert.equal(r2.code, 0, r2.stdout); assert.match(r2.stdout, /new \(no baseline entry\)/);
});

test("cu: --write-baseline records a --cu-report measurement that can be diffed later", async () => {
  const cur = write("cur.json", [{ name: "ix verify", scheme: "ml-dsa-44", cu: 197000 }]);
  const b = join(TMP, "rep-baseline.json");
  assert.equal((await run(["--cu-report", cur, "--write-baseline", b])).code, 0);
  const worse = write("worse.json", [{ name: "ix verify", scheme: "ml-dsa-44", cu: 197050 }]);
  assert.equal((await run(["--cu-report", worse, "--baseline", b])).code, 2);
  assert.equal((await run(["--cu-report", worse, "--baseline", b, "--max-cu-delta", "50"])).code, 0);
});

test("cu: plain --vectors output is unchanged (8/8, no CU section)", async () => {
  const r = await run(["--vectors"]); assert.equal(r.code, 0); assert.match(r.stdout, /ALL CHECKS PASSED  \(8 passed, 0 failed\)/); assert.doesNotMatch(r.stdout, /\[cu\]/);
});

// mock RPC for --tx
function mockTxRpc(handler) {
  const server = createServer((req, res) => { let body = ""; req.on("data", (c) => (body += c)); req.on("end", () => { const q = JSON.parse(body); res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ jsonrpc: "2.0", id: q.id, ...handler(q) })); }); });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, url: "http://127.0.0.1:" + server.address().port })));
}
const SIG = BENCH.entries[0].signature;

test("cu: live --tx reads meta.computeUnitsConsumed and gates it with --max-cu / --baseline", async () => {
  let seen;
  const { server, url } = await mockTxRpc((q) => { seen = q; return { result: { slot: 18583, meta: { err: null, computeUnitsConsumed: 151393 } } }; });
  try {
    const ok = await run(["--tx", SIG, "--rpc", url, "--max-cu", "160000", "--json"]); assert.equal(ok.code, 0, ok.stdout);
    assert.equal(seen.method, "getTransaction"); assert.equal(seen.params[0], SIG); assert.equal(seen.params[1].maxSupportedTransactionVersion, 1);
    assert.equal(json(ok).entries[0].computeUnitsConsumed, 151393);
    assert.equal((await run(["--tx", SIG, "--rpc", url, "--max-cu", "150000"])).code, 2);
    const b = write("txbase.json", [{ name: SIG, cu: 151000 }]);
    assert.equal((await run(["--tx", SIG, "--rpc", url, "--baseline", b])).code, 2);
  } finally { server.close(); }
});

test("cu: live --tx on a failed transaction exits 1; not found exits 1; unreachable RPC exits 2; bad signature exits 1", async () => {
  const f = await mockTxRpc(() => ({ result: { slot: 1, meta: { err: { InstructionError: [1, { Custom: 2 }] }, computeUnitsConsumed: 100 } } }));
  try { assert.equal((await run(["--tx", SIG, "--rpc", f.url, "--max-cu", "1000"])).code, 1); } finally { f.server.close(); }
  const n = await mockTxRpc(() => ({ result: null }));
  try { assert.equal((await run(["--tx", SIG, "--rpc", n.url, "--max-cu", "1000"])).code, 1); } finally { n.server.close(); }
  assert.equal((await run(["--tx", SIG, "--rpc", "http://127.0.0.1:9", "--max-cu", "1000"])).code, 2);
  assert.equal((await run(["--tx", "not-a-sig", "--rpc", "http://127.0.0.1:9", "--max-cu", "1000"])).code, 1);
});

test("cu: RPC URL credentials are not printed in --tx mode", async () => {
  const r = await run(["--tx", SIG, "--rpc", "http://user:sekret@127.0.0.1:9/?api-key=SUPERSECRETVALUE123", "--max-cu", "1000"]);
  assert.doesNotMatch(r.stdout + r.stderr, /sekret|SUPERSECRETVALUE123/);
});
