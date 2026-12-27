"use strict";
// Tests for DK Code Lab on the scores server (the admins chat (scores-admin-chat.js)): node --test scores-admin-chat-api.test.js
// (Their own file: a server of their own, with its own data folder.)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dk-achat-test-"));
const ADMIN_KEY = "kineto-test-key-123";
fs.writeFileSync(path.join(DIR, "admins.json"), JSON.stringify([{ name: "kineto", hash: crypto.createHash("sha256").update(ADMIN_KEY).digest("hex") }]));
process.env.DATA_DIR = path.join(DIR, "data");
process.env.ADMINS_FILE = path.join(DIR, "admins.json");
process.env.QUIET = "1";
process.env.DK_TEST_NETS = "1"; // (10.x and 192.168.x skip some sign-up limits, in the tests only)
process.env.PARTY_ADMIN = ""; // (no party server to kick from)
// phone notices go to a stand-in for ntfy, to see what Digits and Kineto would get
const http = require("http");
const NOTES = [];
const NOTE_PORT = 20000 + ((process.pid + 7) % 20000);
fs.writeFileSync(path.join(DIR, "notify.json"), JSON.stringify({ topic: "dk-test-notices", server: "http://127.0.0.1:" + NOTE_PORT }));
const noteServer = http.createServer((req, res) => {
  let s = "";
  req.on("data", (c) => (s += c));
  req.on("end", () => { NOTES.push({ title: req.headers.title, click: req.headers.click, body: s }); res.end("{}"); });
});
const S = require("./scores-server");
const L = require("./scores-lab");
const LAB_DIR = path.join(process.env.DATA_DIR, "lab");

let base;
test.before(async () => {
  await new Promise((ok) => noteServer.listen(NOTE_PORT, "127.0.0.1", ok));
  await new Promise((ok) => S.server.listen(0, "127.0.0.1", ok));
  base = "http://127.0.0.1:" + S.server.address().port + "/scores";
});
test.after(() => { S.server.close(); S.admin.close(); noteServer.close(); fs.unwatchFile(process.env.ADMINS_FILE); });

// a request as DKScores.call sends it; raw: a body sent as it is (not as JSON). [2026-12-17]
// Each account comes from an address of its own (as separate people do: Code Lab's limits are
// per address too), unless ip says which.
const ipOfKey = (key) => "10.9." + (crypto.createHash("sha256").update(key).digest()[0]) + "." + (crypto.createHash("sha256").update(key).digest()[1]);
async function call(p, body, key, raw, ip) {
  if (p === "/api/name" && body && !("email" in body)) body = { ...body, email: "tester@example.com", age: true };
  const h = { "Content-Type": "application/json", Origin: "https://digitsandkineto.com" };
  if (key) h["X-DK-Key"] = key;
  if (ip || key) h["CF-Connecting-IP"] = ip || ipOfKey(key);
  const r = await fetch(base + p, body === undefined && raw === undefined ? { headers: h } : { method: "POST", headers: h, body: raw !== undefined ? raw : JSON.stringify(body) });
  const t = await r.text();
  let j;
  try { j = JSON.parse(t); } catch (e) { j = { notJson: t }; }
  return { code: r.status, j };
}
const PW = "test-pass-1234";
// (an account past its first week, unless fresh: a new one gets less room, see NEW_DAYS)
const named = async (name, fresh) => {
  const key = (await call("/api/name", { name, pass: PW }, undefined, undefined, "10.8." + crypto.randomInt(256) + "." + crypto.randomInt(256))).j.key;
  if (!fresh) { const p = Object.values(S.DB.players.list).find((x) => x.lc === name.toLowerCase()); p.at = Date.now() - 30 * 86400000; }
  return key;
};
let kinKey = null;
const kin = async () => kinKey || (kinKey = (await call("/api/name", { name: "Kineto", pass: ADMIN_KEY })).j.key);

test('admin chat over the API: Digits, Kineto and the helpers, live', async () => {
  const stranger = await named('Chat_Stranger');
  assert.strictEqual((await call('/api/admin/chat/poll', { after: 0, wait: 0 })).code, 401);
  assert.strictEqual((await call('/api/admin/chat/poll', { after: 0, wait: 0 }, stranger)).code, 403, 'not for players');
  assert.strictEqual((await call('/api/admin/chat/send', { text: 'hi' }, stranger)).code, 403);
  const k = await kin();
  assert.strictEqual((await call('/api/admin/chat/send', { text: '  ' }, k)).code, 400);
  const sent = await call('/api/admin/chat/send', { text: 'hello <b>there</b>' }, k);
  assert.strictEqual(sent.code, 200);
  let r = await call('/api/admin/chat/poll', { after: 0, wait: 0 }, k);
  assert.strictEqual(r.j.messages[0].text, 'hello <b>there</b>');
  assert.strictEqual(r.j.messages[0].name, 'Kineto');
  const waiting = call('/api/admin/chat/poll', { after: r.j.last, wait: 5000 }, k);
  setTimeout(() => call('/api/admin/chat/send', { text: 'second' }, k), 30);
  r = await waiting;
  assert.deepStrictEqual(r.j.messages.map((m) => m.text), ['second']);
  // [2026-12-26] a helper is in it too
  const h = await named('Chat_Helper');
  assert.strictEqual((await call('/api/admin/helper', { name: 'Chat_Helper', on: true }, k)).code, 200);
  assert.strictEqual((await call('/api/admin/chat/send', { text: 'helper here' }, h)).code, 200);
  r = await call('/api/admin/chat/poll', { after: 0, wait: 0 }, h);
  assert.strictEqual(r.code, 200);
  assert.deepStrictEqual(r.j.messages.map((m) => m.text).slice(-1), ['helper here']);
});
