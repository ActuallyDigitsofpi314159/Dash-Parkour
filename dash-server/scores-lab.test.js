"use strict";
// Tests for DK Code Lab on the scores server (scores-lab.js): node --test scores-lab.test.js
// (Their own file: a server of their own, with its own data folder.)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dk-lab-test-"));
const ADMIN_KEY = "kineto-test-key-123";
fs.writeFileSync(path.join(DIR, "admins.json"), JSON.stringify([{ name: "kineto", hash: crypto.createHash("sha256").update(ADMIN_KEY).digest("hex") }]));
process.env.DATA_DIR = path.join(DIR, "data");
process.env.ADMINS_FILE = path.join(DIR, "admins.json");
process.env.QUIET = "1";
process.env.DK_TEST_NETS = "1"; // (10.x and 192.168.x skip some sign-up limits, in the tests only)
process.env.PARTY_ADMIN = ""; // (no party server to kick from)
// (test computers have no picture checker: every thumbnail passes unless a test says otherwise)
const THUMBS = require("./scores-thumbcheck");
let thumbSays = "";
THUMBS.check = async () => thumbSays;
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
// GitHub's public profiles, as a stand-in: BIOS["name"] = the bio (a name not in it has no profile)
const BIOS = {};
const GH_PORT = 20000 + ((process.pid + 13) % 20000);
const ghServer = http.createServer((req, res) => {
  const m = /^\/users\/([^/?]+)/.exec(req.url), who = m && decodeURIComponent(m[1]);
  const key = who && Object.keys(BIOS).find((k) => k.toLowerCase() === who.toLowerCase());
  if (!key) { res.statusCode = 404; return res.end("{}"); }
  res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ login: key, bio: BIOS[key] }));
});
process.env.DK_GITHUB_API = "http://127.0.0.1:" + GH_PORT;
process.env.DK_LAB_UPLOADS = "1"; // (the zip upload is off unless switched on: the tests for it switch it on)
const S = require("./scores-server");
const L = require("./scores-lab");
const LAB_DIR = path.join(process.env.DATA_DIR, "lab");

let base;
test.before(async () => {
  await new Promise((ok) => noteServer.listen(NOTE_PORT, "127.0.0.1", ok));
  await new Promise((ok) => ghServer.listen(GH_PORT, "127.0.0.1", ok));
  await new Promise((ok) => S.server.listen(0, "127.0.0.1", ok));
  base = "http://127.0.0.1:" + S.server.address().port + "/scores";
});
test.after(() => { S.server.close(); S.admin.close(); noteServer.close(); ghServer.close(); fs.unwatchFile(process.env.ADMINS_FILE); });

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
const make = (key, extra) => call("/api/lab/create", { format: "pjs", title: "My program", description: "", files: { js: "rect(10, 10, 50, 50);\n" }, ...extra }, key);
const get = (id, key) => call("/api/lab/program?id=" + id, undefined, key);
const save = (key, body) => call("/api/lab/save", body, key);
const fileOf = (id) => path.join(LAB_DIR, "p", id.slice(0, 2), id + ".lab");
const stamp = (f) => { const s = fs.statSync(f); return s.mtimeMs + ":" + crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"); };
const programFiles = () => fs.readdirSync(path.join(LAB_DIR, "p")).flatMap((d) => fs.readdirSync(path.join(LAB_DIR, "p", d)));

test("make a program and open it: anyone with the link sees the code, with the MIT header", async () => {
  const k = await named("Lab_Maker");
  const r = await make(k, { title: "Bouncing ball", description: "A ball.\nIt bounces." });
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const p = r.j.program;
  assert.match(p.id, /^[a-z0-9]{12}$/);
  assert.strictEqual(p.format, "pjs");
  assert.strictEqual(p.title, "Bouncing ball");
  assert.strictEqual(p.description, "A ball.\nIt bounces.");
  assert.deepStrictEqual(p.author.name, "Lab_Maker");
  assert.strictEqual(p.v, 1);
  assert.strictEqual(p.mine, true);
  assert.strictEqual(p.size, Buffer.byteLength("rect(10, 10, 50, 50);\n"), "the header doesn't count");
  const y = new Date().getFullYear();
  assert.strictEqual(p.files.js, "/*\n * Copyright (c) " + y + " Lab_Maker\n * Released under the MIT license: https://opensource.org/licenses/MIT\n */\nrect(10, 10, 50, 50);\n");
  // signed out: the same program, not "mine"
  const g = await get(p.id);
  assert.strictEqual(g.code, 200);
  assert.strictEqual(g.j.program.files.js, p.files.js);
  assert.ok(!g.j.program.mine);
  assert.strictEqual((await get("nosuchprogrm")).code, 404);
  assert.strictEqual((await get("../../etc/pa")).code, 404, "only real ids");
});

test("a program is kept compressed, in its own file", async () => {
  const k = await named("Lab_Squeeze");
  const src = "// a long, repeating program\n" + "ellipse(200, 200, 100, 100);\n".repeat(20000);
  const r = await make(k, { files: { js: src } });
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const f = fileOf(r.j.program.id);
  const buf = fs.readFileSync(f);
  assert.strictEqual(buf.subarray(0, 4).toString(), "DKL1");
  assert.ok(buf.length < src.length / 20, "compressed: " + buf.length + " bytes for " + src.length);
  assert.ok(!buf.includes("ellipse(200"), "no source as plain text");
  // and it comes back as typed
  assert.ok((await get(r.j.program.id)).j.program.files.js.endsWith(src));
  // not in the server's JSON files
  for (const j of fs.readdirSync(process.env.DATA_DIR).filter((x) => x.endsWith(".json"))) assert.ok(!fs.readFileSync(path.join(process.env.DATA_DIR, j), "utf8").includes("ellipse(200"), j);
});

test("HTML programs: three files, each with the header in its own comments", async () => {
  const k = await named("Lab_Html");
  const r = await make(k, { format: "html", files: { html: "<h1>Hi</h1>", css: "h1 { color: red; }", js: "console.log(1);" } });
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const f = r.j.program.files;
  assert.match(f.html, /^<!--\n  Copyright \(c\) \d{4} Lab_Html\n  Released under the MIT license[^\n]*\n-->\n<h1>Hi<\/h1>$/);
  assert.match(f.css, /^\/\*\n \* Copyright \(c\) \d{4} Lab_Html\n[\s\S]* \*\/\nh1 \{ color: red; \}$/);
  assert.match(f.js, /^\/\*\n[\s\S]* \*\/\nconsole\.log\(1\);$/);
  assert.strictEqual(r.j.program.size, Buffer.byteLength("<h1>Hi</h1>h1 { color: red; }console.log(1);"));
  assert.strictEqual((await make(k, { format: "python" })).code, 400);
});

test("saving: the header comes off and goes back on (it can't be edited away), and a stale tab gets a 409", async () => {
  const k = await named("Lab_Saver");
  const p = (await make(k)).j.program;
  const hdr = p.files.js.slice(0, p.files.js.indexOf("rect("));
  // saved back with the header, as the editor has it: not doubled
  let r = await save(k, { id: p.id, v: 1, files: { js: hdr + "rect(0, 0, 9, 9);\n" } });
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.program.v, 2);
  assert.strictEqual((await get(p.id)).j.program.files.js, hdr + "rect(0, 0, 9, 9);\n");
  // (Windows line ends too)
  r = await save(k, { id: p.id, v: 2, files: { js: hdr.replace(/\n/g, "\r\n") + "rect(1, 1, 9, 9);\n" } });
  assert.strictEqual((await get(p.id)).j.program.files.js, hdr + "rect(1, 1, 9, 9);\n");
  // the header deleted in the editor: it's back
  r = await save(k, { id: p.id, v: 3, files: { js: "rect(2, 2, 9, 9);\n" } });
  assert.strictEqual((await get(p.id)).j.program.files.js, hdr + "rect(2, 2, 9, 9);\n");
  // another tab still on version 3
  r = await save(k, { id: p.id, v: 3, files: { js: "lost();" } });
  assert.strictEqual(r.code, 409);
  assert.strictEqual(r.j.v, 4);
  assert.strictEqual((await get(p.id)).j.program.files.js, hdr + "rect(2, 2, 9, 9);\n", "nothing written");
  // the title alone
  r = await save(k, { id: p.id, v: 4, title: "Renamed" });
  assert.strictEqual(r.code, 200);
  const g = (await get(p.id)).j.program;
  assert.strictEqual(g.title, "Renamed");
  assert.strictEqual(g.files.js, hdr + "rect(2, 2, 9, 9);\n", "code kept");
});

test("1 MB as typed: exactly 1 MB is fine, a byte more is a 413 and nothing is written", async () => {
  const k = await named("Lab_Big");
  // (multi-byte letters count as their bytes: "é" is 2)
  const exact = "é".repeat(L.SRC_MAX / 2);
  const r = await make(k, { files: { js: exact } });
  assert.strictEqual(r.code, 200, JSON.stringify(r.j).slice(0, 200));
  assert.strictEqual(r.j.program.size, L.SRC_MAX);
  const id = r.j.program.id, before = stamp(fileOf(id)), files = programFiles().length, used = S.LAB.used(r.j.program.author.id);
  // a new program a byte over
  let o = await make(k, { files: { js: exact + "x" } });
  assert.strictEqual(o.code, 413);
  assert.strictEqual(o.j.tooBig, true);
  assert.match(o.j.error, /too big/);
  assert.strictEqual(o.j.size, L.SRC_MAX + 1);
  // a save a byte over
  o = await save(k, { id, v: 1, files: { js: exact + "x" } });
  assert.strictEqual(o.code, 413);
  assert.strictEqual(stamp(fileOf(id)), before, "the program's file is untouched");
  // an HTML program's files count together
  o = await make(k, { format: "html", files: { html: "a".repeat(L.SRC_MAX / 2), css: "b".repeat(L.SRC_MAX / 2), js: "c" } });
  assert.strictEqual(o.code, 413);
  // a request bigger than any program could be: still a 413 with a reason (not a closed connection)
  o = await call("/api/lab/create", undefined, k, JSON.stringify({ format: "pjs", files: { js: "x".repeat(L.BODY_MAX + 10) } }));
  assert.strictEqual(o.code, 413);
  assert.match(o.j.error, /too big/);
  assert.strictEqual(programFiles().length, files, "no new files");
  assert.strictEqual(S.LAB.used(r.j.program.author.id), used);
  // and the rest of the server still reads small requests as before
  assert.strictEqual((await call("/api/lab/save", undefined, k, "{not json")).code, 400);
});

test("only the owner can save, hide or delete; signed out can't do any of it", async () => {
  const owner = await named("Lab_Owner"), other = await named("Lab_Other");
  const p = (await make(owner)).j.program;
  const before = stamp(fileOf(p.id));
  for (const [route, body] of [["/api/lab/save", { id: p.id, v: 1, files: { js: "stolen();" } }], ["/api/lab/hide", { id: p.id, hidden: true }], ["/api/lab/delete", { id: p.id }]]) {
    const r = await call(route, body, other);
    assert.strictEqual(r.code, 403, route);
    assert.strictEqual((await call(route, body)).code, 401, route + " signed out");
  }
  assert.strictEqual((await call("/api/lab/create", { format: "pjs", files: { js: "x" } })).code, 401);
  assert.strictEqual(stamp(fileOf(p.id)), before, "untouched");
  assert.strictEqual((await get(p.id)).j.program.v, 1);
});

test("a save rewrites only that program's file: not the other programs', not the server's JSON files; a save that changes nothing writes nothing", async () => {
  const k = await named("Lab_Files");
  const a = (await make(k, { title: "A" })).j.program, b = (await make(k, { title: "B" })).j.program;
  await new Promise((ok) => setTimeout(ok, 2500)); // (the server's own JSON files settle: they're written every 2 s)
  S.LAB.flush();
  const others = [fileOf(b.id), ...fs.readdirSync(process.env.DATA_DIR).filter((x) => x.endsWith(".json")).map((x) => path.join(process.env.DATA_DIR, x))];
  const before = others.map(stamp), aBefore = stamp(fileOf(a.id));
  await new Promise((ok) => setTimeout(ok, 20));
  assert.strictEqual((await save(k, { id: a.id, v: 1, files: { js: "line(0, 0, 9, 9);\n" } })).code, 200);
  await new Promise((ok) => setTimeout(ok, 2500));
  assert.notStrictEqual(stamp(fileOf(a.id)), aBefore, "A was written");
  others.forEach((f, i) => assert.strictEqual(stamp(f), before[i], path.basename(f) + " was rewritten"));
  // the same code again: no write at all
  const aAfter = stamp(fileOf(a.id));
  const r = await save(k, { id: a.id, v: 2, files: { js: (await get(a.id)).j.program.files.js } });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.same, true);
  assert.strictEqual(r.j.program.v, 2);
  assert.strictEqual(stamp(fileOf(a.id)), aAfter);
});

test("per account: 10 new programs an hour, 30 a day (kept on disk), 60 saves an hour", async () => {
  const k = await named("Lab_Limits");
  for (let i = 0; i < L.LIMITS.createHour; i++) assert.strictEqual((await make(k, { title: "n" + i })).code, 200, "make " + i);
  const r = await make(k);
  assert.strictEqual(r.code, 429);
  // the day's count is kept with the index (a restart doesn't start it again)
  const k2 = await named("Lab_Daily");
  const me = (await make(k2)).j.program.author.id;
  const today = S.LAB.index().days[me][0];
  S.LAB.index().days[me] = [today, L.LIMITS.createDay];
  const d = await make(k2);
  assert.strictEqual(d.code, 429);
  assert.match(d.j.error, /today/);
  S.LAB.flush();
  const again = L.open({ dir: LAB_DIR });
  assert.deepStrictEqual(again.index().days[me], [today, L.LIMITS.createDay], "still counted after a restart");
  // saves
  const k3 = await named("Lab_SaveMany");
  const p = (await make(k3)).j.program;
  let v = 1, last;
  for (let i = 0; i <= L.LIMITS.saveHour; i++) {
    last = await save(k3, { id: p.id, v, title: "t" + i });
    if (last.code === 200) v = last.j.program.v;
  }
  assert.strictEqual(last.code, 429);
  assert.strictEqual(v, L.LIMITS.saveHour + 1);
});

test("no program limit: staff lift it for one account (by username), and put it back", async () => {
  const k = await named("Lab_Free");
  const other = await named("Lab_NotFree");
  const kin = await call("/api/name", { name: "Kineto", pass: ADMIN_KEY });
  const hk = kin.j.key;
  assert.strictEqual((await call("/api/admin/lab/unlimited", { name: "Lab_Free", on: true }, k)).code, 403, "not for players");
  assert.strictEqual((await call("/api/admin/lab/unlimited", { name: "nobody_here", on: true }, hk)).code, 404);
  const on = await call("/api/admin/lab/unlimited", { name: "@Lab_Free", on: true }, hk);
  assert.strictEqual(on.code, 200);
  assert.deepStrictEqual(on.j.accounts.map((a) => a.name), ["Lab_Free"]);
  // (these writes come fast, as a script's would: the bot check has its own test, so it's cleared between them)
  const calm = () => S.LAB.bots.clear(Number(Object.keys(S.LAB.index().free)[0]));
  // past the hour and the day limits
  for (let i = 0; i < L.LIMITS.createHour + 3; i++) { calm(); assert.strictEqual((await make(k, { title: "f" + i })).code, 200, "free make " + i); }
  const me = (await make(k)).j.program.author.id;
  S.LAB.index().days[me] = [S.LAB.index().days[me][0], L.LIMITS.createDay + 5];
  assert.strictEqual((await make(k)).code, 200, "past the day too");
  // saves: past the hourly limit
  const sp = (await make(k, { title: "saver" })).j.program;
  let sv = sp.v, lastSave;
  for (let i = 0; i < L.LIMITS.saveHour + 5; i++) { calm(); lastSave = await save(k, { id: sp.id, v: sv, files: { js: "rect(" + i + ", 1, 2, 3);\n" } }); assert.strictEqual(lastSave.code, 200, "free save " + i); sv = lastSave.j.program.v; }
  // 50 MB of uploads a day, then it stops with a clear message (and starts again the next day)
  S.LAB.index().bytes[me] = [S.LAB.index().bytes[me][0], 50 * 1024 * 1024 - 10];
  const full = await make(k, { files: { js: "x".repeat(100) } });
  assert.strictEqual(full.code, 429);
  assert.match(full.j.error, /50 MB/);
  assert.strictEqual((await save(k, { id: sp.id, v: sv, files: { js: "rect(9, 9, 9, 9); // " + "y".repeat(50) + "\n" } })).code, 429, "saves count too");
  S.LAB.index().bytes[me] = ["1999-01-01", 50 * 1024 * 1024];
  assert.strictEqual((await make(k)).code, 200, "a new day");
  // everyone else still has it
  for (let i = 0; i < L.LIMITS.createHour; i++) await make(other, { title: "o" + i });
  assert.strictEqual((await make(other)).code, 429);
  // put back
  const off = await call("/api/admin/lab/unlimited", { name: "Lab_Free", on: false }, hk);
  assert.deepStrictEqual(off.j.accounts, []);
  assert.strictEqual((await make(k)).code, 429, "the limit is back");
});

test("hiding: the owner hides and shows it; a program a moderator hid stays hidden; hidden still opens by its link", async () => {
  const k = await named("Lab_Hider");
  const p = (await make(k, { hidden: true })).j.program;
  assert.strictEqual(p.hidden, true);
  let r = await call("/api/lab/hide", { id: p.id, hidden: false }, k);
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.program.hidden, false);
  r = await call("/api/lab/hide", { id: p.id, hidden: true }, k);
  assert.strictEqual(r.j.program.hidden, true);
  assert.strictEqual((await get(p.id)).code, 200, "opens by its link");
  // (a moderator's hide is Phase 6: here it's set by hand)
  S.LAB.index().programs[p.id].mod = { by: "Kineto", at: Date.now() };
  r = await call("/api/lab/hide", { id: p.id, hidden: false }, k);
  assert.strictEqual(r.code, 403);
  assert.strictEqual(r.j.modHidden, true);
  delete S.LAB.index().programs[p.id].mod;
});

test("titles and descriptions are filtered (as typed kept for moderators only); code isn't", async () => {
  const k = await named("Lab_Words");
  const r = await make(k, { title: "my sh1t game", description: "add me on discord", files: { js: "var shit = 1; // www.example.com" } });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.program.title, "my #### game");
  assert.strictEqual(r.j.program.description, "add me on #######");
  assert.ok(r.j.program.files.js.endsWith("var shit = 1; // www.example.com"), "code as typed");
  assert.ok(!JSON.stringify((await get(r.j.program.id)).j).includes("sh1t"), "the original isn't sent");
  assert.deepStrictEqual(S.LAB.index().programs[r.j.program.id].raw, { title: "my sh1t game", desc: "add me on discord" });
  assert.strictEqual((await make(k, { title: "x".repeat(81) })).code, 400);
  assert.strictEqual((await make(k, { title: "" })).j.program.title, "Untitled");
});

test("bans: a temp ban can open programs but not make, save, hide or delete; a permanent ban's programs stop opening", async () => {
  const k = await named("Lab_Banned");
  const p = (await make(k, { title: "Before the ban" })).j.program;
  assert.strictEqual((await call("/api/tempban", { name: "Lab_Banned", secs: 600 }, await kin())).code, 200);
  assert.strictEqual((await get(p.id, k)).code, 200, "can look");
  for (const [route, body] of [["/api/lab/create", { format: "pjs", files: { js: "x" } }], ["/api/lab/save", { id: p.id, v: 1, title: "x" }], ["/api/lab/hide", { id: p.id, hidden: true }], ["/api/lab/delete", { id: p.id }]]) {
    const r = await call(route, body, k);
    assert.strictEqual(r.code, 403, route);
    assert.ok(r.j.ban, route + ": the ban box");
  }
  assert.strictEqual((await call("/api/unban", { name: "Lab_Banned" }, await kin())).code, 200);
  assert.strictEqual((await call("/api/ban", { name: "Lab_Banned" }, await kin())).code, 200);
  assert.strictEqual((await make(k)).code, 401, "the account is gone");
  const g = await get(p.id);
  assert.strictEqual(g.code, 404, "a banned account's program doesn't open");
});

test("delete: the file goes and the link stops working; the space is freed", async () => {
  const k = await named("Lab_Deleter");
  const p = (await make(k)).j.program;
  const used = S.LAB.used(p.author.id);
  assert.ok(used > 0);
  const r = await call("/api/lab/delete", { id: p.id }, k);
  assert.strictEqual(r.code, 200);
  assert.ok(!fs.existsSync(fileOf(p.id)));
  assert.strictEqual((await get(p.id)).code, 404);
  assert.strictEqual(S.LAB.used(p.author.id), 0);
  assert.strictEqual((await call("/api/lab/delete", { id: p.id }, k)).code, 404);
});

test("the index is rebuilt from the program files: lost, or behind after a crash", async () => {
  const k = await named("Lab_Crash");
  const h = (await make(k, { title: "Hidden one", hidden: true })).j.program;
  const shown = (await make(k, { title: "Shown one" })).j.program;
  S.LAB.flush();
  // a save after the index was last written, then a crash (the index never written again)
  assert.strictEqual((await save(k, { id: shown.id, v: 1, title: "Saved after" })).code, 200);
  fs.writeFileSync(fileOf(shown.id) + ".tmp", "half a file");
  let again = L.open({ dir: LAB_DIR });
  assert.strictEqual(again.index().programs[shown.id].title, "Saved after");
  assert.ok(!fs.existsSync(fileOf(shown.id) + ".tmp"), "the half-written file is gone");
  // the index lost altogether
  fs.unlinkSync(path.join(LAB_DIR, "index.json.gz"));
  again = L.open({ dir: LAB_DIR });
  assert.strictEqual(again.index().programs[h.id].title, "Hidden one");
  assert.strictEqual(again.index().programs[h.id].hidden, true, "still hidden");
  assert.strictEqual(again.used(h.author.id), S.LAB.used(h.author.id));
});

