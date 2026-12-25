"use strict";
// Tests for DK Code Lab on the scores server (scores-lab-docs.js): node --test scores-lab-docs.test.js
// (Their own file: a server of their own, with its own data folder.)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dk-labdocs-test-"));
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
const make = (key, extra) => call("/api/lab/create", { format: "pjs", title: "My program", description: "", files: { js: "rect(10, 10, 50, 50);\n" }, ...extra }, key);
const get = (id, key) => call("/api/lab/program?id=" + id, undefined, key);
const save = (key, body) => call("/api/lab/save", body, key);
const fileOf = (id) => path.join(LAB_DIR, "p", id.slice(0, 2), id + ".lab");
const stamp = (f) => { const s = fs.statSync(f); return s.mtimeMs + ":" + crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"); };
const programFiles = () => fs.readdirSync(path.join(LAB_DIR, "p")).flatMap((d) => fs.readdirSync(path.join(LAB_DIR, "p", d)));
const docs = () => call("/api/lab/docs");
const entry = (id, key) => call("/api/lab/docs/entry?id=" + encodeURIComponent(id), undefined, key);
const submit = (key, e, pid) => call("/api/lab/docs/submit", { entry: e, pid }, key);
const decide = (key, sid, approve, note) => call("/api/lab/docs/decide", { sid, approve, note }, key);

test("docs: CoderGuy's documentation programs are added once (new entries made, blank ones filled, one with docs keeps its own)", () => {
  const zlib = require("zlib");
  const saved = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(LAB_DIR, "docs.json.gz"))));
  const add = require("./scores-lab-docs-add");
  assert.ok(saved.added.includes(add.key));
  assert.strictEqual(add.entries.length, 50);
  for (const x of add.entries) assert.ok(saved.entries[x.lib + "/" + x.name.toLowerCase()], x.name + " is an entry");
  assert.strictEqual(saved.entries["pjs/curvetightness"].pid, "f059bcj36b2a", "a new one");
  assert.strictEqual(saved.entries["pjs/fill"].pid, "2dsj72jb9tq3", "a blank one");
  assert.strictEqual(saved.entries["pjs/ellipse"].pid, "pgm6z7vcz0z1", "one that had docs keeps them");
  assert.strictEqual(saved.entries["pjs/red"].pid, saved.entries["pjs/alpha"].pid, "one program, four entries");
});

test("docs: the entries come from the seed, blank until a program is approved", async () => {
  const r = await docs();
  assert.strictEqual(r.code, 200);
  const e = r.j.entries.find((x) => x.id === "pjs/translate");
  assert.ok(e && e.lib === "pjs" && !e.doc, "translate is there, blank");
  assert.ok(r.j.entries.some((x) => x.id === "pjs/pvector"), "PVector is there");
  assert.deepStrictEqual((await call("/api/lab/docs?lib=p5")).j.entries.filter((x) => x.lib !== "p5"), []);
  assert.strictEqual((await entry("pjs/nope")).code, 404);
});

test("docs: Lua, C++ and C# each have their own blank entries to write", async () => {
  const r = await docs();
  assert.deepStrictEqual(Object.keys(r.j.libs), ["pjs", "p5", "html", "py", "lua", "cpp", "cs"]);
  for (const lib of ["lua", "cpp", "cs"]) {
    const list = (await call("/api/lab/docs?lib=" + lib)).j.entries;
    assert.ok(list.length >= 10, lib + " has entries: " + list.length);
    assert.ok(list.every((x) => x.lib === lib && !x.doc), lib + ": all blank, all its own");
  }
  assert.ok((await entry("lua/print")).j, "an entry opens");
});

