"use strict";
// the sign-up route with the picture code switched on (the other tests leave it off)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dk-captcha-test-"));
fs.writeFileSync(path.join(DIR, "admins.json"), "[]");
process.env.DATA_DIR = path.join(DIR, "data");
process.env.ADMINS_FILE = path.join(DIR, "admins.json");
process.env.QUIET = "1";
process.env.PARTY_ADMIN = "";
delete process.env.DK_TEST_NETS;
const C = require("./scores-captcha");
const S = require("./scores-server");

let base;
test.before(async () => {
  await new Promise((ok) => S.server.listen(0, "127.0.0.1", ok));
  base = "http://127.0.0.1:" + S.server.address().port + "/scores";
});
test.after(() => { S.server.close(); fs.unwatchFile(process.env.ADMINS_FILE); });
const call = async (p, body) => {
  const h = { "Content-Type": "application/json", Origin: "https://digitsandkineto.com", "CF-Connecting-IP": "203.0.113.50" };
  const r = await fetch(base + p, body ? { method: "POST", headers: h, body: JSON.stringify(body) } : { headers: h });
  return { code: r.status, j: await r.json() };
};
const make = (name, cap) => call("/api/name", { name, pass: "test-pass-1234", mode: "create", email: "", cap });

test("sign-up needs the picture code, and a wrong or reused one makes no account", async () => {
  const none = await make("Bot_One");
  assert.strictEqual(none.code, 400);
  assert.strictEqual(none.j.needCaptcha, true);
  const a = (await call("/api/captcha")).j;
  assert.ok(a.id && a.svg);
  assert.strictEqual((await make("Bot_Two", { id: a.id, text: "nope" })).code, 400);
  const b = (await call("/api/captcha")).j;
  const cap = { id: b.id, text: C.waiting.get(b.id).answer };
  assert.strictEqual((await make("Person_One", cap)).code, 200);
  assert.strictEqual((await make("Person_Two", cap)).code, 400, "used");
  assert.strictEqual((await call("/api/name", { name: "Person_One", pass: "test-pass-1234", mode: "login" })).code, 200, "logging in needs none");
});

test("the honeypot: a filled hidden box makes no account, and Digits and Kineto are warned", async () => {
  const a = (await call("/api/captcha")).j;
  const r = await call("/api/name", { name: "Trap_Bot", pass: "test-pass-1234", mode: "create", email: "", cap: { id: a.id, text: C.waiting.get(a.id).answer }, hp: "http://spam" });
  assert.strictEqual(r.code, 400);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "watch.json"), "utf8"));
  assert.strictEqual(saved.hits[0].kind, "trap");
});

test("Turnstile: developers only save the keys; then sign-up needs its token, not the picture", async () => {
  const sent = [];
  S.TURNSTILE.post = async (form) => { sent.push(form); return form.response === "good-token" ? { success: true } : { success: false, "error-codes": [form.secret.startsWith("bad") ? "invalid-input-secret" : "invalid-input-response"] }; };
  assert.strictEqual((await call("/api/admin/turnstile", { site: "0xSITEKEY0000000", secret: "0xSECRETKEY00000" })).code, 401, "not signed in");
  assert.strictEqual(await S.TURNSTILE.save("0xSITEKEY0000000", "badSECRET00000000"), "Cloudflare says that Secret Key isn't right.");
  assert.strictEqual(S.TURNSTILE.on(), false);
  assert.strictEqual(await S.TURNSTILE.save("0xSITEKEY0000000", "0xSECRETKEY00000"), "");
  const c = (await call("/api/captcha")).j;
  assert.deepStrictEqual(c, { turnstile: "0xSITEKEY0000000" });
  assert.strictEqual((await make("Ts_Bot", { token: "nope" })).code, 400);
  assert.strictEqual((await make("Ts_None")).code, 400);
  assert.strictEqual((await make("Ts_Person", { token: "good-token" })).code, 200);
  S.TURNSTILE.off();
  assert.ok((await call("/api/captcha")).j.svg);
});