// ---------------- Phase 2: the lists and search ----------------
// every page of a list
async function whole(p) {
  let out = [], pg = 0, r;
  do { r = await call(p + (p.includes("?") ? "&" : "?") + "page=" + pg++); assert.strictEqual(r.code, 200, JSON.stringify(r.j)); out = out.concat(r.j.programs); } while (r.j.more);
  return out;
}
const ids = (list, want) => list.map((x) => x.id).filter((x) => want.includes(x));
test("Recent, Votes and Hot: hidden programs and banned creators' programs aren't in them", async () => {
  const k = await named("List_Maker"), fans = [];
  for (let i = 0; i < 3; i++) fans.push(await named("List_Fan" + i));
  const a = (await make(k, { title: "List A" })).j.program, b = (await make(k, { title: "List B" })).j.program, c = (await make(k, { title: "List C" })).j.program;
  const h = (await make(k, { title: "List hidden", hidden: true })).j.program;
  // A: 3 votes, made 3 days ago; B: 1 vote, made just now; C: none
  for (const f of fans) assert.strictEqual((await call("/api/lab/vote", { id: a.id, on: true }, f)).code, 200);
  await call("/api/lab/vote", { id: b.id, on: true }, fans[0]);
  await call("/api/lab/vote", { id: h.id, on: true }, fans[0]);
  S.LAB.index().programs[a.id].at -= 3 * 86400000;
  S.LAB.relist();
  const want = [a.id, b.id, c.id, h.id];
  assert.deepStrictEqual(ids(await whole("/api/lab/list?sort=recent"), want), [c.id, b.id, a.id], "newest first, no hidden one");
  assert.deepStrictEqual(ids(await whole("/api/lab/list?sort=votes"), want), [a.id, b.id, c.id], "most votes first");
  // Hot: A's 3 votes / (72 + 24)^1.5 is less than B's 1 vote / (0 + 24)^1.5
  assert.deepStrictEqual(ids(await whole("/api/lab/list?sort=hot"), want), [b.id, a.id, c.id], "new votes count more");
  assert.strictEqual((await call("/api/lab/list?sort=oldest")).code, 400);
  // a banned creator: out of the lists, and the link doesn't open either
  const bk = await named("List_Banned");
  const bp = (await make(bk, { title: "List banned one" })).j.program;
  S.LAB.relist();
  assert.ok(ids(await whole("/api/lab/list?sort=recent"), [bp.id]).length === 1);
  assert.strictEqual((await call("/api/ban", { name: "List_Banned" }, await kin())).code, 200);
  S.LAB.relist();
  assert.strictEqual(ids(await whole("/api/lab/list?sort=recent"), [bp.id]).length, 0);
  assert.strictEqual((await get(bp.id)).code, 404, "nor by its link");
});

test("search: title matches first (whole, start, a word, anywhere), then creators' names; each by votes", async () => {
  const k = await named("Zorbo_Maker"), f = await named("Zorbo_Fan");
  const p = async (title) => (await make(k, { title })).j.program.id;
  const anywhere = await p("Megazorbonia"), word = await p("The zorbo game"), start = await p("Zorbo racer"), whole2 = await p("zorbo"), start2 = await p("Zorbo blaster");
  await call("/api/lab/vote", { id: start2, on: true }, f);
  const other = (await make(await named("Other_Q"), { title: "Nothing alike" })).j.program.id;
  const r = await call("/api/lab/search?q=Zorbo");
  assert.strictEqual(r.code, 200);
  const got = r.j.programs.map((x) => x.id);
  assert.deepStrictEqual(got.slice(0, 5), [whole2, start2, start, word, anywhere]);
  assert.ok(!got.includes(other));
  // a creator's name: after the title matches
  const byName = (await call("/api/lab/search?q=zorbo_mak")).j.programs.map((x) => x.id);
  assert.ok(byName.includes(whole2) && byName.length === 5);
  assert.strictEqual((await call("/api/lab/search?q=")).j.programs.length, 0);
});

test("a creator's programs: hidden ones too (they count); a moderator's hide only for the creator", async () => {
  const k = await named("By_Maker");
  const a = (await make(k, { title: "By one" })).j.program, h = (await make(k, { title: "By two", hidden: true })).j.program, m = (await make(k, { title: "By three" })).j.program;
  S.LAB.index().programs[m.id].mod = { by: "Kineto", at: Date.now() };
  const r = await call("/api/lab/by?id=" + a.author.id);
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.author.name, "By_Maker");
  assert.deepStrictEqual(r.j.programs.map((x) => x.id).sort(), [a.id, h.id].sort());
  assert.ok(r.j.programs.find((x) => x.id === h.id).hidden);
  const other = await named("By_Visitor");
  assert.deepStrictEqual((await call("/api/lab/by?id=" + a.author.id, undefined, other)).j.programs.map((x) => x.id).sort(), [a.id, h.id].sort(), "the same for someone else signed in");
  assert.strictEqual((await call("/api/lab/by?id=" + a.author.id, undefined, k)).j.programs.length, 3, "the creator sees all three");
  assert.strictEqual((await call("/api/lab/profile?id=" + a.author.id)).j.profile.programs, 2, "the hidden one counts; the one a moderator hid doesn't");
  assert.strictEqual((await call("/api/lab/by?id=999999")).code, 404);
  delete S.LAB.index().programs[m.id].mod;
});

// ---------------- Phase 3: votes ----------------
test("votes: one per account (the server counts), taken back, gone with the program", async () => {
  const k = await named("Vote_Maker"), f = await named("Vote_Fan"), g = await named("Vote_Fan2");
  const p = (await make(k)).j.program;
  assert.strictEqual(p.votes, 0);
  for (let i = 0; i < 3; i++) assert.deepStrictEqual((await call("/api/lab/vote", { id: p.id, on: true }, f)).j, { votes: 1, voted: true }, "the same account again: still 1");
  assert.strictEqual((await call("/api/lab/vote", { id: p.id, on: true, votes: 500 }, g)).j.votes, 2, "a count from the browser means nothing");
  assert.strictEqual((await get(p.id, f)).j.program.voted, true);
  assert.strictEqual((await get(p.id)).j.program.votes, 2);
  assert.deepStrictEqual((await call("/api/lab/vote", { id: p.id, on: false }, f)).j, { votes: 1, voted: false });
  assert.strictEqual((await call("/api/lab/vote", { id: p.id, on: true })).code, 401);
  // kept on disk, and a restart counts them again from there
  S.LAB.flush();
  const again = L.open({ dir: LAB_DIR });
  assert.deepStrictEqual(Object.keys(again.votes()[p.id]), Object.keys(S.LAB.votes()[p.id]), "Vote_Fan2's vote");
  assert.strictEqual(again.index().programs[p.id].votes, 1);
  await call("/api/lab/delete", { id: p.id }, k);
  assert.ok(!S.LAB.votes()[p.id], "the votes went with it");
});

// ---------------- Phase 4: spin-offs ----------------
test("spin-offs: a new program with its own id, author and code; the credit; the parent's list; a deleted parent", async () => {
  const ak = await named("Spin_Alice"), bk = await named("Spin_Bob"), ck = await named("Spin_Carol");
  const a = (await make(ak, { title: "Alice game", files: { js: "fill(255, 0, 0);\n" } })).j.program;
  // Bob spins it off with his own changes (the code as his editor has it: Alice's header on it)
  const aHdr = a.files.js.slice(0, a.files.js.indexOf("fill("));
  const b = await call("/api/lab/spinoff", { id: a.id, title: "Bob game", files: { js: aHdr + "fill(0, 0, 255);\n" } }, bk);
  assert.strictEqual(b.code, 200, JSON.stringify(b.j));
  const bp = b.j.program;
  assert.notStrictEqual(bp.id, a.id);
  assert.strictEqual(bp.author.name, "Spin_Bob");
  assert.deepStrictEqual(bp.parent, { id: a.id, title: "Alice game", name: "Spin_Alice" });
  assert.strictEqual(bp.origin, null, "its parent is the original");
  const y = new Date().getFullYear();
  assert.strictEqual(bp.files.js, "/*\n * Copyright (c) " + y + " Spin_Alice\n * Copyright (c) " + y + " Spin_Bob\n * Released under the MIT license: https://opensource.org/licenses/MIT\n */\nfill(0, 0, 255);\n", "both copyright lines, Alice's header not doubled");
  // Alice's program is untouched, and changing it doesn't change Bob's
  assert.strictEqual((await save(ak, { id: a.id, v: 1, files: { js: "fill(0);\n" } })).code, 200);
  assert.ok((await get(bp.id)).j.program.files.js.endsWith("fill(0, 0, 255);\n"));
  // Carol spins off Bob's saved code, and hides hers
  const cp = (await call("/api/lab/spinoff", { id: bp.id, hidden: true }, ck)).j.program;
  assert.strictEqual(cp.title, "Bob game");
  assert.ok(cp.files.js.endsWith("fill(0, 0, 255);\n"));
  assert.deepStrictEqual(cp.origin, { id: a.id, title: "Alice game", name: "Spin_Alice" }, "the original at the top");
  // the parent's direct spin-offs: Bob's only on Alice's; Carol's is hidden
  assert.deepStrictEqual((await call("/api/lab/spinoffs?id=" + a.id)).j.programs.map((x) => x.id), [bp.id]);
  assert.strictEqual((await call("/api/lab/spinoffs?id=" + bp.id)).j.programs.length, 0);
  assert.strictEqual((await get(a.id)).j.program.spinoffs, 1);
  // a spin-off of a hidden program is fine
  assert.strictEqual((await call("/api/lab/spinoff", { id: cp.id }, ak)).code, 200);
  // Alice renames hers, then deletes it: Bob's keeps its credit
  await save(ak, { id: a.id, v: 2, title: "Alice game 2" });
  assert.strictEqual((await get(bp.id)).j.program.parent.title, "Alice game 2");
  assert.strictEqual((await call("/api/lab/delete", { id: a.id }, ak)).code, 200);
  const after = (await get(bp.id)).j.program;
  assert.deepStrictEqual(after.parent, { id: a.id, title: "Alice game 2", name: "Spin_Alice", gone: true });
  assert.strictEqual((await get(cp.id)).j.program.origin, null, "the chain stops at the deleted one");
  assert.strictEqual((await call("/api/lab/spinoff", { id: a.id }, bk)).code, 404);
  // the index lost: the credit still comes from Bob's own record
  S.LAB.flush();
  const again = L.open({ dir: LAB_DIR });
  assert.strictEqual(again.index().gone[a.id].title, "Alice game 2");
});

// ---------------- Phase 5: comments ----------------
test("comments: filtered (as typed kept), edited, deleted (kept, not shown), voted, pinned, locked", async () => {
  const ok = await named("Com_Owner"), ak = await named("Com_Ann"), bk = await named("Com_Ben");
  const p = (await make(ok)).j.program;
  const c1 = await call("/api/lab/comment", { id: p.id, text: "how does the sh1t on line 3 work? add me on discord" }, ak);
  assert.strictEqual(c1.code, 200, JSON.stringify(c1.j));
  assert.strictEqual(c1.j.comment.text, "how does the #### on line 3 work? add me on #######");
  const cid = c1.j.comment.id;
  const kept = () => S.LAB.handle && require("zlib").gunzipSync(fs.readFileSync(path.join(LAB_DIR, "c", p.id.slice(0, 2), p.id + ".json.gz")));
  assert.ok(JSON.parse(kept()).list[0].raw.includes("sh1t"), "the original, for moderators");
  assert.ok(!JSON.stringify((await call("/api/lab/comments?id=" + p.id)).j).includes("sh1t"), "never sent");
  const c2 = (await call("/api/lab/comment", { id: p.id, text: "Cool program!" }, bk)).j.comment;
  assert.strictEqual((await call("/api/lab/comment", { id: p.id, text: "   " }, bk)).code, 400);
  assert.strictEqual((await call("/api/lab/comment", { id: p.id, text: "x".repeat(1001) }, bk)).code, 400);
  // votes: one per account
  for (let i = 0; i < 2; i++) assert.strictEqual((await call("/api/lab/comment/vote", { id: p.id, cid: c2.id, v: 1 }, ak)).j.score, 1);
  assert.strictEqual((await call("/api/lab/comment/vote", { id: p.id, cid: c2.id, v: -1 }, ok)).j.score, 0);
  assert.strictEqual((await call("/api/lab/comment/vote", { id: p.id, cid: c2.id, v: 1 }, ok)).j.score, 2);
  let list = (await call("/api/lab/comments?id=" + p.id, undefined, ak)).j.comments;
  assert.deepStrictEqual(list.map((x) => x.id), [c2.id, cid], "most votes first");
  assert.strictEqual(list[0].myVote, 1);
  // pin: the program's owner only
  assert.strictEqual((await call("/api/lab/comment/pin", { id: p.id, cid, pin: true }, ak)).code, 403);
  assert.strictEqual((await call("/api/lab/comment/pin", { id: p.id, cid, pin: true }, ok)).code, 200);
  assert.deepStrictEqual((await call("/api/lab/comments?id=" + p.id)).j.comments.map((x) => x.id), [cid, c2.id], "pinned first");
  // edit: the author only; the earlier text kept for moderators
  assert.strictEqual((await call("/api/lab/comment/edit", { id: p.id, cid, text: "changed" }, bk)).code, 403);
  const e = await call("/api/lab/comment/edit", { id: p.id, cid, text: "How does line 3 work?" }, ak);
  assert.strictEqual(e.j.comment.text, "How does line 3 work?");
  assert.ok(e.j.comment.edited);
  assert.ok(JSON.parse(kept()).list[0].hist[0].includes("sh1t"));
  // delete: gone from the list, kept in the file
  assert.strictEqual((await call("/api/lab/comment/delete", { id: p.id, cid: c2.id }, ak)).code, 403);
  assert.strictEqual((await call("/api/lab/comment/delete", { id: p.id, cid: c2.id }, bk)).code, 200);
  list = (await call("/api/lab/comments?id=" + p.id)).j.comments;
  assert.deepStrictEqual(list.map((x) => x.id), [cid], "no placeholder");
  assert.ok(JSON.parse(kept()).list.find((x) => x.id === c2.id).del);
  assert.strictEqual((await get(p.id)).j.program.comments, 1);
  // lock: the owner only; no new comments, the old ones stay
  assert.strictEqual((await call("/api/lab/comments/lock", { id: p.id, lock: true }, ak)).code, 403);
  assert.strictEqual((await call("/api/lab/comments/lock", { id: p.id, lock: true }, ok)).code, 200);
  const locked = await call("/api/lab/comment", { id: p.id, text: "hello?" }, bk);
  assert.strictEqual(locked.code, 403);
  assert.strictEqual(locked.j.locked, true);
  assert.strictEqual((await call("/api/lab/comments?id=" + p.id)).j.locked, true);
  await call("/api/lab/comments/lock", { id: p.id, lock: false }, ok);
  assert.strictEqual((await call("/api/lab/comment", { id: p.id, text: "hello!" }, bk)).code, 200);
  // the program deleted: its comments too
  await call("/api/lab/delete", { id: p.id }, ok);
  assert.ok(!fs.existsSync(path.join(LAB_DIR, "c", p.id.slice(0, 2), p.id + ".json.gz")));
  assert.strictEqual((await call("/api/lab/comments?id=" + p.id)).code, 404);
});

test("comments: 10 in 10 minutes per account", async () => {
  const k = await named("Com_Lots");
  const p = (await make(k)).j.program;
  for (let i = 0; i < L.LIMITS.comment10; i++) assert.strictEqual((await call("/api/lab/comment", { id: p.id, text: "n" + i }, k)).code, 200);
  assert.strictEqual((await call("/api/lab/comment", { id: p.id, text: "one more" }, k)).code, 429);
});

// ---------------- Phase 6: reports and the admin page ----------------
test("reporting a program: a reason from the list, a copy of the code as it was, a phone notice; never a ban", async () => {
  const ak = await named("Rep_Author"), rk = await named("Rep_Reporter");
  const p = (await make(ak, { title: "Reported one", files: { js: "text('original', 10, 10);\n" } })).j.program;
  assert.strictEqual((await call("/api/lab/report", { id: p.id, reason: "spam" }, rk)).code, 400, "a reason from the list");
  assert.strictEqual((await call("/api/lab/report", { id: p.id, reason: "ai" }, ak)).code, 400, "not your own");
  assert.strictEqual((await call("/api/lab/report", { id: p.id, reason: "ai" })).code, 401);
  NOTES.length = 0;
  const r = await call("/api/lab/report", { id: p.id, reason: "stolen", note: "copied from my KA program" }, rk);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.match((await call("/api/lab/report", { id: p.id, reason: "ai" }, rk)).j.text, /already/, "once while it's open");
  await new Promise((done) => setTimeout(done, 150));
  const n = NOTES.find((x) => /Code Lab report/.test(x.title));
  assert.ok(n && /Rep_Reporter/.test(n.body) && /Stolen or plagiarized/.test(n.body));
  assert.match(n.click, /\/admin\/\?labreport=[a-z0-9]{10}$/);
  // the author changes it after: the report keeps what was reported
  await save(ak, { id: p.id, v: 1, files: { js: "text('changed', 10, 10);\n" } });
  // only Digits and Kineto see the reports
  assert.strictEqual((await call("/api/admin/lab/reports", {}, rk)).code, 403);
  const list = await call("/api/admin/lab/reports", {}, await kin());
  assert.strictEqual(list.code, 200, JSON.stringify(list.j));
  const e = list.j.programs.find((x) => x.pid === p.id);
  assert.strictEqual(e.state, "open");
  assert.strictEqual(e.reasonText, "Stolen or plagiarized");
  assert.strictEqual(e.note, "copied from my KA program");
  const snap = await call("/api/admin/lab/snapshot", { id: e.id }, await kin());
  assert.ok(snap.j.files.js.endsWith("text('original', 10, 10);\n"), "the code as it was reported");
  // a second report on it, then: hide
  const sk = await named("Rep_Second");
  await call("/api/lab/report", { id: p.id, reason: "ai" }, sk);
  const d = await call("/api/admin/lab/report", { id: e.id, action: "hide", reply: "Thanks, it was copied." }, await kin());
  // [2026-12-28] the message back reaches everyone who reported it, and only them
  const heard = async (key) => (await call("/api/lab/notes", undefined, key)).j.notes.filter((x) => /About your report/.test(x.text));
  assert.strictEqual((await heard(rk))[0].text, "About your report of the program \"Reported one\": Thanks, it was copied.");
  assert.strictEqual((await heard(sk)).length, 1);
  assert.strictEqual((await heard(ak)).length, 0, "not the author");
  assert.strictEqual(d.code, 200, JSON.stringify(d.j));
  const after = (await call("/api/admin/lab/reports", {}, await kin())).j.programs.filter((x) => x.pid === p.id);
  assert.ok(after.every((x) => x.state === "hidden" && x.decidedBy === "Kineto"), "both reports decided");
  assert.strictEqual((await get(p.id)).j.program.modHidden, true);
  assert.strictEqual((await call("/api/lab/hide", { id: p.id, hidden: false }, ak)).code, 403, "the owner can't show it");
  assert.strictEqual((await call("/api/admin/lab/report", { id: e.id, action: "delete" }, await kin())).code, 409, "already decided");
  assert.strictEqual((await call("/api/me", undefined, ak)).j.player.name, "Rep_Author", "no ban");
  // a moderator shows it again
  assert.strictEqual((await call("/api/admin/lab/unhide", { id: p.id }, await kin())).code, 200);
  assert.ok(!(await get(p.id)).j.program.hidden);
  // a report decided by deleting the program
  await call("/api/lab/report", { id: p.id, reason: "inappropriate" }, rk);
  const e2 = (await call("/api/admin/lab/reports", {}, await kin())).j.programs.find((x) => x.pid === p.id && x.state === "open");
  assert.strictEqual((await call("/api/admin/lab/report", { id: e2.id, action: "delete" }, await kin())).code, 200);
  assert.strictEqual((await get(p.id)).code, 404);
  assert.ok((await call("/api/admin/lab/snapshot", { id: e2.id }, await kin())).j.files, "the copy outlives the program");
  assert.strictEqual((await call("/api/me", undefined, ak)).j.player.name, "Rep_Author", "still no ban");
});

test("reporting a comment: separate from program reports; deleting it keeps it for moderation", async () => {
  const ok = await named("CRep_Owner"), ak = await named("CRep_Author"), rk = await named("CRep_Reporter");
  const p = (await make(ok)).j.program;
  const cid = (await call("/api/lab/comment", { id: p.id, text: "you are dumb" }, ak)).j.comment.id;
  assert.strictEqual((await call("/api/lab/comment/report", { id: p.id, cid }, ak)).code, 400, "not your own");
  NOTES.length = 0;
  assert.strictEqual((await call("/api/lab/comment/report", { id: p.id, cid, note: "mean" }, rk)).code, 200);
  await new Promise((done) => setTimeout(done, 150));
  assert.ok(NOTES.some((x) => /Comment report: CRep_Author/.test(x.title) && /labcreport=/.test(x.click)));
  const l = (await call("/api/admin/lab/reports", {}, await kin())).j;
  const e = l.comments.find((x) => x.cid === cid);
  assert.strictEqual(e.text, "you are dumb");
  assert.ok(!l.programs.some((x) => x.cid), "not with the program reports");
  // the author edits it after the report: the report keeps what it said
  await call("/api/lab/comment/edit", { id: p.id, cid, text: "sorry" }, ak);
  assert.strictEqual((await call("/api/admin/lab/reports", {}, await kin())).j.comments.find((x) => x.id === e.id).text, "you are dumb");
  assert.strictEqual((await call("/api/admin/lab/creport", { id: e.id, action: "delete" }, await kin())).code, 200);
  assert.strictEqual((await call("/api/lab/comments?id=" + p.id)).j.comments.length, 0);
  assert.strictEqual((await call("/api/me", undefined, ak)).j.player.name, "CRep_Author", "no ban");
});

test("tasks: a helper hides a reported comment, which sends it up to Digits and Kineto; Users is read only", async () => {
  const ok = await named("Up_Owner"), ak = await named("Up_Author"), rk = await named("Up_Reporter"), hk = await named("Up_Helper");
  Object.values(S.DB.players.list).find((x) => x.name === "Up_Helper").helper = Date.now();
  const p = (await make(ok)).j.program;
  const cid = (await call("/api/lab/comment", { id: p.id, text: "rude words here" }, ak)).j.comment.id;
  await call("/api/lab/comment/report", { id: p.id, cid }, rk);
  const tasks = async (k) => (await call("/api/admin/tasks", {}, k)).j.tasks;
  assert.strictEqual((await call("/api/admin/tasks", {}, rk)).code, 403);
  const t = (await tasks(hk)).find((x) => x.kind === "comment" && x.data.cid === cid);
  assert.ok(t);
  assert.ok(!(await tasks(hk)).some((x) => ["reset", "bug", "chat", "message"].includes(x.kind)));
  const act = async (action, k) => call("/api/admin/lab/creport", { id: t.id, action }, k);
  const shown = async () => (await call("/api/lab/comments?id=" + p.id)).j.comments.length;
  assert.strictEqual((await act("hide", hk)).code, 200);
  assert.strictEqual(await shown(), 0);
  assert.ok(!(await tasks(hk)).some((x) => x.id === t.id), "gone from the helper's list");
  assert.strictEqual((await act("dismiss", hk)).code, 403);
  { const x = await call("/api/admin/tasks", {}, await kin()); assert.strictEqual(x.code, 200, JSON.stringify(x.j)); }
  assert.ok((await tasks(await kin())).some((x) => x.id === t.id), "and in Digits and Kineto's");
  assert.strictEqual((await act("dismiss", await kin())).code, 200);
  assert.strictEqual(await shown(), 1, "put back");
  assert.ok(!(await tasks(await kin())).some((x) => x.id === t.id));
  await act("undo", await kin());
  const u = (await call("/api/admin/player", { name: "Up_Author" }, hk)).j;
  assert.strictEqual(u.name, "Up_Author");
  assert.ok(!("email" in u) && !("ips" in u) && u.last > 0 && Array.isArray(u.programs));
  assert.ok((await call("/api/admin/player", { name: "Up_Author" }, await kin())).j.email);
  assert.strictEqual((await call("/api/admin/players", {}, hk)).code, 200);
  assert.strictEqual((await call("/api/admin/geo", {}, hk)).code, 403);
  assert.strictEqual((await call("/api/admin/ban", { name: "Up_Author" }, hk)).code, 403);
});