test("docs: a submission waits for staff; approving makes it the entry's docs, with a note to its author", async () => {
  const k = await kin(), pk = await named("Docs_Writer"), other = await named("Docs_Other"), hk = await named("Docs_Helper");
  assert.strictEqual((await call("/api/admin/helper", { name: "Docs_Helper", on: true }, k)).code, 200);
  const mine = (await make(pk, { title: "Documentation: ellipse", description: "ellipse(x, y, w, h)" })).j.program;
  const theirs = (await make(other, { title: "Theirs" })).j.program;
  const hid = (await make(pk, { title: "Secret", hidden: true })).j.program;
  const p5p = (await make(pk, { format: "p5", title: "A p5 one" })).j.program;
  assert.strictEqual((await submit(undefined, "pjs/translate", mine.id)).code, 401, "signed in");
  assert.strictEqual((await submit(pk, "pjs/nope", mine.id)).code, 404);
  assert.strictEqual((await submit(pk, "pjs/translate", theirs.id)).code, 403, "your own only");
  assert.strictEqual((await submit(pk, "pjs/translate", hid.id)).code, 400, "not hidden");
  assert.strictEqual((await submit(pk, "pjs/translate", p5p.id)).code, 400, "same library");
  const r = await submit(pk, "pjs/translate", mine.id);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.state, "pending");
  assert.ok(!(await entry("pjs/translate")).j.entry.doc, "still blank");
  const sid = r.j.entry.mine[0].id;
  assert.strictEqual((await decide(pk, sid, true)).code, 403, "players can't approve");
  assert.strictEqual((await call("/api/lab/docs/pending", undefined, pk)).code, 403);
  assert.strictEqual((await call("/api/lab/docs/pending", undefined, hk)).j.pending[0].entryName, "translate");
  assert.strictEqual((await entry("pjs/translate", hk)).j.entry.queue.length, 1, "staff see the queue");
  assert.strictEqual((await entry("pjs/translate", pk)).j.entry.queue, undefined, "players don't");
  const d = await decide(hk, sid, true, "Nice");
  assert.strictEqual(d.code, 200, JSON.stringify(d.j));
  assert.strictEqual(d.j.entry.doc.id, mine.id);
  assert.strictEqual((await entry("pjs/translate")).j.entry.doc.title, "Documentation: ellipse");
  assert.strictEqual((await decide(hk, sid, true)).code, 404, "once");
  const notes = (await call("/api/lab/notes", undefined, pk)).j.notes;
  assert.ok(notes.some((n) => n.kind === "docs" && n.pid === mine.id && /translate/.test(n.text)), "told");
  // hidden later: blank again
  assert.strictEqual((await call("/api/lab/hide", { id: mine.id, hidden: true }, pk)).code, 200);
  assert.ok(!(await entry("pjs/translate")).j.entry.doc);
  assert.strictEqual((await call("/api/lab/hide", { id: mine.id, hidden: false }, pk)).code, 200);
  assert.ok((await entry("pjs/translate")).j.entry.doc);
});

test("docs: turned down, withdrawn, swapped, replaced; staff's own for a blank entry shows at once", async () => {
  const k = await kin(), pk = await named("Docs_Writer2"), hk = await named("Docs_Helper2");
  assert.strictEqual((await call("/api/admin/helper", { name: "Docs_Helper2", on: true }, k)).code, 200);
  const a = (await make(pk, { title: "A" })).j.program, b = (await make(pk, { title: "B" })).j.program;
  let r = await submit(pk, "pjs/rect", a.id);
  assert.strictEqual((await decide(hk, r.j.entry.mine[0].id, false, "Add parameters")).j.entry.doc, undefined);
  assert.strictEqual((await entry("pjs/rect", pk)).j.entry.mine[0].state, "rejected");
  r = await submit(pk, "pjs/rect", a.id);
  r = await submit(pk, "pjs/rect", b.id);
  assert.strictEqual((await entry("pjs/rect", hk)).j.entry.queue.length, 1, "sending again swaps the waiting one");
  const sid = (await entry("pjs/rect", hk)).j.entry.queue[0].id;
  assert.strictEqual((await call("/api/lab/docs/withdraw", { sid }, await named("Docs_Stranger"))).code, 404);
  assert.strictEqual((await call("/api/lab/docs/withdraw", { sid }, pk)).code, 200);
  assert.strictEqual((await entry("pjs/rect", hk)).j.entry.queue.length, 0);
  // a moderator's own, on a blank entry
  const hp = (await make(hk, { title: "Helper's line docs" })).j.program;
  r = await submit(hk, "pjs/scale", hp.id);
  assert.strictEqual(r.j.state, "approved");
  assert.strictEqual(r.j.entry.doc.id, hp.id);
  // on one that has docs, it waits, and another staff member approves it
  const hp2 = (await make(hk, { title: "Better line docs" })).j.program;
  assert.strictEqual((await submit(hk, "pjs/scale", hp2.id)).j.state, "pending");
  const q = (await entry("pjs/scale", hk)).j.entry.queue[0].id;
  assert.strictEqual((await decide(hk, q, true)).code, 403, "not your own");
  assert.strictEqual((await decide(k, q, true)).j.entry.doc.id, hp2.id);
  assert.strictEqual((await call("/api/lab/docs/clear", { entry: "pjs/scale" }, pk)).code, 403);
  assert.ok(!(await call("/api/lab/docs/clear", { entry: "pjs/scale" }, hk)).j.entry.doc, "cleared");
});

