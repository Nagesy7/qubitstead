// CU budget / regression gate for qubitstead-verify (CI). Zero dependencies, read-only.
// Exit codes in CU mode: 0 pass, 1 verification failure / invalid input file / missing baseline entry / failed tx,
// 2 CU budget exceeded or baseline regression, 3 usage error or RPC/network error.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const CU_FLAGS = ["--max-cu", "--cu-report", "--receipt", "--baseline", "--max-cu-delta", "--write-baseline", "--tx"];
export const EXIT = { OK: 0, VERIFY: 1, CU: 2, USAGE: 2 };
const BENCH_SCHEMA = "qubitstead-cu-benchmarks/1";
const BASELINE_SCHEMA = "qubitstead-cu-baseline/1";
const benchUrl = new URL("../vectors/cu-benchmarks-v1.json", import.meta.url);

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const fmt = (n) => (n < 0 ? "-" : "") + Math.abs(n).toLocaleString("en-US");
const signed = (n) => (n > 0 ? "+" : n < 0 ? "-" : "+") + Math.abs(n).toLocaleString("en-US");
const pct = (d, b) => (b === 0 ? "n/a" : (d > 0 ? "+" : d < 0 ? "-" : "+") + Math.abs((d / b) * 100).toFixed(2) + "%");

class InputError extends Error {}

// ---------- numbers ----------
export function parseCuNumber(flag, raw, { allowZero = true } = {}) {
  const s = String(raw).replace(/[,_]/g, "");
  if (!/^\d+$/.test(s)) return { error: flag + " must be a non-negative integer (got " + JSON.stringify(raw) + ")" };
  const n = Number(s);
  if (!Number.isSafeInteger(n)) return { error: flag + " is too large" };
  if (!allowZero && n === 0) return { error: flag + " must be greater than 0" };
  return { value: n };
}

function cuValue(e) {
  for (const k of ["computeUnitsConsumed", "cu", "txComputeUnits", "computeUnits"]) {
    if (e[k] !== undefined && e[k] !== null) {
      const v = e[k];
      const n = typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : v;
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new InputError("invalid compute units " + JSON.stringify(v) + " in entry " + JSON.stringify(e.name ?? e.label ?? e.scheme ?? "?"));
      return n;
    }
  }
  if (isObj(e.meta) && e.meta.computeUnitsConsumed !== undefined) return cuValue(e.meta);
  if (isObj(e.result) && isObj(e.result.meta)) return cuValue(e.result.meta);
  return undefined;
}

function verifyState(e) {
  // Optional cryptographic / execution verification fields. Any explicit failure fails the run (exit 1).
  const meta = isObj(e.meta) ? e.meta : isObj(e.result) && isObj(e.result.meta) ? e.result.meta : null;
  if (meta && meta.err !== null && meta.err !== undefined) return { ok: false, why: "transaction error " + JSON.stringify(meta.err) };
  if (e.err !== null && e.err !== undefined) return { ok: false, why: "transaction error " + JSON.stringify(e.err) };
  for (const k of ["verified", "ok", "success", "valid"]) if (e[k] === false) return { ok: false, why: k + "=false" };
  if (typeof e.status === "string" && /^(fail|failed|error|rejected)$/i.test(e.status)) return { ok: false, why: "status=" + e.status };
  return { ok: true };
}

function normEntry(e, i, defaults = {}) {
  if (!isObj(e)) throw new InputError("entry #" + (i + 1) + " is not an object");
  const cu = cuValue(e);
  if (cu === undefined) throw new InputError("entry #" + (i + 1) + " has no computeUnitsConsumed / cu field");
  const sig = e.signature ?? e.sig ?? e.tx ?? (isObj(e.transaction) && Array.isArray(e.transaction.signatures) ? e.transaction.signatures[0] : undefined) ?? null;
  const name = e.name ?? e.label ?? e.id ?? (typeof sig === "string" ? sig : null) ?? e.scheme ?? "entry-" + (i + 1);
  const v = verifyState(e);
  return { name: String(name), scheme: e.scheme ?? defaults.scheme ?? null, cluster: e.cluster ?? defaults.cluster ?? null, signature: typeof sig === "string" ? sig : null, computeUnitsConsumed: cu, verified: v.ok, verifyDetail: v.ok ? null : v.why };
}