// ---------------- [2026-12-16] Tips & Thanks, Questions, replies ----------------
test("comments: Tips & Thanks and Questions, one level of replies, replies can't be pinned", async () => {
  const ok = await named("Kind_Owner"), ak = await named("Kind_Ann");
  const p = (await make(ok)).j.program;
  const tip = (await call("/api/lab/comment", { id: p.id, text: "Nice colors!" }, ak)).j.comment;
  assert.strictEqual(tip.kind, "tip", "a comment is a tip unless it says");
  const q = (await call("/api/lab/comment", { id: p.id, text: "How did you make it bounce?", kind: "q" }, ak)).j.comment;
  assert.strictEqual(q.kind, "q");
  const a = await call("/api/lab/comment", { id: p.id, text: "x += speed, and flip speed at the edges", re: q.id, kind: "tip" }, ok);
  assert.strictEqual(a.code, 200, JSON.stringify(a.j));
  assert.strictEqual(a.j.comment.kind, "q", "a reply is in its comment's section");
  assert.strictEqual(a.j.comment.re, q.id);
  assert.strictEqual((await call("/api/lab/comment", { id: p.id, text: "nested", re: a.j.comment.id }, ak)).code, 400, "no replies to replies");
  assert.strictEqual((await call("/api/lab/comment", { id: p.id, text: "to nothing", re: "zzzzzzzzzz" }, ak)).code, 404);
  const list = (await call("/api/lab/comments?id=" + p.id)).j.comments;
  assert.deepStrictEqual(list.map((x) => [x.kind, x.replies.length]).sort(), [["q", 1], ["tip", 0]], "replies under their comment, not on their own");
  assert.strictEqual((await call("/api/lab/comment/pin", { id: p.id, cid: a.j.comment.id, pin: true }, ok)).code, 400);
  // a deleted question takes its replies out of sight with it
  await call("/api/lab/comment/delete", { id: p.id, cid: q.id }, ak);
  assert.deepStrictEqual((await call("/api/lab/comments?id=" + p.id)).j.comments.map((x) => x.id), [tip.id]);
});

// ---------------- [2026-12-18] a contest's program ----------------
test("contests: an attached starter program (checked on the server, shown as a card, gone when hidden)", async () => {
  const k = await kin(), pk = await named("CProg_Player"), hk = await named("CProg_Helper");
  assert.strictEqual((await call("/api/admin/helper", { name: "CProg_Helper", on: true }, k)).code, 200);
  const st = (await make(hk, { title: "Starter" })).j.program, hid = (await make(hk, { title: "Secret starter", hidden: true })).j.program;
  assert.strictEqual((await call("/api/lab/contest/new", { title: "Bad", program: st.id }, pk)).code, 400, "a player can only attach their own program");
  assert.strictEqual((await call("/api/lab/contest/new", { title: "Bad", program: "nopenopenope" }, hk)).code, 400, "must exist");
  assert.strictEqual((await call("/api/lab/contest/new", { title: "Bad", program: hid.id }, hk)).code, 400, "must be listed");
  const r = await call("/api/lab/contest/new", { title: "With starter", program: st.id }, hk);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const cid = r.j.contest.id;
  assert.strictEqual(r.j.contest.program.id, st.id);
  assert.strictEqual((await call("/api/lab/contest?id=" + cid)).j.contest.program.title, "Starter");
  assert.strictEqual((await call("/api/lab/contest/edit", { id: cid, program: st.id }, pk)).code, 403);
  assert.strictEqual((await call("/api/lab/contest/edit", { id: cid, program: hid.id }, hk)).code, 400);
  assert.strictEqual((await call("/api/lab/contest/edit", { id: cid, title: "Renamed" }, hk)).j.contest.program.id, st.id, "kept when left out");
  // hidden later: the card goes
  assert.strictEqual((await call("/api/lab/hide", { id: st.id, hidden: true }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/contest?id=" + cid)).j.contest.program, undefined);
  assert.strictEqual((await call("/api/lab/hide", { id: st.id, hidden: false }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/contest/edit", { id: cid, program: "" }, hk)).j.contest.program, undefined, "taken off");
  await call("/api/lab/contest/delete", { id: cid }, hk);
});

// ---------------- [2026-12-16] contests ----------------
test("contests: only Digits and Kineto and the helpers post them; people enter their own programs; winners", async () => {
  const k = await kin(), pk = await named("Contest_Player"), ok2 = await named("Contest_Other");
  // a helper
  const hk = await named("Contest_Helper");
  assert.strictEqual((await call("/api/admin/helper", { name: "Contest_Helper", on: true }, k)).code, 200);
  assert.strictEqual((await call("/api/lab/contest/new", { title: "Winter jam" }, pk)).code, 400, "a player needs a program of their own to post one");
  const r = await call("/api/lab/contest/new", { title: "Winter jam", description: "Make something snowy! https://digitsandkineto.com/rules", ends: Date.now() + 86400000 }, hk);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const cid = r.j.contest.id;
  assert.ok(r.j.contest.description.includes("https://digitsandkineto.com/rules"), "staff text isn't filtered");
  assert.strictEqual((await call("/api/lab/contests")).j.contests.find((x) => x.id === cid).open, true);
  // entering: your own program, not hidden; again swaps it
  const mine = (await make(pk, { title: "Snow" })).j.program, mine2 = (await make(pk, { title: "Snow 2" })).j.program;
  const hid = (await make(pk, { title: "Secret snow", hidden: true })).j.program;
  const theirs = (await make(ok2, { title: "Not yours" })).j.program;
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: theirs.id }, pk)).code, 403);
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: hid.id }, pk)).code, 400);
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: mine.id }, pk)).j.contest.mine, mine.id);
  const swap = await call("/api/lab/contest/enter", { id: cid, pid: mine2.id }, pk);
  assert.deepStrictEqual(swap.j.contest.programs.map((x) => x.id), [mine2.id], "one entry per account");
  await call("/api/lab/contest/enter", { id: cid, pid: theirs.id }, ok2);
  // winners: staff only, entries only, in order
  assert.strictEqual((await call("/api/lab/contest/winners", { id: cid, winners: [theirs.id] }, pk)).code, 403);
  const w = await call("/api/lab/contest/winners", { id: cid, winners: [theirs.id, mine.id, mine2.id] }, k);
  assert.deepStrictEqual(w.j.contest.winners, [theirs.id, mine2.id], "not an entry: left out");
  assert.deepStrictEqual(w.j.contest.programs.map((x) => [x.id, x.winner]), [[theirs.id, 1], [mine2.id, 2]]);
  // closed: no more entries
  assert.strictEqual((await call("/api/lab/contest/edit", { id: cid, closed: true }, hk)).j.contest.open, false);
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, out: true }, pk)).code, 403);
  // an entry that's deleted drops out
  await call("/api/lab/delete", { id: theirs.id }, ok2);
  assert.deepStrictEqual((await call("/api/lab/contest?id=" + cid)).j.contest.programs.map((x) => x.id), [mine2.id]);
  // kept on disk
  assert.ok(L.open({ dir: LAB_DIR }).contests()[cid]);
  assert.strictEqual((await call("/api/lab/contest/delete", { id: cid }, pk)).code, 403);
  assert.strictEqual((await call("/api/lab/contest/delete", { id: cid }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/contest?id=" + cid)).code, 404);
});

// ---------------- [2026-12-17] ----------------
// a real JPEG of w x h (made by hand: the smallest baseline JPEG header that jpegSize reads)
function jpeg(w, h, pad = 0) {
  const sof = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.alloc(14), sof, Buffer.alloc(pad), Buffer.from([0xff, 0xd9])]);
}
const dataUrl = (buf) => "data:image/jpeg;base64," + buf.toString("base64");

test("no votes for your own program or comment; old ones go", async () => {
  const k = await named("Self_Voter"), f = await named("Self_Fan");
  const p = (await make(k)).j.program;
  const r = await call("/api/lab/vote", { id: p.id, on: true }, k);
  assert.strictEqual(r.code, 403);
  assert.strictEqual(r.j.own, true);
  assert.strictEqual((await call("/api/lab/vote", { id: p.id, on: true }, f)).j.votes, 1, "someone else can");
  const cm = (await call("/api/lab/comment", { id: p.id, text: "mine" }, k)).j.comment;
  assert.strictEqual((await call("/api/lab/comment/vote", { id: p.id, cid: cm.id, v: 1 }, k)).code, 403);
  assert.strictEqual((await call("/api/lab/comment/vote", { id: p.id, cid: cm.id, v: 1 }, f)).j.score, 1);
  // a self-vote from before this change goes when the votes are read again
  S.LAB.votes()[p.id][p.author.id] = Date.now();
  S.LAB.flush();
  const again = L.open({ dir: LAB_DIR, now: Date.now });
  assert.ok(!again.votes()[p.id][p.author.id]);
  assert.strictEqual(again.index().programs[p.id].votes, 1);
});

test("a ProcessingJS program's canvas: 400, 500 or 600 wide and high, kept by spin-offs", async () => {
  const k = await named("Canvas_Maker");
  const p = (await make(k, { canvas: { w: 400, h: 600 } })).j.program;
  assert.deepStrictEqual(p.canvas, { w: 400, h: 600 });
  assert.strictEqual((await make(k, { canvas: { w: 450, h: 600 } })).code, 200, "any size from 100 to 1000");
  assert.strictEqual((await make(k, { canvas: { w: 1200, h: 600 } })).code, 400);
  assert.strictEqual((await make(k, { canvas: { w: 50, h: 600 } })).code, 400);
  const s2 = await save(k, { id: p.id, v: p.v, canvas: { w: 600, h: 600 } });
  assert.strictEqual(s2.code, 200, JSON.stringify(s2.j));
  assert.deepStrictEqual(s2.j.program.canvas, { w: 600, h: 600 });
  assert.strictEqual(s2.j.program.v, 2, "a new canvas is a change");
  const sp = (await call("/api/lab/spinoff", { id: p.id }, await named("Canvas_Fan"))).j.program;
  assert.deepStrictEqual(sp.canvas, { w: 600, h: 600 });
  const back = await save(k, { id: p.id, v: 2, canvas: { w: 400, h: 400 } });
  assert.strictEqual(back.j.program.canvas, undefined, "400 x 400 is the usual: nothing kept");
  const p5 = (await make(k, { format: "p5", files: { js: "" }, canvas: { w: 600, h: 600 } })).j.program;
  assert.strictEqual(p5.canvas, undefined, "p5.js and HTML make their own canvas");
});

test("Python programs: a # header, saved and read back, saved again without a second header", async () => {
  const k = await named("Py_Maker");
  const r = await make(k, { format: "py", files: { py: 'print("hi")\n' } });
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const p = r.j.program, y = new Date().getFullYear();
  assert.strictEqual(p.format, "py");
  assert.strictEqual(p.files.py, "# Copyright (c) " + y + " Py_Maker\n# Released under the MIT license: https://opensource.org/licenses/MIT\n" + 'print("hi")\n');
  assert.strictEqual(p.size, Buffer.byteLength('print("hi")\n'), "the header doesn't count");
  // the editor sends back what it got: no second header
  const again = await save(k, { id: p.id, v: p.v, files: { py: p.files.py + "print(2)\n" } });
  assert.strictEqual(again.code, 200, JSON.stringify(again.j));
  const af = (await get(p.id, k)).j.program.files.py; assert.strictEqual((af.match(/Copyright/g) || []).length, 1);
  assert.ok(af.endsWith('print("hi")\nprint(2)\n'));
  assert.strictEqual((await make(k, { format: "py", files: { js: "x" } })).code, 200, "a missing py file is empty, like the others");
});

test("Lua, C++ and C# programs: each its own comment header, saved and read back without a second header", async () => {
  const k = await named("Poly_Maker");
  const y = new Date().getFullYear();
  const MIT = "Released under the MIT license: https://opensource.org/licenses/MIT";
  const kinds = {
    lua: { code: 'print("hi")\n', head: "-- Copyright (c) " + y + " Poly_Maker\n-- " + MIT + "\n" },
    cpp: { code: "int main() { return 0; }\n", head: "/*\n * Copyright (c) " + y + " Poly_Maker\n * " + MIT + "\n */\n" },
    cs: { code: "class P { static void Main() {} }\n", head: "/*\n * Copyright (c) " + y + " Poly_Maker\n * " + MIT + "\n */\n" }
  };
  for (const [fmt, v] of Object.entries(kinds)) {
    const r = await make(k, { format: fmt, files: { [fmt]: v.code } });
    assert.strictEqual(r.code, 200, fmt + " " + JSON.stringify(r.j));
    const p = r.j.program;
    assert.strictEqual(p.format, fmt);
    assert.strictEqual(p.files[fmt], v.head + v.code);
    assert.strictEqual(p.size, Buffer.byteLength(v.code), "the header doesn't count");
    const again = await save(k, { id: p.id, v: p.v, files: { [fmt]: p.files[fmt] + "// more\n" } });
    assert.strictEqual(again.code, 200, fmt + " " + JSON.stringify(again.j));
    const f = (await get(p.id, k)).j.program.files[fmt];
    assert.strictEqual((f.match(/Copyright/g) || []).length, 1, fmt + ": one header");
  }
  assert.strictEqual((await make(k, { format: "basic", files: { basic: "x" } })).code, 400, "not a language here");
  // the list can be narrowed to them
  const lua = await whole("/api/lab/list?sort=recent&f=lua");
  assert.ok(lua.length >= 1 && lua.every((x) => x.format === "lua"));
});

// links an account to a GitHub name (the stand-in GitHub shows the code in its bio)
async function linkGh(k, login) {
  const st = await call("/api/lab/github/start", { login }, k);
  assert.strictEqual(st.code, 200, JSON.stringify(st.j));
  BIOS[login] = "I make games. " + st.j.github.pending.code;
  const ck = await call("/api/lab/github/check", {}, k);
  assert.strictEqual(ck.code, 200, JSON.stringify(ck.j));
  return ck.j.github.login;
}

test("GitHub links: a code in the bio proves the account; one name, one account; only the linked site is shown", async () => {
  const a = await named("Gh_Alice"), b = await named("Gh_Bob");
  assert.deepStrictEqual((await call("/api/lab/github", {}, a)).j.github, { login: "", pending: null });
  // not a name, no code yet, a name GitHub doesn't have, a code that isn't in the bio
  assert.strictEqual((await call("/api/lab/github/start", { login: "not a name!" }, a)).code, 400);
  assert.strictEqual((await call("/api/lab/github/check", {}, a)).code, 400, "nothing to check yet");
  assert.strictEqual((await call("/api/lab/github/start", { login: "nobody-here" }, a)).code, 200);
  assert.strictEqual((await call("/api/lab/github/check", {}, a)).code, 400, "GitHub has no such user");
  BIOS["alice-dev"] = "just a bio";
  const st = await call("/api/lab/github/start", { login: "@Alice-Dev" }, a);
  assert.match(st.j.github.pending.code, /^dk-[0-9a-f]{12}$/);
  const no = await call("/api/lab/github/check", {}, a);
  assert.strictEqual(no.code, 400); assert.ok(no.j.notYet, "the code isn't in the bio yet");
  // a program can't take an address before a link
  assert.strictEqual((await make(a, { format: "unity", files: { web: "https://alice-dev.github.io/g/" } })).code, 400);
  BIOS["alice-dev"] = "bio " + st.j.github.pending.code.toUpperCase() + " more";
  const ok = await call("/api/lab/github/check", {}, a);
  assert.strictEqual(ok.code, 200, JSON.stringify(ok.j));
  assert.strictEqual(ok.j.github.login, "alice-dev");
  // another account can't claim the same name, even with the code in the bio
  const st2 = await call("/api/lab/github/start", { login: "alice-dev" }, b);
  assert.strictEqual(st2.code, 400, "already linked to someone else");
  // the link decides which sites a program may show
  assert.strictEqual((await make(a, { format: "godot", files: { web: "https://alice-dev.github.io/g/" } })).code, 200);
  const other = await make(a, { format: "godot", files: { web: "https://someone-else.github.io/g/" } });
  assert.strictEqual(other.code, 400); assert.ok(other.j.needGithub);
  assert.strictEqual((await make(b, { format: "godot", files: { web: "https://alice-dev.github.io/g/" } })).code, 400, "Bob can't show Alice's site");
  const p = (await make(a, { format: "unity", files: { web: "" } })).j.program;
  assert.strictEqual((await save(a, { id: p.id, v: p.v, files: { web: "https://alice-dev.github.io/other/" } })).code, 200);
  const p2 = (await get(p.id, a)).j.program;
  assert.strictEqual((await save(a, { id: p2.id, v: p2.v, files: { web: "https://someone-else.github.io/x/" } })).code, 400, "a save can't point elsewhere either");
  // taking the link away frees the name
  assert.strictEqual((await call("/api/lab/github/unlink", {}, a)).j.github.login, "");
  BIOS["alice-dev"] = "bio " + (await call("/api/lab/github/start", { login: "alice-dev" }, b)).j.github.pending.code;
  assert.strictEqual((await call("/api/lab/github/check", {}, b)).j.github.login, "alice-dev");
  // the uploads kept on this server are off unless switched on
  process.env.DK_LAB_UPLOADS = "0";
  const q = (await make(b, { format: "unity", files: { web: "" } })).j.program;
  const up = await fetch(base + "/api/lab/build?id=" + q.id, { method: "POST", headers: { "Content-Type": "application/zip", "X-DK-Key": b, Origin: "https://digitsandkineto.com", "CF-Connecting-IP": ipOfKey(b) }, body: Buffer.from("PK") });
  assert.strictEqual(up.status, 403);
  process.env.DK_LAB_UPLOADS = "1";
  // (decided, so nothing is left waiting for the other tests)
  const kin_ = await kin();
  for (const u of ["https://alice-dev.github.io/g/", "https://alice-dev.github.io/other/"]) await call("/api/admin/lab/asset", { url: u, state: "no" }, kin_);
});

test("Godot and Unity programs: one GitHub Pages address, checked by hand before it is approved", async () => {
  const k = await named("Embed_Maker"), kin_ = await kin();
  await linkGh(k, "embedmaker");
  const URL1 = "https://embedmaker.github.io/my-game/";
  for (const fmt of ["godot", "unity"]) {
    const r = await make(k, { format: fmt, files: { web: "  " + URL1 + "?x=1#top  " } });
    assert.strictEqual(r.code, 200, fmt + " " + JSON.stringify(r.j));
    assert.strictEqual(r.j.program.files.web, URL1, "no header, no ?query or #part");
    assert.strictEqual(r.j.program.format, fmt);
  }
  const first = (await make(k, { format: "godot", files: { web: URL1 } })).j;
  assert.deepStrictEqual(first.assets.map((x) => [x.url, x.kind, x.state]), [[URL1, "game", "wait"]], "waits for a moderator");
  assert.ok(!(await call("/api/lab/assets", undefined, k)).j.ok.some((x) => x.u === URL1));
  assert.strictEqual((await call("/api/admin/lab/asset", { url: URL1, state: "ok" }, kin_)).code, 200);
  const ok = (await call("/api/lab/assets", undefined, k)).j.ok;
  assert.ok(ok.some((x) => x.u === URL1 && x.k === "game"), "approved: the runner may load it");
  // a blank one is fine while it is being made; anything else that isn't a github.io page is not
  assert.strictEqual((await make(k, { format: "unity", files: { web: "" } })).code, 200);
  const { pagesUrl } = require("./scores-lab");
  for (const bad of ["http://embedmaker.github.io/g/", "https://example.com/game/", "https://embedmaker.github.io:8443/g/", "https://user:pw@embedmaker.github.io/g/", "https://github.io/g/", "javascript:alert(1)", "https://a.github.io.evil.com/g/", "https://embedmaker.github.io/a b/", "https://pages.github.io/x/"]) assert.strictEqual(pagesUrl(bad), "", bad);
  assert.strictEqual(pagesUrl("https://Some-One.github.io/a/b.html?q#z"), "https://some-one.github.io/a/b.html");
  const badK = await named("Embed_Bad");
  await linkGh(badK, "embedbad");
  assert.strictEqual((await make(badK, { format: "godot", files: { web: "https://example.com/game/" } })).code, 400, "a made-up address is turned down by the server");
  // the address can be changed with a save: the new one waits
  const p = (await make(k, { format: "unity", files: { web: URL1 } })).j.program;
  const URL2 = "https://embedmaker.github.io/other/index.html";
  const sv = await save(k, { id: p.id, v: p.v, files: { web: URL2 } });
  assert.strictEqual(sv.code, 200, JSON.stringify(sv.j));
  assert.deepStrictEqual(sv.j.assets.map((x) => x.url), [URL2]);
  // (decided, so nothing is left waiting for the other tests)
  for (const u of [URL1, URL2]) assert.strictEqual((await call("/api/admin/lab/asset", { url: u, state: "no" }, kin_)).code, 200);
});