test("docs: staff add, rename and remove entries; players can't; banned accounts can't submit", async () => {
  const k = await kin(), pk = await named("Docs_Player3"), hk = await named("Docs_Helper3"), bk = await named("Docs_Banned");
  assert.strictEqual((await call("/api/admin/helper", { name: "Docs_Helper3", on: true }, k)).code, 200);
  assert.strictEqual((await call("/api/lab/docs/entry/new", { lib: "pjs", cat: "Math", name: "Cool thing" }, pk)).code, 403);
  assert.strictEqual((await call("/api/lab/docs/entry/new", { lib: "ruby", cat: "Math", name: "x" }, hk)).code, 400);
  assert.strictEqual((await call("/api/lab/docs/entry/new", { lib: "pjs", cat: "Math", name: "  " }, hk)).code, 400);
  const r = await call("/api/lab/docs/entry/new", { lib: "html", cat: "CSS", name: "border-radius", about: "Round corners" }, hk);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.entry.id, "html/border-radius");
  assert.strictEqual((await call("/api/lab/docs/entry/new", { lib: "html", cat: "CSS", name: "Border radius" }, hk)).code, 400, "the same slug counts as the same entry");
  assert.strictEqual((await call("/api/lab/docs/entry/new", { lib: "html", cat: "CSS", name: "border-radius" }, hk)).code, 400, "no twice");
  assert.strictEqual((await call("/api/lab/docs/entry/edit", { id: "html/border-radius", about: "Rounder" }, hk)).j.entry.about, "Rounder");
  assert.strictEqual((await call("/api/lab/docs/entry/edit", { id: "html/border-radius", about: "x" }, pk)).code, 403);
  // a banned account: stopped before it gets here
  const bp = (await make(bk, { title: "Mine" })).j.program;
  assert.strictEqual((await call("/api/ban", { name: "Docs_Banned" }, k)).code, 200);
  const s = await submit(bk, "pjs/arc", bp.id);
  assert.ok(s.code === 403 || s.code === 401, "banned: " + s.code);
  assert.strictEqual((await call("/api/lab/docs/entry/delete", { id: "html/border-radius" }, pk)).code, 403);
  assert.strictEqual((await call("/api/lab/docs/entry/delete", { id: "html/border-radius" }, hk)).code, 200);
  assert.strictEqual((await entry("html/border-radius")).code, 404);
});

test("docs: kept across a restart, and a program's code stays in its own file", async () => {
  const f = path.join(LAB_DIR, "docs.json.gz");
  assert.ok(fs.existsSync(f));
  const saved = JSON.parse(require("zlib").gunzipSync(fs.readFileSync(f)));
  assert.ok(saved.entries["pjs/translate"].pid, "ellipse's docs program is kept");
  assert.ok(!JSON.stringify(saved).includes("rect(10"), "no source in docs.json.gz");
});

