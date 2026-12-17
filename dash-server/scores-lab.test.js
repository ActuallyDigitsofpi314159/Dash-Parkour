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
process.env.PARTY_ADMIN = ""; // (no party server to kick from)
const S = require("./scores-server");
const L = require("./scores-lab");
const LAB_DIR = path.join(process.env.DATA_DIR, "lab");

let base;
test.before(async () => {
  await new Promise((ok) => S.server.listen(0, "127.0.0.1", ok));
  base = "http://127.0.0.1:" + S.server.address().port + "/scores";
});
test.after(() => { S.server.close(); S.admin.close(); fs.unwatchFile(process.env.ADMINS_FILE); });

// a request as DKScores.call sends it; raw: a body sent as it is (not as JSON)
async function call(p, body, key, raw) {
  if (p === "/api/name" && body && !("email" in body)) body = { ...body, email: "tester@example.com", age: true };
  const h = { "Content-Type": "application/json", Origin: "https://digitsandkineto.com" };
  if (key) h["X-DK-Key"] = key;
  const r = await fetch(base + p, body === undefined && raw === undefined ? { headers: h } : { method: "POST", headers: h, body: raw !== undefined ? raw : JSON.stringify(body) });
  const t = await r.text();
  let j;
  try { j = JSON.parse(t); } catch (e) { j = { notJson: t }; }
  return { code: r.status, j };
}
const PW = "test-pass-1234";
const named = async (name) => (await call("/api/name", { name, pass: PW })).j.key;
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

test("bans: a temp ban can open programs but not make, save, hide or delete; a ban's programs stay, with their author's name", async () => {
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
  assert.strictEqual(g.code, 200, "the program stays");
  assert.strictEqual(g.j.program.author.name, "Lab_Banned", "with the name kept when it was saved");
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