// Accepts: array of entries; { entries: [...] } / { results } / { measurements } / { benchmarks };
// a single entry object; a getTransaction JSON-RPC response; the Edgenet receipts layout ({ falcon512: { txs }, mldsa44: { txs } }).
export function parseCuDocument(doc, origin) {
  let list = null, defaults = {};
  if (Array.isArray(doc)) list = doc;
  else if (isObj(doc)) {
    for (const k of ["entries", "results", "measurements", "benchmarks"]) if (Array.isArray(doc[k])) { list = doc[k]; break; }
    if (!list && (isObj(doc.falcon512) || isObj(doc.mldsa44) || isObj(doc.falcon) || isObj(doc.mldsa))) {
      list = [];
      for (const [k, scheme] of [["falcon512", "falcon-512"], ["falcon", "falcon-512"], ["mldsa44", "ml-dsa-44"], ["mldsa", "ml-dsa-44"]]) {
        const sec = doc[k];
        if (isObj(sec) && Array.isArray(sec.txs)) for (const t of sec.txs) list.push({ scheme, cluster: defaults.cluster ?? (isObj(doc.cluster) ? "edgenet" : undefined), ...t });
      }
    }
    if (!list && (cuValue(doc) !== undefined)) list = [doc];
  }
  if (!list) throw new InputError(origin + ": no CU entries found (expected an entry object, an array, { entries: [...] }, a getTransaction response, or an Edgenet receipts file)");
  if (list.length === 0) throw new InputError(origin + ": contains no CU entries");
  const out = list.map((e, i) => normEntry(e, i));
  const seen = new Set();
  for (const e of out) { if (seen.has(e.name)) throw new InputError(origin + ": duplicate entry name " + JSON.stringify(e.name) + " (names must be unique to match baselines)"); seen.add(e.name); }
  return out;
}

function readJson(path, what) {
  let text;
  try { text = readFileSync(path, "utf8"); } catch (e) { throw new InputError("cannot read " + what + " " + path + ": " + e.message); }
  try { return JSON.parse(text); } catch (e) { throw new InputError(what + " " + path + " is not valid JSON: " + e.message); }
}

export function loadBenchmarks() {
  const doc = JSON.parse(readFileSync(benchUrl, "utf8"));
  if (doc.schema !== BENCH_SCHEMA) throw new InputError("bundled CU benchmarks have unexpected schema " + doc.schema);
  return parseCuDocument(doc, "vectors/cu-benchmarks-v1.json");
}

// ---------- live tx ----------
async function fetchTxCu(rpc, sig, redact) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(sig)) throw new InputError("--tx is not a base58 transaction signature");
  let res = null, j;
  try {
    res = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [sig, { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 1 }] }), signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    j = await res.json();
  } catch (e) {
    // Never echo the raw error text: fetch errors can quote the full URL, including credentials.
    const why = e && e.name === "TimeoutError" ? "timeout" : (e && e.cause && e.cause.code) || (e && e.name) || "request failed";
    const err = new Error("RPC unreachable or invalid response (" + redact(rpc) + "): " + (res ? "HTTP " + res.status : why));
    err.network = true; throw err;
  }
  if (j.error) { const err = new Error("RPC error from " + redact(rpc) + ": " + (j.error.message || JSON.stringify(j.error))); err.network = true; throw err; }
  if (!j.result) { const err = new InputError("transaction not found (finalized) on " + redact(rpc) + ": " + sig); throw err; }
  const meta = j.result.meta || {};
  if (typeof meta.computeUnitsConsumed !== "number") throw new InputError("RPC returned no meta.computeUnitsConsumed for " + sig);
  const failed = meta.err !== null && meta.err !== undefined;
  return { name: sig, scheme: null, cluster: redact(rpc), signature: sig, slot: j.result.slot ?? null, computeUnitsConsumed: meta.computeUnitsConsumed, verified: !failed, verifyDetail: failed ? "transaction error " + JSON.stringify(meta.err) : null };
}