// a .zip made here: [[name, Buffer|string, { stored, crc, flags, usize }]]
const zlib = require("zlib");
const crcOf = (b) => { let c = -1; for (let i = 0; i < b.length; i++) { c ^= b[i]; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ -1) >>> 0; };
function zipOf(files) {
  const parts = [], cd = [];
  let off = 0;
  for (const [name, data0, o = {}] of files) {
    const data = Buffer.from(data0), nm = Buffer.from(name), z = o.stored ? data : zlib.deflateRawSync(data);
    const crc = o.crc !== undefined ? o.crc : crcOf(data), usize = o.usize !== undefined ? o.usize : data.length, flags = o.flags || 0, method = o.stored ? 0 : 8;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(z.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(z.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nm, z); cd.push(ch, nm); off += 30 + nm.length + z.length;
  }
  const cdb = Buffer.concat(cd), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cdb.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdb, end]);
}
const upload = async (key, id, zip) => {
  const r = await fetch(base + "/api/lab/build?id=" + id, { method: "POST", headers: { "Content-Type": "application/zip", Origin: "https://digitsandkineto.com", "X-DK-Key": key, "CF-Connecting-IP": ipOfKey(key) }, body: zip });
  let j; try { j = await r.json(); } catch (e) { j = {}; }
  return { code: r.status, j };
};
const play = async (p) => { const r = await fetch(base + "/api" + p, { headers: { Origin: "null" } }); return { code: r.status, h: r.headers, t: r.status === 200 ? Buffer.from(await r.arrayBuffer()) : null }; };
const GAME = [["index.html", "<!doctype html><script src=game.js></script>"], ["game.js", "console.log(1)"], ["Build/game.wasm", Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])], ["Build/game.data.unityweb", zlib.gzipSync(Buffer.from("data"))], ["Build/game.framework.js.br", zlib.brotliCompressSync(Buffer.from("x=1"))]];

test("game builds: a zip for a Godot or Unity program is checked, kept, and played only after a moderator says yes", async () => {
  const k = await named("Build_Maker"), other = await named("Build_Other"), dev = await kin();
  const p = (await make(k, { format: "unity", files: { web: "" } })).j.program;
  // (a folder around everything is fine)
  const up = await upload(k, p.id, zipOf(GAME.map(([n, d, o]) => ["MyGame/" + n, d, o])));
  assert.strictEqual(up.code, 200, JSON.stringify(up.j));
  const b = up.j.program.build;
  assert.ok(b && b.n === 5 && !b.approved && !b.url && /^\/lab\/play\/[a-f0-9]{16}\.[a-f0-9]{16}\/index\.html$/.test(b.preview), JSON.stringify(b));
  assert.strictEqual((await get(p.id, other)).j.program.build.preview, undefined, "the private link is the owner's");
  // the private link works; the public one doesn't until it's approved
  const pre = await play(b.preview);
  assert.strictEqual(pre.code, 200);
  assert.match(pre.h.get("content-type"), /text\/html/);
  assert.match(pre.h.get("content-security-policy"), /sandbox allow-scripts/);
  assert.match(pre.h.get("content-security-policy"), /connect-src http:\/\/127\.0\.0\.1:\d+ /);
  assert.strictEqual(pre.h.get("access-control-allow-origin"), "*");
  const root = b.preview.replace(/\.[a-f0-9]{16}\/index\.html$/, "");
  assert.strictEqual((await play(root + "/index.html")).code, 404, "not approved yet");
  assert.strictEqual((await play(b.preview.replace(/\/index\.html$/, "/Build/game.wasm"))).h.get("content-type"), "application/wasm");
  const dw = await play(b.preview.replace(/\/index\.html$/, "/Build/game.data.unityweb"));
  assert.strictEqual(dw.h.get("content-encoding"), "gzip");
  const fw = await play(b.preview.replace(/\/index\.html$/, "/Build/game.framework.js.br"));
  assert.strictEqual(fw.h.get("content-encoding"), "br"); assert.match(fw.h.get("content-type"), /javascript/);
  assert.strictEqual((await play(b.preview.replace(/\/index\.html$/, "/%2e%2e/%2e%2e/etc/passwd"))).code, 404);
  assert.strictEqual((await play(b.preview.replace(/\/index\.html$/, "/nothing.js"))).code, 404);
  // the moderators' list has it, with the private link
  const q = (await call("/api/admin/lab/assets", {}, dev)).j.waiting.find((x) => x.kind === "build" && x.pid === p.id);
  assert.ok(q && q.look === b.preview && /5 files/.test(q.info), JSON.stringify(q));
  assert.strictEqual((await call("/api/admin/lab/asset", { url: q.url, state: "ok" }, dev)).code, 200);
  const pub = (await get(p.id, other)).j.program.build;
  assert.ok(pub.approved && pub.url === "/lab/play/" + root.split("/").pop() + "/index.html");
  assert.strictEqual((await play(pub.url)).code, 200, "approved: anyone");
  // undo, and a hidden program, close it again
  await call("/api/admin/lab/asset", { url: q.url, state: "wait" }, dev);
  assert.strictEqual((await play(pub.url)).code, 404);
  await call("/api/admin/lab/asset", { url: q.url, state: "ok" }, dev);
  assert.strictEqual((await call("/api/lab/hide", { id: p.id, hidden: true }, k)).code, 200);
  assert.strictEqual((await play(pub.url)).code, 404, "hidden: nobody");
  assert.strictEqual((await play(b.preview)).code, 200, "(the owner's private link still works)");
  // a new upload replaces it: the old files and link are gone
  const again = await upload(k, p.id, zipOf(GAME));
  assert.strictEqual(again.code, 200, JSON.stringify(again.j));
  assert.strictEqual((await play(b.preview)).code, 404, "the old build is gone");
  assert.strictEqual((await play(again.j.program.build.preview)).code, 200);
  // taking it away, and deleting the program, remove the files
  const bid = again.j.program.build.preview.split("/")[3].split(".")[0];
  const bdir = path.join(LAB_DIR, "builds");
  assert.ok(fs.existsSync(path.join(bdir, bid)));
  assert.strictEqual((await call("/api/lab/build/remove", { id: p.id }, k)).j.program.build, undefined);
  assert.ok(!fs.existsSync(path.join(bdir, bid)) && !fs.existsSync(path.join(bdir, bid + ".json")));
  const q2 = await upload(k, p.id, zipOf(GAME));
  const bid2 = q2.j.program.build.preview.split("/")[3].split(".")[0];
  assert.strictEqual((await call("/api/lab/delete", { id: p.id }, k)).code, 200);
  assert.ok(!fs.existsSync(path.join(bdir, bid2)), "deleted with its program");
});

test("game builds: a zip that isn't safe, isn't a web game, or isn't the owner's is turned down", async () => {
  const k = await named("Build_Bad"), other = await named("Build_Else");
  const p = (await make(k, { format: "godot", files: { web: "" } })).j.program, pjs = (await make(k)).j.program;
  const ok1 = [["index.html", "<html></html>"]];
  const no = async (zip, re, who) => { const r = await upload(who || k, p.id, zip); assert.strictEqual(r.code, 400, re + " " + JSON.stringify(r.j)); assert.match(r.j.error, re); };
  await no(Buffer.from("not a zip at all, just text that is long enough to look for the end record in"), /zip/i);
  await no(zipOf([["a.html", "x"]]), /index\.html/);
  await no(zipOf([["index.html", "x"], ["../evil.js", "x"]]), /goes up/);
  await no(zipOf([["index.html", "x"], ["a/../../evil.js", "x"]]), /goes up/);
  await no(zipOf([["index.html", "x"], ["/etc/passwd", "x"]]), /full path/);
  await no(zipOf([["index.html", "x"], ["C:/x.js", "x"]]), /full path/);
  await no(zipOf([["index.html", "x"], ["run.php", "<?php"]]), /doesn't take/);
  await no(zipOf([["index.html", "x"], ["tool.exe", "MZ"]]), /doesn't take/);
  await no(zipOf([["index.html", "x"], ["a b$.js", "x"]]), /odd characters/);
  await no(zipOf([["index.html", "x"], ["Same.js", "1"], ["same.js", "2"]]), /same name/);
  await no(zipOf([["index.html", "x", { flags: 1 }]]), /password/);
  await no(zipOf([["index.html", "x", { crc: 123 }]]), /damaged/);
  await no(zipOf([["index.html", "x", { usize: 99999 }]]), /damaged/);
  await no(zipOf([["index.html", "x"], ["big.data", "x", { usize: 150 * 1024 * 1024 }], ["big2.data", "x", { usize: 120 * 1024 * 1024 }]]), /too big once it is unpacked/);
  await no(zipOf([["index.html", "x"], ["huge.data", "x", { usize: 161 * 1024 * 1024 }]]), /too big/);
  await no(zipOf(Array.from({ length: 401 }, (_, i) => ["f" + i + ".js", "x"]).concat([["index.html", "x"]])), /too many files/);
  await no(zipOf([]), /no files/);
  assert.strictEqual((await upload(k, pjs.id, zipOf(ok1))).code, 400, "only Godot and Unity programs");
  assert.strictEqual((await upload(other, p.id, zipOf(ok1))).code, 403, "only the owner");
  assert.strictEqual((await upload(k, "aaaaaaaaaaaa", zipOf(ok1))).code, 404);
  const noKey = await fetch(base + "/api/lab/build?id=" + p.id, { method: "POST", headers: { "Content-Type": "application/zip", Origin: "https://digitsandkineto.com" }, body: zipOf(ok1) });
  assert.strictEqual(noKey.status, 401);
  { const g = await upload(k, p.id, zipOf(ok1)); assert.strictEqual(g.code, 200, "and a good one still goes in: " + JSON.stringify(g.j)); }
  await call("/api/lab/build/remove", { id: p.id }, k); // (nothing left waiting for the other tests)
  // nothing from the refused ones was left on disk
  const left = fs.readdirSync(path.join(LAB_DIR, "builds")).filter((f) => f.endsWith(".tmp"));
  assert.deepStrictEqual(left, []);
});

test("thumbnails: a JPEG of up to 250 x 250 with a save, served as an image", async () => {
  const k = await named("Thumb_Maker");
  const p = (await make(k, { thumb: dataUrl(jpeg(250, 250)) })).j.program;
  assert.ok(p.thumb > 0);
  const r = await fetch(base + "/api/lab/thumb?id=" + p.id + "&v=" + p.thumb);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get("content-type"), "image/jpeg");
  assert.strictEqual(r.headers.get("x-content-type-options"), "nosniff");
  assert.deepStrictEqual(Buffer.from(await r.arrayBuffer()), jpeg(250, 250));
  // on the list card too
  S.LAB.relist();
  assert.ok((await call("/api/lab/by?id=" + p.author.id)).j.programs.find((x) => x.id === p.id).thumb);
  // not a JPEG, too big, too many pixels: refused
  assert.strictEqual((await save(k, { id: p.id, v: 1, thumb: "data:image/png;base64,AAAA" })).code, 400);
  assert.strictEqual((await save(k, { id: p.id, v: 1, thumb: dataUrl(jpeg(1000, 1000)) })).code, 400);
  assert.strictEqual((await save(k, { id: p.id, v: 1, thumb: dataUrl(jpeg(250, 250, 70000)) })).code, 400);
  assert.strictEqual((await save(k, { id: p.id, v: 1, thumb: "data:image/jpeg;base64," + Buffer.from("<script>alert(1)</script>").toString("base64") })).code, 400);
  // a new one with a save (even with nothing else changed), someone else's can't
  const s2 = await save(k, { id: p.id, v: 1, thumb: dataUrl(jpeg(200, 200)) });
  assert.strictEqual(s2.code, 200);
  assert.ok(s2.j.program.thumb >= p.thumb);
  assert.strictEqual((await save(await named("Thumb_Other"), { id: p.id, v: 2, thumb: dataUrl(jpeg(10, 10)) })).code, 403);
  // one that couldn't be checked is left off: the program saves, and an older thumbnail stays
  thumbSays = null;
  try {
    const bare = await make(k, { thumb: dataUrl(jpeg(100, 100)) });
    assert.strictEqual(bare.code, 200);
    assert.ok(!bare.j.program.thumb);
    assert.ok(!fs.existsSync(S.LAB.thumbOf(bare.j.program.id)));
    const was = fs.readFileSync(S.LAB.thumbOf(p.id));
    const kept = await save(k, { id: p.id, v: s2.j.program.v, title: "Renamed", thumb: dataUrl(jpeg(100, 100)) });
    assert.strictEqual(kept.code, 200);
    assert.strictEqual(kept.j.program.thumb, s2.j.program.thumb);
    assert.ok(was.equals(fs.readFileSync(S.LAB.thumbOf(p.id))));
  } finally { thumbSays = ""; }
  // gone with the program
  await call("/api/lab/delete", { id: p.id }, k);
  assert.ok(!fs.existsSync(S.LAB.thumbOf(p.id)));
  assert.strictEqual((await fetch(base + "/api/lab/thumb?id=" + p.id)).status, 404);
});

test("profiles: display name (filtered, not someone else's), bio, two pins; names carry DEV", async () => {
  const k = await named("Prof_User");
  const p1 = (await make(k, { title: "Pin one" })).j.program, p2 = (await make(k, { title: "Pin two" })).j.program, p3 = (await make(k, { title: "Pin three" })).j.program;
  const hid = (await make(k, { title: "Hidden", hidden: true })).j.program;
  let r = await call("/api/lab/profile", { display: "Sparkle Coder", bio: "I make games.\nHi!" }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.profile.display, "Sparkle Coder");
  for (const bad of ["Kineto", "kineto", "Digits", "Prof_Other", "admin", "x".repeat(31), "shit head"]) {
    if (bad === "Prof_Other") await named("Prof_Other");
    assert.strictEqual((await call("/api/lab/profile", { display: bad }, k)).code, 400, bad);
  }
  assert.strictEqual((await call("/api/lab/profile", { display: "Prof_User" }, k)).code, 200, "your own username is fine");
  await call("/api/lab/profile", { display: "Sparkle Coder" }, k);
  assert.strictEqual((await call("/api/lab/pins", { pins: [p1.id, p2.id, p3.id] }, k)).code, 400, "two at most");
  assert.strictEqual((await call("/api/lab/pins", { pins: [hid.id] }, k)).code, 400, "not a hidden one");
  assert.strictEqual((await call("/api/lab/pins", { pins: [p1.id] }, await named("Prof_Thief"))).code, 403);
  assert.strictEqual((await call("/api/lab/pins", { pins: [p2.id, p1.id] }, k)).code, 200);
  r = await call("/api/lab/profile?name=prof_user");
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.profile.name, "Prof_User");
  assert.strictEqual(r.j.profile.display, "Sparkle Coder");
  assert.strictEqual(r.j.profile.bio, "I make games.\nHi!");
  assert.deepStrictEqual(r.j.profile.pins.map((x) => x.id), [p2.id, p1.id]);
  assert.strictEqual(r.j.profile.programs, 4, "[2026-12-27] the hidden one counts too");
  assert.strictEqual(r.j.profile.mine, undefined);
  assert.strictEqual((await call("/api/lab/profile?name=prof_user", undefined, k)).j.profile.mine, true);
  assert.strictEqual((await call("/api/lab/profile?name=nobody_here")).code, 404);
  // the display name goes with programs and comments
  assert.strictEqual((await get(p1.id)).j.program.author.display, "Sparkle Coder");
  // Digits and Kineto: DEV, and which of them
  const kp = (await make(await kin(), { title: "Kineto's" })).j.program;
  assert.strictEqual(kp.author.role, "dev");
  assert.strictEqual(kp.author.dev, "kineto");
  // a deleted pinned program comes off the pins
  await call("/api/lab/delete", { id: p2.id }, k);
  assert.deepStrictEqual((await call("/api/lab/profile?name=prof_user")).j.profile.pins.map((x) => x.id), [p1.id]);
});

test("notifications: a comment on your program, a reply to your comment, a reply in your thread", async () => {
  const owner = await named("Note_Owner"), asker = await named("Note_Asker"), helper = await named("Note_Helper");
  const p = (await make(owner, { title: "Noted" })).j.program;
  const q = (await call("/api/lab/comment", { id: p.id, text: "How does it work?", kind: "q" }, asker)).j.comment;
  let n = await call("/api/lab/notes", undefined, owner);
  assert.strictEqual(n.j.unseen, 1);
  assert.strictEqual(n.j.notes[0].kind, "comment");
  assert.strictEqual(n.j.notes[0].q, true);
  assert.strictEqual(n.j.notes[0].pid, p.id);
  assert.strictEqual(n.j.notes[0].from.name, "Note_Asker");
  assert.strictEqual(n.j.notes[0].text, "How does it work?");
  // an answer: the asker hears (reply); the owner doesn't (it's a reply, not a new comment)
  await call("/api/lab/comment", { id: p.id, text: "Like this.", re: q.id }, helper);
  n = await call("/api/lab/notes", undefined, asker);
  assert.strictEqual(n.j.notes[0].kind, "reply");
  assert.strictEqual(n.j.notes[0].cid, q.id);
  assert.strictEqual((await call("/api/lab/notes/count", undefined, owner)).j.unseen, 1);
  // the asker answers back: the helper (who wrote in the thread) hears; the asker doesn't hear itself
  await call("/api/lab/comment", { id: p.id, text: "Thanks!", re: q.id }, asker);
  n = await call("/api/lab/notes", undefined, helper);
  assert.strictEqual(n.j.notes[0].kind, "thread");
  assert.strictEqual((await call("/api/lab/notes/count", undefined, asker)).j.unseen, 1);
  // your own comment on your own program: nothing
  await call("/api/lab/comment", { id: p.id, text: "Me" }, owner);
  assert.strictEqual((await call("/api/lab/notes/count", undefined, owner)).j.unseen, 1);
  // seen
  assert.strictEqual((await call("/api/lab/notes/seen", {}, owner)).code, 200);
  assert.strictEqual((await call("/api/lab/notes/count", undefined, owner)).j.unseen, 0);
  assert.strictEqual((await call("/api/lab/notes", undefined, owner)).j.notes.length, 1, "still listed");
  // unread until clicked (seen isn't read), then read
  let nl = (await call("/api/lab/notes", undefined, owner)).j;
  assert.strictEqual(nl.notes[0].unread, true);
  assert.strictEqual(nl.unread, 1);
  assert.strictEqual((await call("/api/lab/notes/read", { id: nl.notes[0].id }, owner)).j.unread, 0);
  assert.strictEqual((await call("/api/lab/notes", undefined, owner)).j.notes[0].unread, undefined);
  // pages of 20: ?before= the last one
  const staff = await kin(); // (three people: one may write 10 comments in 10 minutes)
  for (let i = 0; i < 24; i++) { const r = await call("/api/lab/comment", { id: p.id, text: "More " + i }, [staff, helper, asker][i % 3]); assert.strictEqual(r.code, 200, i + " " + JSON.stringify(r.j)); }
  const p1 = (await call("/api/lab/notes", undefined, owner)).j;
  assert.strictEqual(p1.notes.length, 20);
  assert.strictEqual(p1.more, true);
  assert.strictEqual(p1.notes[0].text, "More 23");
  const p2 = (await call("/api/lab/notes?before=" + p1.notes[19].id, undefined, owner)).j;
  assert.strictEqual(p2.notes[0].text, "More 3");
  assert.strictEqual(p2.more, false);
  assert.strictEqual((await call("/api/lab/notes/read", { all: true }, owner)).j.unread, 0);
  assert.deepStrictEqual((await call("/api/lab/notes?before=nothere", undefined, owner)).j.notes, []);
  assert.strictEqual((await call("/api/lab/notes")).code, 401);
  assert.strictEqual((await call("/api/lab/notes/count")).j.unseen, 0);
  // kept on disk
  S.LAB.flush();
  assert.strictEqual(L.open({ dir: LAB_DIR, now: Date.now }).notes()[p.author.id].list.length, 25);
});

test("subpages: one at a time, only its owner posts, subscribers hear about each post", async () => {
  const k = await named("Sub_Owner"), f = await named("Sub_Fan"), g = await kin(); // (no more sign-ups from this address today)
  const ownerId = (await call("/api/lab/config", undefined, k)).j.me.id;
  assert.strictEqual((await call("/api/lab/sub/post", { text: "hi" }, k)).code, 404, "no subpage yet");
  let r = await call("/api/lab/sub/new", { title: "Dev log" }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.sub.title, "Dev log");
  assert.strictEqual((await call("/api/lab/sub/subscribe", { id: ownerId, on: true }, k)).code, 400, "not your own");
  assert.strictEqual((await call("/api/lab/sub/subscribe", { id: ownerId, on: true }, f)).j.subscribed, true);
  r = await call("/api/lab/sub/post", { text: "Version 2 is out!" }, k);
  assert.strictEqual(r.j.sub.posts[0].text, "Version 2 is out!");
  // edit an update: only the owner, the text changes and it says edited
  const pid = r.j.sub.posts[0].id;
  r = await call("/api/lab/sub/edit", { pid, text: "Version 2 is out now!" }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.sub.posts[0].text, "Version 2 is out now!");
  assert.ok(r.j.sub.posts[0].edited, "marked edited");
  assert.strictEqual((await call("/api/lab/sub/edit", { pid, text: "x" }, g)).code, 404, "not their subpage");
  assert.strictEqual((await call("/api/lab/sub/edit", { pid, text: "" }, k)).code, 400, "needs text");
  assert.strictEqual((await call("/api/lab/sub/edit", { pid: "nope", text: "y" }, k)).code, 404);
  const n = (await call("/api/lab/notes", undefined, f)).j.notes[0];
  assert.strictEqual(n.kind, "sub");
  assert.strictEqual(n.owner, "Sub_Owner");
  assert.strictEqual(n.sub, "Dev log");
  assert.ok((await call("/api/lab/notes", undefined, g)).j.notes.every((x) => x.kind !== "sub"), "not subscribed: nothing");
  // only the owner posts (anyone else's /sub/post is on their own, missing, subpage)
  assert.strictEqual((await call("/api/lab/sub/post", { text: "me too" }, g)).code, 404);
  let pr = (await call("/api/lab/profile?id=" + ownerId, undefined, f)).j.profile;
  assert.strictEqual(pr.sub.subscribed, true);
  assert.strictEqual(pr.sub.subs, 1);
  // a new one replaces it (and its subscribers)
  await call("/api/lab/sub/new", { title: "Second page" }, k);
  pr = (await call("/api/lab/profile?id=" + ownerId, undefined, f)).j.profile;
  assert.strictEqual(pr.sub.title, "Second page");
  assert.strictEqual(pr.sub.posts.length, 0);
  assert.strictEqual(pr.sub.subscribed, undefined);
  assert.strictEqual((await call("/api/lab/sub/end", {}, k)).code, 200);
  assert.strictEqual((await call("/api/lab/profile?id=" + ownerId)).j.profile.sub, undefined);
});

