"use strict";
// [2026-12-26] the "are you human" check for new accounts: ALTCHA (open source, no outside
// service, no keys). The browser does a second or so of work; each solution is good once, for ten
// minutes. It slows bots down, it doesn't stop a determined one: the sign-up limits do the rest.
const crypto = require("crypto");
if (!globalThis.crypto) globalThis.crypto = crypto.webcrypto;
const lib = require("./scores-altcha-lib");

const LIFE = 10 * 60000;
// (made fresh at each start: challenges handed out before a restart are simply asked again)
const secret = crypto.randomBytes(32).toString("hex"), keySecret = crypto.randomBytes(32).toString("hex");
const used = new Map(); // signature -> when it can be forgotten

const make = () => lib.createChallenge({ algorithm: "PBKDF2/SHA-256", cost: 1000, counter: lib.randomInt(1000, 3000), deriveKey: lib.deriveKey,
  hmacSignatureSecret: secret, hmacKeySignatureSecret: keySecret, expiresAt: new Date(Date.now() + LIFE) });

async function check(payload) {
  let p, r;
  try {
    p = JSON.parse(Buffer.from(String(payload || ""), "base64").toString("utf8"));
    r = await lib.verifySolution({ challenge: p.challenge, solution: p.solution, deriveKey: lib.deriveKey, hmacSignatureSecret: secret, hmacKeySignatureSecret: keySecret });
  } catch (e) { return false; }
  if (!r || r.verified !== true) return false;
  const sig = String(p.challenge.signature), t = Date.now();
  for (const [k, until] of used) { if (until > t) break; used.delete(k); }
  if (used.has(sig)) return false;
  used.set(sig, t + LIFE);
  return true;
}

module.exports = { make, check };