test("docs: repeats waiting are turned down once (the best kept), and blank placeholders are made once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dk-labdocs-dedup-"));
  const zlib = require("zlib");
  const pid = (n) => String(n).padStart(12, "a");
  const prog = (n, votes) => ({ id: pid(n), by: n, title: "P" + n, votes, up: n, at: n });
  const programs = {};
  for (const [n, v] of [[1, 5], [2, 0], [3, 0], [4, 9], [5, 1], [6, 3], [7, 0]]) programs[pid(n)] = prog(n, v);
  programs[pid(8)] = { ...prog(8, 0), hidden: true };
  const sub = (id, entry, n) => ({ id, entry, pid: pid(n), by: n, name: "u" + n, at: 100 + n, state: "pending" });
  const D = {
    entries: {
      "pjs/zzdone": { id: "pjs/zzdone", lib: "pjs", cat: "x", name: "zzdone", about: "", pid: pid(1), appr: { by: 0, at: 1 } },
      "pjs/zzblank": { id: "pjs/zzblank", lib: "pjs", cat: "x", name: "zzblank", about: "" },
      "pjs/zzbetter": { id: "pjs/zzbetter", lib: "pjs", cat: "x", name: "zzbetter", about: "", pid: pid(2), appr: { by: 0, at: 1 } }
    },
    subs: {
      s1: sub("s1", "pjs/zzdone", 3),                                  // repeat for one that has good docs: turned down
      s2: sub("s2", "pjs/zzblank", 5), s3: sub("s3", "pjs/zzblank", 6), s4: sub("s4", "pjs/zzblank", 7), // 6 has the most hearts
      s5: sub("s5", "pjs/zzbetter", 4),                                // 9 hearts beats the 0 it has: becomes the docs
      s6: sub("s6", "pjs/zzblank", 8)                                  // hidden: withdrawn
    }
  };
  fs.writeFileSync(path.join(dir, "docs.json.gz"), zlib.gzipSync(Buffer.from(JSON.stringify(D))));
  const told = [];
  const open = () => require("./scores-lab-docs").open({ dir, now: () => 1000, log: () => {}, I: () => ({ programs }), listed: (m) => !m.hidden && !m.mod, card: (m) => ({ id: m.id }), who: () => ({}), noteTo: (to, n) => told.push([to, n.x]), lifted: () => false, watch: () => {}, scriptText: () => "" });
  let d = open();
  const E = d.entries(), S = d.subs();
  assert.strictEqual(S.s1.state, "rejected");
  assert.strictEqual(E["pjs/zzdone"].pid, pid(1), "its docs stay");
  assert.strictEqual(S.s3.state, "pending", "the one with the most hearts stays for a moderator");
  assert.strictEqual(S.s2.state, "rejected");
  assert.strictEqual(S.s4.state, "rejected");
  assert.strictEqual(S.s6.state, "withdrawn");
  assert.strictEqual(E["pjs/zzbetter"].pid, pid(4), "the better program took over");
  assert.deepStrictEqual(E["pjs/zzbetter"].prev, [pid(2)]);
  assert.ok(told.some(([to, x]) => to === 3 && /already has good documentation/.test(x)), "told");
  // the placeholders: made once, blank, and nothing overwritten
  assert.ok(E["p5/preload"] && !E["p5/preload"].pid);
  assert.ok(E["html/grid"] && !E["html/grid"].pid && E["html/css-variables"].lib === "html");
  assert.ok(E["pjs/ellipse"] && E["pjs/ellipse"].pid, "an entry with docs keeps them");
  const n = Object.keys(E).length;
  d = open(); // (again: nothing is done twice)
  assert.strictEqual(Object.keys(d.entries()).length, n);
  assert.strictEqual(told.length, 3);
});

test("docs: an entry's program is named \"Documentation: <thing>\"; Digits and Kineto can edit it; links in either address form stay in comments", async () => {
  const k = await kin(), pk = await named("Docs_Titler");
  const mine = (await make(pk, { title: "my rect explainer" })).j.program;
  assert.strictEqual((await submit(pk, "pjs/rect", mine.id)).code, 200);
  const sid = (await entry("pjs/rect", k)).j.entry.queue.find((q) => q.program && q.program.id === mine.id).id;
  assert.strictEqual((await decide(k, sid, true)).code, 200);
  await new Promise((r) => setTimeout(r, 300));
  const g = await get(mine.id, k);
  assert.strictEqual(g.j.program.title, "Documentation: rect");
  assert.strictEqual(g.j.program.collab, true, "a dev edits docs without being added");
  const s = await save(k, { id: mine.id, v: g.j.program.v, files: { js: "rect(5, 5, 20, 20);\n" } });
  assert.strictEqual(s.code, 200, JSON.stringify(s.j));
  const other = await named("Docs_Nobody");
  assert.strictEqual((await save(other, { id: mine.id, v: s.j.program.v, files: { js: "x" } })).code, 403, "others can't");
  // a program link in a comment: the address-bar form and the old one both stay (as the one canonical address)
  const c1 = await call("/api/lab/comment", { id: mine.id, text: "see https://digitsandkineto.com/codelab/program/" + mine.id + " and https://digitsandkineto.com/codelab/?p=" + mine.id + "." }, pk);
  assert.strictEqual(c1.code, 200, JSON.stringify(c1.j));
  const list = (await call("/api/lab/comments?id=" + mine.id, undefined, pk)).j.comments;
  const txt = JSON.stringify(list);
  assert.ok(txt.includes("https://digitsandkineto.com/codelab/?p=" + mine.id), txt);
  assert.ok(!txt.includes("###"), "not hashed out: " + txt);
});