test("subpages are programs: pick one of yours, the updates and subscribers come along, notes point at it", async () => {
  const k = await named("Subprog_Owner"), f = await named("Subprog_Fan"), other = await named("Subprog_Other");
  const ownerId = (await call("/api/lab/config", undefined, k)).j.me.id;
  const a = (await make(k, { title: "My news" })).j.program, b = (await make(k, { title: "My game" })).j.program;
  const theirs = (await make(other)).j.program;
  assert.strictEqual((await call("/api/lab/sub/new", { pid: theirs.id }, k)).code, 404, "only your own programs");
  let r = await call("/api/lab/sub/new", { pid: a.id }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.sub.pid, a.id);
  assert.strictEqual(r.j.sub.title, "My news");
  assert.strictEqual(r.j.sub.program.id, a.id);
  await call("/api/lab/sub/subscribe", { id: ownerId, on: true }, f);
  await call("/api/lab/sub/post", { text: "Out now" }, k);
  const n = (await call("/api/lab/notes", undefined, f)).j.notes[0];
  assert.strictEqual(n.kind, "sub");
  assert.strictEqual(n.pid, a.id, "the note opens the program");
  // another program instead: the subscribers and updates move to it
  r = await call("/api/lab/sub/new", { pid: b.id }, k);
  assert.strictEqual(r.j.sub.title, "My game");
  assert.strictEqual(r.j.sub.subs, 1);
  assert.strictEqual(r.j.sub.posts.length, 1);
  // its program deleted: the subpage has no program (its owner picks another)
  await call("/api/lab/delete", { id: b.id }, k);
  const pr = (await call("/api/lab/profile?id=" + ownerId, undefined, f)).j.profile;
  assert.strictEqual(pr.sub.program, null);
});

test("profile pictures wait for a moderator: nobody sees one until it's approved; a rejected one is gone", async () => {
  const k = await named("Pic_Owner"), g = await kin();
  const ownerId = (await call("/api/lab/config", undefined, k)).j.me.id;
  assert.strictEqual((await call("/api/lab/avatar", { image: "data:image/png;base64,AAAA" }, k)).code, 400, "JPEG only");
  assert.strictEqual((await call("/api/lab/avatar", { image: dataUrl(jpeg(400, 400)) }, k)).code, 400, "256 x 256 at most");
  let r = await call("/api/lab/avatar", { image: dataUrl(jpeg(200, 200)) }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.pending, true);
  assert.strictEqual((await call("/api/lab/avatar?id=" + ownerId)).code, 404, "not shown before it's approved");
  let pr = (await call("/api/lab/profile?id=" + ownerId, undefined, k)).j.profile;
  assert.strictEqual(pr.avPending, true);
  assert.strictEqual(pr.av, undefined);
  assert.strictEqual((await call("/api/lab/profile?id=" + ownerId)).j.profile.avPending, undefined, "only its owner hears it's waiting");
  // the admin page
  assert.strictEqual((await call("/api/admin/lab/avatars", {}, k)).code, 403, "not for players");
  const list = (await call("/api/admin/lab/avatars", {}, g)).j.avatars;
  const mine = list.find((x) => x.id === ownerId);
  assert.ok(mine && mine.image.startsWith("data:image/jpeg;base64,"));
  r = await call("/api/admin/lab/avatar", { id: ownerId, action: "approve" }, g);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  pr = (await call("/api/lab/profile?id=" + ownerId)).j.profile;
  assert.ok(pr.av > 0, "who() carries its version");
  const img = await call("/api/lab/avatar?id=" + ownerId + "&v=" + pr.av);
  assert.strictEqual(img.code, 200);
  // [2026-12-26] by username too, for programs; not once the account is private
  assert.strictEqual((await call("/api/lab/avatar?name=PIC_owner")).code, 200);
  assert.strictEqual((await call("/api/lab/avatar?name=Nobody_Here")).code, 404);
  await call("/api/profile/settings", { private: true }, k);
  assert.strictEqual((await call("/api/lab/avatar?name=Pic_Owner")).code, 404, "private: not found by name");
  await call("/api/profile/settings", { private: false }, k);
  assert.strictEqual((await call("/api/lab/notes", undefined, k)).j.notes[0].kind, "av");
  // a second one, rejected: the first stays
  await call("/api/lab/avatar", { image: dataUrl(jpeg(100, 100)) }, k);
  await call("/api/admin/lab/avatar", { id: ownerId, action: "reject" }, g);
  pr = (await call("/api/lab/profile?id=" + ownerId, undefined, k)).j.profile;
  assert.strictEqual(pr.avPending, undefined);
  assert.ok(pr.av > 0);
  assert.strictEqual((await call("/api/admin/lab/avatar", { id: ownerId, action: "approve" }, g)).code, 404, "decided already");
  await call("/api/lab/avatar", { remove: true }, k);
  assert.strictEqual((await call("/api/lab/avatar?id=" + ownerId)).code, 404);
  // a real-sized one (55 KB: it used to be refused as a request over 8 KB)
  r = await call("/api/lab/avatar", { image: dataUrl(jpeg(256, 256, 55 * 1024)) }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.pending, true);
  assert.strictEqual((await call("/api/lab/avatar", { image: dataUrl(jpeg(256, 256, 61 * 1024)) }, k)).code, 400, "over 60 KB");
  // staff's own: shown at once
  r = await call("/api/lab/avatar", { image: dataUrl(jpeg(200, 200)) }, g);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.ok(r.j.av > 0);
  const gid = (await call("/api/lab/config", undefined, g)).j.me.id;
  assert.strictEqual((await call("/api/lab/avatar?id=" + gid)).code, 200);
});

test("search by creator (in=author): their username or display name, not titles", async () => {
  const k = await named("Zebra_Maker");
  await make(k, { title: "Stripes" });
  await call("/api/lab/profile", { display: "Stripy Person" }, k);
  const other = await named("Someone_Else");
  await make(other, { title: "Zebra drawing" });
  let r = await call("/api/lab/search?q=zebra&in=author");
  assert.deepStrictEqual(r.j.programs.map((x) => x.title), ["Stripes"]);
  r = await call("/api/lab/search?q=stripy&in=author");
  assert.deepStrictEqual(r.j.programs.map((x) => x.title), ["Stripes"]);
  r = await call("/api/lab/search?q=zebra");
  assert.ok(r.j.programs.some((x) => x.title === "Zebra drawing"), "titles too without in=author");
});

test("links to Code Lab programs stay in comments, updates and bios; other links are ###", async () => {
  const k = await named("Link_Poster");
  const p = (await make(k, { title: "Linked one" })).j.program;
  const text = "See digitsandkineto.com/codelab/?p=" + p.id.toUpperCase() + " and https://www.digitsandkineto.com/test/codelab/?p=" + p.id + "#x, not example.com/bad or digitsandkineto.com/admin";
  const r = await call("/api/lab/comment", { id: p.id, text }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const got = (await call("/api/lab/comments?id=" + p.id)).j.comments[0].text;
  const u = "https://digitsandkineto.com/codelab/?p=" + p.id;
  assert.strictEqual(got, "See " + u + " and " + u + ", not " + require("./scores-filter").clean("example.com/bad or digitsandkineto.com/admin"));
  await call("/api/lab/profile", { bio: "My best: " + u }, k);
  assert.strictEqual((await call("/api/lab/profile?name=Link_Poster")).j.profile.bio, "My best: " + u);
  // the cards for them
  const c = await call("/api/lab/cards?ids=" + p.id + ",zzzzzzzzzzzz,bad");
  assert.deepStrictEqual(Object.keys(c.j.cards), [p.id]);
  assert.strictEqual(c.j.cards[p.id].title, "Linked one");
});

test("collaborators: the owner lets people edit; they edit live together and save; only the owner renames or deletes", async () => {
  const own = await named("Collab_Owner"), pal = await named("Collab_Pal"), other = await named("Collab_Other");
  const p = (await make(own, { title: "Team game", files: { js: "var a = 1;\n" } })).j.program;
  const palId = (await call("/api/lab/config", undefined, pal)).j.me.id;
  // not yet: no access
  assert.strictEqual((await call("/api/lab/live?id=" + p.id + "&join=1", undefined, pal)).code, 403);
  assert.strictEqual((await call("/api/lab/collab/invite", { id: p.id, name: "Collab_Owner" }, pal)).code, 403, "only the owner invites");
  assert.strictEqual((await call("/api/lab/collab/invite", { id: p.id, name: "nobody_here_x" }, own)).code, 404);
  let r = await call("/api/lab/collab/invite", { id: p.id, name: "collab_pal" }, own);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.deepStrictEqual(r.j.program.invites.map((x) => x.name), ["Collab_Pal"]);
  assert.strictEqual(r.j.program.editors, undefined, "only asked, so far");
  assert.strictEqual((await call("/api/lab/notes", undefined, pal)).j.notes[0].kind, "collab");
  // asked is not added: no access, no credit
  assert.strictEqual((await get(p.id, pal)).j.program.invited, true);
  assert.strictEqual((await get(p.id, pal)).j.program.collab, undefined);
  assert.strictEqual((await call("/api/lab/live?id=" + p.id + "&join=1", undefined, pal)).code, 403);
  assert.strictEqual((await call("/api/lab/collab/answer", { id: p.id, yes: true }, other)).code, 404, "only the one asked");
  r = await call("/api/lab/collab/answer", { id: p.id, yes: true }, pal);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  // (a collaborator can pin it on their own profile; someone else still can't)
  assert.strictEqual((await call("/api/lab/pins", { pins: [p.id] }, pal)).code, 200, "a collaborator pins it");
  assert.deepStrictEqual((await call("/api/lab/profile?name=collab_pal")).j.profile.pins.map((x) => x.id), [p.id]);
  assert.strictEqual((await call("/api/lab/pins", { pins: [p.id] }, other)).code, 403);
  assert.deepStrictEqual(r.j.program.editors.map((x) => x.name), ["Collab_Pal"]);
  assert.strictEqual((await call("/api/lab/notes", undefined, own)).j.notes[0].kind, "collabok");
  assert.strictEqual((await get(p.id, pal)).j.program.collab, true);
  // both come in: the same text
  const j1 = (await call("/api/lab/live?id=" + p.id + "&join=1", undefined, own)).j;
  const j2 = (await call("/api/lab/live?id=" + p.id + "&join=1", undefined, pal)).j;
  assert.strictEqual(j1.files.js, j2.files.js);
  assert.strictEqual(j2.people.length, 2);
  const at = j1.files.js.indexOf("1;");
  // the pal waits for news; the owner types: it comes at once (not after 25 seconds)
  const t0 = Date.now();
  const wait = call("/api/lab/live?id=" + p.id + "&rev=0&pv=" + j2.pv + 99, undefined, pal);
  await new Promise((ok) => setTimeout(ok, 150));
  r = await call("/api/lab/live/op", { id: p.id, rev: 0, cid: "a", seq: 1, ops: [{ f: "js", p: at, i: "2" }] }, own);
  assert.strictEqual(r.j.rev, 1, JSON.stringify(r.j));
  const w = (await wait).j;
  assert.ok(Date.now() - t0 < 5000, "woken by the edit");
  assert.strictEqual(w.ops[0].ops[0].i, "2");
  // at the same time, made on version 0: the pal deletes the "1" and types "9"
  r = await call("/api/lab/live/op", { id: p.id, rev: 0, cid: "b", seq: 1, ops: [{ f: "js", p: at, d: 1 }, { f: "js", p: at, i: "9" }] }, pal);
  assert.strictEqual(r.j.rev, 2, JSON.stringify(r.j));
  const now = (await call("/api/lab/live?id=" + p.id + "&join=1", undefined, other)).code;
  assert.strictEqual(now, 403, "not for anyone else");
  const all = (await call("/api/lab/live?id=" + p.id + "&rev=0&pv=0", undefined, own)).j;
  assert.deepStrictEqual(all.ops.map((x) => x.rev), [1, 2]);
  const text = require("./scores-ot").apply(j1.files, all.ops.flatMap((x) => x.ops)).js;
  assert.ok(text.includes("var a = 29;") || text.includes("var a = 92;"), text);
  // sent twice: once
  assert.strictEqual((await call("/api/lab/live/op", { id: p.id, rev: 0, cid: "b", seq: 1, ops: [{ f: "js", p: 0, i: "x" }] }, pal)).j.again, true);
  // the pal saves: the code changes, the title and author don't
  const v = (await get(p.id, pal)).j.program.v;
  r = await save(pal, { id: p.id, v, files: { js: text }, title: "Pal's now" });
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const after = (await get(p.id)).j.program;
  assert.strictEqual(after.title, "Team game");
  assert.strictEqual(after.author.name, "Collab_Owner");
  assert.ok(after.files.js.includes("var a = "));
  assert.strictEqual((await call("/api/lab/live?id=" + p.id + "&rev=2&pv=0", undefined, own)).j.saved.by, "Collab_Pal");
  // the owner's only
  assert.strictEqual((await call("/api/lab/hide", { id: p.id, hidden: true }, pal)).code, 403);
  assert.strictEqual((await call("/api/lab/delete", { id: p.id }, pal)).code, 403);
  assert.strictEqual((await call("/api/lab/collab/remove", { id: p.id, uid: palId }, other)).code, 403);
  // the pal leaves: no access
  r = await call("/api/lab/collab/remove", { id: p.id }, pal);
  assert.strictEqual(r.code, 200);
  assert.strictEqual((await call("/api/lab/live/op", { id: p.id, rev: 2, cid: "b", seq: 2, ops: [{ f: "js", p: 0, i: "x" }] }, pal)).code, 403);
  assert.strictEqual((await save(pal, { id: p.id, v: after.v, files: { js: "hi" } })).code, 403);
});

test("the filter: a word split by a space must end where a typed word ends (\"who really\" is fine)", () => {
  const F = require("./scores-filter");
  assert.strictEqual(F.words("who really"), "who really");
  assert.strictEqual(F.words("who reads this"), "who reads this");
  assert.notStrictEqual(F.words("wh ore"), "wh ore");
  assert.notStrictEqual(F.words("fu ck"), "fu ck");
  assert.ok(F.words("fu cking").startsWith("## ##"), "a short ending still counts");
  assert.strictEqual(F.words("this hit"), "this hit");
});

test("against bots: a new account makes 10 programs a day with 5 MB; one address shares higher limits; nothing grows when Code Lab is out of room", async () => {
  // a new account (its first week)
  const k = await named("Fresh_One", true);
  for (let i = 0; i < L.NEW_CREATE_DAY; i++) assert.strictEqual((await make(k)).code, 200, "program " + (i + 1));
  const no = await make(k);
  assert.strictEqual(no.code, 429);
  assert.match(no.j.error, /new account/);
  // its space: 5 MB, not 50 (random code doesn't compress: about 1 MB stored each)
  const k2 = await named("Fresh_Two", true);
  Object.values(S.DB.players.list).find((x) => x.lc === "fresh_two").at -= 2 * 86400000; // (past its first day)
  const big = () => ({ js: "// " + crypto.randomBytes(750000).toString("base64") + "\n" });
  let full = null;
  for (let i = 0; i < 8 && !full; i++) { const r = await make(k2, { files: big() }); if (r.code !== 200) full = r; }
  assert.ok(full, "a new account fills up");
  assert.strictEqual(full.code, 403, full.j.error);
  assert.match(full.j.error, /New accounts get 5 MB/);
  // one address, many accounts: comments share the address's limit
  const owner = await named("Ip_Owner");
  const pid = (await make(owner)).j.program.id;
  const ip = "10.77.1.1";
  let blocked = 0;
  const bots = L.IP_LIMITS.comment10 / 10 + 1;
  for (let a = 0; a < bots; a++) {
    const kk = await named("Ip_Bot" + a);
    for (let i = 0; i < 10; i++) if ((await call("/api/lab/comment", { id: pid, text: "spam " + a + " " + i }, kk, undefined, ip)).code === 429) blocked++;
  }
  assert.strictEqual(blocked, 10, "the address's " + L.IP_LIMITS.comment10 + " in 10 minutes");
  // out of room (LAB_MAX): no new programs, saves of code or comments; a phone notice; votes still work
  S.LAB.setLabMax(1);
  const before = NOTES.length;
  try {
    const nope = await make(owner);
    assert.strictEqual(nope.code, 507);
    assert.ok(nope.j.noRoom);
    assert.strictEqual((await call("/api/lab/comment", { id: pid, text: "hi" }, k2)).code, 507);
    assert.strictEqual((await call("/api/lab/vote", { id: pid, on: true }, k2)).code, 200);
    await new Promise((done) => setTimeout(done, 150));
    assert.ok(NOTES.slice(before).some((n) => /out of room/.test(n.title)), "a phone notice");
  } finally { S.LAB.setLabMax(0); }
  assert.strictEqual((await make(owner)).code, 200, "room again");
});

test("no program limit: a script-like account gets the normal limits back for a while; staff can clear it", async () => {
  const k = await named("Lab_Script");
  const hk = await kin();
  assert.strictEqual((await call("/api/admin/lab/unlimited", { name: "Lab_Script", on: true }, hk)).code, 200);
  const id = Number(Object.keys(S.LAB.index().free).find((x) => S.LAB.index().free[x]));
  S.LAB.bots.clear(id);
  // as a person works: fine, however many
  let ok = 0;
  for (let i = 0; i < 6; i++) { if ((await make(k, { title: "slow" + i })).code === 200) ok++; S.LAB.bots.clear(id); }
  assert.strictEqual(ok, 6);
  // a script: dozens in a few seconds. The flag comes, and then the normal limits (an hour's worth) stop it
  let blocked = null, made = 0;
  for (let i = 0; i < 60 && !blocked; i++) {
    const r = await make(k, { title: "bot" + i });
    if (r.code === 429) blocked = r; else made++;
  }
  assert.ok(blocked, "the limit came back");
  assert.match(blocked.j.error, /looked like a script/);
  assert.ok(made >= 15 && made < 45, "stopped after " + made);
  assert.ok(S.LAB.bots.flagged(id));
  // the admin page shows it, with the reason
  const list = await call("/api/admin/lab/unlimited", {}, hk);
  assert.ok(list.j.accounts.find((a) => a.name === "Lab_Script").script, "marked on the account");
  assert.strictEqual(list.j.flags.length >= 1 && list.j.flags[0].name, "Lab_Script");
  assert.ok(list.j.flags[0].why);
  // everyone else is as before, and an unlisted account is never flagged
  const other = await named("Lab_NotScript");
  for (let i = 0; i < 5; i++) assert.strictEqual((await make(other, { title: "o" + i })).code, 200);
  assert.strictEqual(S.LAB.bots.flagged(Number(S.LAB.index().programs && 0)), null);
  // staff say it wasn't: the limit is off again right away
  const cl = await call("/api/admin/lab/unlimited", { name: "Lab_Script", clear: true }, hk);
  assert.strictEqual(cl.code, 200);
  assert.strictEqual(cl.j.flags.length, 0);
  assert.ok(cl.j.accounts.find((a) => a.name === "Lab_Script") && !cl.j.accounts.find((a) => a.name === "Lab_Script").script);
  assert.strictEqual((await make(k, { title: "after clear" })).code, 200);
  await call("/api/admin/lab/unlimited", { name: "Lab_Script", on: false }, hk);
});

test("guard: an address that keeps hitting a limit is slowed, then held off; staff and other addresses aren't", async () => {
  const hk = await kin();
  const ip = "203.0.113.77", other = "203.0.113.78";
  const find = (addr, key) => fetch(base + "/api/find?q=zz", { headers: { "CF-Connecting-IP": addr, Origin: "https://digitsandkineto.com", ...(key ? { "X-DK-Key": key } : {}) } });
  let held = null, last = 0;
  for (let i = 0; i < 120 && !held; i++) {
    const r = await find(ip);
    last = r.status;
    if (r.status === 429) { const j = await r.json(); if (j.wait) held = { j, retry: r.headers.get("retry-after") }; }
  }
  assert.ok(held, "held off after it kept going (last " + last + ")");
  assert.ok(held.j.wait >= 1 && held.j.wait <= 60 && held.retry, "says for how long");
  assert.match(held.j.error, /Wait/);
  // everything from that address is held, not just the search
  const board = await fetch(base + "/api/board/dash", { headers: { "CF-Connecting-IP": ip } });
  assert.strictEqual(board.status, 429);
  // another address is untouched, and so is staff from the held one
  assert.strictEqual((await find(other)).status, 200);
  assert.notStrictEqual((await fetch(base + "/api/board/dash", { headers: { "CF-Connecting-IP": ip, "X-DK-Key": hk } })).status, 429, "staff are never held off");
  // staff see it and let it through
  const st = await fetch(base + "/api/admin/guard", { method: "POST", headers: { "Content-Type": "application/json", "X-DK-Key": hk, Origin: "https://digitsandkineto.com" }, body: JSON.stringify({}) });
  const sj = await st.json();
  assert.ok(sj.held.some((x) => x.who === ip), "listed as held");
  const un = await fetch(base + "/api/admin/guard", { method: "POST", headers: { "Content-Type": "application/json", "X-DK-Key": hk, Origin: "https://digitsandkineto.com" }, body: JSON.stringify({ unblock: ip }) });
  assert.ok(!(await un.json()).held.some((x) => x.who === ip));
  assert.notStrictEqual((await fetch(base + "/api/board/dash", { headers: { "CF-Connecting-IP": ip } })).status, 429, "let through (the search's own 10 seconds aside)");
  // players can't see or change it
  const pk = await named("Lab_GuardPeek");
  assert.strictEqual((await call("/api/admin/guard", {}, pk)).code, 403);
});

// ---------------- [2026-12-19] subpage posts: reports, hiding (with Undo), and what a helper may do ----------------
test("subpage posts: anyone reports one; the staff hide it (also written as a report, with Undo); a helper can't delete or ban", async () => {
  const k = await kin(), owner = await named("SubRep_Owner"), fan = await named("SubRep_Fan"), hk = await named("SubRep_Helper");
  assert.strictEqual((await call("/api/admin/helper", { name: "SubRep_Helper", on: true }, k)).code, 200);
  const oid = (await call("/api/lab/config", undefined, owner)).j.me.id;
  await call("/api/lab/sub/new", { title: "News" }, owner);
  let sub = (await call("/api/lab/sub/post", { text: "A post that gets reported" }, owner)).j.sub;
  const postId = sub.posts[0].id;
  // reporting
  assert.strictEqual((await call("/api/lab/sub/report", { owner: oid, post: postId }, owner)).code, 400, "not your own");
  assert.strictEqual((await call("/api/lab/sub/report", { owner: oid, post: "nopenope" }, fan)).code, 404);
  assert.strictEqual((await call("/api/lab/sub/report", { owner: oid, post: postId }, fan)).code, 200);
  assert.strictEqual((await call("/api/lab/sub/report", { owner: oid, post: postId }, fan)).code, 200, "twice is fine, one report");
  let rp = (await call("/api/admin/lab/reports", {}, hk)).j;
  assert.strictEqual(rp.subs.filter((x) => x.post === postId).length, 1);
  const rid = rp.subs.find((x) => x.post === postId).id;
  assert.strictEqual(rp.subs.find((x) => x.id === rid).state, "open");
  // players can't hide; the helper hides (undoable)
  assert.strictEqual((await call("/api/lab/sub/hide", { owner: oid, post: postId }, fan)).code, 403);
  assert.strictEqual((await call("/api/lab/sub/hide", { owner: oid, post: postId }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/profile?id=" + oid, undefined, fan)).j.profile.sub.posts.length, 0, "others don't see it");
  const ownerSees = (await call("/api/lab/profile?id=" + oid, undefined, owner)).j.profile.sub.posts;
  assert.strictEqual(ownerSees.length, 1);
  assert.strictEqual(ownerSees[0].hidden, true);
  rp = (await call("/api/admin/lab/reports", {}, hk)).j;
  assert.strictEqual(rp.subs.find((x) => x.id === rid).state, "hidden", "the open report was decided by the hide");
  // undo it from the dashboard
  assert.strictEqual((await call("/api/admin/lab/sreport", { id: rid, action: "undo" }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/profile?id=" + oid, undefined, fan)).j.profile.sub.posts.length, 1, "back");
  assert.strictEqual((await call("/api/admin/lab/reports", {}, hk)).j.subs.find((x) => x.id === rid).state, "open");
  // a hide with no report: written as one by itself, and its Undo ends it as restored
  await call("/api/lab/sub/post", { text: "Second post" }, owner);
  const p2 = (await call("/api/lab/profile?id=" + oid, undefined, owner)).j.profile.sub.posts.find((x) => x.text === "Second post").id;
  assert.strictEqual((await call("/api/lab/sub/hide", { owner: oid, post: p2 }, k)).code, 200);
  const auto = (await call("/api/admin/lab/reports", {}, hk)).j.subs.find((x) => x.post === p2);
  assert.ok(auto && auto.auto && auto.state === "hidden" && auto.decidedBy === "Kineto");
  assert.strictEqual((await call("/api/lab/sub/unhide", { owner: oid, post: p2 }, hk)).code, 200);
  assert.strictEqual((await call("/api/admin/lab/reports", {}, hk)).j.subs.find((x) => x.post === p2).state, "restored");
  // what a helper can't do: delete a program, the no-limit list; a dismiss and a hide have an Undo
  const prog = (await make(owner, { title: "Reported one" })).j.program;
  assert.strictEqual((await call("/api/lab/report", { id: prog.id, reason: "inappropriate" }, fan)).code, 200);
  const pr0 = (await call("/api/admin/lab/reports", {}, hk)).j.programs.find((x) => x.pid === prog.id);
  assert.strictEqual((await call("/api/admin/lab/report", { id: pr0.id, action: "delete" }, hk)).code, 403, "only Digits and Kineto delete");
  assert.strictEqual((await call("/api/admin/lab/unlimited", { name: "SubRep_Fan", on: true }, hk)).code, 403);
  assert.strictEqual((await call("/api/admin/lab/report", { id: pr0.id, action: "hide" }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/list?sort=recent", undefined, fan)).j.programs.some((x) => x.id === prog.id), false, "hidden from the lists");
  assert.strictEqual((await call("/api/admin/lab/report", { id: pr0.id, action: "undo" }, hk)).code, 200);
  assert.strictEqual((await call("/api/admin/lab/reports", {}, hk)).j.programs.find((x) => x.pid === prog.id).state, "open");
  assert.strictEqual((await call("/api/admin/lab/report", { id: pr0.id, action: "dismiss" }, hk)).code, 200);
  assert.strictEqual((await call("/api/admin/lab/report", { id: pr0.id, action: "undo" }, hk)).code, 200);
  // a helper can't ban (the Players tab's /api/admin/ban stays Digits and Kineto's)
  assert.notStrictEqual((await call("/api/ban", { name: "SubRep_Fan" }, hk)).code, 200);
});

test("profile pictures: approving or rejecting can be undone (by a helper too)", async () => {
  const k = await kin(), owner = await named("PicUndo_Owner"), hk = await named("PicUndo_Helper");
  assert.strictEqual((await call("/api/admin/helper", { name: "PicUndo_Helper", on: true }, k)).code, 200);
  const oid = (await call("/api/lab/config", undefined, owner)).j.me.id;
  await call("/api/lab/avatar", { image: dataUrl(jpeg(200, 200)) }, owner);
  // reject, then undo: it waits for a check again
  assert.strictEqual((await call("/api/admin/lab/avatar", { id: oid, action: "reject" }, hk)).code, 200);
  assert.strictEqual((await call("/api/admin/lab/avatars", {}, hk)).j.avatars.some((x) => x.id === oid), false);
  assert.strictEqual((await call("/api/admin/lab/avatars", {}, hk)).j.recent.some((x) => x.id === oid && x.action === "reject"), true);
  assert.strictEqual((await call("/api/admin/lab/avatar", { id: oid, action: "undo" }, hk)).code, 200);
  assert.strictEqual((await call("/api/admin/lab/avatars", {}, hk)).j.avatars.some((x) => x.id === oid), true);
  // approve, then undo: not shown any more, waiting again
  assert.strictEqual((await call("/api/admin/lab/avatar", { id: oid, action: "approve" }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/avatar?id=" + oid)).code, 200, "shown");
  assert.strictEqual((await call("/api/admin/lab/avatar", { id: oid, action: "undo" }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/avatar?id=" + oid)).code, 404, "gone from view again");
  assert.strictEqual((await call("/api/admin/lab/avatars", {}, hk)).j.avatars.some((x) => x.id === oid), true);
});

// ---------------- [2026-12-19] public contests ----------------
test("public contests: anyone posts one, a moderator approves it, sign-ups notify, the creator runs it (updates, removing, scores, finishing)", async () => {
  const k = await kin(), mk = await named("PubC_Maker"), a = await named("PubC_A"), b2 = await named("PubC_B"), hk = await named("PubC_Helper");
  assert.strictEqual((await call("/api/admin/helper", { name: "PubC_Helper", on: true }, k)).code, 200);
  const mkId = (await call("/api/lab/config", undefined, mk)).j.me.id;
  const mine = (await make(mk, { title: "The challenge" })).j.program, theirs = (await make(a, { title: "Not mine" })).j.program;
  assert.strictEqual((await call("/api/lab/contest/new", { title: "No program", description: "x" }, mk)).code, 400, "a program is needed");
  assert.strictEqual((await call("/api/lab/contest/new", { title: "Wrong", description: "x", program: theirs.id }, mk)).code, 400, "their own");
  const r = await call("/api/lab/contest/new", { title: "Pixel Pros", description: "Draw it", program: mine.id, mode: "team", scoring: "score", reward: "A shout-out" }, mk);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const cid = r.j.contest.id;
  assert.strictEqual(r.j.contest.status, "pending");
  // not public yet: not listed, not found, no sign-up
  assert.strictEqual((await call("/api/lab/contests", undefined, a)).j.contests.some((x) => x.id === cid), false);
  assert.strictEqual((await call("/api/lab/contest?id=" + cid, undefined, a)).code, 404);
  assert.strictEqual((await call("/api/lab/contests", undefined, mk)).j.contests.some((x) => x.id === cid), true, "its maker sees it");
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: theirs.id, team: "T" }, a)).code, 404);
  assert.strictEqual((await call("/api/lab/contest/update", { id: cid, text: "hi" }, mk)).code, 403, "not before approval");
  // a moderator (a helper) approves, and can undo it
  assert.strictEqual((await call("/api/admin/lab/contests", {}, hk)).j.contests.some((x) => x.id === cid && x.status === "pending"), true);
  assert.strictEqual((await call("/api/admin/lab/contest", { id: cid, action: "approve" }, a)).code, 403, "players can't");
  assert.strictEqual((await call("/api/admin/lab/contest", { id: cid, action: "reject" }, hk)).code, 200);
  assert.strictEqual((await call("/api/admin/lab/contest", { id: cid, action: "undo" }, hk)).code, 200);
  assert.strictEqual((await call("/api/admin/lab/contest", { id: cid, action: "approve" }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/contests", undefined, a)).j.contests.some((x) => x.id === cid && x.phase === "signup"), true);
  // sign-ups: a team contest wants a team name; the maker is told
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: theirs.id }, a)).code, 400, "team name");
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: theirs.id, team: "Reds" }, a)).code, 200);
  const bp = (await make(b2, { title: "B entry" })).j.program;
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: bp.id, team: "Blues" }, b2)).code, 200);
  assert.ok((await call("/api/lab/notes", undefined, mk)).j.notes.some((n) => n.kind === "contest" && n.con === cid), "the maker hears about sign-ups");
  // only the maker (or staff) runs it
  assert.strictEqual((await call("/api/lab/contest/update", { id: cid, text: "x" }, a)).code, 403);
  let v = (await call("/api/lab/contest/update", { id: cid, text: "Round 1 starts now" }, mk)).j.contest;
  assert.strictEqual(v.updates[0].text, "Round 1 starts now");
  assert.ok((await call("/api/lab/notes", undefined, a)).j.notes.some((n) => n.kind === "contest"), "entrants hear updates");
  await call("/api/lab/contest/score", { id: cid, pid: theirs.id, score: 7 }, mk);
  v = (await call("/api/lab/contest/score", { id: cid, pid: bp.id, score: 12 }, mk)).j.contest;
  assert.strictEqual(v.programs[0].id, bp.id, "highest score first");
  assert.strictEqual(v.stats.players, 2);
  assert.strictEqual(v.stats.top, 12);
  // removing keeps them out; the maker can let them back
  v = (await call("/api/lab/contest/remove", { id: cid, pid: theirs.id }, mk)).j.contest;
  assert.strictEqual(v.entries, 1);
  assert.strictEqual(v.removed.length, 1);
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: theirs.id, team: "Reds" }, a)).code, 403);
  const aId = (await call("/api/lab/config", undefined, a)).j.me.id;
  await call("/api/lab/contest/remove", { id: cid, user: aId, undo: true }, mk);
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: theirs.id, team: "Reds" }, a)).code, 200);
  // finishing picks the top scores
  v = (await call("/api/lab/contest/finish", { id: cid }, mk)).j.contest;
  assert.strictEqual(v.phase, "finished");
  assert.strictEqual(v.winners[0], bp.id);
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: theirs.id, team: "Reds" }, b2)).code, 403, "closed");
  // [2026-12-26] the list carries what the Contests page's cards show: the attached program, followers, the winner, when it ended
  let row = (await call("/api/lab/contests", undefined, a)).j.contests.find((x) => x.id === cid);
  assert.strictEqual(row.program.id, mine.id);
  assert.ok(row.followers >= 2, "entrants follow it");
  assert.strictEqual(row.winner.id, bp.id);
  assert.strictEqual(row.winner.title, "B entry");
  assert.ok(row.ended > 0, "when it ended");
  assert.strictEqual(row.programs, undefined, "no full program list in the list");
  await call("/api/lab/contest/finish", { id: cid, on: false }, mk);
  row = (await call("/api/lab/contests", undefined, a)).j.contests.find((x) => x.id === cid);
  assert.strictEqual(row.winner, undefined, "not over: no winner card");
  assert.strictEqual(row.ended, undefined);
  await call("/api/lab/contest/finish", { id: cid }, mk);
  // changing the words of a public contest sends it back to a moderator
  assert.strictEqual((await call("/api/lab/contest/edit", { id: cid, title: "Pixel Pros 2" }, mk)).j.contest.status, "pending");
  assert.strictEqual((await call("/api/lab/contests", undefined, a)).j.contests.some((x) => x.id === cid), false);
  // a limit on how many are going
  for (let i = 0; i < 2; i++) await call("/api/lab/contest/new", { title: "More " + i, description: "x", program: mine.id }, mk);
  assert.ok([400, 429].includes((await call("/api/lab/contest/new", { title: "Too many", description: "x", program: mine.id }, mk)).code), "a limit on how many");
  // staff's own go straight up
  const sc = await call("/api/lab/contest/new", { title: "From the team", description: "x" }, hk);
  assert.strictEqual(sc.code, 200);
  assert.strictEqual(sc.j.contest.status, undefined);
  assert.strictEqual((await call("/api/lab/contests", undefined, a)).j.contests.some((x) => x.id === sc.j.contest.id), true);
});

