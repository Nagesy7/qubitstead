# Upgrade policy for the Qubitstead vault program — Locked (23 Dec 2026)

**Status: Locked (23 Dec 2026).** Prosper 33 selected **Option B**: a documented temporary upgrade authority, burned publicly at 90 days post-launch or completion of the independent security audit, whichever comes first. The program is live on Solana mainnet (deployed and $QBTSTD launched 23 Dec 2026); the burn has not happened yet.

Program: Qubitstead build of Blueshift Vector, mainnet program ID `7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8`,
pinned binary SHA-256 `0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8`.

## Why this matters

Whoever holds a Solana program's **upgrade authority** can replace the program's code. If that person (or anyone who
steals their key) can change the code, they could change how the vaults behave. Making the program **immutable**
(`--final`) removes that risk forever, but also means no bug can ever be fixed in place.

Current public wording on the website: the temporary upgrade authority is for critical security fixes only and is burned 90 days after launch or when the independent audit is complete, whichever comes first, with no extensions. The burn has not happened yet.

## The two options considered

### Option A — `--final` / immutable from day 1

The program is deployed and made immutable straight away (`solana program set-upgrade-authority <PROGRAM_ID> --final`, or deployed final). From the first block, nobody can change the code. Check afterwards: `solana program show <PROGRAM_ID>` reports `Authority: none`.

- **Pros:** Maximum trustlessness. No "the dev can swap the program" risk, and no upgrade key to steal or lose.
- **Trade-offs:**
  - **Irreversible.** If a critical bug is found, the only fix is to deploy a **new program at a new program ID** and migrate vaults, which each vault owner must opt into.
  - The code ships permanently **before** any independent audit (unless the audit is done first).
  - ProgramData rent cannot be reclaimed.
  - Does **not** match the current public wording unless the outside review happens first, so the wording would need to change.

### Option B — dated temporary upgrade authority, then burned

The program is deployed with its upgrade authority held by a **temporary authority**, used **only for critical security fixes**. The authority address is kept private for security, and the sunset rule is published on the website. At the sunset — **90 days after launch, or completion of the independent audit, whichever comes first** — the authority is removed publicly:

```bash
solana program set-upgrade-authority 7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8 --final
```

The transaction signature is published on the website Addresses page, and anyone can check `Authority: none`.

- **Pros:** Critical bugs found by the audit or by researchers can be fixed. Matches the current public plan ("remove after an outside review"). Ends immutable either way.
- **Trade-offs:**
  - Until the sunset, the authority **can** change the program. Users must trust that it won't be misused.
  - The authority keys are classical Ed25519, so they are not quantum-safe.
  - Needs loud disclosure and discipline to keep the date. Any upgrade during the window must be announced, with the new binary hash published.
- **Safeguards:** announce any upgrade before it happens; publish the new SHA-256; if the sunset passes without the burn, say so publicly.

## Side-by-side

| | Option A: `--final` day 1 | Option B: dated authority, then burned |
|---|---|---|
| Can code change after launch? | Never | Only until the sunset date |
| Fix a critical bug in place? | No — new program + migration | Yes, during the window |
| Trust needed in the team | None for upgrades | Trust until the sunset |
| Fits current public wording | Only if audited first | Yes |
| Ends immutable? | Yes, immediately | Yes, at the sunset |

## Recommendation (made before the decision)

- **If launching *before* an independent audit: Option B.** It keeps a fix path open while the code is unaudited, matches what the website already says, and still ends with the authority burned on a public date.
- **If launching *after* an independent audit (with findings fixed): Option A.** The main reason to keep an upgrade path is gone, so take the strongest trust story from day 1.

This was the recommendation. Prosper 33 then locked Option B (below).

## Decision — Locked (23 Dec 2026)

- [ ] **Option A** — deploy `--final`, immutable from day 1.
- [x] **Option B** — temporary upgrade authority, burned at the sunset.
  - Authority: a temporary upgrade authority, used strictly for critical security fixes. Address kept private for security.
  - Sunset: [x] 90 days after launch (launch was 23 Dec 2026, so no later than 23 Mar 2027) or independent audit complete, whichever comes first
  - Burn: `solana program set-upgrade-authority 7iEa8kGk4UJNYNunaSM4FWzkmknJ7TshqFWqpmXat1m8 --final`, executed publicly, with the burn transaction hash published on the website Addresses page.
- [x] Website wording: Option B matches the current "after an outside review" plan, so no wording change is needed for the choice itself.
- [ ] Record the choice in the birth record field `upgrade_authority_policy` (`upgradeable_retained` until the burn).

Decided by: Prosper 33  Date: 23 Dec 2026

**Note:** the authority is a single classical Ed25519 key, and its address is not published in this repository or on the website. Until the burn, users are trusting that it is used only for critical security fixes.

---
Note for implementers: the birth-record tool currently accepts only `locked_final` or `upgradeable_retained` for `upgrade_authority_policy`. Option A maps to `locked_final`; Option B maps to `upgradeable_retained` until the burn, with the sunset date in `upgrade_authority_note`.
