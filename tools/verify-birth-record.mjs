#!/usr/bin/env node
// Independent check of a birth record envelope (+ optional .ots proof). Exit 0 only if everything passes.
import { readFileSync, existsSync } from "node:fs";
import * as L from "./lib.mjs";
const file = process.argv[2];
if (!file) { console.error("Usage: node verify-birth-record.mjs birth-record.json [proof.ots]"); process.exit(1); }
const env = JSON.parse(readFileSync(file, "utf8"));
const res = L.verifyEnvelope(env);
const canonical = file.replace(/\.json$/, "") + ".canonical.json";
if (existsSync(canonical)) {
  const same = L.sha256Hex(readFileSync(canonical)) === env.record_sha256;
  res.checks.push({ name: "canonical file SHA-256 equals record_sha256", ok: same }); if (!same) res.ok = false;
}
const otsPath = process.argv[3] ?? (existsSync(canonical + ".ots") ? canonical + ".ots" : null);
if (otsPath) {
  try {
    const p = L.parseOts(new Uint8Array(readFileSync(otsPath)));
    const ok = p.digest === env.record_sha256;
    res.checks.push({ name: ".ots digest equals record_sha256", ok });
    res.checks.push({ name: ".ots attestations: " + p.attestations.map((a) => a.kind + (a.uri ? " " + a.uri : "")).join("; "), ok: p.attestations.length > 0 });
    if (!ok || !p.attestations.length) res.ok = false;
  } catch (e) { res.checks.push({ name: ".ots parses", ok: false, detail: e.message }); res.ok = false; }
}
for (const c of res.checks) console.log((c.ok ? "PASS " : "FAIL ") + c.name);
console.log(env.DRY_RUN_TEST_ONLY ? "NOTE: DRY_RUN_TEST_ONLY record (throwaway keys)" : "");
console.log(res.ok ? "VERIFIED" : "NOT VERIFIED");
process.exit(res.ok ? 0 : 2);