test("the filter: he'll is a word (not hell), and @name of a real account stays", () => {
  const F = require("./scores-filter");
  assert.strictEqual(F.clean("he'll be there, he'll a good one"), "he'll be there, he'll a good one");
  assert.strictEqual(F.clean("hell"), "####", "hell still is");
  assert.strictEqual(F.clean("hi @cwalsh and @nobody1"), "hi ####### and ########", "without a list of accounts, handles are hidden as before");
  assert.strictEqual(F.clean("hi @cwalsh and @nobody1", (n) => n === "cwalsh"), "hi @cwalsh and ########");
  assert.strictEqual(F.clean("pizza, con, and dot."), "pizza, con, and dot.");
});

test("outside addresses in an HTML program wait for a moderator; approved ones are listed; links to D&K, KA and GitHub need none", async () => {
  const k = await named("Asset_Maker"), kin = await named("Asset_Kin"), dev = (await call("/api/name", { name: "Kineto", pass: "kineto-test-key-123" })).j.key;
  const html = '<img src="https://i.example.org/cat.png?v=2"><a href="https://github.com/x/y">gh</a><a href="https://www.khanacademy.org/cs">ka</a><a href="https://digitsandkineto.com/codelab/">dk</a>' +
    '<a href="https://shady.example.net/p">s</a><audio src="https://a.example.org/s.mp3"></audio><script src="https://cdn.jsdelivr.net/npm/x.js"></script><script src="https://lib.example.org/l.js"></script>';
  const r = await make(k, { format: "html", files: { html, css: "", js: "" } });
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const urls = r.j.assets.map((x) => x.url).sort();
  assert.deepStrictEqual(urls, ["https://a.example.org/s.mp3", "https://i.example.org/cat.png", "https://lib.example.org/l.js", "https://shady.example.net/p"]);
  assert.ok(r.j.assets.every((x) => x.state === "wait"));
  assert.deepStrictEqual((await call("/api/lab/assets")).j.ok, [], "nothing is allowed before a moderator says so");
  assert.strictEqual((await call("/api/admin/lab/assets", {}, k)).code, 403, "players can't look");
  const q = await call("/api/admin/lab/assets", {}, dev);
  assert.strictEqual(q.j.waiting.length, 4);
  assert.strictEqual((await call("/api/admin/lab/asset", { url: "https://i.example.org/cat.png", state: "ok" }, dev)).code, 200);
  assert.strictEqual((await call("/api/admin/lab/asset", { url: "https://shady.example.net/p", state: "no" }, dev)).code, 200);
  assert.deepStrictEqual((await call("/api/lab/assets")).j.ok, [{ u: "https://i.example.org/cat.png", k: "image" }]);
  const s = await save(k, { id: r.j.program.id, v: 1, files: { html: html + "<!--x-->", css: "", js: "" } });
  assert.strictEqual(s.code, 200);
  assert.deepStrictEqual(s.j.assets.map((x) => x.url).sort(), ["https://a.example.org/s.mp3", "https://lib.example.org/l.js", "https://shady.example.net/p"], "the approved one isn't listed again; the turned-down one still is");
  assert.strictEqual((await call("/api/admin/lab/asset", { url: "https://shady.example.net/p", state: "wait" }, dev)).code, 200, "undo");
  const p = await make(k, { format: "pjs", files: { js: 'var s = "https://z.example.org/a.png";' } });
  assert.strictEqual(p.j.assets, undefined, "only HTML programs");
});

test("find a person: some letters of a username or display name give accounts to pick from", async () => {
  const k = await named("Finder_One"); await named("Finder_Two"); await named("Zed_Finder");
  assert.strictEqual((await call("/api/lab/people?q=find")).code, 401, "sign in first");
  const r = await call("/api/lab/people?q=find", undefined, k);
  const names = r.j.people.map((x) => x.name);
  assert.deepStrictEqual(names.slice(0, 2).sort(), ["Finder_One", "Finder_Two"], "names that start with it come first");
  assert.ok(names.includes("Zed_Finder"), "then the ones that have it inside");
  assert.deepStrictEqual((await call("/api/lab/people?q=%40finder_t", undefined, k)).j.people.map((x) => x.name), ["Finder_Two"], "a leading @ is fine");
  assert.deepStrictEqual((await call("/api/lab/people?q=", undefined, k)).j.people, []);
  assert.deepStrictEqual((await call("/api/lab/people?q=zzzqqq", undefined, k)).j.people, []);
});

test("contest updates: follow them without entering; an entrant can stop; the maker's update tells the followers", async () => {
  const k = await kin(), mk = await named("CFol_Maker"), a = await named("CFol_Entrant"), f = await named("CFol_Fan"), hk = await named("CFol_Helper");
  assert.strictEqual((await call("/api/admin/helper", { name: "CFol_Helper", on: true }, k)).code, 200);
  const mine = (await make(mk, { title: "Chal" })).j.program, theirs = (await make(a, { title: "Entry" })).j.program;
  const cid = (await call("/api/lab/contest/new", { title: "Follow me", description: "x", program: mine.id }, mk)).j.contest.id;
  assert.strictEqual((await call("/api/lab/contest/subscribe", { id: cid, on: true }, f)).code, 404, "not before it is public");
  assert.strictEqual((await call("/api/admin/lab/contest", { id: cid, action: "approve" }, hk)).code, 200);
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: theirs.id }, a)).code, 200);
  assert.strictEqual((await call("/api/lab/contest?id=" + cid, undefined, f)).j.contest.subscribed, false);
  assert.strictEqual((await call("/api/lab/contest?id=" + cid, undefined, a)).j.contest.subscribed, true, "an entrant follows");
  const s = await call("/api/lab/contest/subscribe", { id: cid, on: true }, f);
  assert.deepStrictEqual([s.code, s.j.subscribed, s.j.followers], [200, true, 2]);
  assert.strictEqual((await call("/api/lab/contest/subscribe", { id: cid, on: false }, a)).j.subscribed, false, "an entrant can stop");
  assert.strictEqual((await call("/api/lab/contest/update", { id: cid, text: "Round one is open" }, mk)).code, 200);
  const nf = (await call("/api/lab/notes", undefined, f)).j.notes, na = (await call("/api/lab/notes", undefined, a)).j.notes;
  assert.ok(nf.some((n) => n.kind === "contest" && n.con === cid), "the follower is told");
  assert.ok(!na.some((n) => n.kind === "contest" && n.con === cid && /update/.test(n.text || "")), "the one who stopped isn't");
  assert.strictEqual((await call("/api/lab/contest/subscribe", { id: cid, on: false }, f)).j.subscribed, false);
});

test("live chat: the people editing together talk; others can't; it's kept for the room and filtered like comments", async () => {
  const o = await named("Chat_Owner"), b = await named("Chat_Buddy"), x = await named("Chat_Outsider");
  const p = (await make(o, { title: "Together" })).j.program;
  assert.strictEqual((await call("/api/lab/collab/invite", { id: p.id, name: "Chat_Buddy" }, o)).code, 200);
  assert.strictEqual((await call("/api/lab/collab/answer", { id: p.id, yes: true }, b)).code, 200);
  const j1 = await call("/api/lab/live?id=" + p.id + "&join=1", undefined, o);
  assert.strictEqual(j1.code, 200, JSON.stringify(j1.j));
  assert.strictEqual((await call("/api/lab/live?id=" + p.id + "&join=1", undefined, b)).code, 200);
  assert.strictEqual((await call("/api/lab/live/chat", { id: p.id, text: "hi" }, x)).code, 403, "not an editor");
  assert.strictEqual((await call("/api/lab/live/chat", { id: p.id, text: "   " }, o)).code, 400);
  assert.strictEqual((await call("/api/lab/live/chat", { id: p.id, text: "x".repeat(301) }, o)).code, 400);
  const s = await call("/api/lab/live/chat", { id: p.id, text: "Shall we start with the sky?" }, o);
  assert.deepStrictEqual([s.code, s.j.cs], [200, 1]);
  assert.strictEqual((await call("/api/lab/live/chat", { id: p.id, text: "Sure, I'll do the ground" }, b)).code, 200);
  // the buddy had seen up to 0: both come; having seen 1, only the second
  const u = await call("/api/lab/live?id=" + p.id + "&rev=0&pv=0&cs=0", undefined, b);
  assert.deepStrictEqual(u.j.chat.map((m) => m.text), ["Shall we start with the sky?", "Sure, I'll do the ground"]);
  assert.strictEqual(u.j.chat[0].by.name, "Chat_Owner");
  const u2 = await call("/api/lab/live?id=" + p.id + "&rev=0&pv=0&cs=1", undefined, o);
  assert.deepStrictEqual(u2.j.chat.map((m) => m.seq), [2]);
  // someone joining later sees the last ones
  const late = await call("/api/lab/live?id=" + p.id + "&join=1", undefined, b);
  assert.strictEqual(late.j.chat.length, 2);
  assert.strictEqual(late.j.cs, 2);
  // a long poll wakes for a message
  const waiting = call("/api/lab/live?id=" + p.id + "&rev=0&pv=" + late.j.pv + "&cs=2", undefined, b);
  await new Promise((r) => setTimeout(r, 150));
  await call("/api/lab/live/chat", { id: p.id, text: "Done!" }, o);
  assert.deepStrictEqual((await waiting).j.chat.map((m) => m.text), ["Done!"]);
});