// ---------- gate ----------
export function evaluate(entries, { maxCu, baseline, maxCuDelta }) {
  const rows = [];
  const baseMap = new Map();
  if (baseline) for (const b of baseline) baseMap.set(b.name, b);
  const matched = new Set();
  for (const e of entries) {
    const row = { ...e, checks: [], status: "PASS" };
    if (!e.verified) { row.checks.push("verification failed: " + e.verifyDetail); row.status = "FAIL"; }
    if (maxCu !== null) {
      const ok = e.computeUnitsConsumed <= maxCu;
      row.maxCu = { limit: maxCu, ok };
      if (!ok) { row.checks.push("exceeds --max-cu " + fmt(maxCu) + " by " + fmt(e.computeUnitsConsumed - maxCu)); if (row.status !== "FAIL") row.status = "OVER"; }
    }
    if (baseline) {
      const b = baseMap.get(e.name);
      if (!b) { row.baseline = null; row.checks.push("new (no baseline entry)"); }
      else {
        matched.add(e.name);
        const d = e.computeUnitsConsumed - b.computeUnitsConsumed;
        const ok = d <= maxCuDelta;
        row.baseline = { computeUnitsConsumed: b.computeUnitsConsumed, delta: d, pct: b.computeUnitsConsumed ? (d / b.computeUnitsConsumed) * 100 : null, maxDelta: maxCuDelta, ok };
        if (!ok) { row.checks.push("regressed by " + fmt(d) + " CU > --max-cu-delta " + fmt(maxCuDelta)); if (row.status !== "FAIL") row.status = "REGRESSION"; }
        else if (d < 0) row.checks.push("improved by " + fmt(-d) + " CU");
      }
    }
    rows.push(row);
  }
  const missing = baseline ? baseline.filter((b) => !matched.has(b.name)).map((b) => b.name) : [];
  return { rows, missing };
}

function table(rows, hasBaseline) {
  const cols = [["entry", (r) => r.name + (r.scheme && !r.name.includes(r.scheme) ? " [" + r.scheme + "]" : "")], ["CU", (r) => fmt(r.computeUnitsConsumed)]];
  if (hasBaseline) cols.push(["baseline -> current", (r) => r.baseline ? fmt(r.baseline.computeUnitsConsumed) + " -> " + fmt(r.computeUnitsConsumed) + " (" + signed(r.baseline.delta) + ", " + pct(r.baseline.delta, r.baseline.computeUnitsConsumed) + ")" : "n/a (new)"]);
  cols.push(["status", (r) => r.status + (r.checks.length ? "  " + r.checks.join("; ") : "")]);
  const data = rows.map((r) => cols.map(([, f]) => f(r)));
  const w = cols.map(([h], i) => Math.max(h.length, ...data.map((d) => d[i].length)));
  const line = (cells) => "  " + cells.map((c, i) => (i === 1 ? c.padStart(w[i]) : c.padEnd(w[i]))).join("  ").trimEnd();
  return [line(cols.map(([h]) => h)), line(w.map((n) => "-".repeat(n))), ...data.map(line)].join("\n");
}

