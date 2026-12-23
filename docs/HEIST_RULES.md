# Quantum Heist (35%) and Bug Bounty (20%) rules — Locked (23 Dec 2026)

**Status: Locked (23 Dec 2026).** Prosper 33 approved these rules, including both Heist edge cases (see section 7). $QBTSTD and the Quantum Heist, Training, bug bounty and reserve vaults are live on Solana mainnet (23 Dec 2026). This document is the exact rule text for what counts.

## 1. The two vaults

| | Quantum Heist vault (35% of creator fees) | Bug bounty vault (20% of creator fees) |
|---|---|---|
| Purpose | An open **cryptographic** challenge | Rewards for **responsible disclosure** of security bugs |
| How it pays | Automatically, on-chain, to whoever breaks the vault's post-quantum signature scheme | Paid out by Qubitstead from the bounty vault, decided per report by severity |
| Protection | Its own Falcon-512 vault | Its own Falcon-512 vault |

Published website description of the Heist: *"A public Falcon-512 vault funded by creator rewards as an open cryptographic challenge. Anyone who breaks the vault's post-quantum signature scheme on-chain keeps what's inside. It is a challenge, not a game and not an investment."*

## 2. What wins the 35% Quantum Heist vault

The Heist is won **only** by a cryptographic break of the vault's post-quantum signature scheme or of its on-chain signature verification, shown on Solana mainnet, that lets someone withdraw from the **published Quantum Heist vault PDA** (`6yLnvZin3EFE5UrDDXzgAAtk2Go6jEQKj6UgKnFRqX8J`) without a legitimately produced signature from that vault's key.

**To win the 35% vault, the Heist vault must be swept on-chain.**

1. **On-chain sweep (the only way to win the vault).** A confirmed Solana mainnet transaction moves funds out of the published Heist vault PDA, and that withdrawal was authorised without the vault owner's legitimate Falcon-512 (or XMSS backup) signature — for example with a forged signature that the program accepted.
2. **Reproducible forgery without a sweep (recognition only).** The claimant publishes a signature that the deployed program accepts as valid for the Heist vault's published public key and a message the vault's owner never signed, together with everything needed for anyone to reproduce the verification (inputs, transaction or instruction data, and the program binary hash `0ea1289dc8f6f82bd14df317e74d1b09731a8287c2f798497953f1b094187be8` or its successor if upgraded under the published upgrade policy).

In case 1, **the chain decides**: the funds that the attacker moved out are theirs. Qubitstead will not try to reverse it and will publicly acknowledge the break.

In case 2, where the forgery is shown without sweeping, Qubitstead will publicly acknowledge and credit it, but it is **recognition only**: it does not win the vault or entitle the claimant to its balance. Only an on-chain sweep of the Heist vault wins the 35% vault (locked 23 Dec 2026).

## 3. What does NOT win the Heist (out of scope)

None of the following is a break of the post-quantum signature scheme, so none of them wins the Heist, even if it results in funds moving:

- Social engineering or phishing of anyone.
- Compromising Prosper 33's laptop, phone, wallet, backups, email or X account.
- Stealing, guessing or recovering a legitimate private key or seed phrase by any means other than breaking the signature scheme's mathematics.
- DNS or website hijacking, fake websites or fake addresses.
- Frontend attacks such as XSS, malicious browser extensions or tampered wallet prompts.
- RPC spoofing, or showing false data in a website or explorer.
- Attacks on pump.fun, Raydium, wallet apps, Solana validators or Solana's own Ed25519 signatures.
- Moving funds with a **legitimate** signature (for example the vault owner's own authorised withdrawal or split).
- Problems already listed on the Known limits page, used exactly as disclosed there, unless the finding shows a way to break the signature scheme itself.

If any of these is used to take funds, that is theft or an attack on systems outside the challenge, not a Heist win.

## 4. Program-logic and implementation bugs

Bugs in the program's logic or Solana implementation — for example PDA seed collisions, missing account or owner checks, arithmetic bugs, CPI flaws, replay or nonce bugs — are **not** a cryptographic break of the signature scheme.

- **Responsibly disclosed before exploitation:** qualifies for the **20% Bug Bounty vault**, not the Heist.
- **Exploited directly against the Heist vault on Solana mainnet without prior disclosure:**

  Rule: because the vault is on-chain, whatever the deployed program actually permits is what happens ("code is law" for the funds that moved). Qubitstead will not dispute or try to reverse an on-chain withdrawal that the deployed program allowed. However, it will describe it publicly for what it is — an **implementation bug**, not a break of the post-quantum signature scheme — and it does not earn the "broke the post-quantum signature" recognition. Anyone who instead reports such a bug privately is eligible for a bounty.

  This wording was locked on 23 Dec 2026. It keeps the Heist's claim honest ("broke the post-quantum signature scheme") while accepting on-chain outcomes.

## 5. Bug bounty rules (20% vault)

Based on the website's bounty rules:

- **In scope:** the vault program (Qubitstead's build of Vector); the signer tooling for Falcon-512 and XMSS vaults; anything that lets someone withdraw without the right post-quantum signature, or reuse a one-time key.
- **Out of scope:** the token itself, pump.fun, Solana and wallet apps; social engineering, phishing or physical attacks; problems already listed on the Known limits page, unless you find a way to make them worse.
- **Responsible disclosure:** report privately first. Please allow a reasonable time to investigate and fix before publishing. Suggested window: **90 days**, or earlier if a fix is released.
- **No testing on mainnet funds without permission.** Use a local test network. If you need a real-network test, ask first.
- **Rewards** come from the 20% bug bounty share of creator fees, set per finding by severity, and are not fixed in advance. A reward is limited to what the bounty vault holds.
- **Good faith:** no harm to other people's funds or data, and no demanding payment before reporting.
- **Credit:** researchers are credited publicly if they want it.
- A cryptographic break that is disclosed privately instead of used on-chain can be treated as a top-severity bounty report; it does not by itself move the Heist funds.

## 6. Disclosure contact and safety

- **Contact:** X [@AusTraderNSW](https://x.com/AusTraderNSW) (public mention or DM to arrange a private channel). Official channels: X [@qubitstead](https://x.com/qubitstead), Telegram [t.me/Qubitstead](https://t.me/Qubitstead). A dedicated security contact will be added here if one is set up.
- Never send private keys, seed phrases or passphrases. A bug report never needs them.
- **Anti-scam:** Qubitstead will never DM you a wallet address or ask you to pay to claim anything. Verify every address only on the official Addresses page (https://qubitstead.com/addresses) or against this repository's README.

## 7. Decisions — Locked (23 Dec 2026)

- [x] Sections 2–6 approved.
- [x] Case 2 (published reproducible forgery without sweeping): **recognition only; the Heist vault must be swept on-chain to win it.**
- [x] Exploited implementation bugs against the Heist vault: **accept the on-chain outcome (code is law) but call it an implementation bug, not a signature break;** privately reported bugs go to the 20% bug bounty.

Still-open operational details (not part of the locked rules): the exact responsible-disclosure window (90 days suggested) and whether a dedicated security contact is added beyond @AusTraderNSW.

Decided by: Prosper 33  Date: 23 Dec 2026

## 8. Disclaimer

The Heist and bounty vaults hold only their share of creator fees actually received. What they hold depends on trading and **can be zero**. Nothing here is a promise of any reward amount, of future token value, or of financial return. $QBTSTD is a normal token and is not quantum-safe. Qubitstead is developer-reviewed, not independently audited. General education, not financial advice.