test("text-direction overrides are taken out of display names and text (they turned what followed a name around)", async () => {
  const k = await named("Bidi_Tester");
  const r = await call("/api/lab/profile", { display: "Bidi\u202e\u2744\ufe0f6202" }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const pr = (await call("/api/lab/profile?name=Bidi_Tester")).j.profile;
  assert.ok(!/[\u202a-\u202e\u2066-\u2069]/.test(pr.display), JSON.stringify(pr.display));
  const p = (await make(k, { title: "Title\u202e reversed", description: "d\u2067x" })).j.program;
  assert.ok(!/[\u202a-\u202e\u2066-\u2069]/.test(p.title + p.description));
});

// ---------------- [2026-12-19] contests with set teams ----------------
test("contests: teams can be given when it's made; only people on a team can enter, under that team", async () => {
  const k = await kin(), a = await named("SetTeam_Anna"), b = await named("SetTeam_Ben"), c = await named("SetTeam_Cy");
  assert.strictEqual((await call("/api/admin/helper", { name: "SetTeam_Anna", on: false }, k)).code, 200);
  const none = await call("/api/lab/contest/new", { title: "Teams", mode: "set" }, k);
  assert.strictEqual(none.code, 200, "teams can wait until people have signed up");
  await call("/api/lab/contest/delete", { id: none.j.contest.id }, k);
  const ghost = await call("/api/lab/contest/new", { title: "Teams", mode: "set", teams: [{ name: "Red", members: ["Nobody_Here_At_All"] }] }, k);
  assert.strictEqual(ghost.code, 400, "unknown account");
  const dup = await call("/api/lab/contest/new", { title: "Teams", mode: "set", teams: [{ name: "Red", members: ["SetTeam_Anna"] }, { name: "Blue", members: ["settEam_anna"] }] }, k);
  assert.strictEqual(dup.code, 400, "one team each");
  const r = await call("/api/lab/contest/new", { title: "Teams", mode: "set", teams: [{ name: "Red", members: ["SetTeam_Anna", "@SetTeam_Ben"] }, { name: "Blue", members: [] }] }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const cid = r.j.contest.id;
  assert.strictEqual(r.j.contest.teams.length, 2);
  assert.deepStrictEqual(r.j.contest.teams[0].members.map((m) => m.name), ["SetTeam_Anna", "SetTeam_Ben"]);
  const pa = (await make(a, { title: "A" })).j.program, pc = (await make(c, { title: "C" })).j.program;
  const mine = await call("/api/lab/contest?id=" + cid, undefined, a);
  assert.strictEqual(mine.j.contest.myTeam, "Red", "told which team they are on");
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: pc.id }, c)).code, 403, "not on a team");
  const en = await call("/api/lab/contest/enter", { id: cid, pid: pa.id, team: "Blue" }, a);
  assert.strictEqual(en.code, 200, JSON.stringify(en.j));
  assert.strictEqual(en.j.contest.myTeam, "Red", "the team is the one they were given, not the one they typed");
  assert.strictEqual(en.j.contest.programs[0].team, "Red");
  // moving someone relabels their entry
  const ed = await call("/api/lab/contest/edit", { id: cid, teams: [{ name: "Green", members: ["SetTeam_Anna"] }, { name: "Blue", members: ["SetTeam_Cy"] }] }, k);
  assert.strictEqual(ed.code, 200, JSON.stringify(ed.j));
  assert.strictEqual(ed.j.contest.programs[0].team, "Green");
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: pc.id }, c)).code, 200, "now on a team");
  // switching to solo clears the teams
  assert.strictEqual((await call("/api/lab/contest/edit", { id: cid, mode: "solo" }, k)).j.contest.teams, undefined);
  await call("/api/lab/contest/delete", { id: cid }, k);
});

test("contests: set teams: people sign up first, then the person running it makes the teams", async () => {
  const k = await kin(), a = await named("Sign_Anna"), b = await named("Sign_Ben");
  const made = await call("/api/lab/contest/new", { title: "Sign up first", mode: "set" }, k);
  assert.strictEqual(made.code, 200, JSON.stringify(made.j));
  const cid = made.j.contest.id, signup = (key, on) => call("/api/lab/contest/signup", { id: cid, on }, key);
  assert.strictEqual((await signup(undefined, true)).code, 401);
  const up = await signup(a, true);
  assert.strictEqual(up.code, 200, JSON.stringify(up.j));
  assert.strictEqual(up.j.contest.signedUp, true);
  assert.strictEqual((await signup(a, true)).j.contest.signups, 1, "once each");
  await signup(b, true);
  const pa = (await make(a, { title: "A" })).j.program;
  assert.strictEqual((await call("/api/lab/contest/enter", { id: cid, pid: pa.id }, a)).code, 403, "no team yet");
  // sign-up closes; the teams are made from who signed up
  await call("/api/lab/contest/edit", { id: cid, closed: true }, k);
  assert.strictEqual((await signup(await named("Sign_Late"), true)).code, 403, "closed");
  const set = await call("/api/lab/contest/edit", { id: cid, teams: [{ name: "Red", members: ["Sign_Anna"] }, { name: "Blue", members: ["Sign_Ben"] }] }, k);
  assert.strictEqual(set.code, 200, JSON.stringify(set.j));
  assert.deepStrictEqual(set.j.contest.people.map((p) => p.name), ["Sign_Anna", "Sign_Ben"]);
  const notes = (await call("/api/lab/notes", undefined, a)).j.notes;
  assert.ok(notes.some((n) => n.kind === "contest" && /put you on team Red/.test(n.text)), "told");
  const en = await call("/api/lab/contest/enter", { id: cid, pid: pa.id }, a);
  assert.strictEqual(en.code, 200, "on a team, so they can still enter: " + JSON.stringify(en.j));
  assert.strictEqual(en.j.contest.programs[0].team, "Red");
  // leaving takes you off the team and your entry out
  const left = await signup(a, false);
  assert.strictEqual(left.j.contest.programs.length, 0);
  assert.deepStrictEqual(left.j.contest.teams[0].members, []);
  assert.strictEqual(left.j.contest.signups, 1);
  await call("/api/lab/contest/delete", { id: cid }, k);
});

// ---------------- [2026-12-20] devs vote on comments as often as they like ----------------
test("comment votes: a player has one; Digits and Kineto (devs) add as many as they like; programs stay one each", async () => {
  const k = await kin(), a = await named("MV_Author"), b = await named("MV_Player");
  const p = (await make(a, { title: "Multi vote" })).j.program;
  const cm = (await call("/api/lab/comment", { id: p.id, text: "A comment to vote on" }, a)).j.comment;
  for (let i = 0; i < 3; i++) assert.strictEqual((await call("/api/lab/comment/vote", { id: p.id, cid: cm.id, v: 1 }, b)).j.score, 1, "a player counts once");
  const d1 = await call("/api/lab/comment/vote", { id: p.id, cid: cm.id, v: 1 }, k);
  const d2 = await call("/api/lab/comment/vote", { id: p.id, cid: cm.id, v: 1 }, k);
  assert.strictEqual(d2.j.score, 3, "1 + 2 from the dev");
  assert.strictEqual(d2.j.myVote, 2);
  assert.strictEqual((await call("/api/lab/comment/vote", { id: p.id, cid: cm.id, v: -1 }, k)).j.score, 2);
  const list = (await call("/api/lab/comments?id=" + p.id, undefined, k)).j;
  assert.strictEqual(list.multiVote, true, "the page is told");
  assert.strictEqual((await call("/api/lab/comments?id=" + p.id, undefined, b)).j.multiVote, undefined);
  assert.strictEqual((await call("/api/lab/comment/vote", { id: p.id, cid: cm.id, v: 0 }, k)).j.score, 1, "0 takes the dev's votes back");
  // a program: one vote each, dev or not
  assert.strictEqual((await call("/api/lab/vote", { id: p.id, on: true }, k)).code, 200);
  assert.strictEqual((await call("/api/lab/vote", { id: p.id, on: true }, k)).j.votes, 1, "still one");
});

test("tags and languages: #words in a description are tags; the lists and search can be narrowed by tag and language", async () => {
  const k = await named("Lab_Tagger");
  const a = (await make(k, { title: "Zebra hop", description: "A #Games one. Also #retro-fun, colour #ff8800 and a link https://x.test/#top" })).j.program;
  const b = (await make(k, { title: "Zebra text", format: "py", files: { py: "print(1)\n" }, description: "#games" })).j.program;
  assert.deepStrictEqual(a.tags, ["games", "retro-fun"]);
  const ids = async (q) => (await call("/api/lab/" + q)).j.programs.map((p) => p.id);
  const only = async (q) => (await ids(q)).filter((x) => x === a.id || x === b.id).sort();
  assert.deepStrictEqual(await only("search?q=zebra"), [a.id, b.id].sort());
  assert.deepStrictEqual(await only("search?q=zebra&tag=retro-fun"), [a.id]);
  assert.deepStrictEqual(await only("search?q=zebra&tag=%23games"), [a.id, b.id].sort());
  assert.deepStrictEqual(await only("search?q=zebra&f=py"), [b.id]);
  assert.deepStrictEqual(await only("search?q=zebra&f=pjs,py,nonsense"), [a.id, b.id].sort());
  assert.deepStrictEqual(await ids("list?sort=recent&tag=nothing-has-this"), []);
});

// [2026-12-23] your own comments, for the history on your profile
test("comment history: yours, newest first; not deleted ones, not on hidden programs, only your own", async () => {
  const a = await named("MC_Author"), b = await named("MC_Writer");
  const p = (await make(a, { title: "Commented on" })).j.program;
  const one = (await call("/api/lab/comment", { id: p.id, text: "First thing I said" }, b)).j.comment;
  const two = (await call("/api/lab/comment", { id: p.id, text: "Second thing I said" }, b)).j.comment;
  await call("/api/lab/comment", { id: p.id, text: "Somebody else" }, a);
  let r = await call("/api/lab/mycomments", undefined, b);
  assert.strictEqual(r.code, 200);
  assert.deepStrictEqual(r.j.comments.map((c) => c.text).sort(), ["First thing I said", "Second thing I said"]);
  assert.strictEqual(r.j.comments[0].title, "Commented on");
  await call("/api/lab/comment/delete", { id: p.id, cid: one.id }, b);
  r = await call("/api/lab/mycomments", undefined, b);
  assert.deepStrictEqual(r.j.comments.map((c) => c.cid), [two.id]);
  assert.strictEqual((await call("/api/lab/mycomments", undefined, null)).code, 401);
});

// [2026-12-27] Profile History (for everyone) and your chat page (only yours): comments, replies, questions, votes
test("profile numbers: comments, replies, questions and votes, only on programs in the lists; the chat list by kind and votes", async () => {
  const a = await named("PH_Maker"), b = await named("PH_Talker"), f = await named("PH_Fan");
  const p = (await make(a, { title: "Talked about" })).j.program, h = (await make(a, { title: "Secret one", hidden: true })).j.program;
  const tip = (await call("/api/lab/comment", { id: p.id, text: "Nice work on this" }, b)).j.comment;
  const q = (await call("/api/lab/comment", { id: p.id, text: "How does the jump work?", kind: "q" }, b)).j.comment;
  const ownQ = (await call("/api/lab/comment", { id: p.id, text: "Any ideas for level two?", kind: "q" }, a)).j.comment;
  await call("/api/lab/comment", { id: p.id, text: "Thanks a lot", re: tip.id }, a);
  const ans = (await call("/api/lab/comment", { id: p.id, text: "Maybe a lava level", re: ownQ.id }, b)).j.comment;
  await call("/api/lab/comment", { id: h.id, text: "On the hidden one" }, b);
  assert.strictEqual((await call("/api/lab/vote", { id: p.id, on: true }, f)).code, 200);
  assert.strictEqual((await call("/api/lab/vote", { id: h.id, on: true }, f)).code, 200);
  await call("/api/lab/comment/vote", { id: p.id, cid: tip.id, v: 1 }, f);
  const sb = (await call("/api/lab/profile?id=" + p.author.id)).j.profile;
  assert.deepStrictEqual(sb.stats, { comments: 0, replies: 1, questions: 1, votes: 2 }, "the maker: one reply, one question, two votes (the hidden program's counts too)");
  assert.strictEqual(sb.programs, 2, "the hidden one counts");
  const talker = (await call("/api/lab/profile?name=PH_Talker")).j.profile;
  assert.deepStrictEqual(talker.stats, { comments: 1, replies: 1, questions: 1, votes: 0 }, "the talker: the comment on the hidden program doesn't count");
  // the chat list: yours, one kind at a time, newest or most votes first
  let r = await call("/api/lab/mycomments?kind=comments", undefined, b);
  assert.deepStrictEqual(r.j.comments.map((c) => [c.kind, c.text]), [["comment", "Nice work on this"]]);
  r = await call("/api/lab/mycomments?kind=questions", undefined, b);
  assert.deepStrictEqual(r.j.comments.map((c) => c.cid), [q.id]);
  r = await call("/api/lab/mycomments?kind=replies", undefined, b);
  assert.deepStrictEqual(r.j.comments.map((c) => [c.cid, !!c.answer, !!c.reply]), [[ans.id, true, true]], "a reply to a question is an answer");
  r = await call("/api/lab/mycomments", undefined, b);
  assert.strictEqual(r.j.total, 3, "all three kinds, and not the one on the hidden program");
  r = await call("/api/lab/mycomments?sort=votes", undefined, b);
  assert.strictEqual(r.j.comments[0].cid, tip.id, "most votes first");
});

// [2026-12-29] devs and helpers can read somebody else's
test("chat activity: staff can ask for anybody's, others can't", async () => {
  const a = await named("SC_Maker"), b = await named("SC_Talker");
  const p = (await make(a, { title: "Watched" })).j.program;
  const c = (await call("/api/lab/comment", { id: p.id, text: "Something to look at" }, b)).j.comment;
  const bid = (await call("/api/lab/profile?name=SC_Talker")).j.profile.id;
  assert.strictEqual((await call("/api/lab/mycomments?id=" + bid, undefined, a)).code, 403);
  assert.strictEqual((await call("/api/lab/mycomments?id=" + bid)).code, 401);
  const kk = await kin(), hk = await named("SC_Helper");
  assert.strictEqual((await call("/api/admin/helper", { name: "SC_Helper", on: true }, kk)).code, 200);
  for (const k of [kk, hk]) assert.deepStrictEqual((await call("/api/lab/mycomments?id=" + bid, undefined, k)).j.comments.map((x) => x.cid), [c.id]);
});

// [2026-12-30] the PC check's flag becomes one report
test("pc picture check: a flag makes one automatic report; unknown programs are refused", async () => {
  const a = await named("PC_Maker");
  const p = (await make(a, { title: "Drawn thing" })).j.program;
  assert.strictEqual(await S.LAB.pcFlag("nopenopenope", "x"), false);
  S.LAB.index().programs[p.id].th = 1;
  assert.strictEqual(await S.LAB.pcFlag(p.id, "bullying: <b>mean words</b>"), true);
  await S.LAB.pcFlag(p.id, "again");
  assert.strictEqual(S.LAB.index().programs[p.id].mod.auto, true); // hidden until a moderator decides
  const got = Object.values(S.LAB.reports().p).filter((r) => r.pid === p.id);
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].reason, "picture");
  assert.ok(!/[<>]/.test(got[0].note));
});

// [2026-12-31] a dismissed picture isn't flagged again until it changes
test("pc picture check: a dismissed thumbnail isn't flagged again, a new one is", async () => {
  const p = (await make(await named("PC_Twice"), { title: "Board" })).j.program;
  const dir = path.join(process.env.DATA_DIR, "lab", "t", p.id.slice(0, 2)), jpg = path.join(dir, p.id + ".jpg");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(jpg, "first picture");
  S.LAB.index().programs[p.id].th = 1;
  const open = () => Object.values(S.LAB.reports().p).filter((r) => r.pid === p.id && r.state === "open");
  assert.strictEqual(await S.LAB.pcFlag(p.id, "words"), true);
  assert.strictEqual((await call("/api/admin/lab/report", { id: open()[0].id, action: "dismiss" }, await kin())).code, 200);
  assert.strictEqual(await S.LAB.pcFlag(p.id, "words"), true);
  assert.strictEqual(open().length, 0);
  assert.ok(!S.LAB.index().programs[p.id].mod);
  fs.writeFileSync(jpg, "another picture");
  await S.LAB.pcFlag(p.id, "words");
  assert.strictEqual(open().length, 1);
});

// [2026-12-30] raid lockdown
test("lockdown closes sign-ups and lets only trusted accounts post, now or later", async () => {
  const trusted = await named("Lock_Trusted"), old = await named("Lock_Old"), young = await named("Lock_Young", true), host = await named("Lock_Host");
  await make(trusted, { title: "First one" });
  await make(trusted, { title: "Second one", files: { js: "rect(1, 2, 3, 4);" } });
  const home = (await make(host, { title: "Talk here" })).j.program.id;
  const write = async (n) => assert.strictEqual((await call("/api/lab/comment", { id: home, text: "Nice work number " + n }, trusted)).code, 200);
  await write(1);
  await write(2);
  const staff = await named("Lock_Staff");
  Object.values(S.DB.players.list).find((x) => x.lc === "lock_staff").helper = true;
  const say = (key) => call("/api/lab/comment", { id: "x", text: "hi" }, key);
  const set = (hours) => call("/api/admin/lockdown", { hours }, staff);
  const signup = () => call("/api/name", { name: "Lock_Raider", pass: PW }, undefined, undefined, "10.9.9.9");
  assert.notStrictEqual((await call("/api/admin/lockdown", { hours: 1 }, old)).code, 200); // staff only
  assert.ok((await set(1)).j.until > Date.now());
  const no = await signup();
  assert.strictEqual(no.code, 503);
  assert.strictEqual(no.j.error, "Sorry, sign ups are closed right now.");
  for (const key of [young, old]) assert.strictEqual((await say(key)).j.error, "Sorry, you can't post right now.");
  assert.strictEqual((await say(trusted)).code, 503); // 2 programs, but only 2 comments
  await set(0);
  await write(3);
  await set(1);
  assert.notStrictEqual((await say(trusted)).code, 503);
  assert.notStrictEqual((await say(staff)).code, 503);
  assert.notStrictEqual((await call("/api/lab/vote", { id: "x" }, young)).code, 503);
  assert.strictEqual((await call("/api/lab/docs/submit", { id: "x" }, young)).code, 503);
  assert.strictEqual((await call("/api/name", { name: "Lock_Renamed", mode: "rename" }, young)).code, 403);
  assert.strictEqual(Object.values(S.DB.players.list).some((x) => x.lc === "lock_renamed"), false);
  // 5 leaderboard spots: everything
  const player = Object.values(S.DB.players.list).find((x) => x.lc === "lock_old");
  for (const b of ["gp-1", "gp-2", "gp-3", "gp-4", "gp-5"]) (S.DB.boards[b] = S.DB.boards[b] || {})[player.id] = [100, Date.now()];
  assert.notStrictEqual((await say(old)).code, 503);
  assert.notStrictEqual((await call("/api/lab/create", { title: "x" }, old)).code, 503);
  delete S.DB.boards["gp-5"][player.id]; // 4 aren't enough
  assert.strictEqual((await say(old)).code, 503);
  await set(0);
  assert.notStrictEqual((await say(young)).code, 503);
  // set for later: nothing is stopped yet
  S.adminCmd("/lockdown", { from: Date.now() + 3600000, until: Date.now() + 7200000 }, () => "", true, "test");
  assert.ok((await call("/api/admin/lockdown", {}, staff)).j.from > Date.now());
  assert.notStrictEqual((await say(young)).code, 503);
  await set(0);
});

// [2026-12-30] our own links and party invites stay in comments
test("comments keep links to our games and party invites, and nothing else", async () => {
  const a = await named("Link_Poster");
  const id = (await make(a, { title: "Party here" })).j.program.id;
  let n = 0;
  const said = async (text) => {
    const r = await call("/api/lab/comment", { id, text: text + " #" + ++n }, a);
    assert.strictEqual(r.code, 200, JSON.stringify(r.j));
    const list = (await call("/api/lab/comments?id=" + id, undefined, a)).j.comments;
    return list.map((c) => c.text).find((t) => t.endsWith(" #" + n)).replace(/ #\d+$/, "");
  };
  assert.strictEqual(await said("join https://digitsandkineto.com/dash-parkour/?party=Ab12Cd."), "join https://digitsandkineto.com/dash-parkour/?party=Ab12Cd.");
  assert.strictEqual(await said("digitsandkineto.com/maze-man-2 is fun"), "https://digitsandkineto.com/maze-man-2/ is fun");
  for (const bad of ["https://digitsandkineto.com.evil.com/x", "https://evildigitsandkineto.com/", "https://digitsandkineto.com/some-words-here", "https://digitsandkineto.com/dash-parkour/?name=me", "https://digitsandkineto.com/admin/", "hello www.example.com"])
    assert.ok((await said(bad)).includes("#"), bad);
});

test("a subpage whose program is hidden shows to everyone (a hidden program opens with its link)", async () => {
  const a = await named("SubHid_Owner"), v = await named("SubHid_Visitor");
  const h = (await make(a, { title: "Secret dev log", hidden: true })).j.program;
  assert.strictEqual((await call("/api/lab/sub/new", { pid: h.id }, a)).code, 200);
  for (const k of [a, v, undefined]) {
    const pr = (await call("/api/lab/profile?name=SubHid_Owner", undefined, k)).j.profile;
    assert.ok(pr.sub && pr.sub.program && pr.sub.program.id === h.id && pr.sub.program.hidden);
  }
});

// [2026-12-23] whoever had something taken down is told, with what was typed; a friend request is a notice too
test("notices: something hidden is told with the reason, until closed", async () => {
  const a = await named("NT_Author"), r = await named("NT_Reporter"), k = await kin();
  const p = (await make(a, { title: "Told about" })).j.program;
  await call("/api/lab/report", { id: p.id, reason: "inappropriate" }, r);
  const e = (await call("/api/admin/lab/reports", {}, k)).j.programs.find((x) => x.pid === p.id);
  assert.strictEqual((await call("/api/admin/lab/report", { id: e.id, action: "hide", why: "Rude picture" }, k)).code, 200);
  let me = (await call("/api/social/poll", undefined, a)).j;
  assert.strictEqual(me.notices.length, 1);
  assert.match(me.notices[0].text, /Told about.*hidden/);
  assert.strictEqual(me.notices[0].why, "Rude picture");
  const n = (await call("/api/lab/notes", undefined, a)).j.notes.find((x) => x.kind === "mod");
  assert.match(n.text, /Why: Rude picture$/);
  assert.strictEqual(n.from.name, "D&K team");
  assert.strictEqual((await call("/api/notices/seen", { id: me.notices[0].id }, a)).code, 200);
  assert.strictEqual((await call("/api/social/poll", undefined, a)).j.notices, undefined);
});

test("an account's first day: 256 KB a program, 1 MB in all; a big spin-off is fine; older accounts aren't held", async () => {
  const code = (bytes) => ({ js: "//" + "x".repeat(bytes - 3) + "\n" });
  const old = await named("Day_Old");
  const big = await make(old, { files: code(600 * 1024) });
  assert.strictEqual(big.code, 200, JSON.stringify(big.j.error));
  const k = await named("Day_One", true);
  const no = await make(k, { files: code(L.NEW_PROGRAM_MAX + 1) });
  assert.strictEqual(no.code, 403);
  assert.match(no.j.error, /first day.*256 KB/);
  const spin = await call("/api/lab/spinoff", { id: big.j.program.id, title: "Mine now" }, k);
  assert.strictEqual(spin.code, 200, "a copy of someone's big program: " + JSON.stringify(spin.j.error));
  const small = await make(k);
  const grow = await save(k, { id: small.j.program.id, v: 1, files: code(L.NEW_PROGRAM_MAX + 1) });
  assert.strictEqual(grow.code, 403, "nor by saving");
  // (a second account: the tests before this one have the server in its slow-down, with halved limits)
  const k2 = await named("Day_Total", true);
  for (let i = 0; i < 4; i++) assert.strictEqual((await make(k2, { files: code(250 * 1024) })).code, 200, "program " + (i + 1));
  const full = await make(k2, { files: code(100 * 1024) });
  assert.strictEqual(full.code, 403, full.j.error);
  assert.match(full.j.error, /add up to 1 MB/);
});

test("a deleted account's programs can't be opened by anyone, and come back with it", async () => {
  const k = await named("Going_Away"), other = await named("Staying");
  const pid = (await make(k)).j.program.id;
  const spin = (await call("/api/lab/spinoff", { id: pid, title: "A copy" }, other)).j.program.id;
  const p = Object.values(S.DB.players.list).find((x) => x.lc === "going_away");
  delete S.DB.players.list[p.id]; // (as a delete or a ban leaves it)
  assert.strictEqual((await get(pid)).code, 404);
  assert.strictEqual((await get(pid, await kin())).code, 404, "staff too");
  assert.strictEqual((await call("/api/lab/comments?id=" + pid)).code, 404);
  assert.deepStrictEqual((await call("/api/lab/cards?ids=" + pid)).j.cards, {});
  assert.strictEqual((await call("/api/lab/spinoff", { id: pid }, other)).code, 404);
  assert.strictEqual((await call("/api/lab/vote", { id: pid, on: true }, other)).code, 404);
  assert.strictEqual((await get(spin)).j.program.parent.gone, true);
  S.DB.players.list[p.id] = p;
  assert.strictEqual((await get(pid)).code, 200);
});

test("comments: the same one again is refused, here or on many programs; who voted is for Digits and Kineto", async () => {
  const owner = await named("Rep_Owner"), k = await named("Rep_Talker");
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await make(owner, { title: "Rep " + i })).j.program.id);
  const say = (id, text) => call("/api/lab/comment", { id, text }, k);
  assert.strictEqual((await say(ids[0], "Vote for mine!")).code, 200);
  assert.strictEqual((await say(ids[0], "  vote FOR mine ")).code, 429, "same place, same words");
  assert.strictEqual((await say(ids[0], "Something else")).code, 200);
  assert.strictEqual((await say(ids[1], "Vote for mine!")).code, 200);
  assert.strictEqual((await say(ids[2], "Vote for mine!")).code, 200);
  assert.strictEqual((await say(ids[3], "Vote for mine!")).code, 429, "a fourth place");
  assert.strictEqual((await call("/api/lab/vote", { id: ids[0], on: true }, k)).code, 200);
  const r = await call("/api/admin/votes", { name: "rep_owner" }, await kin());
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.programs[0].voters[0].name, "Rep_Talker");
  assert.strictEqual((await call("/api/admin/votes", { name: "rep_owner" }, k)).code, 403);
});