// ---------- main CU mode ----------
// cu: parsed CU options; ctx: { version, json, vectors, redact, rpc, rpcExplicit, vectorResults: null | results[] , vectorFatal }
export async function runCuMode(cu, ctx) {
  const out = { tool: "qubitstead-verify", version: ctx.version, mode: "cu-gate", sources: [], maxCu: cu.maxCu, baseline: null, maxCuDelta: cu.baseline ? cu.maxCuDelta : null, entries: [], missingFromCurrent: [], baselineWritten: null, vectors: null, ok: false, exitCode: EXIT.OK, error: null };
  let exit = EXIT.OK, entries = [], baseline = null;
  const problems = [];
  try {
    if (ctx.vectors) {
      out.vectors = ctx.vectorResults;
      const vp = ctx.vectorResults.filter((r) => r.status === "PASS").length, vf = ctx.vectorResults.filter((r) => r.status === "FAIL").length;
      out.vectorsSummary = { passed: vp, failed: vf };
      if (ctx.vectorFatal || vf) { exit = EXIT.VERIFY; problems.push("offline vector self-check failed"); }
      entries.push(...loadBenchmarks());
      out.sources.push("vectors/cu-benchmarks-v1.json (bundled Edgenet benchmarks)");
    }
    if (cu.report) { entries.push(...parseCuDocument(readJson(cu.report, "CU report"), cu.report)); out.sources.push(cu.report); }
    if (cu.tx) { entries.push(await fetchTxCu(ctx.rpc, cu.tx, ctx.redact)); out.sources.push("tx " + cu.tx + " via " + ctx.redact(ctx.rpc)); }
    if (!ctx.vectors && !cu.report && !cu.tx) { entries.push(...loadBenchmarks()); out.sources.push("vectors/cu-benchmarks-v1.json (bundled Edgenet benchmarks)"); }
    const names = new Set();
    for (const e of entries) { if (names.has(e.name)) throw new InputError("duplicate entry name across sources: " + JSON.stringify(e.name)); names.add(e.name); }
    if (cu.baseline) {
      baseline = parseCuDocument(readJson(cu.baseline, "baseline"), cu.baseline);
      out.baseline = cu.baseline;
    }
  } catch (e) {
    out.error = e.message; exit = e.network ? EXIT.USAGE : EXIT.VERIFY;
  }

  let rows = [], missing = [];
  if (!out.error) {
    ({ rows, missing } = evaluate(entries, { maxCu: cu.maxCu, baseline, maxCuDelta: cu.maxCuDelta }));
    out.entries = rows.map((r) => ({ name: r.name, scheme: r.scheme, cluster: r.cluster, signature: r.signature, computeUnitsConsumed: r.computeUnitsConsumed, verified: r.verified, ...(r.maxCu ? { maxCu: r.maxCu } : {}), ...(baseline ? { baseline: r.baseline } : {}), status: r.status, notes: r.checks }));
    out.missingFromCurrent = missing;
    if (rows.some((r) => !r.verified) || missing.length) exit = EXIT.VERIFY;
    else if (exit === EXIT.OK && rows.some((r) => r.status === "OVER" || r.status === "REGRESSION")) exit = EXIT.CU;
    if (missing.length) problems.push("baseline entries missing from current results: " + missing.join(", "));
    if (cu.writeBaseline) {
      if (exit === EXIT.VERIFY) problems.push("baseline not written (verification failed)");
      else {
        try {
          const doc = { schema: BASELINE_SCHEMA, tool: { name: "qubitstead-verify", version: ctx.version }, createdAtUtc: new Date().toISOString(), sources: out.sources, entries: entries.map((e) => ({ name: e.name, ...(e.scheme ? { scheme: e.scheme } : {}), ...(e.cluster ? { cluster: e.cluster } : {}), ...(e.signature ? { signature: e.signature } : {}), computeUnitsConsumed: e.computeUnitsConsumed })) };
          mkdirSync(dirname(cu.writeBaseline), { recursive: true });
          writeFileSync(cu.writeBaseline, JSON.stringify(doc, null, 2) + "\n");
          out.baselineWritten = cu.writeBaseline;
        } catch (e) { out.error = "cannot write baseline: " + e.message; exit = EXIT.VERIFY; }
      }
    }
  }
  const summary = { checked: rows.length, passed: rows.filter((r) => r.status === "PASS").length, overBudget: rows.filter((r) => r.maxCu && !r.maxCu.ok).length, regressions: rows.filter((r) => r.baseline && !r.baseline.ok).length, verificationFailed: rows.filter((r) => !r.verified).length, improved: rows.filter((r) => r.baseline && r.baseline.delta < 0).length };
  out.summary = summary; out.exitCode = exit; out.ok = exit === EXIT.OK;

  if (ctx.json) { console.log(JSON.stringify(out, null, 2)); return exit; }
  console.log("qubitstead-verify " + ctx.version + "  (CU budget / regression gate)");
  console.log("  source: " + out.sources.join(" + "));
  if (out.vectors) {
    console.log("\n[vectors]");
    for (const r of out.vectors) console.log("  " + r.status.padEnd(4) + "  " + r.name + (r.detail ? "  — " + r.detail : ""));
  }
  if (out.error) { console.log("\nERROR: " + out.error); console.log("\n" + (exit === EXIT.USAGE ? "ERROR" : "VERIFICATION FAILED") + "  (exit " + exit + ")"); return exit; }
  console.log("\n[cu]" + (cu.maxCu !== null ? "  max-cu=" + fmt(cu.maxCu) : "") + (baseline ? "  baseline=" + cu.baseline + "  max-cu-delta=" + fmt(cu.maxCuDelta) : ""));
  console.log(table(rows, !!baseline));
  for (const p of problems) console.log("  FAIL  " + p);
  if (out.baselineWritten) console.log("  baseline written: " + out.baselineWritten);
  const label = exit === EXIT.OK ? "CU GATE PASSED" : exit === EXIT.CU ? "CU REGRESSION / BUDGET EXCEEDED" : "VERIFICATION FAILED";
  console.log("\n" + label + "  (" + summary.checked + " checked, " + summary.passed + " passed, " + summary.overBudget + " over budget, " + summary.regressions + " regressed; exit " + exit + ")");
  return exit;
}
