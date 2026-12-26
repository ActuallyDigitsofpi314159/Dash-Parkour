"use strict";
// [2026-12-26] Cloudflare Turnstile for new accounts. The keys are pasted on the admin page (Pi
// tab) and kept in DATA_DIR/turnstile.json; the secret is never sent back to anyone. With no
// keys saved, sign-up keeps the picture code (scores-captcha.js).
const fs = require("fs");
const path = require("path");

const URL_ = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

function open(dir) {
  const file = path.join(dir, "turnstile.json");
  let keys = null;
  try { const k = JSON.parse(fs.readFileSync(file, "utf8")); if (k && k.site && k.secret) keys = k; } catch (e) {}
  const me = {
    // asks Cloudflare (the tests put their own in)
    post: async (form) => (await fetch(URL_, { method: "POST", body: new URLSearchParams(form), signal: AbortSignal.timeout(8000) })).json(),
    on: () => !!keys,
    site: () => (keys ? keys.site : ""),
    async check(token, ip) {
      token = String(token || "");
      if (!keys || !token || token.length > 2048) return false;
      try { const j = await me.post({ secret: keys.secret, response: token, remoteip: String(ip || "") }); return !!(j && j.success === true); } catch (e) { return false; }
    },
    // "" once saved, or what's wrong
    async save(site, secret) {
      site = String(site || "").trim(); secret = String(secret || "").trim();
      const ok = (s) => /^[A-Za-z0-9_-]{10,100}$/.test(s);
      if (!ok(site) || !ok(secret)) return "Paste both keys: the Site Key and the Secret Key.";
      if (site === secret) return "Those are the same key. The Site Key and the Secret Key are different.";
      let j;
      try { j = await me.post({ secret, response: "key-check" }); } catch (e) { return "Couldn't reach Cloudflare to check the key. Try again."; }
      if (!j || (j["error-codes"] || []).includes("invalid-input-secret")) return "Cloudflare says that Secret Key isn't right.";
      fs.writeFileSync(file, JSON.stringify({ site, secret }), { mode: 0o600 });
      keys = { site, secret };
      return "";
    },
    off() { keys = null; try { fs.unlinkSync(file); } catch (e) {} }
  };
  return me;
}

module.exports = { open };