test("a deleted or banned account's votes and subscriptions go; a restore brings a deleted one's back; old leftovers are swept", async () => {
  const owner = await named("Gone_Owner"), a = await named("Gone_Alt"), b = await named("Gone_Bad"), k = await kin();
  const id = (await make(owner, { title: "Voted on" })).j.program.id;
  const cm = (await call("/api/lab/comment", { id, text: "mine to vote on" }, owner)).j.comment;
  for (const who of [a, b]) {
    assert.strictEqual((await call("/api/lab/vote", { id, on: true }, who)).code, 200);
    assert.strictEqual((await call("/api/lab/comment/vote", { id, cid: cm.id, v: 1 }, who)).code, 200);
  }
  const idOf = (n) => Object.values(S.DB.players.list).find((p) => p.name === n).id;
  const bad = idOf("Gone_Bad"), alt = idOf("Gone_Alt");
  const count = () => S.LAB.index().programs[id].votes;
  assert.strictEqual(count(), 2);
  assert.strictEqual((await call("/api/admin/ban", { name: "Gone_Bad" }, k)).code, 200);
  assert.strictEqual(count(), 1);
  assert.ok(!(bad in S.LAB.votes()[id]));
  // (deleted: on the Account page)
  assert.strictEqual((await call("/api/delete", { name: "Gone_Alt", pass: PW, confirm: "DELETE" }, a)).code, 200);
  assert.strictEqual(count(), 0);
  assert.strictEqual((await call("/api/admin/undelete", { name: "Gone_Alt" }, k)).code, 200);
  assert.strictEqual(count(), 1);
  assert.ok(alt in S.LAB.votes()[id]);
  // a leftover from before: the account is gone, its vote isn't
  S.LAB.votes()[id][bad] = Date.now();
  assert.ok(S.goneSweep() >= 1);
  assert.deepStrictEqual(Object.keys(S.LAB.votes()[id]).map(Number), [alt]);
});

test("media: uploads wait for a moderator; only known types; the owner deletes; files of a gone account stop", async () => {
  const u = await named("Media_Up"), k = await kin();
  const up = async (buf, key, name) => {
    const r = await fetch(base + "/api/lab/media?name=" + encodeURIComponent(name || "a.png"), { method: "POST", headers: { Origin: "https://digitsandkineto.com", "X-DK-Key": key, "Content-Type": "application/octet-stream", "CF-Connecting-IP": "10.9.3.3" }, body: buf });
    return { code: r.status, j: await r.json() };
  };
  const png = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(64, 1)]);
  assert.strictEqual((await up(Buffer.from("<svg onload=alert(1)></svg>....."), u)).code, 400);
  const a = await up(png, u);
  assert.strictEqual(a.code, 200, JSON.stringify(a.j));
  assert.strictEqual(a.j.file.state, "wait");
  const pub = base + "/api/lab/media/" + a.j.file.file;
  assert.strictEqual((await fetch(pub)).status, 404, "not before a check");
  const list = (await call("/api/admin/lab/assets", {}, k)).j;
  const e = list.waiting.find((x) => x.url === "dk-media:" + a.j.file.mid);
  assert.ok(e, JSON.stringify(list));
  assert.strictEqual((await fetch(base + "/api" + e.look)).status, 200, "a moderator's private look");
  assert.strictEqual((await call("/api/admin/lab/asset", { url: e.url, state: "ok" }, u)).code, 403);
  const d = await call("/api/admin/lab/asset", { url: e.url, state: "ok" }, k);
  assert.strictEqual(d.code, 200, JSON.stringify(d.j));
  const got = await fetch(pub, { headers: { Range: "bytes=0-7" } });
  assert.strictEqual(got.status, 206);
  assert.strictEqual(got.headers.get("content-type"), "image/png");
  assert.strictEqual(got.headers.get("access-control-allow-origin"), "*");
  assert.strictEqual((await call("/api/lab/media", undefined, u)).j.files.length, 1);
  assert.strictEqual((await call("/api/lab/media/delete", { mid: a.j.file.mid }, k)).code, 404, "only its owner");
  assert.strictEqual((await call("/api/lab/media/delete", { mid: a.j.file.mid }, u)).code, 200);
  assert.strictEqual((await fetch(pub)).status, 404);
});

// ---------------- [2026-12-25] "fonts" in titles ----------------
test("titles in look-alike \"fonts\" are filtered; letters the filter can't read make an automatic report", async () => {
  const k = await named("Font_Maker");
  const rot = (x) => x.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97));
  const bold = (x) => Array.from(x).map((c) => String.fromCodePoint(0x1d41a + c.charCodeAt(0) - 97)).join("");
  const bad = bold(rot("shpx")); // (a word on the list, in bold "font")
  const p = (await make(k, { title: "My " + bad + " game", description: Array.from(rot("fuvg")).map((c) => String.fromCharCode(0xff41 + c.charCodeAt(0) - 97)).join("") })).j.program;
  assert.ok(!p.title.includes(bad) && p.title.includes("#"), "hidden: " + p.title);
  assert.ok(p.description.includes("#"), "the description too: " + p.description);
  const idx = S.LAB.index().programs[p.id];
  assert.ok(idx.raw && idx.raw.title.includes(bad), "as typed, for moderators");
  assert.ok(!(await call("/api/admin/lab/reports", {}, await kin())).j.programs.some((x) => x.pid === p.id), "readable letters: no report");
  // look-alikes from another alphabet: shown as typed, and a moderator is asked to look
  NOTES.length = 0;
  const q = (await make(k, { title: "ᏟᎻᎬᎡᎾᏦᎬᎬ" })).j.program;
  assert.strictEqual(q.title, "ᏟᎻᎬᎡᎾᏦᎬᎬ");
  let rs = (await call("/api/admin/lab/reports", {}, await kin())).j.programs.filter((x) => x.pid === q.id);
  assert.strictEqual(rs.length, 1);
  assert.strictEqual(rs[0].reasonText, "Unusual letters (automatic)");
  assert.strictEqual(rs[0].by, "Code Lab");
  assert.ok(rs[0].auto && rs[0].state === "open");
  await new Promise((done) => setTimeout(done, 150));
  assert.ok(NOTES.some((x) => /Unusual letters/.test(x.title) && /labreport=/.test(x.click)), "a phone notice");
  // one open at a time; a save that doesn't change the title adds none
  await save(k, { id: q.id, v: 1, title: "ᏟᎻᎬᎡᎾ" });
  await save(k, { id: q.id, v: 2, files: { js: "rect(1, 1, 5, 5);\n" } });
  rs = (await call("/api/admin/lab/reports", {}, await kin())).j.programs.filter((x) => x.pid === q.id);
  assert.strictEqual(rs.length, 1);
  // the snapshot opens like a person's report
  assert.ok((await call("/api/admin/lab/snapshot", { id: rs[0].id }, await kin())).j.files);
  // Russian and Greek titles are fine; a word mixing them with English letters is flagged
  const ru = (await make(k, { title: "Игра про кота" })).j.program, mix = (await make(k, { title: "hеllo wоrld" })).j.program;
  const all = (await call("/api/admin/lab/reports", {}, await kin())).j.programs;
  assert.ok(!all.some((x) => x.pid === ru.id));
  assert.ok(all.some((x) => x.pid === mix.id && x.reason === "letters"));
});

test("Learn lessons: Tips & Thanks without a program; only the course's lessons, and only comments", async () => {
  const ak = await named("LearnAnn"), bk = await named("LearnBo");
  const c1 = await call("/api/lab/comment", { id: "learn-snowman", text: "Thanks, this one was fun" }, ak);
  assert.strictEqual(c1.code, 200);
  assert.strictEqual((await call("/api/lab/comment", { id: "learn-snowman", text: "Agreed!", re: c1.j.comment.id }, bk)).code, 200);
  const all = (await call("/api/lab/comments?id=learn-snowman")).j.comments;
  assert.strictEqual(all.length, 1);
  assert.strictEqual(all[0].replies.length, 1);
  assert.strictEqual((await call("/api/lab/comment", { id: "learn-nothing", text: "hi" }, ak)).code, 404);
  assert.strictEqual((await call("/api/lab/vote", { id: "learn-snowman", on: true }, ak)).code, 404);
  assert.strictEqual((await call("/api/lab/comments/lock", { id: "learn-snowman", lock: true }, ak)).code, 403);
});

test("four reputable reports hide a program until a moderator looks (one without a reason counts half); new, programless or copied ones don't count", async () => {
  const author = await named("Auto_Author"), g = await kin();
  const p = (await make(author, { title: "Rude one" })).j.program;
  let n = 0;
  const reporter = async (name, programs, fresh) => {
    const k = await named(name, fresh);
    for (let i = 0; i < programs; i++) assert.strictEqual((await make(k, { files: { js: "ellipse(" + (++n) + ", 2, 3, 3);\n" } })).code, 200);
    return k;
  };
  const report = (k, note) => call("/api/lab/report", { id: p.id, reason: "inappropriate", note }, k);
  const hidden = async () => !!(await get(p.id, author)).j.program.modHidden;
  const a = await reporter("Rep_A", 2), b = await reporter("Rep_B", 2), c = await reporter("Rep_C", 2);
  await report(a, "It is rude"); await report(b, "Drawn nudity"); await report(c, "Bad words in it");
  assert.strictEqual(await hidden(), false, "three aren't enough");
  await report(await reporter("Rep_New", 2, true), "A brand new account says so");
  await report(await reporter("Rep_One", 1), "Only one program of mine");
  await report(await reporter("Rep_Same", 2), "it is RUDE!!");
  await report(await reporter("Rep_NewBlank", 2, true), "");
  assert.strictEqual(await hidden(), false, "none of those count");
  // (no reason given: half each, with the same account and device rules)
  const acct = (name) => Object.values(S.DB.players.list).find((x) => x.lc === name.toLowerCase());
  const e = await reporter("Rep_Blank", 2);
  acct("Rep_Blank").seen = { "device-blank": Date.now() };
  await report(e, "");
  assert.strictEqual(await hidden(), false, "three and a half");
  const twin = await reporter("Rep_Twin", 2);
  acct("Rep_Twin").seen = { "device-blank": Date.now() };
  await report(twin, "");
  assert.strictEqual(await hidden(), false, "the same device counts once");
  await report(await reporter("Rep_Blank2", 2), "   ");
  assert.strictEqual(await hidden(), true);
  // (while it waits, only its owner and the staff can open it)
  assert.strictEqual((await get(p.id, a)).code, 404);
  assert.strictEqual((await get(p.id)).code, 404);
  assert.strictEqual((await get(p.id, g)).code, 200);
  assert.ok((await get(p.id, author)).j.program.waiting);
  const list = (await call("/api/admin/lab/reports", {}, g)).j.programs.filter((r) => r.pid === p.id);
  assert.ok(list.every((r) => r.state === "open"), "still waiting for a moderator");
  // dismissed: shown again, and that version isn't hidden by reports again
  assert.strictEqual((await call("/api/admin/lab/report", { id: list[0].id, action: "dismiss" }, g)).code, 200);
  assert.strictEqual(await hidden(), false);
  assert.strictEqual((await get(p.id, a)).code, 200, "opens for anyone again");
  for (const [i, k] of [a, b, c].entries()) await report(k, "again " + i);
  await report(await reporter("Rep_E", 2), "one more");
  assert.strictEqual(await hidden(), false);
});

test("a new account's program with a lot of data in its code waits for a moderator; Dismiss lets that data through", async () => {
  const PIX = require("./scores-lab-pasted");
  const b64 = crypto.randomBytes(4000).toString("base64");
  const pixels = Array.from({ length: 80 }, (_, i) => '  "' + ".".repeat(i % 40) + "x".repeat(50) + ".".repeat(40 - (i % 40)) + '",').join("\n");
  const words = "var words = [" + Array.from({ length: 900 }, (_, i) => '"' + ["apple", "house", "train", "piano", "melon", "tiger", "cloud", "river"][i % 8] + "\"").join(",") + "];";
  const links = "var pics = [" + Array.from({ length: 80 }, (_, i) => '"https://example.com/pictures/picture-number-' + i + '.png"').join(",\n") + "];";
  const nums = "var px = [" + Array.from({ length: 3000 }, (_, i) => (i * 37) % 256).join(",") + "];";
  // (what counts: base64, pixel rows, number lists, a made-up alphabet; not words, links or ordinary code)
  assert.ok(PIX.data({ js: 'var img = "data:image/png;base64,' + b64 + '";' }));
  assert.ok(PIX.data({ js: "var art = [\n" + pixels + "\n];" }));
  assert.ok(PIX.data({ js: nums }));
  assert.ok(PIX.data({ html: "<div hidden id=d>" + b64 + "</div>" }), "outside quotes too");
  assert.ok(PIX.data({ js: "var d = '" + Array.from({ length: 3000 }, (_, i) => String.fromCharCode(256 + ((i * 7919) % 200))).join("") + "';" }));
  assert.ok(PIX.data({ js: "var d = [" + b64.match(/.{1,20}/g).map((x) => '"' + x + '"').join("+") + "];" }), "cut into little pieces");
  for (const fine of [words, links, "rect(10, 10, 50, 50);\n".repeat(2000), 'var level = ["#####", "#...#", "#####"];']) assert.strictEqual(PIX.data({ js: fine }), null, fine.slice(0, 40));
  const g = await kin(), other = await named("Data_Other");
  const sv = async (key, id, js) => (await call("/api/lab/save", { id, v: (await get(id, key)).j.program.v, files: { js } }, key)).j;
  const art = 'var img = "data:image/png;base64,' + b64 + '";\nimage(getImage(img), 0, 0);\n';
  // a new account: held, told, reported; only its owner and the staff open it
  const k = await named("Data_New", true);
  const p = (await make(k, { title: "Picture", files: { js: art } })).j.program;
  assert.ok(p.waiting && p.modHidden);
  assert.strictEqual((await get(p.id, other)).code, 404);
  assert.strictEqual((await get(p.id, k)).code, 200);
  assert.strictEqual((await get(p.id, g)).code, 200);
  const rep = (await call("/api/admin/lab/reports", {}, g)).j.programs.find((r) => r.pid === p.id && r.reason === "data");
  assert.ok(rep && rep.auto && rep.state === "open");
  assert.ok((await call("/api/lab/notes", undefined, k)).j.notes.some((n) => n.kind === "mod" && n.pid === p.id));
  assert.strictEqual((await call("/api/lab/hide", { id: p.id, hidden: false }, k)).code, 403, "its owner can't show it");
  // saved again while it waits: the report has the new version
  const v2 = (await sv(k, p.id, art + "// two\n")).program;
  assert.ok(v2.waiting);
  assert.strictEqual((await call("/api/admin/lab/reports", {}, g)).j.programs.find((r) => r.id === rep.id).v, v2.v);
  // dismissed: shown, and the same data isn't held again; new data is
  assert.strictEqual((await call("/api/admin/lab/report", { id: rep.id, action: "dismiss" }, g)).code, 200);
  assert.strictEqual((await get(p.id, other)).code, 200);
  assert.ok(!(await sv(k, p.id, art + "fill(255, 0, 0);\n")).program.hidden);
  assert.ok((await sv(k, p.id, nums)).program.waiting, "different data");
  // a plain program, then data saved into it
  const q = (await make(k, { title: "Plain" })).j.program;
  assert.ok(!q.hidden);
  assert.ok((await sv(k, q.id, art)).program.waiting);
  // an older account, the staff: not held. A new account's unchanged spin-off of a listed program: not held
  const old = (await make(other, { title: "Old art", files: { js: art } })).j.program;
  assert.ok(!old.hidden);
  assert.ok(!(await make(g, { title: "Staff art", files: { js: nums } })).j.program.hidden);
  const s = (await call("/api/lab/spinoff", { id: old.id }, k)).j.program;
  assert.ok(s && !s.hidden);
  assert.ok(!(await sv(k, s.id, art + "// mine\n")).program.hidden, "its data is the listed program's");
});

test("a pasted-in picture gets no thumbnail; explicit titles go to the moderators, look-alike letters too", async () => {
  const PIX = require("./scores-lab-pasted");
  assert.ok(PIX.pasted({ js: "// DK CONVERTER UTILITY [\n" }));
  assert.ok(PIX.pasted({ js: "var a = 'DK CONVER' + 'TER UTILITY';" }));
  assert.ok(!PIX.pasted({ js: "rect(1, 2, 3, 4);" }));
  for (const bad of ["\uff30\uff4f\uff52\uff4e\uff48\uff55\uff42", "Cornhub", "nsfw game"]) assert.ok(PIX.explicit(bad, ""), bad);
  for (const fine of ["Sussex", "Corn hubbub", "Essex farm", "Nudge"]) assert.ok(!PIX.explicit(fine, ""), fine);
  const k = await named("Paste_Owner"), g = await kin();
  const thumb = dataUrl(jpeg(100, 100));
  const p = (await make(k, { title: "Art", thumb, files: { js: "// DK CONVERTER UTILITY [\n" } })).j.program;
  assert.ok((await make(k, { title: "Plain", thumb })).j.program.thumb, "(an ordinary program keeps its thumbnail)");
  assert.strictEqual(p.thumb, undefined);
  assert.strictEqual((await call("/api/lab/thumb?id=" + p.id)).code, 404);
  const q = (await make(k, { title: "Cornhub" })).j.program;
  const list = (await call("/api/admin/lab/reports", {}, g)).j.programs;
  assert.ok(list.some((r) => r.pid === q.id && r.reason === "explicit" && r.auto));
});

test("the team: everyone with the helper role now, for the Contributors page", async () => {
  const g = await kin(), h = await named("Team_Helper");
  const names = async () => (await call("/api/lab/team")).j.helpers.map((x) => x.name);
  assert.ok(!(await names()).includes("Team_Helper"));
  assert.strictEqual((await call("/api/admin/helper", { name: "Team_Helper", on: true }, g)).code, 200);
  const t = (await call("/api/lab/team")).j.helpers.find((x) => x.name === "Team_Helper");
  assert.ok(t && t.role === "helper" && t.id);
  assert.ok(!(await names()).includes("Kineto"), "(the developers have their own section)");
  assert.strictEqual((await call("/api/admin/helper", { name: "Team_Helper", on: false }, g)).code, 200);
  assert.ok(!(await names()).includes("Team_Helper"));
  assert.ok(h);
});

// [2026-12-28] the three dots' quick hide: no report needed, and the admin page can Undo it
test("quick hide: staff hide a program or a comment straight away, and undo it; players can't", async () => {
  const ok = await named("Qh_Owner"), pk = await named("Qh_Player"), hk = await named("Qh_Helper"), dk = await kin();
  Object.values(S.DB.players.list).find((x) => x.name === "Qh_Helper").helper = Date.now();
  const p = (await make(ok)).j.program;
  const cid = (await call("/api/lab/comment", { id: p.id, text: "something to hide" }, pk)).j.comment.id;
  const hide = (body, k) => call("/api/admin/lab/qhide", body, k);
  const shown = async () => (await call("/api/lab/comments?id=" + p.id)).j.comments.length;
  const reports = async () => (await call("/api/admin/lab/reports", {}, dk)).j;
  assert.strictEqual((await hide({ id: p.id }, pk)).code, 403);
  assert.strictEqual((await hide({ id: p.id, cid }, hk)).code, 200);
  assert.strictEqual(await shown(), 0);
  assert.strictEqual((await hide({ id: p.id, cid }, hk)).code, 409);
  const rc = (await reports()).comments.find((x) => x.cid === cid);
  assert.deepStrictEqual([rc.state, rc.quick], ["deleted", true]);
  assert.strictEqual((await call("/api/admin/lab/creport", { id: rc.id, action: "undo" }, hk)).code, 200);
  assert.strictEqual(await shown(), 1);
  assert.strictEqual((await reports()).comments.find((x) => x.id === rc.id).state, "dismissed");
  assert.strictEqual((await hide({ id: p.id }, hk)).code, 200);
  const view = async () => (await call("/api/lab/program?id=" + p.id, undefined, ok)).j.program;
  assert.strictEqual((await view()).modHidden, true);
  const rp = (await reports()).programs.find((x) => x.pid === p.id);
  assert.deepStrictEqual([rp.state, rp.reasonText, rp.quick], ["hidden", "Quick hide", true]);
  assert.strictEqual((await call("/api/admin/lab/report", { id: rp.id, action: "undo" }, hk)).code, 200);
  assert.ok(!(await view()).modHidden);
});