test("tidy: a copyright header written into a program's file twice (or once more than the shown one) is taken down to the one shown", async () => {
  const k = await named("Tidy_Maker");
  const p = (await make(k, { title: "Headers", files: { js: "rect(1, 2, 3, 4);\n" } })).j.program;
  const mine = L.header("js", [{ y: new Date().getFullYear(), n: "Tidy_Maker" }]);
  const other = L.header("js", [{ y: 2026, n: "Somebody_Else" }]);
  const LAB = S.LAB;
  assert.ok(LAB && LAB.put, "the lab handle");
  await LAB.put(p.id, { js: mine + mine + "rect(1, 2, 3, 4);\n" });
  const q = (await make(k, { title: "Foreign", files: { js: "ellipse(1, 2, 3, 4);\n" } })).j.program;
  await LAB.put(q.id, { js: other + "ellipse(1, 2, 3, 4);\n" });
  await LAB.tidy();
  const a = (await get(p.id, k)).j.program.files.js;
  assert.strictEqual((a.match(/Copyright \(c\)/g) || []).length, 1, a);
  assert.ok(a.includes("rect(1, 2, 3, 4);"));
  const b = (await get(q.id, k)).j.program.files.js;
  assert.strictEqual((b.match(/Copyright \(c\)/g) || []).length, 2, "another person's header (not a repeat) stays: " + b);
});

test("docs: a documented entry still takes new ones; its program says which entry it documents", async () => {
  const k = await kin(), first = await named("Docs_First"), second = await named("Docs_Second");
  const a = (await make(first, { title: "First go" })).j.program, b = (await make(second, { title: "A better one" })).j.program;
  const program = (id) => call("/api/lab/program?id=" + id);
  assert.strictEqual((await program(a.id)).j.program.docFor, undefined);
  await submit(first, "pjs/scale", a.id);
  let waiting = (await call("/api/lab/docs/pending", undefined, k)).j.pending.find((x) => x.program.id === a.id);
  assert.strictEqual(waiting.current, undefined, "blank: nothing to replace");
  await decide(k, waiting.id, true);
  assert.deepStrictEqual((await program(a.id)).j.program.docFor, { id: "pjs/scale", name: "scale" });
  const r = await submit(second, "pjs/scale", b.id);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.state, "pending");
  assert.strictEqual(r.j.entry.doc.id, a.id, "the old one shows until the new one is approved");
  waiting = (await call("/api/lab/docs/pending", undefined, k)).j.pending.find((x) => x.program.id === b.id);
  assert.strictEqual(waiting.current, a.id);
  await decide(k, waiting.id, true);
  assert.strictEqual((await entry("pjs/scale")).j.entry.doc.id, b.id);
  assert.strictEqual((await program(a.id)).j.program.docFor, undefined);
});


test("docs/unfilled: lists only docs whose description still has the template's blank lines", async () => {
  const r = await call("/api/lab/docs/unfilled");
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.count, r.j.unfilled.length);
  for (const x of r.j.unfilled) assert.match(x.desc, /what it is|what it gives back|\(name\)/);
});

test("notifications: a deleted comment, or one on a deleted program, is no longer news", async () => {
  const owner = await named("Note_Owner"), talker = await named("Note_Talker");
  const prog = (await make(owner, { title: "Talk here" })).j.program;
  const c = await call("/api/lab/comment", { id: prog.id, text: "hello there" }, talker);
  assert.strictEqual(c.code, 200, JSON.stringify(c.j));
  const news = async () => (await call("/api/lab/notes", undefined, owner)).j.notes.filter((n) => n.pid === prog.id).length;
  assert.strictEqual(await news(), 1);
  assert.strictEqual((await call("/api/lab/comment/delete", { id: prog.id, cid: c.j.comment.id }, talker)).code, 200);
  assert.strictEqual(await news(), 0);
  assert.strictEqual((await call("/api/lab/comment", { id: prog.id, text: "second one" }, talker)).code, 200);
  assert.strictEqual(await news(), 1);
  assert.strictEqual((await call("/api/lab/delete", { id: prog.id }, owner)).code, 200);
  assert.strictEqual(await news(), 0);
});
