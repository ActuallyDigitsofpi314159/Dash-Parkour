"use strict";
// Tests for the scores server and its Wumpus Hunt judge: node --test scores-server.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dk-scores-test-"));
const ADMIN_KEY = "kineto-test-key-123";
const DIGITS_KEY = "digits-test-key-456";
fs.writeFileSync(path.join(DIR, "admins.json"), JSON.stringify([{ name: "kineto", hash: crypto.createHash("sha256").update(ADMIN_KEY).digest("hex") }, { name: "digitsofpi", hash: crypto.createHash("sha256").update(DIGITS_KEY).digest("hex") }]));
process.env.DATA_DIR = path.join(DIR, "data");
process.env.ADMINS_FILE = path.join(DIR, "admins.json");
process.env.QUIET = "1";
process.env.DK_TEST_NETS = "1"; // (10.x and 192.168.x skip some sign-up limits, in the tests only)
process.env.DK_TEST_KEEP_KEYS = "1"; // (these tests jump the clock years ahead: unused keys would run out)
// (the GeoIP database, if this computer has a copy: GEOIP_TEST=/path/to/dbip-city-lite.mmdb)
if (process.env.GEOIP_TEST) process.env.GEOIP_FILE = process.env.GEOIP_TEST;
// phone notices go to a stand-in for ntfy, to see what Digits and Kineto would get
const http = require("http");
const NOTES = [];
const NOTE_PORT = 20000 + (process.pid % 20000);
fs.writeFileSync(path.join(DIR, "notify.json"), JSON.stringify({ topic: "dk-test-notices", server: "http://127.0.0.1:" + NOTE_PORT }));
const noteServer = http.createServer((req, res) => {
  let s = "";
  req.on("data", (c) => (s += c));
  req.on("end", () => { NOTES.push({ title: req.headers.title, tags: req.headers.tags, click: req.headers.click, body: s }); res.end("{}"); });
});
// ([2026-12-15] the party server's stand-in: who a ban takes out of their party)
const KICKS = [];
const PARTY_PORT = NOTE_PORT + 1;
process.env.PARTY_ADMIN = "http://127.0.0.1:" + PARTY_PORT;
const partyServer = http.createServer((req, res) => {
  let s = "";
  req.on("data", (c) => (s += c));
  req.on("end", () => { try { KICKS.push({ path: req.url, token: req.headers["x-admin-token"], ...JSON.parse(s) }); } catch (e) {} res.end('{"ok":true,"n":1}'); });
});
const W = require("./scores-wumpus");
// ([2026-12-23] friend and group chats are off; the old ones are still tested with them on, and that they're refused is
// tested in scores-friends.test.js)
process.env.SOCIAL_CHAT = "1";
const S = require("./scores-server");

let base, adminBase, token;
test.before(async () => {
  await new Promise((ok) => noteServer.listen(NOTE_PORT, "127.0.0.1", ok));
  await new Promise((ok) => partyServer.listen(PARTY_PORT, "127.0.0.1", ok));
  await new Promise((ok) => S.server.listen(0, "127.0.0.1", ok));
  await new Promise((ok) => S.admin.listen(0, "127.0.0.1", ok));
  base = "http://127.0.0.1:" + S.server.address().port + "/scores";
  adminBase = "http://127.0.0.1:" + S.admin.address().port;
  token = fs.readFileSync(path.join(process.env.DATA_DIR, "admin.token"), "utf8").trim();
});
test.after(() => { S.server.close(); S.admin.close(); noteServer.close(); partyServer.close(); fs.watchFile && fs.unwatchFile(process.env.ADMINS_FILE); });

async function call(p, body, key, ip) {
  // (new accounts need an email: the tests add one unless they say "email")
  if (p === "/api/name" && body && !("email" in body)) body = { ...body, email: "tester@example.com" };
  // ([2026-12-14] an email needs the "13 or older" box: ticked unless said)
  if ((p === "/api/name" || p === "/api/email") && body && body.email && !("age" in body)) body = { ...body, age: true };
  const h = { "Content-Type": "application/json", Origin: "https://digitsandkineto.com" };
  if (key) h["X-DK-Key"] = key;
  if (ip) h["CF-Connecting-IP"] = ip;
  const r = await fetch(base + p, body === undefined ? { headers: h } : { method: "POST", headers: h, body: JSON.stringify(body) });
  return { code: r.status, j: await r.json(), cors: r.headers.get("access-control-allow-origin") };
}
async function adm(p, body) {
  const r = await fetch(adminBase + p, body === undefined ? { headers: { "X-Admin-Token": token } } : { method: "POST", headers: { "X-Admin-Token": token }, body: JSON.stringify(body) });
  return { code: r.status, j: await r.json() };
}
const rnd = () => Math.random();
const PW = "test-pass-1234"; // (every account has a password)
// Kineto, signed in (the first time with the admin code, which then is the password)
let kinKey = null;
async function kin() {
  for (const pass of [ADMIN_KEY, "kineto-new-pass-9"]) if (!kinKey) kinKey = (await call("/api/name", { name: "Kineto", pass })).j.key; // (the test below changes it)
  return kinKey;
}

// ---------------- the judge ----------------
test("caves follow the game's rules", () => {
  for (const mode of W.MODES) {
    for (let i = 0; i < 1500; i++) {
      const c = W.newCave(mode, rnd);
      assert.strictEqual(c.N, mode === "mega" ? 9 : 6);
      assert.strictEqual(c.w.length, mode === "mega" ? 2 : 1);
      assert.strictEqual(c.p.length, mode === "mega" ? 3 : 1);
      assert.ok(mode === "mega" ? c.b.length === 4 : c.b.length === 1 || c.b.length === 2);
      const on = (l) => l.some((q) => q.x === c.px && q.y === c.py);
      assert.ok(!on(c.w) && !on(c.p) && !on(c.b), "the player starts on a hazard");
      for (const q of c.p) assert.ok(!c.w.some((w) => w.x === q.x && w.y === q.y));
      for (const q of c.b) assert.ok(!c.p.some((p) => p.x === q.x && p.y === q.y));
      for (const q of [...c.w, ...c.p, ...c.b, { x: c.px, y: c.py }]) assert.ok(q.x >= 1 && q.x <= c.N && q.y >= 1 && q.y <= c.N);
    }
  }
});
test("Predator starts at least 3 steps away", () => {
  for (let i = 0; i < 2000; i++) {
    const c = W.newCave("predator", rnd);
    assert.ok(Math.abs(c.px - c.w[0].x) + Math.abs(c.py - c.w[0].y) >= 3);
  }
});

// a hand-made cave (6x6): player at 3,3
function cave(mode, parts) {
  const c = W.newCave(mode, rnd);
  Object.assign(c, { w: [], p: [], b: [], steps: {}, shown: { "3,3": true }, px: 3, py: 3, killed: 0, over: "", won: false }, parts);
  return c;
}
test("shooting: a hit wins, a miss loses", () => {
  let c = cave("normal", { w: [{ x: 4, y: 3, alive: true }], p: [{ x: 1, y: 1 }] });
  let r = W.act(c, "s", "r", rnd);
  assert.ok(r.hit && r.won && !r.over);
  c = cave("normal", { w: [{ x: 4, y: 3, alive: true }], p: [{ x: 1, y: 1 }] });
  r = W.act(c, "s", "l", rnd);
  assert.strictEqual(r.over, "miss");
  assert.throws(() => W.act(c, "m", "u", rnd)); // (nothing after the end)
});
test("Mega Mode needs every Wumpus", () => {
  const c = cave("mega", { w: [{ x: 4, y: 3, alive: true }, { x: 3, y: 2, alive: true }], p: [{ x: 9, y: 9 }] });
  let r = W.act(c, "s", "r", rnd);
  assert.ok(r.hit && !r.won);
  assert.deepStrictEqual(W.view(c).dead, [[4, 3]]);
  r = W.act(c, "s", "u", rnd);
  assert.ok(r.won);
});
test("walking into a Wumpus or a pitfall ends it; walls stop you", () => {
  let c = cave("normal", { w: [{ x: 3, y: 4, alive: true }], p: [{ x: 2, y: 3 }] });
  assert.strictEqual(W.act(c, "m", "d", rnd).over, "wumpus");
  c = cave("normal", { w: [{ x: 3, y: 4, alive: true }], p: [{ x: 2, y: 3 }] });
  assert.strictEqual(W.act(c, "m", "l", rnd).over, "pit");
  c = cave("normal", { w: [{ x: 6, y: 6, alive: true }], p: [{ x: 5, y: 5 }], px: 1, py: 1 });
  const r = W.act(c, "m", "u", rnd);
  assert.ok(!r.moved && !r.over);
});
test("a bat carries you only from the second visit", () => {
  const c = cave("normal", { w: [{ x: 6, y: 6, alive: true }], p: [{ x: 6, y: 1 }], b: [{ x: 3, y: 4 }] });
  let r = W.act(c, "m", "d", rnd); // first time into the bat's room
  assert.strictEqual(r.carried.length, 0);
  W.act(c, "m", "u", rnd);
  r = W.act(c, "m", "d", rnd); // second time
  assert.ok(r.carried.length >= 1 || r.over);
});
test("the Predator follows you and can catch you", () => {
  let caught = 0;
  for (let i = 0; i < 300; i++) {
    const c = cave("predator", { w: [{ x: 3, y: 6, alive: true }], p: [{ x: 6, y: 1 }], px: 3, py: 3 });
    const r = W.act(c, "m", "d", rnd); // to 3,4: the Wumpus at 3,6 steps to 3,5 (or wanders)
    assert.ok(!r.over || r.over === "caught");
    if (W.act.length && !r.over) {
      const r2 = W.act(c, "m", "d", rnd); // into it, or it into you
      if (r2.over === "caught" || r2.over === "wumpus") caught++;
    }
  }
  assert.ok(caught > 150, "the Predator should usually get you: " + caught);
});
test("Blindfolded shows only your room; Predator adds its neighbours (no bats)", () => {
  let c = cave("blind", { w: [{ x: 6, y: 6, alive: true }], p: [{ x: 1, y: 1 }], shown: { "3,3": true, "3,4": true } });
  assert.deepStrictEqual(W.view(c).rooms.map((r) => r.slice(0, 2)), [[3, 3]]);
  c = cave("predator", { w: [{ x: 6, y: 6, alive: true }], p: [{ x: 1, y: 1 }], b: [{ x: 3, y: 4 }] });
  const v = W.view(c);
  assert.strictEqual(v.rooms.length, 5);
  assert.ok(v.rooms.slice(1).every((r) => r[3] === 0));
  c = cave("normal", { w: [{ x: 6, y: 6, alive: true }], p: [{ x: 1, y: 1 }], shown: { "3,3": true, "3,4": true } });
  assert.strictEqual(W.view(c).rooms.length, 2);
  // the view never holds where the hazards are
  assert.deepStrictEqual(Object.keys(W.view(c)).sort(), ["dead", "killed", "n", "pos", "rooms", "total"]);
});
test("room colours match the game", () => {
  const c = cave("normal", { w: [{ x: 3, y: 5, alive: true }], p: [{ x: 4, y: 3 }] });
  assert.strictEqual(W.roomType(c, 3, 3), "combo"); // wumpus 2 away, pit next door
  assert.strictEqual(W.roomType(c, 3, 5), "basic"); // (his own room: not red, outside Predator)
  assert.strictEqual(W.roomType(c, 1, 1), "basic");
  assert.strictEqual(W.roomType(c, 5, 3), "green");
  c.mode = "predator";
  assert.strictEqual(W.roomType(c, 3, 5), "red");
});

// ---------------- players ----------------
let kKey, k2Key;
test("accounts: make, taken, password log-in, rules", async () => {
  let r = await call("/api/name", { name: "Ab" });
  assert.strictEqual(r.code, 400);
  r = await call("/api/name", { name: "Hitl3r_fan" });
  assert.strictEqual(r.code, 400);
  r = await call("/api/name", { name: "K1neto" });
  assert.strictEqual(r.code, 403);
  r = await call("/api/name", { name: "Kineto", admin: ADMIN_KEY });
  assert.strictEqual(r.code, 409, "an admin key alone doesn't sign in any more");
  r = await call("/api/name", { name: "Cave_Diver", pass: "hunter22" });
  assert.strictEqual(r.code, 200);
  kKey = r.j.key;
  assert.strictEqual(r.cors, "https://digitsandkineto.com");
  r = await call("/api/me", undefined, kKey);
  assert.deepStrictEqual(r.j.player, { name: "Cave_Diver", pass: true, email: "tester@example.com" });
  r = await call("/api/name", { name: "cave_diver" });
  assert.strictEqual(r.code, 409);
  r = await call("/api/name", { name: "CAVE_DIVER", pass: "wrong" });
  assert.strictEqual(r.code, 403);
  r = await call("/api/name", { name: "CAVE_DIVER", pass: "hunter22" });
  assert.strictEqual(r.code, 200);
  k2Key = r.j.key; // (a second device)
  assert.notStrictEqual(k2Key, kKey);
  r = await call("/api/me", undefined, k2Key);
  assert.strictEqual(r.j.player.name, "Cave_Diver");
});

// ---------------- Wumpus runs ----------------
function wumpusOf(run) { return S.runs.get(run).cave; }
function aim(c) { // the direction of a living Wumpus next to the player, if any
  for (const [d, [dx, dy]] of Object.entries({ u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] })) {
    if (c.w.some((w) => w.alive && w.x === c.px + dx && w.y === c.py + dy)) return d;
  }
  return "";
}
// walk next to the Wumpus the safe way (the test can see the cave), then shoot it
async function playToWin(g, key) {
  let seq = g.seq, last = g;
  for (let guard = 0; guard < 400; guard++) {
    const c = wumpusOf(g.run);
    const d = aim(c);
    if (d) {
      last = (await call("/api/wumpus/act", { run: g.run, token: g.token, seq, a: "s", d }, key)).j;
      seq++;
      if (last.did.won) return last;
      continue;
    }
    // step to a free room that brings us closer to a living Wumpus
    const target = c.w.find((w) => w.alive);
    const opts = Object.entries({ u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] }).map(([k, [dx, dy]]) => [k, c.px + dx, c.py + dy])
      .filter(([, x, y]) => x >= 1 && y >= 1 && x <= c.N && y <= c.N && !c.p.some((p) => p.x === x && p.y === y) && !c.w.some((w) => w.alive && w.x === x && w.y === y) && !c.b.some((b) => b.x === x && b.y === y));
    if (!opts.length) return null;
    opts.sort((a, b) => Math.abs(a[1] - target.x) + Math.abs(a[2] - target.y) - (Math.abs(b[1] - target.x) + Math.abs(b[2] - target.y)) || Math.random() - 0.5);
    last = (await call("/api/wumpus/act", { run: g.run, token: g.token, seq, a: "m", d: opts[0][0] }, key)).j;
    seq++;
    if (last.did && last.did.over) return null;
  }
  return null;
}
async function startUntilWin(mode, key, run) {
  for (let i = 0; i < 30; i++) {
    const s = await call("/api/wumpus/start", { mode, ...(run || {}) }, key);
    assert.strictEqual(s.code, 200, JSON.stringify(s.j));
    const g = { ...s.j, token: s.j.token || (run && run.token) };
    const w = await playToWin(g, key);
    if (w) return { g, w };
    run = null; // (lost: start a new run)
  }
  throw new Error("couldn't win");
}

test("a win streak goes on the board once it ends, and only from the server", async () => {
  const { g, w } = await startUntilWin("normal", kKey);
  assert.strictEqual(w.streak, 1);
  assert.strictEqual(w.gained, 1);
  assert.ok(!(await call("/api/board/wumpus", undefined, kKey)).j.me, "not while the streak goes on");
  // next round, same run: Mega Mode adds 3
  const s2 = await call("/api/wumpus/start", { mode: "mega", run: g.run, token: g.token, round: 2 }, kKey);
  assert.strictEqual(s2.j.run, g.run);
  assert.strictEqual(s2.j.streak, 1);
  const w2 = await playToWin({ ...s2.j, token: g.token }, kKey);
  if (w2) assert.strictEqual(w2.streak, 4);
  assert.ok(!(await call("/api/board/wumpus", undefined, kKey)).j.me || !w2);
  await call("/api/wumpus/end", { run: g.run, token: g.token }); // (the page closed)
  if (w2) assert.strictEqual(S.runs.get(g.run).why, "closed");
  const b = await call("/api/board/wumpus", undefined, kKey);
  assert.strictEqual(b.j.rows[0].name, "Cave_Diver");
  assert.strictEqual(b.j.rows[0].s, w2 ? 4 : 1);
  assert.strictEqual(b.j.me.r, 1);
});
test("leaving a round half-way ends the streak", async () => {
  const { g } = await startUntilWin("normal", k2Key);
  const s2 = await call("/api/wumpus/start", { mode: "normal", run: g.run, token: g.token, round: 2 }, k2Key);
  assert.strictEqual(s2.j.run, g.run);
  const c = wumpusOf(g.run);
  // one safe step, then a fresh start (as if the cave looked hard)
  const mv = ["u", "d", "l", "r"].find((d) => {
    const [dx, dy] = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] }[d];
    const x = c.px + dx, y = c.py + dy;
    return x >= 1 && y >= 1 && x <= 6 && y <= 6 && !c.p.some((p) => p.x === x && p.y === y) && !c.w.some((w) => w.x === x && w.y === y);
  });
  await call("/api/wumpus/act", { run: g.run, token: g.token, seq: 0, a: "m", d: mv }, k2Key);
  const s3 = await call("/api/wumpus/start", { mode: "normal", run: g.run, token: g.token, round: 3 }, k2Key);
  assert.notStrictEqual(s3.j.run, g.run);
  assert.strictEqual(s3.j.streak, 0);
  assert.strictEqual(S.runs.get(g.run).why, "left");
});
test("a death puts the streak on the board at once", async () => {
  const n = await call("/api/name", { name: "Pit_Faller", pass: PW });
  const key = n.j.key;
  const { g } = await startUntilWin("normal", key);
  const s2 = await call("/api/wumpus/start", { mode: "normal", run: g.run, token: g.token, round: 2 }, key);
  // walk (the safe way) to a room next to the pitfall, then into it
  let seq = 0, last;
  for (let guard = 0; guard < 60; guard++) {
    const c = wumpusOf(g.run);
    const D = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] };
    const into = Object.keys(D).find((d) => c.p.some((p) => p.x === c.px + D[d][0] && p.y === c.py + D[d][1]));
    if (into) { last = (await call("/api/wumpus/act", { run: g.run, token: g.token, seq, a: "m", d: into }, key)).j; break; }
    const pit = c.p[0];
    const opts = Object.keys(D).map((d) => [d, c.px + D[d][0], c.py + D[d][1]])
      .filter(([, x, y]) => x >= 1 && y >= 1 && x <= c.N && y <= c.N && !c.w.some((w) => w.x === x && w.y === y) && !c.b.some((b) => b.x === x && b.y === y))
      .sort((a, b) => Math.abs(a[1] - pit.x) + Math.abs(a[2] - pit.y) - (Math.abs(b[1] - pit.x) + Math.abs(b[2] - pit.y)) || Math.random() - 0.5);
    last = (await call("/api/wumpus/act", { run: g.run, token: g.token, seq: seq++, a: "m", d: opts[0][0] }, key)).j;
    if (last.did.over) break;
  }
  assert.ok(s2.j.run === g.run && last.did.over);
  assert.strictEqual(last.ended, true);
  assert.strictEqual(last.recorded, true);
  assert.strictEqual((await call("/api/board/wumpus", undefined, key)).j.me.s, 1);
});
test("moves are in order, and a repeated one gets the same answer", async () => {
  const s = await call("/api/wumpus/start", { mode: "normal" });
  const c = wumpusOf(s.j.run);
  const safe = ["u", "d", "l", "r"].find((d) => {
    const [dx, dy] = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] }[d];
    const x = c.px + dx, y = c.py + dy;
    return x >= 1 && y >= 1 && x <= 6 && y <= 6 && !c.p.some((p) => p.x === x && p.y === y) && !c.w.some((w) => w.x === x && w.y === y) && !c.b.some((b) => b.x === x && b.y === y);
  });
  const a = await call("/api/wumpus/act", { run: s.j.run, token: s.j.token, seq: 0, a: "m", d: safe });
  const again = await call("/api/wumpus/act", { run: s.j.run, token: s.j.token, seq: 0, a: "m", d: safe });
  assert.deepStrictEqual(again.j, a.j);
  const skip = await call("/api/wumpus/act", { run: s.j.run, token: s.j.token, seq: 5, a: "m", d: safe });
  assert.strictEqual(skip.code, 409);
  const wrongToken = await call("/api/wumpus/act", { run: s.j.run, token: "x", seq: 1, a: "m", d: safe });
  assert.strictEqual(wrongToken.code, 404);
  assert.ok(!("w" in a.j) && !("p" in a.j) && !("b" in a.j), "no hazards in the answer");
});
test("a game played before setting a name can be claimed after", async () => {
  const { g, w } = await startUntilWin("blind");
  assert.strictEqual(w.streak, 2);
  await call("/api/wumpus/end", { run: g.run, token: g.token }); // (ended without a name: nothing on the board)
  const n = await call("/api/name", { name: "LateNamer", pass: PW });
  const c = await call("/api/wumpus/claim", { run: g.run, token: g.token }, n.j.key);
  assert.strictEqual(c.j.streak, 2);
  assert.strictEqual(c.j.recorded, true);
  const b = await call("/api/board/wumpus", undefined, n.j.key);
  assert.strictEqual(b.j.me.s, 2);
  const other = await call("/api/name", { name: "Thief_01", pass: PW });
  const c2 = await call("/api/wumpus/claim", { run: g.run, token: g.token }, other.j.key);
  assert.strictEqual(c2.code, 409);
  // a streak still going: it counts for the name when it ends
  const { g: g2 } = await startUntilWin("normal");
  const n2 = await call("/api/name", { name: "MidStreak", pass: PW });
  const c3 = await call("/api/wumpus/claim", { run: g2.run, token: g2.token }, n2.j.key);
  assert.strictEqual(c3.j.recorded, false);
  assert.ok(!(await call("/api/board/wumpus", undefined, n2.j.key)).j.me);
  await call("/api/wumpus/end", { run: g2.run, token: g2.token });
  assert.strictEqual((await call("/api/board/wumpus", undefined, n2.j.key)).j.me.s, 1);
});

// ---------------- names keep their scores; moderation ----------------
test("a new name keeps the scores", async () => {
  const r = await call("/api/name", { name: "Deep_Diver" }, kKey);
  assert.strictEqual(r.code, 200);
  const b = await call("/api/board/wumpus");
  assert.ok(b.j.rows.some((x) => x.name === "Deep_Diver"));
  assert.ok(!b.j.rows.some((x) => x.name === "Cave_Diver"));
  const free = await call("/api/name", { name: "Cave_Diver", pass: PW });
  assert.strictEqual(free.code, 200); // (the old name is free again)
});
test("the admin port: token, hide, rename, remove", async () => {
  const no = await fetch(adminBase + "/status");
  assert.strictEqual(no.status, 403);
  assert.strictEqual((await adm("/status")).j.players >= 3, true);
  await adm("/hide", { name: "Deep_Diver", on: true });
  let b = await call("/api/board/wumpus");
  assert.ok(!b.j.rows.some((x) => x.name === "Deep_Diver"), "hidden from others");
  b = await call("/api/board/wumpus", undefined, kKey);
  assert.ok(b.j.rows.some((x) => x.name === "Deep_Diver"), "but seen by themselves");
  assert.ok((await adm("/board?b=wumpus")).j.rows.some((x) => x.name === "Deep_Diver" && x.hide));
  await adm("/hide", { name: "Deep_Diver", on: false });
  assert.strictEqual((await adm("/rename", { name: "LateNamer", to: "Renamed_1" })).code, 200);
  assert.strictEqual((await adm("/remove", { board: "wumpus", name: "Renamed_1" })).code, 200);
  b = await call("/api/board/wumpus");
  assert.ok(!b.j.rows.some((x) => x.name === "Renamed_1"));
});
test("it all survives a restart (saved to disk)", () => {
  S.flush();
  const players = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "players.json"), "utf8"));
  const names = Object.values(players.list).map((p) => p.name);
  assert.ok(names.includes("Deep_Diver") && names.includes("Kineto"));
  assert.ok(!JSON.stringify(players).includes(kKey), "device keys are stored hashed");
  assert.ok(!JSON.stringify(players).includes("hunter22"), "passwords are stored hashed");
  const boards = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, "boards.json"), "utf8"));
  assert.ok(Object.keys(boards.wumpus).length >= 1);
});
test("a game going on survives a restart of the server", async () => {
  const s = await call("/api/wumpus/start", { mode: "normal" }, kKey);
  const g = s.j;
  const before = JSON.stringify(wumpusOf(g.run));
  S.saveRuns();
  const file = path.join(process.env.DATA_DIR, "runs.json");
  assert.ok(fs.existsSync(file));
  S.runs.clear(); // (as if the server stopped)
  S.loadRuns();
  assert.ok(!fs.existsSync(file), "the saved games are read once, then the file goes");
  assert.strictEqual(JSON.stringify(wumpusOf(g.run)), before, "the same cave");
  const c = wumpusOf(g.run);
  const d = ["u", "d", "l", "r"].find((d) => {
    const [dx, dy] = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] }[d];
    const x = c.px + dx, y = c.py + dy;
    return x >= 1 && y >= 1 && x <= 6 && y <= 6 && !c.p.some((p) => p.x === x && p.y === y) && !c.w.some((w) => w.x === x && w.y === y);
  });
  const a = await call("/api/wumpus/act", { run: g.run, token: g.token, seq: 0, a: "m", d }, kKey);
  assert.strictEqual(a.code, 200, JSON.stringify(a.j));
  assert.strictEqual(a.j.seq, 1);
});
test("a round left alone ends after 30 minutes; after a win the streak waits 12 hours", async () => {
  const { g } = await startUntilWin("normal", kKey);
  const r = S.runs.get(g.run);
  const mid = (await call("/api/wumpus/start", { mode: "normal" }, k2Key)).j;
  const m = S.runs.get(mid.run);
  const t = Date.now();
  S.sweepRuns(t + 31 * 60000);
  assert.ok(m.endedAt, "half-way through a round: ended");
  assert.ok(!r.endedAt, "between rounds: still going");
  S.sweepRuns(t + 11 * 3600000);
  assert.ok(!r.endedAt);
  S.sweepRuns(t + 12 * 3600000 + 60000);
  assert.ok(r.endedAt);
});

// ---------------- Maze Man 2 ----------------
const M = require("./scores-maze");
const zlib = require("zlib");
// plays a level the way the game moves (60 ticks a second, the same smoothing, positions on
// the 1/1024 grid), walking the shortest way to the exit; the Larrys as the server has them
function mazeBot(lv, seed, larrySeed) {
  const w = M.generateLevel(lv, seed), Q = M.Q, T = M.TICK, r = M.CFG.playerRadius;
  const start = [Math.floor(w.spawn.x), Math.floor(w.spawn.y)], key = (x, y) => y * w.w + x;
  const prev = new Map([[key(...start), null]]), q = [start];
  while (q.length) {
    const [x, y] = q.shift();
    if (w.g[key(x, y)] === 3) break;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w.w || ny >= w.h || prev.has(key(nx, ny)) || (w.g[key(nx, ny)] !== 0 && w.g[key(nx, ny)] !== 3)) continue;
      prev.set(key(nx, ny), [x, y]); q.push([nx, ny]);
    }
  }
  const path = [];
  for (let c = [w.exit.x, w.exit.y]; c; c = prev.get(key(...c))) path.unshift(c);
  const rnd = M.rng(larrySeed);
  let PX = Math.round(w.spawn.x * Q), PY = Math.round(w.spawn.y * Q), vx = 0, vy = 0, k = 1;
  const P = { x: PX / Q, y: PY / Q }, steps = [];
  let freeze = lv === 1 ? M.FREEZE_FIRST : M.FREEZE_NEXT;
  for (let tick = 0; tick < 60 * 600; tick++) {
    let tx = path[k][0] + 0.5, ty = path[k][1] + 0.5;
    if (Math.hypot(tx - P.x, ty - P.y) < 0.12 && k < path.length - 1) { k++; tx = path[k][0] + 0.5; ty = path[k][1] + 0.5; }
    const d = Math.hypot(tx - P.x, ty - P.y) || 1, mx = (tx - P.x) / d, my = (ty - P.y) / d;
    const sm = 1 - Math.exp(-T * 16);
    vx += (mx * M.CFG.playerSpeed - vx) * sm; vy += (my * M.CFG.playerSpeed - vy) * sm;
    let nx = Math.round((P.x + vx * T) * Q); if (!w.free(nx / Q, P.y, r)) { nx = PX; vx = 0; }
    let ny = Math.round((P.y + vy * T) * Q); if (!w.free(nx / Q, ny / Q, r)) { ny = PY; vy = 0; }
    steps.push(nx - PX, ny - PY); PX = nx; PY = ny; P.x = PX / Q; P.y = PY / Q;
    freeze--;
    let caught = false;
    if (freeze <= 0) for (const L of w.larrys) if (L.update(T, w, P, rnd)) caught = true;
    if (caught) return { caught: true, steps: Int8Array.from(steps), tick };
    const er = 0.32;
    for (let yy = Math.floor(P.y - er); yy <= Math.floor(P.y + er); yy++)
      for (let xx = Math.floor(P.x - er); xx <= Math.floor(P.x + er); xx++)
        if (w.at(xx, yy) === 3) return { done: true, steps: Int8Array.from(steps), tick };
  }
  return { stuck: true, steps: Int8Array.from(steps) };
}
function mazeWin(lv) { // seeds the bot gets through
  for (let i = 0; i < 400; i++) {
    const seed = (Math.random() * 2 ** 32) >>> 0, ls = (Math.random() * 2 ** 32) >>> 0;
    const b = mazeBot(lv, seed, ls);
    if (b.done) return { seed, ls, b };
  }
  throw new Error("the bot couldn't finish level " + lv);
}

test("Maze Man 2 mazes follow the game's rules", () => {
  for (let lv = 1; lv <= 30; lv++) {
    const w = M.generateLevel(lv, (Math.random() * 2 ** 32) >>> 0);
    assert.strictEqual(w.w, M.getMapSize(lv) + 2);
    assert.strictEqual(w.larrys.length, M.getLarryCount(lv));
    assert.strictEqual([...w.g].filter((v) => v === 3).length, 1);
    assert.ok([...w.g].every((v) => v <= 3));
    assert.strictEqual(w.g[Math.floor(w.spawn.y) * w.w + Math.floor(w.spawn.x)], 0);
    // the same seed, the same maze
    const s = (Math.random() * 2 ** 32) >>> 0;
    assert.deepStrictEqual(M.generateLevel(lv, s).g, M.generateLevel(lv, s).g);
  }
});
test("a Maze Man 2 level played by the rules checks out; cheats don't", () => {
  const { seed, ls, b } = mazeWin(1);
  const ok = M.replay(1, seed, ls, b.steps);
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.strictEqual(ok.ticks, b.steps.length / 2);
  // too fast: one step three times as long
  const fast = Int8Array.from(b.steps); const i = 2 * 300; fast[i] *= 3; fast[i + 1] *= 3;
  if (fast[i] || fast[i + 1]) assert.strictEqual(M.replay(1, seed, ls, fast).why, "too fast");
  // stopping short of the exit
  assert.strictEqual(M.replay(1, seed, ls, b.steps.slice(0, b.steps.length - 20)).why, "never reached the exit");
  // through a wall at walking speed
  const w = M.generateLevel(1, seed);
  const wall = [[41, 0], [-41, 0], [0, 41], [0, -41]].find(([dx, dy]) => w.solid(w.spawn.x + Math.sign(dx), w.spawn.y + Math.sign(dy)));
  const into = new Int8Array(400); for (let t = 0; t < 200; t++) { into[2 * t] = wall[0]; into[2 * t + 1] = wall[1]; }
  assert.strictEqual(M.replay(1, seed, ls, into).why, "into a wall");
  // another maze's steps don't fit this one
  assert.ok(!M.replay(1, (seed + 1) >>> 0, ls, b.steps).ok);
  // a Larry that caught the bot catches it in the replay too, at the same moment
  for (let n = 0; n < 300; n++) {
    const s2 = (Math.random() * 2 ** 32) >>> 0, l2 = (Math.random() * 2 ** 32) >>> 0, b2 = mazeBot(1, s2, l2);
    if (!b2.caught) continue;
    const r2 = M.replay(1, s2, l2, b2.steps);
    assert.strictEqual(r2.why, "caught");
    assert.strictEqual(r2.tick, b2.tick);
    break;
  }
});
test("Maze Man 2 through the server: levels count once they check out", async () => {
  const n = await call("/api/name", { name: "Maze_Runner", pass: PW });
  const key = n.j.key;
  // (play until the bot gets through a level 1 the server made)
  let s, b;
  for (let i = 0; i < 100; i++) {
    s = await call("/api/maze/start", {}, key);
    assert.strictEqual(s.code, 200, JSON.stringify(s.j));
    const r = S.mazeRuns.get(s.j.run);
    assert.deepStrictEqual(s.j.g, M.levelFor(1, r.seed, r.larrySeed).g);
    assert.strictEqual(s.j.seed, r.larrySeed);
    assert.ok(!("larrySeed" in s.j) && !JSON.stringify(s.j).includes(String(r.seed)), "the maze's seed stays on the server");
    b = mazeBot(1, r.seed, r.larrySeed);
    if (b.done) break;
  }
  assert.ok(b.done);
  assert.strictEqual((await call("/api/board/maze", undefined, key)).j.me.s, 1);
  const steps = Buffer.from(b.steps.buffer).toString("base64");
  const d = await call("/api/maze/done", { run: s.j.run, token: s.j.token, level: 1, steps }, key);
  assert.strictEqual(d.code, 200, JSON.stringify(d.j));
  assert.strictEqual(d.j.level, 2);
  assert.strictEqual(d.j.freeze, M.FREEZE_NEXT);
  assert.strictEqual((await call("/api/board/maze", undefined, key)).j.me.s, 2);
  const again = await call("/api/maze/done", { run: s.j.run, token: s.j.token, level: 1, steps }, key);
  assert.deepStrictEqual(again.j, d.j, "a lost answer comes again");
  // level 2 sent gzipped (as browsers that can do it send it)
  const r = S.mazeRuns.get(s.j.run);
  const b2 = mazeBot(2, r.seed, r.larrySeed);
  if (b2.done) {
    const z = zlib.gzipSync(Buffer.from(b2.steps.buffer)).toString("base64");
    const d2 = await call("/api/maze/done", { run: s.j.run, token: s.j.token, level: 2, steps: z, z: 1 }, key);
    assert.strictEqual(d2.j.level, 3);
  }
  // a cheated level ends the game's counting
  const lv = S.mazeRuns.get(s.j.run).level;
  const bad = await call("/api/maze/done", { run: s.j.run, token: s.j.token, level: lv, steps: Buffer.from(new Int8Array(10).fill(100).buffer).toString("base64") }, key);
  assert.strictEqual(bad.code, 409);
  assert.ok(bad.j.denied);
  const after = await call("/api/maze/done", { run: s.j.run, token: s.j.token, level: lv, steps }, key);
  assert.strictEqual(after.code, 409);
  assert.strictEqual((await call("/api/board/maze", undefined, key)).j.me.s, b2.done ? 3 : 2);
});
test("a Maze Man 2 game played before setting a name can be claimed after", async () => {
  const s = await call("/api/maze/start", {});
  const n = await call("/api/name", { name: "Late_Mazer", pass: PW });
  const c = await call("/api/maze/claim", { run: s.j.run, token: s.j.token }, n.j.key);
  assert.strictEqual(c.j.level, 1);
  assert.strictEqual((await call("/api/board/maze", undefined, n.j.key)).j.me.s, 1);
});

// ---------------- Generic Platformer and Path of Light ----------------
const T = require("./scores-timed");
// the server's clock, moved on by hand (so a level doesn't take real seconds)
const realNow = Date.now;
let skew = 0;
// [2026-12-27] and it stands still between those moves: real request time (about 16 ms each on
// Windows) added up past what the times below allow
function clockOn() { const t = realNow(); Date.now = () => t + skew; }
function clockOff() { Date.now = realNow; }
const wait = (ms) => { skew += ms; };
// a player in a timed game: sends events in order
function timedPlayer(s, key) {
  let seq = 0;
  const ev = (e, pos, extra) => call("/api/timed/ev", { run: s.j.run, token: s.j.token, seq: ++seq, e, ...(pos ? { x: pos[0], y: pos[1], z: pos[2] } : {}), ...extra }, key);
  // walk in a straight line to a spot at a speed (units a second), checking in each second
  async function walk(from, to, speed) {
    const d = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const n = Math.max(1, Math.ceil(d / speed));
    for (let i = 1; i <= n; i++) {
      wait(1000);
      const f = i / n;
      const r = await ev("cp", [from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f, from[2] + (to[2] - from[2]) * f]);
      assert.strictEqual(r.code, 200, JSON.stringify(r.j));
    }
    return n * 1000;
  }
  return { ev, walk, seq: () => seq };
}
const GP_SPAWN = [0, 5, 0];
// (a little leeway: the server rounds, and takes some check-ins together)
const near = (a, b, what) => assert.ok(Math.abs(a - b) <= 100, (what || "") + " " + a + " vs " + b);

test("the timed games' goals and minimum times", () => {
  assert.deepStrictEqual(T.GP_GOALS[9], [0, 3.5, 10]);
  for (const lv of T.GAMES.gp.levels) assert.ok(T.minMs("gp", lv) >= 1000, "level " + lv);
  // Path of Light's random levels come from the seed: the same seed, the same goal
  assert.deepStrictEqual(T.polGoal(5, 77), T.polGoal(5, 77));
  assert.notDeepStrictEqual(T.polGoal(5, 77).c, T.polGoal(5, 78).c);
  assert.notDeepStrictEqual(T.polGoal(6, 77).c, T.polGoal(6, 78).c);
  assert.deepStrictEqual(T.polGoal(7, 77).c, T.polGoal(7, 78).c, "the spiral's goal isn't random");
  const G = T.GAMES.gp;
  assert.strictEqual(T.reachable(G, [0, 0, 5, 0], [1000, 6, 5, 0]), "");
  assert.strictEqual(T.reachable(G, [0, 0, 5, 0], [1000, 30, 5, 0]), "moved too fast");
  assert.strictEqual(T.reachable(G, [0, 0, 5, 0], [1000, 0, 80, 0]), "went up too fast");
  assert.strictEqual(T.reachable(G, [0, 0, 5, 0], [1000, 0, -80, 0]), "", "falling is fine");
});

test("Generic Platformer: the server times a level, without pauses, from the last respawn", async () => {
  clockOn();
  try {
    const n = await call("/api/name", { name: "Plat_Hopper", pass: PW });
    const key = n.j.key;
    const s = await call("/api/timed/start", { game: "gp" }, key);
    assert.strictEqual(s.code, 200, JSON.stringify(s.j));
    const P = timedPlayer(s, key);
    // level 9: the goal is 10 away. A first try, a respawn, then a pause on the way
    assert.strictEqual((await P.ev("go", null, { level: 9 })).j.level, 9);
    await P.walk(GP_SPAWN, [0, 3.5, 6], 6);
    wait(500);
    assert.strictEqual((await P.ev("spawn")).code, 200);
    await P.walk(GP_SPAWN, [0, 3.5, 5], 6);
    await P.ev("pause", [0, 3.5, 5]);
    wait(20000); // (paused for 20 seconds: doesn't count)
    await P.ev("resume", [0, 3.5, 5]);
    await P.walk([0, 3.5, 5], [0, 3.5, 9.5], 6);
    const g = await P.ev("goal", [0, 3.5, 9.5], { level: 9 });
    assert.strictEqual(g.code, 200, JSON.stringify(g.j));
    near(g.j.ms, 2000, "1 s to the pause and 1 s after it");
    assert.ok(g.j.counted && g.j.recorded);
    assert.strictEqual(g.j.best, g.j.ms);
    assert.strictEqual(g.j.total, undefined, "no total before every level has a time");
    // its answer was lost: sent again (the same number), the same answer
    assert.deepStrictEqual((await call("/api/timed/ev", { run: s.j.run, token: s.j.token, seq: P.seq(), e: "goal", level: 9, x: 0, y: 3.5, z: 9.5 }, key)).j, g.j, "a goal sent again gets the same answer");
    // a new goal with no level going
    assert.strictEqual((await P.ev("goal", [0, 3.5, 9.5], { level: 9 })).code, 409);
    const b = await call("/api/board/gp-9", undefined, key);
    assert.strictEqual(b.j.me.s, g.j.ms);
    assert.strictEqual(b.j.time, true);
    // a slower time doesn't replace it
    await P.ev("go", null, { level: 9 });
    await P.walk(GP_SPAWN, [0, 3.5, 9.5], 3);
    const slow = await P.ev("goal", [0, 3.5, 9.5], { level: 9 });
    assert.ok(slow.j.ms > 2500 && !slow.j.recorded);
    assert.strictEqual(slow.j.best, g.j.ms);
  } finally { clockOff(); }
});

test("Generic Platformer: cheats are denied, and only that player sees it", async () => {
  clockOn();
  try {
    const n = await call("/api/name", { name: "Warp_Zone", pass: PW });
    const key = n.j.key;
    const s = await call("/api/timed/start", { game: "gp" }, key);
    const P = timedPlayer(s, key);
    const goal = T.GP_GOALS[8];
    // a teleport to the goal
    await P.ev("go", null, { level: 8 });
    wait(3000);
    let g = await P.ev("goal", goal, { level: 8 });
    assert.ok(g.j.denied);
    assert.strictEqual(g.j.why, "moved too fast");
    // moving while paused
    await P.ev("go", null, { level: 8 });
    wait(1000);
    await P.ev("pause", [-5, 5, 0]);
    wait(30000);
    await P.ev("resume", [-60, 5, 0]);
    g = await P.ev("goal", [-60, 5, 0], { level: 8 });
    assert.strictEqual(g.j.why, "moved while paused");
    // stopping short of the goal
    await P.ev("go", null, { level: 9 });
    await P.walk(GP_SPAWN, [0, 3.5, 6], 6);
    g = await P.ev("goal", [0, 3.5, 6], { level: 9 });
    assert.strictEqual(g.j.why, "not at the goal");
    // faster than the level allows (but not too fast to get there)
    await P.ev("go", null, { level: 9 });
    wait(500);
    g = await P.ev("goal", [0, 3.5, 9.5], { level: 9 });
    assert.strictEqual(g.j.why, "faster than the level allows");
    // a goal for a level that isn't going
    assert.strictEqual((await P.ev("goal", [0, 3.5, 9.5], { level: 9 })).code, 409);
    // the player sees "Denied" on the board for a day; nobody else does
    const mine = await call("/api/board/gp-9", undefined, key);
    assert.strictEqual(mine.j.denied.why, "faster than the level allows");
    assert.strictEqual(mine.j.me, undefined);
    assert.strictEqual((await call("/api/board/gp-9")).j.denied, undefined);
    assert.ok(!(await call("/api/board/gp-9")).j.rows.some((r) => r.name === "Warp_Zone"));
    wait(24 * 3600000);
    S.sweepRuns(Date.now());
    assert.strictEqual((await call("/api/board/gp-9", undefined, key)).j.denied, undefined, "gone after 24 hours");
  } finally { clockOff(); }
});

// [2026-12-19] Funny Physics 3D (the Unity game): one level, start to portal
test("Funny Physics 3D: a run to the portal counts with the game's own time; cheats are refused", async () => {
  clockOn();
  try {
    const n = await call("/api/name", { name: "Cube_Roller", pass: PW });
    const key = n.j.key;
    const s = await call("/api/timed/start", { game: "fph" }, key);
    assert.strictEqual(s.code, 200, JSON.stringify(s.j));
    const P = timedPlayer(s, key);
    const START = T.FPH_START, PORTAL = T.FPH_PORTAL;
    // the level: from the start up to the portal at 20 a second (about 10 seconds)
    assert.strictEqual((await P.ev("go", null, { level: 1 })).j.level, 1);
    await P.walk(START, PORTAL, 20);
    // the game's timer says a little less than the server's clock (network delay)
    let g = await P.ev("goal", PORTAL, { level: 1, gameMs: 9876 });
    assert.strictEqual(g.code, 200, JSON.stringify(g.j));
    assert.strictEqual(g.j.ms, 9876, "the game's own time, close to the server's");
    assert.ok(g.j.counted && g.j.recorded);
    assert.strictEqual(g.j.total, undefined, "no Generic Platformer total here");
    assert.strictEqual((await call("/api/board/fph", undefined, key)).j.me.s, 9876);
    // a game time far from the server's: the server's own time instead
    await P.ev("go", null, { level: 1 });
    await P.walk(START, PORTAL, 20);
    g = await P.ev("goal", PORTAL, { level: 1, gameMs: 3000 });
    assert.ok(Math.abs(g.j.ms - 11000) <= 1000 && g.j.ms !== 3000, "the server's time: " + g.j.ms);
    assert.ok(!g.j.recorded, "slower than the best");
    // a teleport to the portal
    await P.ev("go", null, { level: 1 });
    wait(3000);
    g = await P.ev("goal", PORTAL, { level: 1, gameMs: 3000 });
    assert.strictEqual(g.j.why, "moved too fast");
    // stopping short of the portal
    await P.ev("go", null, { level: 1 });
    await P.walk(START, [20, 20, 100], 20);
    g = await P.ev("goal", [20, 20, 100], { level: 1 });
    assert.strictEqual(g.j.why, "not at the goal");
    // a fall puts the cube back at the start (the timer goes on): not a teleport
    await P.ev("go", null, { level: 1 });
    await P.walk(START, [10, 2, 60], 20);
    assert.strictEqual((await P.ev("spawn")).code, 200);
    await P.walk(START, PORTAL, 20);
    g = await P.ev("goal", PORTAL, { level: 1 });
    assert.ok(!g.j.denied, JSON.stringify(g.j));
    assert.ok(g.j.ms > 13000, "the fall's time counts: " + g.j.ms);
    // its board is on the list, and playtime and deaths count for it
    assert.strictEqual((await call("/api/board/fph")).j.time, true);
    const t = await call("/api/play/tick", { game: "fph", ms: 5000, c: { deaths: 1 } }, key);
    assert.strictEqual(t.code, 200, JSON.stringify(t.j));
  } finally { clockOff(); }
});

test("Generic Platformer: the total is the sum of every level's best", async () => {
  clockOn();
  try {
    const s = await call("/api/timed/start", { game: "gp" });
    const P = timedPlayer(s);
    let sum = 0;
    for (const lv of T.GAMES.gp.levels) {
      await P.ev("go", null, { level: lv });
      const ms = await P.walk(GP_SPAWN, T.GP_GOALS[lv], 9);
      const g = await P.ev("goal", T.GP_GOALS[lv], { level: lv });
      assert.strictEqual(g.code, 200, JSON.stringify(g.j));
      assert.ok(!g.j.denied, "level " + lv + ": " + g.j.why);
      assert.strictEqual(g.j.counted, false, "no name yet");
      near(g.j.ms, ms, "level " + lv);
      sum += g.j.ms;
    }
    // a name afterwards puts every level on the board, and the total
    const n = await call("/api/name", { name: "All_Nine", pass: PW });
    const c = await call("/api/timed/claim", { run: s.j.run, token: s.j.token }, n.j.key);
    assert.strictEqual(c.j.recorded.length, 9);
    assert.strictEqual(c.j.total, sum);
    assert.ok(c.j.totalRecorded);
    assert.strictEqual((await call("/api/board/gp-total", undefined, n.j.key)).j.me.s, sum);
    // the same run can't count for another name
    const other = await call("/api/name", { name: "Copy_Cat", pass: PW });
    assert.strictEqual((await call("/api/timed/claim", { run: s.j.run, token: s.j.token }, other.j.key)).code, 409);
    // taking a level's time away takes the total too
    assert.strictEqual((await adm("/remove", { board: "gp-3", name: "All_Nine" })).code, 200);
    assert.strictEqual((await call("/api/board/gp-total", undefined, n.j.key)).j.me, undefined);
  } finally { clockOff(); }
});

test("Path of Light: one go, deaths included, every level and the total", async () => {
  clockOn();
  try {
    const n = await call("/api/name", { name: "Light_Walker", pass: PW });
    const key = n.j.key;
    const s = await call("/api/timed/start", { game: "pol" }, key);
    assert.ok(Number.isInteger(s.j.seed));
    const P = timedPlayer(s, key);
    const spawn = T.GAMES.pol.spawn();
    assert.strictEqual((await P.ev("go", null, { level: 3 })).code, 409, "a go starts at the first level");
    const s2 = await call("/api/timed/start", { game: "pol" }, key);
    const Q = timedPlayer(s2, key);
    await Q.ev("go", null, { level: 0 });
    let total = 0;
    for (const lv of T.GAMES.pol.levels) {
      const goal = T.polGoal(lv, s2.j.seed).c;
      let ms = 0;
      if (lv === 2) { // a death half-way: back to the start, and the clock keeps going
        ms += await Q.walk(spawn, [goal[0] / 2, goal[1] / 2, goal[2] / 2], 160);
        wait(3000); ms += 3000;
        await Q.ev("spawn");
      }
      ms += await Q.walk(spawn, goal, 160);
      const g = await Q.ev("goal", goal, { level: lv });
      assert.strictEqual(g.code, 200, JSON.stringify(g.j));
      assert.ok(!g.j.denied, "level " + lv + ": " + g.j.why);
      near(g.j.ms, ms, "level " + lv);
      total += g.j.ms;
      if (lv === 8) {
        near(g.j.total, total, "the levels add up to the go");
        assert.ok(g.j.totalRecorded);
      }
    }
    assert.strictEqual((await call("/api/board/pol-total", undefined, key)).j.me.s, (await call("/api/board/pol-total", undefined, key)).j.rows.find((r) => r.me).s);
    near((await call("/api/board/pol-total", undefined, key)).j.me.s, total);
    assert.ok((await call("/api/board/pol-3", undefined, key)).j.me.s > 3000);
    assert.strictEqual((await Q.ev("go", null, { level: 0 })).code, 409, "the go is over");
    // a level that doesn't check out ends the go's counting
    const s3 = await call("/api/timed/start", { game: "pol" }, key);
    const R = timedPlayer(s3, key);
    await R.ev("go", null, { level: 0 });
    wait(1000);
    const bad = await R.ev("goal", T.polGoal(0).c, { level: 0 });
    assert.ok(bad.j.denied && bad.j.gone);
    assert.strictEqual((await R.ev("cp", spawn)).code, 409);
  } finally { clockOff(); }
});

test("timed games going on survive a restart of the server", async () => {
  const s = await call("/api/timed/start", { game: "gp" });
  const before = S.timedRuns.size;
  S.saveRuns();
  S.timedRuns.clear();
  S.loadRuns();
  assert.strictEqual(S.timedRuns.size, before);
  assert.ok(S.timedRuns.get(s.j.run));
  const h = await call("/api/health");
  assert.ok(h.j.runs >= before);
  const st = await adm("/status");
  assert.strictEqual(st.j.timedRuns, before);
  assert.ok("gp-total" in st.j.boards && "pol-9" in st.j.boards);
});

// ---------------- DASH Parkour playtime ----------------
async function tick(ms, key, dev) {
  const h = { "Content-Type": "application/json", Origin: "https://digitsandkineto.com" };
  if (key) h["X-DK-Key"] = key;
  if (dev) h["X-DK-Dev"] = dev;
  const r = await fetch(base + "/api/play/tick", { method: "POST", headers: h, body: JSON.stringify({ game: "dash", ms }) });
  return { code: r.status, j: await r.json() };
}
test("DASH playtime: only real time, kept for a device until it has a name", async () => {
  clockOn();
  try {
    const dev = "dev_" + crypto.randomBytes(12).toString("hex");
    assert.strictEqual((await tick(5000)).code, 400, "nobody");
    assert.strictEqual((await tick(5000, null, "short")).code, 400, "not a device id");
    // a new device: the first check-in counts at most 15 s
    let r = await tick(60000, null, dev);
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.j.added, 15000);
    assert.strictEqual(r.j.counted, false);
    // then never more than the real time since the last check-in
    wait(10000);
    r = await tick(10000, null, dev);
    near(r.j.added, 10000);
    wait(10000);
    r = await tick(40000, null, dev); // (says more than it could have played)
    near(r.j.added, 10000);
    // a second tab checking in at once adds nothing
    r = await tick(10000, null, dev);
    assert.ok(r.j.added < 200, "second tab " + r.j.added);
    near(r.j.all, 35000);
    // not on the board without a name
    assert.ok(!(await call("/api/board/dash-play")).j.rows.some((x) => x.s === r.j.all));
    // a name: the device's time comes along, and shows
    const h = { "Content-Type": "application/json", Origin: "https://digitsandkineto.com", "X-DK-Dev": dev };
    const nm = await (await fetch(base + "/api/name", { method: "POST", headers: h, body: JSON.stringify({ name: "Dash_Timer", pass: PW, email: "tester@example.com", age: true }) })).json();
    const key = nm.key;
    assert.ok(key, JSON.stringify(nm));
    let b = await call("/api/board/dash-play", undefined, key);
    assert.ok(b.j.me, JSON.stringify(b.j));
    near(b.j.me.s, 35000);
    assert.strictEqual(b.j.dur, true);
    assert.strictEqual(b.j.rows.find((x) => x.me).name, "Dash_Timer");
    b = await call("/api/board/dash-play7", undefined, key);
    near(b.j.me.s, 35000);
    // with the name, check-ins count for the player (no daily limit)
    for (let i = 0; i < 12; i++) { wait(10000); r = await tick(10000, key, dev); }
    assert.strictEqual(r.j.counted, true);
    near(r.j.all, 155000, "all");
    // a week later: still in all time, not in the last 7 days
    wait(8 * 24 * 3600000);
    b = await call("/api/board/dash-play7", undefined, key);
    assert.ok(!b.j.me, "gone from the last 7 days");
    b = await call("/api/board/dash-play", undefined, key);
    near(b.j.me.s, 155000);
    // the admin can take it away
    assert.strictEqual((await adm("/remove", { name: "Dash_Timer", board: "dash-play" })).code, 200);
    assert.ok(!(await call("/api/board/dash-play", undefined, key)).j.me);
  } finally { clockOff(); }
});
test("DASH playtime: a device with no name is forgotten a year after it last played", async () => {
  clockOn();
  try {
    const dev = "dev_" + crypto.randomBytes(12).toString("hex");
    await tick(5000, null, dev);
    const g = S.DB.play.dash;
    const before = Object.keys(g.dev).length;
    wait(364 * 24 * 3600000);
    S.sweepRuns(Date.now());
    assert.strictEqual(Object.keys(g.dev).length, before);
    wait(2 * 24 * 3600000);
    S.sweepRuns(Date.now());
    assert.ok(Object.keys(g.dev).length < before);
  } finally { clockOff(); }
});

// ---------------- DASH Parkour speedruns ----------------
const DS = require("./scores-dash");
test("DASH: the server's levels match the game's", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "dash-parkour.html"), "utf8");
  assert.deepStrictEqual(JSON.parse(JSON.stringify(DS.levelsFrom(html))), DS.LEVELS, "the levels changed in the game: update LEVELS in scores-dash.js (node scores-dash.js --levels)");
});
test("DASH: the chase starts wherever the vortex leaves Dash, but inside the chase", () => {
  const to = (x, y) => {
    const d = DS.start(15, 0);
    for (const n of [1, 2]) DS.event(d, "stage", { s: n }, n * 60000, ...DS.partOf(15, n).spawn);
    DS.event(d, "stage", { s: "v" }, 190000, 280, 280);
    DS.event(d, "stage", { s: 3 }, 200000, x, y);
    return d.bad;
  };
  assert.strictEqual(to(0, 301), "");
  assert.strictEqual(to(900, 250), "");
  assert.strictEqual(to(20000, 301), "not at the start of that part");
});
// a DASH player: events in order; run() walks Dash at a speed (px a second), checking in each second
function dashPlayer(s, key) {
  let seq = 0, at = [0, 0];
  const ev = (e, pos, extra) => { if (pos) at = pos; return call("/api/timed/ev", { run: s.j.run, token: s.j.token, seq: ++seq, e, ...(pos ? { x: pos[0], y: pos[1] } : {}), ...extra }, key); };
  async function run(to, speed) {
    const from = at, d = Math.hypot(to[0] - from[0], to[1] - from[1]), n = Math.max(1, Math.ceil(d / speed));
    for (let i = 1; i <= n; i++) {
      wait(1000);
      const r = await ev("cp", [from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n]);
      assert.strictEqual(r.code, 200, JSON.stringify(r.j));
    }
    return n * 1000;
  }
  return { ev, run, at: () => at };
}
async function named(name, extra) {
  return (await call("/api/name", { name, pass: PW, ...extra })).j.key;
}
test("DASH: Digitsofpi's or Kineto's level with admin tools that help doesn't count; anyone else's adm is ignored", async () => {
  clockOn();
  try {
    const level1 = async (key, extra) => {
      const s = await call("/api/timed/start", { game: "dash" }, key);
      assert.strictEqual(s.code, 200);
      const P = dashPlayer(s, key);
      const L = DS.LEVELS[0];
      assert.strictEqual((await P.ev("go", null, { level: 0, paused: true, w: 0 })).code, 200);
      wait(1500);
      await P.ev("resume", L.spawn);
      let ms = await P.run([2000, 560], 350);
      ms += await P.run([3000, 560], 350);
      await P.ev("touch", [3000, 565], { i: 0 });
      ms += await P.run([3800, 560], 350);
      ms += await P.run([6200, -40], 350);
      return (await P.ev("goal", P.at(), { level: 0, gt: (ms * 60) / 1000, w: 0, ...extra })).j;
    };
    const dev = await level1(await kin(), { adm: "fly,noclip" });
    assert.strictEqual(dev.denied, true, JSON.stringify(dev));
    assert.match(dev.why, /admin tools used \(fly, noclip\)/);
    const other = await level1(await named("Adm_Faker"), { adm: "fly" });
    assert.ok(other.ok && !other.denied, JSON.stringify(other));
    const devClean = await level1(await kin(), {});
    assert.ok(devClean.ok && !devClean.denied, JSON.stringify(devClean));
  } finally {
    clockOff();
    // (the times above leave the board as the next test expects it)
    for (const p of Object.values(S.DB.players.list)) if (p.name === "Kineto" || p.name === "Adm_Faker") {
      if (S.DB.boards["dash-1"]) delete S.DB.boards["dash-1"][p.id];
      if (S.DB.denied["dash-1"]) delete S.DB.denied["dash-1"][p.id];
      for (const e of Object.values(S.DB.review.list)) if (e.pid === p.id) delete S.DB.review.list[e.id];
    }
  }
});
test("DASH: a level timed by the server, without pauses or deaths; shown before the game is beaten", async () => {
  clockOn();
  try {
    const key = await named("Dash_Runner");
    const s = await call("/api/timed/start", { game: "dash" }, key);
    assert.strictEqual(s.code, 200);
    const P = dashPlayer(s, key);
    const L = DS.LEVELS[0];
    assert.strictEqual((await P.ev("go", null, { level: 0, paused: true, w: 0 })).code, 200);
    wait(1500); // (appearing: the clock waits)
    await P.ev("resume", L.spawn);
    let ms = await P.run([2000, 560], 350);
    // a menu pause (3 s): doesn't count
    await P.ev("pause", P.at(), { why: "menu" });
    wait(3000);
    await P.ev("resume", P.at());
    ms += await P.run([3000, 560], 350);
    assert.strictEqual((await P.ev("touch", [3000, 565], { i: 0 })).code, 200);
    ms += await P.run([3800, 560], 350);
    // a death: the clock stops, and Dash is back at the checkpoint
    await P.ev("pause", P.at(), { why: "dead" });
    wait(2000);
    await P.ev("spawn", [3000, 565]);
    wait(500);
    await P.ev("resume", [3000, 565]);
    ms += await P.run([6200, -40], 350);
    // (the game's clock, which the board uses: [2026-12-08]: what the server timed, 0.3 s more)
    const g = await P.ev("goal", P.at(), { level: 0, gt: ((ms + 300) * 60) / 1000, w: 0 });
    assert.ok(g.j.ok, JSON.stringify(g.j));
    near(g.j.ms, ms + 300);
    // (the first times on an empty board are all top 20: they wait for review)
    assert.strictEqual(g.j.pending, true);
    assert.ok(g.j.rec, "the server wants the recording");
    let b = await call("/api/board/dash-1", undefined, key);
    assert.ok(!("notWon" in b.j), "times show before the game is beaten");
    near(b.j.pending.s, ms + 300);
    assert.ok(!b.j.me, "not on the board while pending");
    const e = S.DB.review.list[g.j.rec];
    assert.ok(e && !e.notified);
    // the recording: kept, and the notice goes (beaten the game or not)
    const data = Buffer.from(JSON.stringify({ v: 1, s: [[0, 0, 301]] })).toString("base64");
    assert.strictEqual((await call("/api/dash/rec", { run: s.j.run, token: s.j.token, id: g.j.rec, data }, key)).code, 200);
    assert.ok(e.rec && e.notified);
    // the review link: anyone can watch; approving needs a DASH admin key
    const v = await call("/api/dash/rec/" + e.id);
    assert.strictEqual(v.j.name, "Dash_Runner");
    assert.strictEqual(Buffer.from(v.j.data, "base64").toString(), JSON.stringify({ v: 1, s: [[0, 0, 301]] }));
    assert.strictEqual((await call("/api/dash/review", { id: e.id, ok: true }, kKey)).code, 403);
    const ap = await call("/api/dash/review", { id: e.id, ok: true }, await kin());
    assert.strictEqual(ap.j.done, "approved");
    assert.ok(!fs.existsSync(path.join(process.env.DATA_DIR, "recs", e.id + ".bin")), "the recording goes once reviewed");
    b = await call("/api/board/dash-1", undefined, key);
    near(b.j.me.s, ms + 300);
    assert.ok(!b.j.pending);
    const row = (await call("/api/board/dash-1")).j.rows[0];
    assert.strictEqual(row.name, "Dash_Runner", "on the board without beating the game");
    assert.ok(!row.role);
    assert.strictEqual((await call("/api/dash/review", { id: e.id, ok: true }, await kin())).code, 404, "only once");
  } finally { clockOff(); }
});
test("DASH: cheats are denied", async () => {
  clockOn();
  try {
    const key = await named("Dash_Cheat");
    const s = await call("/api/timed/start", { game: "dash" }, key);
    let seq = 100;
    const ev = (e, pos, extra) => call("/api/timed/ev", { run: s.j.run, token: s.j.token, seq: ++seq, e, ...(pos ? { x: pos[0], y: pos[1] } : {}), ...extra }, key);
    const level = async (lv, steps) => {
      await ev("go", null, { level: lv });
      for (const [e, pos, extra, w] of steps) { if (w) wait(w); const r = await ev(e, pos, extra); if (e === "goal") return r.j; }
    };
    // a teleport to the portal
    let j = await level(0, [["cp", [600, 300], {}, 1000], ["cp", [6200, -40], {}, 1000], ["goal", [6200, -40], { level: 0 }, 1000]]);
    assert.ok(j.denied, JSON.stringify(j));
    assert.strictEqual(j.why, "moved too fast");
    // coming back at a checkpoint never touched
    j = await level(0, [["cp", [300, 301], {}, 1000], ["pause", [300, 301], { why: "dead" }, 500], ["spawn", [3000, 565], {}, 1000], ["goal", [3000, 565], { level: 0 }, 1000]]);
    assert.strictEqual(j.why, "came back somewhere else");
    // moving while the menu is open
    j = await level(0, [["cp", [300, 301], {}, 1000], ["pause", [300, 301], { why: "menu" }, 0], ["resume", [900, 301], {}, 5000], ["goal", [900, 301], { level: 0 }, 1000]]);
    assert.strictEqual(j.why, "moved while paused");
    // ...but on a red light (freeze mode) the players move, and that's fine
    j = await level(0, [["cp", [300, 301], {}, 1000], ["pause", [300, 301], { why: "light" }, 0], ["resume", [600, 301], {}, 2000], ["goal", [600, 301], { level: 0 }, 1000]]);
    assert.strictEqual(j.why, "not at the finish");
    // a launcher that isn't there
    j = await level(3, [["launch", [700, -1600], { i: 5 }, 500], ["goal", [3200, -3100], { level: 3 }, 1000]]);
    assert.strictEqual(j.why, "not on that launcher");
    // the vortex before the third part of X-4
    j = await level(15, [["stage", [280, 280], { s: "v" }, 1000], ["goal", [3000, 300], { level: 15 }, 1000]]);
    assert.strictEqual(j.why, "into the vortex too soon");
    // only that player sees it
    const b = await call("/api/board/dash-16", undefined, key);
    assert.strictEqual(b.j.denied.why, "into the vortex too soon");
    assert.ok(!(await call("/api/board/dash-16")).j.denied);
  } finally { clockOff(); }
});
test("DASH: launchers, a boss arena, and X-4 part by part to the chase", async () => {
  clockOn();
  try {
    const key = await named("Dash_Boss");
    const s = await call("/api/timed/start", { game: "dash" }, key);
    const P = dashPlayer(s, key);
    // 1-4: up to the launcher, launched to its target, then on to the boss arena
    await P.ev("go", null, { level: 3, w: 1 });
    await P.ev("cp", [1900, 200]);
    await P.run([700, -1600], 600);
    assert.strictEqual((await P.ev("launch", [700, -1600], { i: 0 })).code, 200);
    wait(700);
    await P.ev("cp", [2800, -3640]);
    await P.run([3200, -3100], 300);
    wait(20000); // (the fight)
    await P.ev("cp", [3200, -3100]);
    let g = await P.ev("goal", [3200, -4100], { level: 3, w: 1 });
    assert.ok(g.j.ok, JSON.stringify(g.j));
    // X-4: the three parts, the vortex, the chase
    await P.ev("go", null, { level: 15, w: 1 });
    await P.ev("cp", [1900, 200]);
    wait(30000);
    await P.ev("cp", [1950, 200]);
    assert.strictEqual((await P.ev("stage", [100, 200], { s: 1 })).code, 200);
    wait(30000);
    await P.ev("stage", [100, -200], { s: 2 });
    wait(30000);
    await P.ev("pause", [100, -200], { why: "scene" }); // (the Master X cutscene)
    wait(10000);
    await P.ev("stage", [280, 280], { s: "v" });
    await P.ev("resume", [280, 280]);
    wait(30000);
    await P.ev("cp", [-500, 900]);
    await P.ev("stage", [0, 301], { s: 3 });
    await P.run([2500, 301], 420);
    g = await P.ev("goal", P.at(), { level: 15, w: 1 });
    assert.ok(g.j.ok, JSON.stringify(g.j));
    near(g.j.ms, 30000 * 4 + 6000, "the cutscene doesn't count"); // (4 parts of 30 s, then the chase)
  } finally { clockOff(); }
});
test("DASH: X-4's cutscenes don't count, and where they draw Dash isn't checked ([v1.13])", async () => {
  clockOn();
  try {
    const key = await named("Dash_Cutter");
    const s = await call("/api/timed/start", { game: "dash" }, key);
    const P = dashPlayer(s, key);
    await P.ev("go", null, { level: 15, w: 1 });
    await P.ev("cp", [1900, 200]);
    wait(30000);
    await P.ev("cp", [1950, 200]);
    await P.ev("stage", [100, 200], { s: 1 });
    wait(30000);
    await P.ev("stage", [100, -200], { s: 2 });
    wait(30000);
    // the boss beaten: the Master X cutscene (Dash drawn far from the arena), clock stopped
    assert.strictEqual((await P.ev("cut", [50, 425])).code, 200);
    await P.ev("pause", [50, 425], { why: "scene" });
    wait(500);
    await P.ev("touch", [300, 500], { i: 0 }); // (nothing about where he is counts now)
    wait(38500);
    await P.ev("stage", [280, 280], { s: "v" });
    await P.ev("resume", [280, 280]);
    wait(30000);
    // into the chase: its cutscene, then the chase
    await P.ev("cut", [200, 370]);
    await P.ev("pause", [200, 370], { why: "scene" });
    wait(15000);
    await P.ev("stage", [0, 301], { s: 3 });
    await P.ev("resume", [0, 301]);
    await P.run([2500, 301], 420);
    const g = await P.ev("goal", P.at(), { level: 15, w: 1 });
    assert.ok(g.j.ok, JSON.stringify(g.j));
    near(g.j.ms, 30000 * 4 + 6000, "the cutscenes don't count"); // (the parts and the chase)
    // a "cut" anywhere else is a cheat
    await P.ev("go", null, { level: 0, w: 1 });
    await P.ev("cut", [300, 301]);
    await P.run([6200, -40], 360);
    const g2 = await P.ev("goal", P.at(), { level: 0, w: 1 });
    assert.strictEqual(g2.j.why, "no cutscene here");
  } finally { clockOff(); }
});
test("DASH: a time from before setting a name, its recording, and the totals", async () => {
  clockOn();
  try {
    // with no name: a top-20 time keeps its recording until it's claimed
    const s = await call("/api/timed/start", { game: "dash" });
    const P = dashPlayer(s);
    await P.ev("go", null, { level: 1, w: 1 });
    const ms = await P.run([10100, 400], 360);
    const g = await P.ev("goal", P.at(), { level: 1, w: 1 });
    assert.ok(g.j.ok && !g.j.counted && g.j.rec, JSON.stringify(g.j));
    await call("/api/dash/rec", { run: s.j.run, token: s.j.token, id: g.j.rec, data: Buffer.from("recording!").toString("base64") });
    const key = await named("Dash_Later");
    const c = await call("/api/timed/claim", { run: s.j.run, token: s.j.token }, key);
    assert.deepStrictEqual(c.j.pending, ["dash-2"]);
    const e = S.DB.review.list[g.j.rec];
    assert.ok(e && e.pid && e.rec && e.notified);
    // the admin port lists it, and can approve it too
    const pend = await adm("/pending");
    assert.ok(pend.j.runs.some((x) => x.id === e.id && x.name === "Dash_Later" && x.link.endsWith("/admin/?run=" + e.id)));
    assert.strictEqual((await adm("/review", { id: e.id, ok: true })).j.done, "approved");
    near((await call("/api/board/dash-2", undefined, key)).j.me.s, ms);
    // a denied review: that player sees it
    const s2 = await call("/api/timed/start", { game: "dash" }, key);
    const Q = dashPlayer(s2, key);
    await Q.ev("go", null, { level: 1, w: 1 });
    await Q.run([10100, 400], 400);
    const g2 = await Q.ev("goal", Q.at(), { level: 1, w: 1 });
    assert.ok(g2.j.pending);
    assert.strictEqual((await call("/api/dash/review", { id: g2.j.rec, ok: false }, await kin())).j.done, "denied");
    const b = await call("/api/board/dash-2", undefined, key);
    assert.strictEqual(b.j.denied.why, "didn't pass the review");
    near(b.j.me.s, ms, "the approved time stays");
    // the area and full-game totals: the sum of each level's best, once every level has one
    const p = Object.values(S.DB.players.list).find((x) => x.name === "Dash_Later");
    for (let i = 1; i <= 16; i++) (S.DB.boards["dash-" + i] = S.DB.boards["dash-" + i] || {})[p.id] = [10000 * i, Date.now()];
    assert.strictEqual((await call("/api/board/dash-a1", undefined, key)).j.me.s, 10000 + 20000 + 30000 + 40000);
    assert.strictEqual((await call("/api/board/dash-ax", undefined, key)).j.me.s, 130000 + 140000 + 150000 + 160000);
    assert.strictEqual((await call("/api/board/dash-total", undefined, key)).j.me.s, 1360000);
    delete S.DB.boards["dash-16"][p.id];
    assert.ok(!(await call("/api/board/dash-total", undefined, key)).j.me);
    assert.ok((await call("/api/board/dash-a3", undefined, key)).j.me);
  } finally { clockOff(); }
});

// ---------------- the admins' usernames, hidden minimums, saved progress ----------------
test("Kineto's account: the admin code is the first password, then an ordinary one", async () => {
  const K = Object.values(S.DB.players.list).find((p) => p.name === "Kineto");
  let r = await call("/api/name", { name: "kineto" });
  assert.strictEqual(r.code, 409);
  assert.strictEqual(r.j.pass, true);
  r = await call("/api/name", { name: "Kineto", pass: "not-the-code" });
  assert.strictEqual(r.code, 403);
  r = await call("/api/name", { name: "Kineto", pass: ADMIN_KEY });
  assert.strictEqual(r.code, 200);
  assert.deepStrictEqual(r.j.player, { name: "Kineto", pass: true, email: "", role: "dev", dev: "kineto" });
  assert.ok(K.pass && !K.adminPass, "now an ordinary password");
  const key = r.j.key;
  r = await call("/api/pass", { pass: "kineto-new-pass-9", old: ADMIN_KEY }, key);
  assert.strictEqual(r.code, 200, "Kineto can change it");
  kinKey = key; // (every other login of theirs is signed out now)
  assert.strictEqual((await call("/api/name", { name: "Kineto", pass: ADMIN_KEY })).code, 403, "the admin code doesn't sign in any more");
  assert.strictEqual((await call("/api/name", { name: "Kineto", pass: "kineto-new-pass-9" })).code, 200);
  // (a new admin code in admins.json gives nothing back)
  assert.ok(K.pass && !K.adminPass);
});
test("the admin page: roles, helpers, the runs waiting by game", async () => {
  const k = await kin();
  let r = await call("/api/admin/me", {}, k);
  assert.strictEqual(r.j.role, "dev");
  r = await call("/api/admin/watch", { id: "gone" }, k);
  assert.strictEqual(r.code, 200, "dismissing a warning needs no player name");
  r = await call("/api/admin/pending", {}, kKey);
  assert.strictEqual(r.code, 403, "a player isn't staff");
  assert.strictEqual((await call("/api/admin/pending", {})).code, 401);
  // appoint a helper
  const h = await call("/api/name", { name: "Help_Er", pass: PW, mode: "create" });
  assert.strictEqual(h.code, 200);
  assert.strictEqual((await call("/api/admin/helper", { name: "Help_Er", on: true }, h.j.key)).code, 403, "only Digits and Kineto appoint");
  r = await call("/api/admin/helper", { name: "help_er", on: true }, k);
  assert.strictEqual(r.code, 200);
  assert.deepStrictEqual((await call("/api/me", undefined, h.j.key)).j.player, { name: "Help_Er", pass: true, email: "tester@example.com", role: "helper" });
  assert.deepStrictEqual((await call("/api/admin/helpers", {}, k)).j.helpers.map((x) => x.name), ["Help_Er"]);
  // a helper reviews, and nothing else
  r = await call("/api/admin/pending", {}, h.j.key);
  assert.strictEqual(r.code, 200);
  assert.ok(Array.isArray(r.j.games));
  assert.strictEqual(r.j.role, "helper");
  for (const c of ["/ban", "/geo", "/resets", "/helper", "/wipe"]) assert.strictEqual((await call("/api/admin" + c, { name: "Cave_Diver" }, h.j.key)).code, 403, c);
  assert.strictEqual((await call("/api/ban", { name: "Cave_Diver" }, h.j.key)).code, 403, "helpers can't ban");
  // the players list, for Digits and Kineto
  r = await call("/api/admin/players", { q: "help" }, k);
  assert.deepStrictEqual(r.j.players.map((p) => [p.name, p.role]), [["Help_Er", "helper"]]);
  // the party server asks who a key or a password is (the admin port)
  assert.deepStrictEqual((await adm("/who", { key: h.j.key })).j, { name: "Help_Er", dev: "", role: "helper" });
  assert.strictEqual((await adm("/who", { key: "x".repeat(30) })).j.role, "");
  assert.strictEqual((await adm("/check", { name: "Help_Er", pass: PW })).j.role, "helper");
  assert.strictEqual((await adm("/check", { name: "Help_Er", pass: "nope-nope" })).j.role, "");
  // and taken away
  r = await call("/api/admin/helper", { name: "Help_Er", on: false }, k);
  assert.strictEqual(r.code, 200);
  assert.strictEqual((await call("/api/admin/pending", {}, h.j.key)).code, 403);
});
test("every level's minimum is 1 second; the boards tag developers and helpers", async () => {
  for (let lv = 0; lv < 16; lv++) assert.strictEqual(DS.minMs(lv), 1000);
  for (const lv of T.GAMES.gp.levels) assert.strictEqual(T.minMs("gp", lv), 1000);
  assert.strictEqual(T.minMs("pol", 3, 7), 1000);
  const K = Object.values(S.DB.players.list).find((p) => p.name === "Kineto");
  const h = await call("/api/name", { name: "Tag_Helper", pass: PW, mode: "create" });
  const H = Object.values(S.DB.players.list).find((p) => p.name === "Tag_Helper");
  assert.strictEqual((await call("/api/admin/helper", { name: "Tag_Helper", on: true }, await kin())).code, 200);
  const b = (S.DB.boards["dash-5"] = S.DB.boards["dash-5"] || {});
  b[K.id] = [20000, 1];
  b[H.id] = [21000, 2];
  try {
    const rows = (await call("/api/board/dash-5")).j.rows;
    assert.deepStrictEqual(rows.slice(0, 2).map((r) => [r.name, r.role]), [["Kineto", "dev"], ["Tag_Helper", "helper"]]);
  } finally {
    delete b[K.id];
    delete b[H.id];
    await call("/api/admin/helper", { name: "Tag_Helper", on: false }, await kin());
    assert.ok(h.j.key);
  }
});
test("saved progress: the same on every device with the name, never overwritten by an older copy", async () => {
  assert.strictEqual((await call("/api/save/dash")).code, 401);
  let r = await call("/api/name", { name: "Two_Devices", pass: "pass1234" });
  const k1 = r.j.key;
  assert.deepStrictEqual((await call("/api/save/dash", undefined, k1)).j, { data: null, v: 0, ep: 0 });
  assert.strictEqual((await call("/api/save", { game: "dash", data: "uuuuAAAA", base: 0 }, k1)).j.v, 1);
  // the second device signs in: it gets the first one's save
  const k2 = (await call("/api/name", { name: "Two_Devices", pass: "pass1234" }, undefined, "10.9.9.9")).j.key;
  assert.deepStrictEqual((await call("/api/save/dash", undefined, k2)).j, { data: "uuuuAAAA", v: 1, ep: 0 });
  assert.strictEqual((await call("/api/save", { game: "dash", data: "uuuuBBBB", base: 1 }, k2)).j.v, 2);
  // the first device, still on version 1: told about version 2 instead (to combine them)
  r = await call("/api/save", { game: "dash", data: "uuuuCCCC", base: 1 }, k1);
  assert.strictEqual(r.code, 409);
  assert.deepStrictEqual([r.j.data, r.j.v], ["uuuuBBBB", 2]);
  assert.strictEqual((await call("/api/save", { game: "dash", data: "uuuuBBCC", base: 2 }, k1)).j.v, 3);
  // limits
  assert.strictEqual((await call("/api/save", { game: "maze", data: "x".repeat(600), base: 0 }, k1)).code, 400);
  assert.strictEqual((await call("/api/save", { game: "nope", data: "x", base: 0 }, k1)).code, 400);
  assert.strictEqual((await call("/api/save", { game: "maze", data: "12", base: 0 }, k1)).j.v, 1);
});

test("DASH save files: 3 kept apart; one erased is erased on every device", async () => {
  const k1 = (await call("/api/name", { name: "Three_Files", pass: PW, mode: "create" })).j.key;
  const k2 = (await call("/api/name", { name: "Three_Files", pass: PW, mode: "login" }, undefined, "10.9.9.8")).j.key;
  assert.strictEqual((await call("/api/save", { game: "dash", data: "file-one", base: 0 }, k1)).j.v, 1);
  assert.strictEqual((await call("/api/save", { game: "dash2", data: "file-two", base: 0 }, k1)).j.v, 1);
  assert.strictEqual((await call("/api/save", { game: "dash3", data: "file-three", base: 0 }, k1)).j.v, 1);
  assert.strictEqual((await call("/api/save/dash2", undefined, k2)).j.data, "file-two");
  // the first device erases file 2: the other one, saving on top of what it had, is told
  // it was erased (ep 1), so it drops its copy
  assert.deepStrictEqual((await call("/api/save/erase", { game: "dash2" }, k1)).j, { v: 2, ep: 1 });
  const r = await call("/api/save", { game: "dash2", data: "file-two-more", base: 1 }, k2);
  assert.strictEqual(r.code, 409);
  assert.deepStrictEqual([r.j.data, r.j.v, r.j.ep], [null, 2, 1]);
  assert.deepStrictEqual((await call("/api/save/dash2", undefined, k2)).j, { data: null, v: 2, ep: 1 });
  // played again from the start: kept with the erase count
  assert.deepStrictEqual((await call("/api/save", { game: "dash2", data: "new-two", base: 2 }, k2)).j, { v: 3, ep: 1 });
  // the other files are untouched
  assert.strictEqual((await call("/api/save/dash", undefined, k2)).j.data, "file-one");
  assert.strictEqual((await call("/api/save/dash3", undefined, k2)).j.data, "file-three");
  assert.strictEqual((await call("/api/save/erase", { game: "dash" })).code, 401);
  assert.strictEqual((await call("/api/save/erase", { game: "nope" }, k1)).code, 400);
});

test("DASH: no times from before the leaderboards; dk-scores erase takes all DASH runs off", async () => {
  const k = (await call("/api/name", { name: "Old_Timer", pass: PW, mode: "create" })).j.key;
  // everyone starts from zero: the old way in for a save's times is gone
  assert.strictEqual((await call("/api/dash/old", { times: [12000, 0, 25000], w: 1 }, k)).code, 404);
  const p = Object.values(S.DB.players.list).find((x) => x.name === "Old_Timer");
  assert.ok(!(S.DB.boards["dash-1"] || {})[p.id] && !p.dashWon);
  // two times, a run waiting for review and a "Denied" note
  S.DB.boards["dash-1"] = S.DB.boards["dash-1"] || {}; S.DB.boards["dash-3"] = S.DB.boards["dash-3"] || {};
  S.DB.boards["dash-1"][p.id] = [12000, Date.now()]; S.DB.boards["dash-3"][p.id] = [25000, Date.now()];
  S.DB.review.list["oldTimerReview1"] = { id: "oldTimerReview1", board: "dash-2", ms: 15000, at: Date.now(), pid: p.id, rec: false, z: false, run: "" };
  S.DB.denied["dash-4"] = S.DB.denied["dash-4"] || {};
  S.DB.denied["dash-4"][p.id] = [900, Date.now(), "faster than the level allows"];
  S.DB.boards.wumpus = S.DB.boards.wumpus || {};
  S.DB.boards.wumpus[p.id] = [7, Date.now()];
  let r = await adm("/erase", { name: "Old_Timer" });
  assert.deepStrictEqual(r.j, { ok: true, n: 4 });
  assert.ok(!S.DB.boards["dash-1"][p.id] && !S.DB.boards["dash-3"][p.id]);
  assert.ok(!S.DB.review.list["oldTimerReview1"]);
  assert.ok(!S.DB.denied["dash-4"][p.id]);
  assert.ok(S.DB.boards.wumpus[p.id], "other games stay");
  const b = await call("/api/board/dash-total");
  assert.ok(!b.j.rows.some((x) => x.name === "Old_Timer"));
  assert.strictEqual((await adm("/erase", { name: "Nobody_Here" })).code, 404);
});

// ---------------- accounts: passwords, and a forgotten one ----------------
async function callDev(p, body, dev, key, ip) {
  if (p === "/api/name" && body && !("email" in body)) body = { ...body, email: "tester@example.com" };
  // ([2026-12-14] an email needs the "13 or older" box: ticked unless said)
  if ((p === "/api/name" || p === "/api/email") && body && body.email && !("age" in body)) body = { ...body, age: true };
  const h = { "Content-Type": "application/json", Origin: "https://digitsandkineto.com", "X-DK-Dev": dev };
  if (key) h["X-DK-Key"] = key;
  if (ip) h["CF-Connecting-IP"] = ip;
  const r = await fetch(base + p, body === undefined ? { headers: h } : { method: "POST", headers: h, body: JSON.stringify(body) });
  return { code: r.status, j: await r.json() };
}
async function waitNote(pred) {
  for (let i = 0; i < 100; i++) { const n = NOTES.find(pred); if (n) return n; await new Promise((ok) => setTimeout(ok, 20)); }
  return null;
}
test("accounts: an email at sign-up (or skipped), added or changed with the password", async () => {
  const ip = "10.7.0.9";
  let r = await call("/api/name", { name: "Skip_Mail", pass: "eight888", mode: "create", email: "" }, undefined, ip);
  assert.strictEqual(r.code, 200, "the email can be skipped");
  assert.strictEqual(r.j.player.email, "");
  r = await call("/api/name", { name: "Mail_Less", pass: "eight888", mode: "create", email: "not-an-email" }, undefined, ip);
  assert.strictEqual(r.code, 400);
  assert.ok(!(await adm("/players?q=mail_less")).j.players.length, "nothing was made");
  r = await call("/api/name", { name: "Mail_Less", pass: "eight888", mode: "create", email: " Me@Example.COM " }, undefined, ip);
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.player.email, "me@example.com");
  const k = r.j.key;
  assert.strictEqual((await call("/api/me", undefined, k)).j.player.email, "me@example.com");
  r = await call("/api/email", { email: "new@example.com", pass: "wrong-pass" }, k, ip);
  assert.strictEqual(r.code, 403, "needs the password");
  r = await call("/api/email", { email: "nope", pass: "eight888" }, k, ip);
  assert.strictEqual(r.code, 400);
  r = await call("/api/email", { email: "new@example.com", pass: "eight888" }, k, ip);
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.player.email, "new@example.com");
  assert.strictEqual((await call("/api/email", { email: "x@example.com", pass: "eight888" }, undefined, ip)).code, 401);
  // logging in on another device doesn't need (or change) it
  r = await call("/api/name", { name: "mail_less", pass: "eight888", mode: "login", email: "" }, undefined, "10.7.0.10");
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.player.email, "new@example.com");
});
test("accounts: a password is required (8 to 64), and log in never makes an account", async () => {
  const ip = "10.7.0.1";
  let r = await call("/api/name", { name: "Pw_Person", mode: "create" }, undefined, ip);
  assert.strictEqual(r.code, 400);
  assert.strictEqual(r.j.needPass, true);
  r = await call("/api/name", { name: "Pw_Person", pass: "seven77", mode: "create" }, undefined, ip);
  assert.strictEqual(r.code, 400, "7 characters is too short");
  r = await call("/api/name", { name: "Pw_Person", pass: "x".repeat(65), mode: "create" }, undefined, ip);
  assert.strictEqual(r.code, 400);
  assert.ok(!(await adm("/players?q=pw_person")).j.players.length, "nothing was made");
  r = await call("/api/name", { name: "Pw_Person", pass: "eight888", mode: "create" }, undefined, ip);
  assert.strictEqual(r.code, 200);
  const k1 = r.j.key;
  assert.deepStrictEqual(r.j.player, { name: "Pw_Person", pass: true, email: "tester@example.com" });
  // taken (capitals don't count), and a log-in to a name nobody has
  r = await call("/api/name", { name: "PW_PERSON", pass: "eight888", mode: "create" }, undefined, ip);
  assert.strictEqual(r.code, 409);
  r = await call("/api/name", { name: "Nobody_Here", pass: "eight888", mode: "login" }, undefined, ip);
  assert.strictEqual(r.code, 404);
  assert.strictEqual(r.j.none, true);
  assert.ok(!(await adm("/players?q=nobody_here")).j.players.length, "a log-in never makes an account");
  r = await call("/api/name", { name: "pw_person", pass: "wrong-one", mode: "login" }, undefined, ip);
  assert.strictEqual(r.code, 403);
  r = await call("/api/name", { name: "pw_person", pass: "eight888", mode: "login" }, undefined, ip);
  assert.strictEqual(r.code, 200);
  // the password can change, never go
  assert.strictEqual((await call("/api/pass", { pass: "" }, k1)).code, 400);
  assert.strictEqual((await call("/api/pass", { pass: "short" }, k1)).code, 400);
  // [2026-12-27] the current password, and every other device signed out
  const k2 = (await call("/api/name", { name: "Pw_Person", pass: "eight888", mode: "login" }, undefined, ip)).j.key;
  assert.strictEqual((await call("/api/pass", { pass: "a-new-password" }, k1)).code, 403);
  assert.strictEqual((await call("/api/pass", { pass: "a-new-password", old: "not-it-at-all" }, k1)).code, 403);
  assert.strictEqual((await call("/api/pass", { pass: "a-new-password", old: "eight888" }, k1)).code, 200);
  assert.strictEqual((await call("/api/email", { email: "a@b.co", pass: "a-new-password", age: true }, k2)).code, 401, "the other device is signed out");
  assert.strictEqual((await call("/api/pass", { pass: "a-new-password", old: "a-new-password" }, k1)).code, 200, "this one stays");
  assert.strictEqual((await call("/api/name", { name: "Pw_Person", pass: "eight888", mode: "login" }, undefined, ip)).code, 403);
  assert.strictEqual((await call("/api/name", { name: "Pw_Person", pass: "a-new-password", mode: "login" }, undefined, ip)).code, 200);
  // a new name: not one that's taken; "create" on a signed-in device makes a second account
  assert.strictEqual((await call("/api/name", { name: "Cave_Diver", mode: "rename" }, k1)).code, 409);
  assert.strictEqual((await call("/api/name", { name: "Pw_Person", pass: "whatever1", mode: "create" }, k1)).code, 409);
  r = await call("/api/name", { name: "Pw_Second", pass: "second-pw", mode: "create" }, k1, ip);
  assert.strictEqual(r.code, 200);
  assert.strictEqual((await call("/api/me", undefined, k1)).j.player.name, "Pw_Person", "the first account is still there");
  assert.strictEqual((await call("/api/me", undefined, r.j.key)).j.player.name, "Pw_Second");
  assert.strictEqual((await call("/api/name", { name: "Pw_Renamed", mode: "rename" }, r.j.key)).j.player.name, "Pw_Renamed");
  assert.strictEqual((await call("/api/name", { name: "Pw_Nobody", mode: "rename" })).code, 401);
});
test("forgot password: a phone notice saying if the device signed in before; approved, that device sets a new one", async () => {
  const devA = "deviceAAAAAAAAAAAAAAAA", devB = "deviceBBBBBBBBBBBBBBBB", devC = "deviceCCCCCCCCCCCCCCCC";
  let r = await callDev("/api/name", { name: "Forgetful_1", pass: "first-password", mode: "create" }, devA, undefined, "10.8.0.1");
  assert.strictEqual(r.code, 200);
  await callDev("/api/signout", {}, devA, r.j.key);
  assert.strictEqual((await callDev("/api/name", { name: "Forgetful_1", pass: "first-password", mode: "login" }, devA, undefined, "10.8.0.1")).code, 200);
  // devA (signed in twice before) asks, devB (never) asks
  NOTES.length = 0;
  r = await callDev("/api/forgot", { name: "forgetful_1" }, devA, undefined, "10.8.0.2");
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.state, "open");
  const A = r.j;
  const day = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });
  let n = await waitNote((x) => x.click && x.click.endsWith(A.id));
  assert.ok(n, "a phone notice went out");
  assert.strictEqual(n.title, "D&K account: password reset");
  assert.strictEqual(n.tags, "key");
  assert.ok(n.body.startsWith("Password reset request for Forgetful_1. This device: signed in to Forgetful_1 before, 2 times, last on " + day + "."), n.body);
  assert.strictEqual(n.click, "https://digitsandkineto.com/admin/?reset=" + A.id);
  const B = (await callDev("/api/forgot", { name: "Forgetful_1" }, devB, undefined, "10.8.0.3")).j;
  n = await waitNote((x) => x.click && x.click.endsWith(B.id));
  assert.ok(n.body.startsWith("Password reset request for Forgetful_1. This device: never signed in to Forgetful_1."), n.body);
  // the same device asking again: the same request, no second notice
  const count = NOTES.length;
  const A2 = (await callDev("/api/forgot", { name: "Forgetful_1" }, devA, undefined, "10.8.0.2")).j;
  assert.strictEqual(A2.id, A.id);
  await new Promise((ok) => setTimeout(ok, 100));
  assert.strictEqual(NOTES.length, count);
  assert.strictEqual((await callDev("/api/forgot/state", { id: A.id, token: A.token }, devA)).code, 404, "the old token is replaced");
  const tokA = A2.token;
  // only that device, with its token
  assert.strictEqual((await callDev("/api/forgot/state", { id: A.id, token: tokA }, devB)).code, 404);
  assert.strictEqual((await callDev("/api/forgot/state", { id: A.id, token: "nope" }, devA)).code, 404);
  assert.strictEqual((await callDev("/api/forgot/state", { id: A.id, token: tokA }, devA)).j.state, "open");
  assert.strictEqual((await callDev("/api/forgot/finish", { id: A.id, token: tokA, pass: "brand-new-pw" }, devA)).code, 409, "not before it's approved");
  assert.strictEqual((await callDev("/api/forgot", { name: "No_Such_One" }, devA, undefined, "10.8.0.2")).code, 404);
  // Digits or Kineto: see it and decide (a DASH admin key)
  assert.strictEqual((await call("/api/reset/info", { id: A.id }, kKey, "10.8.0.4")).code, 403);
  let v = (await call("/api/reset/info", { id: A.id }, await kin(), "10.8.0.4")).j;
  assert.strictEqual(v.name, "Forgetful_1");
  assert.strictEqual(v.state, "open");
  assert.strictEqual(v.seen.n, 2);
  v = (await call("/api/reset/decide", { id: A.id, ok: true }, await kin(), "10.8.0.4")).j;
  assert.strictEqual(v.state, "approved");
  assert.strictEqual(v.by, "Kineto");
  assert.strictEqual((await call("/api/reset/decide", { id: B.id, ok: false }, await kin(), "10.8.0.4")).j.state, "denied");
  assert.strictEqual((await call("/api/reset/decide", { id: B.id, ok: true }, await kin(), "10.8.0.4")).j.state, "denied", "a decision stands");
  // denied: devB can't set one
  assert.strictEqual((await callDev("/api/forgot/state", { id: B.id, token: B.token }, devB)).j.state, "denied");
  assert.strictEqual((await callDev("/api/forgot/finish", { id: B.id, token: B.token, pass: "hacker-pass" }, devB)).code, 409);
  // approved: devA sets a new one and is signed in
  assert.strictEqual((await callDev("/api/forgot/finish", { id: A.id, token: tokA, pass: "short" }, devA)).code, 400);
  r = await callDev("/api/forgot/finish", { id: A.id, token: tokA, pass: "brand-new-pw" }, devA);
  assert.strictEqual(r.code, 200);
  assert.strictEqual((await call("/api/me", undefined, r.j.key)).j.player.name, "Forgetful_1");
  assert.strictEqual((await callDev("/api/forgot/state", { id: A.id, token: tokA }, devA)).code, 404, "used up");
  assert.strictEqual((await call("/api/name", { name: "Forgetful_1", pass: "first-password", mode: "login" }, undefined, "10.8.0.5")).code, 403);
  assert.strictEqual((await call("/api/name", { name: "Forgetful_1", pass: "brand-new-pw", mode: "login" }, undefined, "10.8.0.5")).code, 200);
  // dk-scores: the list, and a decision
  const C = (await callDev("/api/forgot", { name: "Forgetful_1" }, devC, undefined, "10.8.0.6")).j;
  let list = (await adm("/resets")).j.resets;
  assert.ok(list.some((x) => x.id === B.id && x.state === "denied"));
  assert.ok(list.some((x) => x.id === C.id && x.state === "open" && x.link.endsWith(C.id) && x.line.includes("never signed in")));
  assert.strictEqual((await adm("/reset", { id: B.id, ok: true })).code, 409);
  assert.strictEqual((await adm("/reset", { id: C.id, ok: true })).j.state, "approved");
  // 7 days on: gone
  S.DB.resets.list[C.id].decidedAt -= 8 * 24 * 3600000;
  assert.strictEqual((await callDev("/api/forgot/state", { id: C.id, token: C.token }, devC)).code, 404);
  // at most 3 requests a day for one account
  let last = 0;
  for (const d of ["deviceDDDDDDDDDDDDDDDD", "deviceEEEEEEEEEEEEEEEE", "deviceFFFFFFFFFFFFFFFF"]) last = (await callDev("/api/forgot", { name: "Forgetful_1" }, d, undefined, "10.8.0.7")).code;
  assert.strictEqual(last, 429);
  // nothing secret on disk
  S.flush();
  const saved = fs.readFileSync(path.join(process.env.DATA_DIR, "resets.json"), "utf8");
  assert.ok(!saved.includes(B.token) && !saved.includes("hacker-pass"));
});

test("/ban deletes the account and blocks its username (not the Wi-Fi); /unban; wiping every board", async () => {
  const k = (await call("/api/name", { name: "Bad_Player", pass: PW, mode: "create" })).j.key;
  const p = Object.values(S.DB.players.list).find((x) => x.name === "Bad_Player");
  S.DB.boards.wumpus = S.DB.boards.wumpus || {}; S.DB.boards.wumpus[p.id] = [9, Date.now()];
  S.DB.boards["gp-1"] = S.DB.boards["gp-1"] || {}; S.DB.boards["gp-1"][p.id] = [9000, Date.now()];
  await call("/api/save", { game: "maze", data: "x", v: 0 }, k);
  assert.strictEqual((await call("/api/ban", { name: "Bad_Player" }, kKey)).code, 403);
  assert.strictEqual((await call("/api/ban", { name: "Kineto" }, await kin())).code, 403, "a developer can't be banned");
  let r = await call("/api/ban", { name: "bad_player" }, await kin());
  assert.strictEqual(r.code, 200);
  assert.ok(/Banned Bad_Player/.test(r.j.text));
  assert.ok(!S.DB.players.list[p.id] && !S.DB.boards.wumpus[p.id] && !S.DB.boards["gp-1"][p.id] && !S.DB.saves[p.id]);
  assert.strictEqual((await call("/api/me", undefined, k)).j.player || null, null, "its key is gone");
  // the username can't be made again; the same device (and Wi-Fi) can make another account
  assert.strictEqual((await call("/api/name", { name: "Bad_Player", pass: PW, mode: "create" })).code, 400);
  assert.strictEqual((await call("/api/name", { name: "Good_Player", pass: PW, mode: "create" })).code, 200);
  assert.strictEqual((await call("/api/ban", { name: "Bad_Player" }, await kin())).code, 404);
  r = await call("/api/unban", { name: "Bad_Player" }, await kin());
  assert.ok(/again/.test(r.j.text));
  assert.strictEqual((await call("/api/name", { name: "Bad_Player", pass: PW, mode: "create" })).code, 200);
  // dk-scores ban / wipe
  assert.strictEqual((await adm("/ban", { name: "Bad_Player" })).code, 200);
  assert.ok((await adm("/banned", {})).j.banned.some((x) => x.name === "Bad_Player"));
  const g = Object.values(S.DB.players.list).find((x) => x.name === "Good_Player");
  S.DB.boards.maze = S.DB.boards.maze || {}; S.DB.boards.maze[g.id] = [4, Date.now()];
  assert.strictEqual((await adm("/wipe", {})).code, 400, "needs sure: WIPE");
  r = await adm("/wipe", { sure: "WIPE" });
  assert.ok(r.j.ok && r.j.n >= 1);
  assert.deepStrictEqual(S.DB.boards, {});
  assert.deepStrictEqual(S.DB.play, {});
  assert.ok(S.DB.players.list[g.id], "accounts stay");
  assert.strictEqual((await call("/api/board/maze")).j.rows.length, 0);
});

// ---------------- [2026-12-08] ----------------
test("Digits's and Kineto's runs go straight on the board; a helper can't approve their own run", async () => {
  const K = Object.values(S.DB.players.list).find((p) => p.name === "Kineto");
  const out = S.dashTime("dash-9", K, 12345, null, {});
  assert.deepStrictEqual([out.recorded, out.pending], [true, false]);
  assert.strictEqual(S.DB.boards["dash-9"][K.id][0], 12345);
  delete S.DB.boards["dash-9"][K.id];
  // a helper's run waits for review, like anyone's
  const h = await call("/api/name", { name: "Own_Runner", pass: PW, mode: "create" });
  const k = await kin();
  assert.strictEqual((await call("/api/admin/helper", { name: "Own_Runner", on: true }, k)).code, 200);
  const H = Object.values(S.DB.players.list).find((p) => p.name === "Own_Runner");
  try {
    const r = S.dashTime("dash-9", H, 23456, null, { rec: false });
    assert.strictEqual(r.pending, true);
    const id = r.entry.id;
    assert.strictEqual((await call("/api/admin/run", { id, nodata: true }, h.j.key)).j.own, true);
    let a = await call("/api/dash/review", { id, ok: true }, h.j.key);
    assert.strictEqual(a.code, 403);
    assert.strictEqual(a.j.own, true);
    a = await call("/api/admin/review", { id, ok: true }, h.j.key);
    assert.strictEqual(a.code, 403, JSON.stringify(a.j));
    assert.ok(S.DB.review.list[id], "still waiting");
    // another helper (or Digits or Kineto) can
    assert.ok(!(await call("/api/admin/run", { id, nodata: true }, k)).j.own);
    a = await call("/api/dash/review", { id, ok: true }, k);
    assert.strictEqual(a.j.done, "approved");
    assert.strictEqual(S.DB.boards["dash-9"][H.id][0], 23456);
  } finally {
    delete S.DB.boards["dash-9"][H.id];
    await call("/api/admin/helper", { name: "Own_Runner", on: false }, k);
  }
});
test("every game's playtime, deaths, Wumpus rooms and Maze Man 2 mazes: no more than could happen", async () => {
  clockOn();
  try {
    const key = await named("Count_Er");
    const send = async (game, body) => {
      const r = await fetch(base + "/api/play/tick", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://digitsandkineto.com", "X-DK-Key": key }, body: JSON.stringify({ game, ...body }) });
      return { code: r.status, j: await r.json() };
    };
    for (const g of ["wumpus", "maze", "gp", "pol"]) assert.strictEqual((await send(g, { ms: 5000 })).code, 200, g);
    assert.strictEqual((await send("nope", { ms: 5000 })).code, 400);
    // deaths: at most 2 a second since the last check-in (a minute's worth at most)
    wait(10000);
    let r = await send("gp", { ms: 3000, c: { deaths: 5 } });
    assert.strictEqual(r.j.counts.deaths, 5);
    wait(1000);
    r = await send("gp", { c: { deaths: 500 } });
    assert.strictEqual(r.j.counts.deaths, 2);
    // a count a game doesn't have is left out
    r = await send("gp", { c: { rooms: 5 } });
    assert.deepStrictEqual(r.j.counts, {});
    wait(10000);
    r = await send("wumpus", { c: { rooms: 12, deaths: 1 } });
    assert.deepStrictEqual(r.j.counts, { rooms: 12, deaths: 1 });
    wait(10000);
    r = await send("maze", { c: { mazes: 3 } });
    assert.deepStrictEqual(r.j.counts, { mazes: 3 });
    const row = async (b) => ((await call("/api/board/" + b, undefined, key)).j.me || {}).s;
    assert.strictEqual(await row("gp-deaths"), 7);
    assert.strictEqual(await row("gp-deaths7"), 7);
    assert.strictEqual(await row("wumpus-rooms"), 12);
    assert.strictEqual(await row("wumpus-deaths"), 1);
    assert.strictEqual(await row("maze-mazes"), 3);
    assert.ok((await row("pol-play")) >= 5000);
    // dk-scores remove takes a count off
    assert.strictEqual((await adm("/remove", { name: "Count_Er", board: "gp-deaths" })).code, 200);
    assert.strictEqual(await row("gp-deaths"), undefined);
  } finally { clockOff(); }
});
test("Wumpus Hunt: the game gets the cave, packed, and the same dice as the server", async () => {
  const s = await call("/api/wumpus/start", { mode: "predator" });
  assert.strictEqual(s.code, 200);
  // (any byte can come out of the scrambling, a " too: what can't show is the cave's own text)
  assert.ok(s.j.cave && !/"(rs|w|p|b)"/.test(Buffer.from(s.j.cave, "base64").toString("latin1")), "not readable as it is");
  const r = S.runs.get(s.j.run);
  const k = Buffer.from(s.j.run);
  const raw = Buffer.from(s.j.cave, "base64");
  for (let i = 0; i < raw.length; i++) raw[i] ^= k[i % k.length] ^ ((i * 151) & 255);
  const [w, p, , rs] = JSON.parse(raw.toString());
  assert.deepStrictEqual(w, r.cave.w.map((q) => [q.x, q.y]));
  assert.deepStrictEqual(p, r.cave.p.map((q) => [q.x, q.y]));
  assert.strictEqual(rs, r.cave.rs);
});

test("DASH: a level's time is the game's clock; the server's only checks it", () => {
  // 19.08 s by the game (1145 frames), the server saw 16.06 s (its "go" came in late): the game's
  assert.strictEqual(S.dashMs(1145, 16060), 19080);
  // shown like the game shows it: hundredths, rounded down (1144.9 frames = 19.0816 s)
  assert.strictEqual(S.dashMs(1144.9, 19100), 19080);
  // a little faster than the server saw (a late "goal"): still the game's
  assert.strictEqual(S.dashMs(1145, 20000), 19080);
  // much faster than the server saw: the server's
  assert.strictEqual(S.dashMs(600, 20000), 20000);
  // an old game without its clock: the server's
  assert.strictEqual(S.dashMs(undefined, 16060), 16060);
  assert.strictEqual(S.dashMs(0, 16060), 16060);
});

test("DASH: runs already waiting for review are re-timed by the game's clock once", () => {
  const pid = 987654;
  S.DB.boards["dash-1"] = S.DB.boards["dash-1"] || {};
  S.DB.boards["dash-1"][pid] = [17830, Date.now()];
  S.DB.review.list.slowNow = { id: "slowNow", board: "dash-1", pid, ms: 16060, gt: 1145, at: Date.now(), rec: false };
  S.DB.review.list.stillBest = { id: "stillBest", board: "dash-1", pid, ms: 16000, gt: 1020, at: Date.now(), rec: false };
  S.retimeReviews();
  assert.ok(!S.DB.review.list.slowNow, "19.08 s isn't better than 17.83 s: taken off");
  assert.strictEqual(S.DB.review.list.stillBest.ms, 17000);
  S.DB.review.list.stillBest.ms = 1;
  S.retimeReviews();
  assert.strictEqual(S.DB.review.list.stillBest.ms, 1, "only once");
  delete S.DB.review.list.stillBest;
  delete S.DB.boards["dash-1"][pid];
});

test("DASH steady check: a game clock that falls behind the server's sends the time to review; a steady one doesn't", async () => {
  clockOn();
  const fake = [];
  try {
    // 20 better times already on 1-1: these runs aren't top 20 on their own
    S.DB.boards["dash-1"] = S.DB.boards["dash-1"] || {};
    for (let i = 0; i < 20; i++) { const id = 880000 + i; fake.push(id); S.DB.players.list[id] = { id, name: "Fast_" + i, lc: "fast_" + i, at: Date.now() }; S.DB.boards["dash-1"][id] = [1000 + i, Date.now()]; }
    const L = DS.LEVELS[0];
    const level = async (name, rate) => {
      const key = await named(name);
      const s = await call("/api/timed/start", { game: "dash" }, key);
      const P = dashPlayer(s, key);
      await P.ev("go", null, { level: 0, paused: true, w: 0 });
      wait(1500);
      let g = 0;
      await P.ev("resume", L.spawn, { gt: 0 });
      // a check-in each second: the game's clock moves rate of a second each time
      const to = [6200, -40], n = 18;
      for (let i = 1; i <= n; i++) {
        wait(1000); g += 1000 * rate;
        // (one check-in late by 300 ms: the network; that alone isn't the game)
        if (i === 9) wait(300);
        await P.ev("cp", [L.spawn[0] + ((to[0] - L.spawn[0]) * i) / n, L.spawn[1] + ((to[1] - L.spawn[1]) * i) / n], { gt: (g * 60) / 1000 });
        if (i === 9) { wait(-300); }
      }
      return (await P.ev("goal", P.at(), { level: 0, gt: (g * 60) / 1000, w: 0 })).j;
    };
    const steady = await level("Steady_Clock", 1);
    assert.ok(steady.ok && !steady.denied, JSON.stringify(steady));
    assert.ok(!steady.pending, "steady: straight on the board, as before");
    const slow = await level("Slow_Clock", 0.95);
    assert.ok(slow.ok, JSON.stringify(slow));
    assert.strictEqual(slow.pending, true, "fell 0.9 s behind: to review");
    const pid = Object.values(S.DB.players.list).find((p) => p.name === "Slow_Clock").id;
    const e = Object.values(S.DB.review.list).find((x) => x.pid === pid);
    assert.ok(e && e.lag >= 700 && e.lag <= 900, "lag " + (e && e.lag)); // (the last few check-ins are taken together: a little less than all 0.9 s)
    assert.strictEqual((await call("/api/dash/rec/" + e.id)).j.lag, e.lag, "the reviewers see it");
    // [2026-12-09] approved: on the board with the lag added (the time the run really took)
    const ms = e.ms, lag = e.lag;
    const ap = await adm("/review", { id: e.id, ok: true });
    assert.strictEqual(ap.code, 200, JSON.stringify(ap.j));
    assert.strictEqual(ap.j.ms, ms + lag);
    assert.strictEqual(S.DB.boards["dash-1"][pid][0], ms + lag);
    delete S.DB.boards["dash-1"][pid];
  } finally {
    clockOff();
    for (const id of fake) { delete S.DB.boards["dash-1"][id]; delete S.DB.players.list[id]; }
  }
});

test("digitsofpi314159: signs in to Digitsofpi's account (still shown as Digitsofpi); nobody can take it", async () => {
  const d = await call("/api/name", { name: "Digitsofpi", pass: DIGITS_KEY }, undefined, "10.31.4.1");
  assert.strictEqual(d.code, 200, JSON.stringify(d.j));
  const a = await call("/api/name", { name: "digitsofpi314159", pass: DIGITS_KEY, mode: "login" }, undefined, "10.31.4.2");
  assert.strictEqual(a.code, 200, JSON.stringify(a.j));
  assert.strictEqual(a.j.player.name, "Digitsofpi");
  assert.strictEqual((await call("/api/me", undefined, a.j.key)).j.player.name, "Digitsofpi");
  assert.strictEqual((await call("/api/name", { name: "digitsofpi314159", pass: "wrong-pass-123", mode: "login" }, undefined, "10.31.4.3")).code, 403);
  assert.strictEqual((await call("/api/name", { name: "Digitsofpi314159", pass: PW, mode: "create" }, undefined, "10.31.4.4")).code, 409, "taken");
  const other = await named("Alias_Taker");
  assert.notStrictEqual((await call("/api/name", { name: "digitsofpi314159", mode: "rename" }, other)).code, 200);
  const same = await call("/api/name", { name: "digitsofpi314159", mode: "rename" }, a.j.key);
  assert.strictEqual(same.j.player.name, "Digitsofpi", "Digits renaming to it: nothing changes");
  assert.strictEqual((await adm("/rename", { name: "Alias_Taker", to: "digitsofpi314159" })).code, 409);
});

test("the leaderboard search finds players by name (and dev / helper), with their best places", async () => {
  const k = await named("Findable_Fox");
  const pid = Object.values(S.DB.players.list).find((p) => p.name === "Findable_Fox").id;
  S.DB.boards.wumpus = S.DB.boards.wumpus || {};
  S.DB.boards.wumpus[pid] = [99999, Date.now()];
  let r = await call("/api/find?q=findable");
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.j.players[0].name, "Findable_Fox");
  assert.deepStrictEqual(r.j.players[0].spots[0], { board: "wumpus", r: 1, s: 99999 });
  assert.strictEqual((await call("/api/find?q=nobody_like_this")).j.players.length, 0);
  // not on any board: not listed; hidden: not listed
  await named("Findable_Nothing");
  assert.ok(!(await call("/api/find?q=findable")).j.players.some((p) => p.name === "Findable_Nothing"));
  S.DB.players.list[pid].hide = true;
  assert.strictEqual((await call("/api/find?q=findable")).j.players.length, 0);
  delete S.DB.players.list[pid].hide;
  delete S.DB.boards.wumpus[pid];
  void k;
});

test("/report: a helper sends a player's chat lines; only Digits and Kineto see them, and can ban or dismiss", async () => {
  const before = NOTES.length;
  const hk = await named("Report_Helper");
  await named("Report_Target");
  await adm("/helper", { name: "Report_Helper", on: true });
  const plain = await named("Report_Plain");
  // ([2026-12-10] any signed-in player can report: once a player every 30 minutes, 5 an hour; not themselves)
  assert.strictEqual((await call("/api/report", { name: "Report_Other", lines: ["hi"] })).code, 401, "signed in only");
  const pr = await call("/api/report", { name: "Report_Other", lines: ["hi"] }, plain);
  assert.strictEqual(pr.code, 200, JSON.stringify(pr.j));
  assert.match(pr.j.text, /^Reported Report_Other/);
  assert.match((await call("/api/report", { name: "report_other", lines: ["hi"] }, plain)).j.text, /a moment ago/, "once every 30 minutes");
  assert.strictEqual((await call("/api/report", { name: "Report_Plain" }, plain)).code, 400, "not themselves");
  for (let i = 0; i < 4; i++) assert.strictEqual((await call("/api/report", { name: "Report_X" + i }, plain)).code, 200);
  assert.strictEqual((await call("/api/report", { name: "Report_X9" }, plain)).code, 429, "5 an hour");
  const r = await call("/api/report", { name: "report_target", lines: ["you all stink", "x".repeat(400)], party: "ABCD" }, hk);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.match(r.j.text, /Reported Report_Target with the chat/);
  await new Promise((ok) => setTimeout(ok, 150));
  assert.ok(NOTES.slice(before).some((n) => /^Report: Report_Target/.test(n.title || "")), "a phone notice");
  // (helpers can't list or decide them)
  assert.strictEqual((await call("/api/admin/reports", {}, hk)).code, 403);
  const list = await call("/api/admin/reports", {}, await kin());
  const e = list.j.reports.find((x) => x.name === "Report_Target");
  assert.ok(e && e.state === "open" && e.by === "Report_Helper" && e.byRole === "helper" && e.account);
  assert.strictEqual(list.j.reports.find((x) => x.name === "Report_Other").byRole, "player");
  // (an older game's lines: the player's own, kept as { n, x })
  assert.deepStrictEqual(e.lines[0], { n: "report_target", x: "you all stink" });
  assert.strictEqual(e.lines[1].x.length, 300);
  const d = await call("/api/admin/report", { id: e.id, ban: true }, await kin());
  assert.strictEqual(d.code, 200, JSON.stringify(d.j));
  assert.match(d.j.text, /Banned Report_Target/);
  assert.strictEqual((await call("/api/admin/report", { id: e.id, ban: false }, await kin())).code, 409, "only once");
  assert.ok(!Object.values(S.DB.players.list).some((p) => p.name === "Report_Target"));
  await adm("/unban", { name: "Report_Target" });
});

test("[2026-12-15] /report sends the whole chat; the lines marked when banning go to the player's ban box, and a ban takes them out of their party", async () => {
  const rk = await named("Rep2_Reporter");
  const tk = await named("Rep2_Target");
  const chat = [{ n: "Rep2_Reporter", x: "hi all" }, { n: "Rep2_Target", x: "you are ### dumb" }, { n: "Someone", x: "stop" }, { n: "rep2_target", x: "no u" }, { n: "Rep2_Target", x: "ok fine" }];
  const r = await call("/api/report", { name: "Rep2_Target", lines: chat, party: "P1" }, rk);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const list = await call("/api/admin/reports", {}, await kin());
  const e = list.j.reports.find((x) => x.name === "Rep2_Target");
  assert.deepStrictEqual(e.lines, chat, "everyone's lines, in order");
  // a temp ban with lines 1 and 3 marked (and 2, someone else's, and 9, not there: left out)
  KICKS.length = 0;
  const d = await call("/api/admin/report", { id: e.id, tempban: 600, flag: [3, 1, 2, 9, 1] }, await kin());
  assert.strictEqual(d.code, 200, JSON.stringify(d.j));
  const after = (await call("/api/admin/reports", {}, await kin())).j.reports.find((x) => x.id === e.id);
  assert.deepStrictEqual(after.flag, [1, 3]);
  const me = await call("/api/me", undefined, tk);
  assert.strictEqual(me.code, 200);
  assert.strictEqual(me.j.ban.name, "Rep2_Target");
  assert.ok(me.j.ban.until > Date.now());
  assert.deepStrictEqual(me.j.ban.msgs, ["you are ### dumb", "no u"], "as typed, in order");
  const locked = await call("/api/save/dash", undefined, tk);
  assert.strictEqual(locked.code, 403);
  assert.deepStrictEqual(locked.j.ban.msgs, ["you are ### dumb", "no u"], "with every locked answer");
  await new Promise((ok) => setTimeout(ok, 150));
  assert.ok(KICKS.some((k) => k.path === "/api/acct-kick" && k.name === "Rep2_Target" && k.token === token), "out of the party");
  // a chat command's temp ban: no lines ("banned by an admin")
  await adm("/unban", { name: "Rep2_Target" });
  assert.ok(!(await call("/api/me", undefined, tk)).j.ban, "over");
  assert.strictEqual((await call("/api/tempban", { name: "Rep2_Target", secs: 60 }, await kin())).code, 200);
  assert.deepStrictEqual((await call("/api/me", undefined, tk)).j.ban.msgs, []);
  await adm("/unban", { name: "Rep2_Target" });
  // a ban from a report: the account goes, but its browser still learns why
  const r2 = await call("/api/report", { name: "Rep2_Target", lines: chat }, await named("Rep2_Other"));
  assert.strictEqual(r2.code, 200, JSON.stringify(r2.j));
  const e2 = (await call("/api/admin/reports", {}, await kin())).j.reports.find((x) => x.name === "Rep2_Target" && x.state === "open");
  KICKS.length = 0;
  assert.strictEqual((await call("/api/admin/report", { id: e2.id, ban: true, flag: [4] }, await kin())).code, 200);
  const gone = await call("/api/me", undefined, tk);
  assert.strictEqual(gone.j.player, null);
  assert.deepStrictEqual(gone.j.ban, { name: "Rep2_Target", until: 0, msgs: ["ok fine"] });
  const bl = await call("/api/admin/banned", {}, await kin());
  assert.ok(bl.j.banned.some((x) => x.name === "Rep2_Target") && !JSON.stringify(bl.j).includes('"keys"'), "the device keys stay on the server");
  await new Promise((ok) => setTimeout(ok, 150));
  assert.ok(KICKS.some((k) => k.name === "Rep2_Target"));
  await adm("/unban", { name: "Rep2_Target" });
  assert.ok(!(await call("/api/me", undefined, tk)).j.ban, "unbanned: no box");
});
// [2026-12-16] (todo: found while planning Code Lab, not fixed: the route is live) DASH sends up
// to 60 chat lines of up to 200 characters, but /api/report reads at most 4096 bytes: past about
// 18 long lines body() closes the connection, nothing is kept, and the game says it can't reach
// the scores server. This test shows it; it passes once the route reads a full 60-line chat.
test("/report: a full 60-line chat is kept", async () => {
  const rk = await named("Rep3_Reporter");
  await named("Rep3_Target");
  const chat = Array.from({ length: 60 }, (_, i) => ({ n: i % 2 ? "Rep3_Target" : "Rep3_Reporter", x: "y".repeat(200) }));
  let r;
  try { r = await call("/api/report", { name: "Rep3_Target", lines: chat, party: "P3" }, rk); } catch (e) { r = { code: 0, j: { error: "no answer: " + ((e.cause && e.cause.message) || e.message) } }; }
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const e = (await call("/api/admin/reports", {}, await kin())).j.reports.find((x) => x.name === "Rep3_Target");
  assert.ok(e && e.lines.length === 60, "all 60 lines kept");
});

test("IP addresses: each account's last few (90 days), where they are, and who shares one: Digits and Kineto only", async () => {
  const k1 = await named("Ip_One", undefined), k2 = await named("Ip_Two");
  // (as the website's requests come: through Cloudflare, from this computer)
  await call("/api/me", undefined, k1, "8.8.8.8");
  await call("/api/me", undefined, k2, "8.8.8.8");
  await call("/api/me", undefined, k1, "81.2.69.142");
  const p1 = Object.values(S.DB.players.list).find((p) => p.name === "Ip_One");
  assert.deepStrictEqual(p1.ips.map((x) => x.ip), ["8.8.8.8", "81.2.69.142"]);
  assert.ok(!("ips" in (await call("/api/me", undefined, k1, "81.2.69.142")).j.player), "never sent to the player");
  assert.strictEqual((await call("/api/admin/player", { name: "Ip_One" }, k2)).code, 403);
  const d = await call("/api/admin/player", { name: "ip_one" }, await kin());
  assert.strictEqual(d.code, 200, JSON.stringify(d.j));
  assert.strictEqual(d.j.ips[0].ip, "81.2.69.142", "newest first");
  assert.deepStrictEqual(d.j.ips[1].others, ["Ip_Two"]);
  assert.strictEqual(d.j.email, "tester@example.com");
  if (process.env.GEOIP_TEST) {
    assert.strictEqual(d.j.ips[0].geo.city, "London");
    const g = await call("/api/admin/geo", {}, await kin());
    assert.ok(g.j.places.find((x) => x.city === "Mountain View" && x.n >= 2));
    assert.ok(g.j.shared.find((x) => x.ip === "8.8.8.8" && x.names.includes("Ip_Two")));
  }
  // ([2026-12-27] shared emails: names only, deleted accounts too, never the address)
  S.DB.deleted.list.zz = { id: "zz", name: "Ip_Gone", lc: "ip_gone", until: Date.now() + 86400000, player: { name: "Ip_Gone", email: "tester@example.com" } };
  const em = (await call("/api/admin/geo", {}, await kin())).j.emails;
  delete S.DB.deleted.list.zz;
  const mine = em.find((g) => g.some((x) => x.name === "Ip_One"));
  assert.ok(mine.some((x) => x.name === "Ip_Two") && mine.some((x) => x.name === "Ip_Gone" && x.deleted));
  assert.ok(!JSON.stringify(em).includes("@"), "no addresses sent");
  assert.strictEqual((await call("/api/admin/geo", {}, k2)).code, 403);
  // older than 90 days: gone
  p1.ips[0].last = Date.now() - 91 * 86400000;
  S.ipsPrune();
  assert.deepStrictEqual(p1.ips.map((x) => x.ip), ["81.2.69.142"]);
});

test("the Stats tab: helpers can see the numbers (only numbers)", async () => {
  const hk = await named("Stats_Helper");
  await adm("/helper", { name: "Stats_Helper", on: true });
  const r = await call("/api/admin/stats", {}, hk);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.ok(r.j.accounts > 0 && r.j.days.length === 14 && r.j.games.length === 7);
  assert.ok(!JSON.stringify(r.j).includes("Stats_Helper"), "no names");
  // ([2026-12-10] accounts used today: the different accounts with playtime today, any game)
  const today = r.j.days[r.j.days.length - 1], ids = new Set();
  for (const g of Object.keys(S.DB.play).filter((k) => !k.includes(":"))) for (const [id, x] of Object.entries((S.DB.play[g] || { p: {} }).p)) if (x.d && x.d[today.day] > 0) ids.add(id);
  assert.strictEqual(today.used, ids.size);
  assert.strictEqual((await call("/api/admin/status", {}, hk)).code, 403, "the rest: still Digits and Kineto only");
  assert.strictEqual((await call("/api/admin/stats", {}, await named("Stats_Nobody"))).code, 403);
});

test("old DASH times: +0.5 s (boss levels +1.5 s) once, only those set before the game's clock", () => {
  const pid = 777001, pid2 = 777002, old = S.DASH_CLOCK_LIVE - 3600000, fresh = S.DASH_CLOCK_LIVE + 1000;
  S.DB.boards["dash-1"] = S.DB.boards["dash-1"] || {};
  S.DB.boards["dash-8"] = S.DB.boards["dash-8"] || {};
  S.DB.boards["dash-1"][pid] = [16060, old];
  S.DB.boards["dash-1"][pid2] = [16500, fresh];
  S.DB.boards["dash-8"][pid] = [124250, old];
  S.DB.boards.wumpus = S.DB.boards.wumpus || {};
  S.DB.boards.wumpus[pid] = [5, old];
  fs.rmSync(path.join(process.env.DATA_DIR, "dash-nerf-20261209.done"), { force: true });
  assert.strictEqual(S.nerfOldDash(), 2);
  assert.deepStrictEqual(S.DB.boards["dash-1"][pid], [16560, old, 500]);
  assert.deepStrictEqual(S.DB.boards["dash-1"][pid2], [16500, fresh], "set after the fix: as it was");
  assert.deepStrictEqual(S.DB.boards["dash-8"][pid], [125750, old, 1500], "2-4 is a boss level");
  assert.deepStrictEqual(S.DB.boards.wumpus[pid], [5, old], "other games: as they were");
  assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, "boards.before-nerf.json")));
  assert.strictEqual(S.nerfOldDash(), 0, "only once");
  assert.strictEqual(S.DB.boards["dash-1"][pid][0], 16560);
  delete S.DB.boards["dash-1"][pid]; delete S.DB.boards["dash-1"][pid2]; delete S.DB.boards["dash-8"][pid]; delete S.DB.boards.wumpus[pid];
});

test("runs to review: one phone notice at 10 waiting, then at 20; again at 10 once the list got shorter", async () => {
  const pid = 424242;
  S.DB.players.list[pid] = S.DB.players.list[pid] || { id: pid, name: "Alert_Test", lc: "alert_test" };
  for (const e of Object.values(S.DB.review.list)) if (e.notified) delete S.DB.review.list[e.id];
  S.DB.review.alerted = 0;
  const before = NOTES.length;
  const add = (i) => { const e = { id: "al" + i, board: "dash-2", pid, ms: 9000 + i, at: Date.now(), rec: true }; S.DB.review.list[e.id] = e; return e; };
  const notices = async () => { await new Promise((r) => setTimeout(r, 150)); return NOTES.slice(before).filter((n) => /runs to review/.test(n.title || "")); };
  // 9 runs already waiting (notified before), then the 10th is ready
  for (let i = 0; i < 9; i++) add(i).notified = Date.now();
  await S.reviewNotice(add(9));
  let n = await notices();
  assert.strictEqual(n.length, 1, "one notice at 10");
  assert.match(n[0].title, /^10 DASH runs/);
  for (let i = 10; i < 19; i++) { const e = add(i); await S.reviewNotice(e); }
  assert.strictEqual((await notices()).length, 1, "nothing more until 20");
  await S.reviewNotice(add(19));
  assert.strictEqual((await notices()).length, 2, "one at 20");
  // decided down to 5, then back up to 10: alerts again
  for (let i = 0; i < 15; i++) S.dropReview(S.DB.review.list["al" + i]);
  for (let i = 20; i < 25; i++) await S.reviewNotice(add(i));
  assert.strictEqual((await notices()).length, 3, "again at 10");
  for (const e of Object.values(S.DB.review.list)) if (e.pid === pid) delete S.DB.review.list[e.id];
  delete S.DB.players.list[pid];
});

test("dk-scores undeny: Denied notes off now (everyone's, or one player's)", async () => {
  await named("Deny_One"); await named("Deny_Two");
  const idOf = (n) => Object.values(S.DB.players.list).find((p) => p.name === n).id;
  const ida = idOf("Deny_One"), idb = idOf("Deny_Two");
  for (const k of Object.keys(S.DB.denied)) delete S.DB.denied[k];
  S.DB.denied["dash-3"] = { [ida]: [5000, Date.now(), "x"], [idb]: [6000, Date.now(), "y"] };
  S.DB.denied["gp-1"] = { [ida]: [5000, Date.now(), "x"] };
  let r = await adm("/undeny", { name: "Deny_One" });
  assert.strictEqual(r.j.n, 2);
  assert.ok(!S.DB.denied["gp-1"] && S.DB.denied["dash-3"][idb]);
  assert.strictEqual((await adm("/undeny", { name: "Nobody_Here" })).code, 404);
  r = await adm("/undeny", {});
  assert.strictEqual(r.j.n, 1);
  assert.deepStrictEqual(S.DB.denied, {});
});

test("dk-scores restore: a time back on a timed board, if it's the player's best there; Denied note off", async () => {
  await named("Put_Back1");
  const id = Object.values(S.DB.players.list).find((p) => p.name === "Put_Back1").id;
  (S.DB.denied["dash-14"] = S.DB.denied["dash-14"] || {})[id] = [41350, Date.now(), "didn't pass the review"];
  let r = await adm("/restore", { name: "Put_Back1", board: "dash-14", ms: 41350 });
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.strictEqual(r.j.what, "X-2");
  assert.strictEqual(S.DB.boards["dash-14"][id][0], 41350);
  assert.ok(!(S.DB.denied["dash-14"] && S.DB.denied["dash-14"][id]), "the Denied note goes");
  assert.strictEqual((await adm("/restore", { name: "Put_Back1", board: "dash-14", ms: 45000 })).code, 409, "not a better time");
  assert.strictEqual((await adm("/restore", { name: "Put_Back1", board: "dash-play", ms: 45000 })).code, 404, "timed boards only");
  assert.strictEqual((await adm("/restore", { name: "Put_Back1", board: "dash-14", ms: -5 })).code, 400);
  assert.strictEqual((await adm("/restore", { name: "Nobody_Here", board: "dash-14", ms: 40000 })).code, 404);
});

test("deleting your account: username, password and DELETE; signed out everywhere, kept 30 days, put back, then gone", async () => {
  const k = await named("Delete_Me1");
  const p = Object.values(S.DB.players.list).find((x) => x.name === "Delete_Me1");
  const k2 = (await call("/api/name", { name: "Delete_Me1", pass: PW, mode: "login" }, null, "198.51.100.72")).j.key; // (a second device)
  (S.DB.boards["dash-3"] = S.DB.boards["dash-3"] || {})[p.id] = [33000, Date.now()];
  assert.strictEqual((await call("/api/save", { game: "dash", data: "progress", base: 0 }, k)).code, 200);
  const ask = (b, key) => call("/api/delete", b, key, "198.51.100.71"); // (its own address: the tries per minute)
  assert.strictEqual((await ask({ name: "Delete_Me1", pass: PW, confirm: "DELETE" })).code, 401, "signed in only");
  assert.strictEqual((await ask({ name: "Delete_Me1", pass: PW, confirm: "delete" }, k)).code, 400, "DELETE in capitals");
  assert.strictEqual((await ask({ name: "Someone_Else", pass: PW, confirm: "DELETE" }, k)).code, 400, "its own username");
  assert.strictEqual((await ask({ name: "Delete_Me1", pass: "wrong-pass-99", confirm: "DELETE" }, k)).code, 403);
  const r = await ask({ name: "delete_me1", pass: PW, confirm: "DELETE" }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  assert.ok(Math.abs(r.j.until - (Date.now() + 30 * 86400000)) < 60000, "kept 30 days");
  assert.strictEqual(S.DB.players.list[p.id], undefined);
  assert.ok(!S.DB.boards["dash-3"][p.id], "off the boards");
  assert.ok(!S.DB.saves[p.id]);
  for (const key of [k, k2]) assert.strictEqual((await call("/api/me", undefined, key)).j.player, null, "every device signed out");
  const again = await call("/api/name", { name: "Delete_Me1", pass: PW, mode: "login" });
  assert.strictEqual(again.code, 410, "logging in says it was deleted");
  assert.strictEqual((await call("/api/name", { name: "Delete_Me1", pass: PW, mode: "create" })).code, 410, "the name stays taken");
  assert.deepStrictEqual((await adm("/deleted")).j.deleted.map((e) => e.name), ["Delete_Me1"]);
  // put back: everything as it was, signed in again with the password
  const u = await adm("/undelete", { name: "DELETE_ME1" });
  assert.strictEqual(u.code, 200, JSON.stringify(u.j));
  assert.strictEqual(S.DB.boards["dash-3"][p.id][0], 33000);
  assert.strictEqual(S.DB.saves[p.id].dash.d, "progress");
  assert.strictEqual((await call("/api/me", undefined, k)).j.player, null, "the old devices stay signed out");
  const k3 = (await call("/api/name", { name: "Delete_Me1", pass: PW, mode: "login" }, null, "198.51.100.73")).j.key;
  assert.strictEqual((await call("/api/me", undefined, k3)).j.player.name, "Delete_Me1");
  assert.strictEqual((await adm("/undelete", { name: "Delete_Me1" })).code, 404, "not deleted now");
  // deleted again, and the 30 days go by: gone for good, the name free
  assert.strictEqual((await ask({ name: "Delete_Me1", pass: PW, confirm: "DELETE" }, k3)).code, 200);
  assert.strictEqual(S.deletedPrune(Date.now() + 31 * 86400000), 1);
  assert.strictEqual((await adm("/undelete", { name: "Delete_Me1" })).code, 404);
  assert.strictEqual((await call("/api/name", { name: "Delete_Me1", pass: PW, mode: "create" })).code, 200, "the name can be used again");
  // a developer's account can't be deleted
  const kk = await kin();
  const dv = await ask({ name: "Kineto", pass: "any-pass-at-all", confirm: "DELETE" }, kk); // ([2026-12-16] before the password: permanent)
  assert.strictEqual(dv.code, 403);
  assert.match(dv.j.error, /permanent/);
  assert.ok(Object.values(S.DB.players.list).some((x) => x.name === "Kineto"));
});

test("an email needs the 13-or-older box ticked: at sign-up and when adding one", async () => {
  let r = await call("/api/name", { name: "Age_Check1", pass: PW, mode: "create", email: "kid@example.com", age: false }, null, "198.51.100.81");
  assert.strictEqual(r.code, 400);
  assert.ok(r.j.needAge);
  r = await call("/api/name", { name: "Age_Check1", pass: PW, mode: "create", email: "" }, null, "198.51.100.81");
  assert.strictEqual(r.code, 200, "no email: no box needed");
  const k = r.j.key;
  r = await call("/api/email", { email: "kid@example.com", pass: PW, age: false }, k, "198.51.100.81");
  assert.strictEqual(r.code, 400);
  assert.ok(r.j.needAge);
  r = await call("/api/email", { email: "kid@example.com", pass: PW }, k, "198.51.100.81");
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
});

test("temp ban: locked for that many seconds (no sign-in, saves, multiplayer), times kept; unban ends it", async () => {
  const k = await named("Temp_Ban1");
  const p = Object.values(S.DB.players.list).find((x) => x.name === "Temp_Ban1");
  assert.strictEqual((await call("/api/tempban", { name: "Temp_Ban1", secs: 60 }, k)).code, 403, "Digits and Kineto only");
  assert.strictEqual((await call("/api/tempban", { name: "Nobody_Here9", secs: 60 }, await kin())).code, 404, "only accounts that exist");
  assert.strictEqual((await call("/api/tempban", { name: "Temp_Ban1", secs: "x" }, await kin())).code, 400);
  const t = await call("/api/tempban", { name: "temp_ban1", secs: 90 }, await kin());
  assert.strictEqual(t.code, 200, JSON.stringify(t.j));
  assert.match(t.j.text, /Temp banned Temp_Ban1 for 90 seconds/);
  const s = await call("/api/save", { game: "dash", data: "abc", base: 0 }, k);
  assert.strictEqual(s.code, 403);
  assert.match(s.j.error, /temporarily banned for (90|89) seconds more/);
  assert.ok((await call("/api/me", undefined, k)).j.player.locked > Date.now());
  assert.strictEqual((await call("/api/board/dash-1", undefined, k)).code, 200, "looking at the boards is fine");
  assert.strictEqual((await call("/api/name", { name: "Temp_Ban1", pass: PW, mode: "login" }, undefined, "203.0.113.77")).code, 403, "no sign-in");
  assert.strictEqual((await adm("/who", { key: k })).j.name, "", "no multiplayer");
  assert.ok((await call("/api/admin/banned", {}, await kin())).j.banned.some((x) => x.name === "Temp_Ban1" && x.until));
  // [2026-12-28] and it is in their notifications
  assert.match((await call("/api/lab/notes", undefined, k)).j.notes[0].text, /Your account was banned for 2 minutes\./);
  // it ends by itself
  p.lock.until = Date.now() - 1;
  assert.strictEqual((await call("/api/save", { game: "dash", data: "abc", base: 0 }, k)).code, 200);
  // and /unban ends it early; a report can give one
  await call("/api/report", { name: "Temp_Ban1", lines: ["bad"] }, await named("Temp_Rep"));
  const e = (await call("/api/admin/reports", {}, await kin())).j.reports.find((x) => x.name === "Temp_Ban1");
  const d = await call("/api/admin/report", { id: e.id, tempban: 3600 }, await kin());
  assert.match(d.j.text, /Temp banned Temp_Ban1 for 60 minutes/);
  assert.strictEqual((await call("/api/admin/reports", {}, await kin())).j.reports.find((x) => x.id === e.id).state, "temp banned");
  assert.match((await call("/api/unban", { name: "Temp_Ban1" }, await kin())).j.text, /temp ban is over/);
  assert.strictEqual((await call("/api/save", { game: "dash", data: "abcd", base: 1 }, k)).code, 200);
  assert.strictEqual((await call("/api/tempban", { name: "Digitsofpi", secs: 60 }, await kin())).code, 400, "not a developer");
});

test("/bugreport: signed in, a few an hour; the Bugs tab lists them for Digits and Kineto", async () => {
  const before = NOTES.length;
  assert.strictEqual((await call("/api/bug", { text: "the boss froze in X-4" })).code, 401);
  const k = await named("Bug_Finder");
  assert.strictEqual((await call("/api/bug", { text: "bad" }, k)).code, 400, "too short");
  const r = await call("/api/bug", { text: "The boss froze in the air in X-4", where: "X-4, multiplayer relay" }, k);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  for (let i = 0; i < 2; i++) assert.strictEqual((await call("/api/bug", { text: "another bug number " + i }, k)).code, 200);
  assert.strictEqual((await call("/api/bug", { text: "one more bug report" }, k)).code, 429, "3 an hour");
  await new Promise((ok) => setTimeout(ok, 150));
  assert.ok(NOTES.slice(before).some((n) => /^Bug: Bug_Finder/.test(n.title || "")));
  assert.strictEqual((await call("/api/admin/bugs", {}, k)).code, 403);
  const e = (await call("/api/admin/bugs", {}, await kin())).j.bugs.find((x) => x.where === "X-4, multiplayer relay");
  assert.ok(e && e.state === "open" && e.by === "Bug_Finder" && e.account);
  assert.strictEqual((await call("/api/admin/bug", { id: e.id, state: "fixed" }, await kin())).code, 200);
  assert.strictEqual(S.DB.bugs.list[e.id].state, "fixed");
  assert.ok((await call("/api/admin/stats", {}, await kin())).j.bugsOpen >= 2);
});

test("this week's playtime and deaths boards: Sunday to today", async () => {
  const k = await named("Week_Player");
  const p = Object.values(S.DB.players.list).find((x) => x.name === "Week_Player");
  const t = Date.now(), d = new Date(t);
  const day = (i) => S.dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i, 12).getTime());
  const rec = (S.DB.play.dash.p[p.id] = { all: 0, d: {}, at: t });
  rec.d[day(d.getDay())] = 60000; // Sunday: counts
  rec.d[day(d.getDay() + 1)] = 120000; // last Saturday: not this week
  rec.all = 180000;
  const b = await call("/api/board/dash-play7", undefined, k);
  assert.strictEqual(b.j.me.s, 60000, JSON.stringify(b.j.me));
  assert.strictEqual((await call("/api/board/dash-play", undefined, k)).j.me.s, 180000);
  delete S.DB.play.dash.p[p.id];
});

// ---------------- [2026-12-15] Aero 2000 ----------------
const A = require("./scores-aero");
// a run played by the rules: each wave takes its least time (a little more) and gives
// `part` of its most points
// [2026-12-30] a script can't claim the lag allowance on every wave
test("aero: the time let go for lag counts once a run, not once a wave", () => {
  let early = 0, waves = 0;
  // (as fast as one wave alone would be let through)
  for (; waves < 30; waves++) {
    const w = A.endlessCap(waves + 1), ms = Math.max(0, w.ms * 0.85 - 2500);
    early = A.ahead(early, ms, w.ms);
    if (early > A.SLACK_MS) break;
  }
  assert.ok(waves < 2, "stopped after " + waves + " waves");
  // a late event and the next one early: fine
  const w = A.endlessCap(1);
  early = A.ahead(0, w.ms + 6000, w.ms);
  early = A.ahead(early, 1000, w.ms);
  assert.ok(early <= A.SLACK_MS);
});

// [2026-12-30] what a signed-in player can type in the console: none of the staff commands work
test("an ordinary account is refused every staff command", async () => {
  const s = await call("/api/name", { name: "Console_Kid", pass: PW }, undefined, "10.44.0.1");
  assert.strictEqual(s.code, 200, JSON.stringify(s.j));
  const key = s.j.key;
  const src = fs.readFileSync(path.join(__dirname, "scores-server.js"), "utf8") + fs.readFileSync(path.join(__dirname, "scores-lab.js"), "utf8");
  const cmds = [...new Set([...src.matchAll(/\b(?:a|c) === "(\/[a-z/-]+)"/g)].map((m) => m[1]))];
  assert.ok(cmds.length > 40, "found " + cmds.length);
  const open = [];
  for (const c of cmds) {
    const r = await call("/api/admin" + c, { name: "Console_Kid", id: "x", secs: 60, board: "gp-1", ms: 1000, sure: "WIPE", hours: 1 }, key, "10.44.0.1");
    // ("/me" only tells you who you are: no role)
    if (r.code === 200 && !(c === "/me" && !r.j.role)) open.push(c);
  }
  assert.deepStrictEqual(open, []);
});

// [2026-12-31] a flag from the PC check answers later: it took the server down
test("the PC check's flag gets an answer", async () => {
  assert.strictEqual((await adm("/pcflag", { id: "nopenopenope", note: "x" })).code, 404);
});

async function aeroStory(key, part = 1, opts = {}) {
  const s = await call("/api/aero/start", { mode: "story" }, key);
  assert.strictEqual(s.code, 200, JSON.stringify(s.j));
  let seq = 0, score = 0;
  const ev = (e, extra) => call("/api/aero/ev", { run: s.j.run, token: s.j.token, seq: ++seq, e, ...extra }, key);
  return { s, ev, get score() { return score; }, set score(v) { score = v; },
    async wave(world, i, give) {
      const w = A.storyWave(world, i);
      wait(w.ms + 1000);
      score += give === undefined ? Math.floor(w.most * part) : give;
      return ev("wave", { world, wave: i, score });
    } };
}
test("Aero 2000: the story counts wave by wave; the score goes on the board at each world's end", async () => {
  clockOn();
  try {
    const k = await named("Aero_Ace");
    const g = await aeroStory(k, 0.5);
    for (let i = 0; i < A.waveCount(1) - 1; i++) assert.strictEqual((await g.wave(1, i)).code, 200);
    assert.ok(!(await call("/api/board/aero-hi", undefined, k)).j.me, "nothing on the board before World 1 ends");
    const end1 = await g.wave(1, A.waveCount(1) - 1);
    assert.strictEqual(end1.j.posted, g.score);
    assert.strictEqual((await call("/api/board/aero-hi", undefined, k)).j.me.s, g.score);
    assert.strictEqual((await call("/api/board/aero-hi7", undefined, k)).j.me.s, g.score);
    const w1 = g.score;
    // a death in World 2: back to its start (the server's score too)
    await g.wave(2, 0);
    const r = await g.ev("retry", {});
    assert.strictEqual(r.j.score, w1);
    assert.strictEqual(r.j.wave, 0);
    g.score = w1;
    for (let i = 0; i < A.waveCount(2); i++) assert.strictEqual((await g.wave(2, i)).code, 200);
    for (let i = 0; i < A.bossIndex(); i++) assert.strictEqual((await g.wave(3, i)).code, 200);
    // King Origma: a death restarts the fight, not the world
    const atBoss = g.score;
    assert.strictEqual((await g.ev("retry", { boss: true })).j.score, atBoss);
    wait(150000);
    g.score += 25000 + 30000;
    const won = await g.ev("boss", { score: g.score });
    assert.strictEqual(won.code, 200, JSON.stringify(won.j));
    assert.ok(won.j.won && won.j.recorded);
    assert.strictEqual((await call("/api/board/aero-hi", undefined, k)).j.me.s, g.score);
    assert.strictEqual((await g.ev("wave", { world: 3, wave: 0, score: g.score })).code, 409, "a finished run takes nothing more");
  } finally { clockOff(); }
});
test("Aero 2000: too many points, or a wave over too soon, doesn't count", async () => {
  clockOn();
  try {
    const k = await named("Aero_Cheat");
    const g = await aeroStory(k);
    const w = A.storyWave(1, 0);
    wait(w.ms + 1000);
    const big = await g.ev("wave", { world: 1, wave: 0, score: w.most + 1 });
    assert.strictEqual(big.code, 409);
    assert.ok(big.j.denied && big.j.gone);
    assert.strictEqual((await call("/api/board/aero-hi", undefined, k)).j.denied.why, "more points than the wave has");
    const g2 = await aeroStory(k);
    wait(1000);
    const fast = await g2.ev("wave", { world: 1, wave: 0, score: 500 });
    assert.strictEqual(fast.code, 409);
    const g3 = await aeroStory(k);
    wait(A.storyWave(1, 0).ms);
    assert.strictEqual((await g3.ev("wave", { world: 1, wave: 2, score: 500 })).code, 409, "waves come in order");
    assert.strictEqual((await g3.ev("wave", { world: 1, wave: 0, score: 500 })).code, 200, "out of step doesn't end the run");
  } finally { clockOff(); }
});
test("Aero 2000: CONTINUE picks the run up at its world's start, for 30 days", async () => {
  clockOn();
  try {
    const k = await named("Aero_Later");
    const g = await aeroStory(k, 0.4);
    for (let i = 0; i < A.waveCount(1); i++) await g.wave(1, i);
    const w1 = g.score;
    await g.wave(2, 0); await g.wave(2, 1);
    const back = await call("/api/aero/start", { resume: g.s.j.run, token: g.s.j.token }, k);
    assert.strictEqual(back.code, 200);
    assert.deepStrictEqual([back.j.world, back.j.wave, back.j.score], [2, 0, w1]);
    // (a new device's events start again at 1)
    const ev2 = (e, extra) => call("/api/aero/ev", { run: g.s.j.run, token: g.s.j.token, seq: 1, e, ...extra }, k);
    wait(A.storyWave(2, 0).ms + 1000);
    assert.strictEqual((await ev2("wave", { world: 2, wave: 0, score: w1 + 100 })).code, 200);
    assert.strictEqual((await call("/api/aero/start", { resume: g.s.j.run, token: "wrong" }, k)).code, 404);
    wait(31 * 24 * 3600000);
    S.aeroSweep(Date.now());
    assert.strictEqual((await call("/api/aero/start", { resume: g.s.j.run, token: g.s.j.token }, k)).code, 404, "gone after 30 days");
  } finally { clockOff(); }
});
test("Aero 2000: Endless ranks the wave reached, then the score; this week's board starts on Sunday", async () => {
  clockOn();
  try {
    const play = async (key, waves, extra) => {
      const s = await call("/api/aero/start", { mode: "endless" }, key);
      let seq = 0, score = 0;
      const ev = (e, x) => call("/api/aero/ev", { run: s.j.run, token: s.j.token, seq: ++seq, e, ...x }, key);
      for (let n = 1; n <= waves; n++) {
        const c = A.endlessCap(n);
        wait(c.ms + 500);
        score += Math.floor(c.most / 3);
        assert.strictEqual((await ev("wave", { wave: n - 1, score })).code, 200);
      }
      wait(5000);
      return ev("die", { wave: waves, score: score + extra });
    };
    const a = await named("Endless_A"), b = await named("Endless_B"), c = await named("Endless_C");
    const da = await play(a, 4, 100);
    assert.ok(da.j.recorded);
    await play(b, 4, 900);
    await play(c, 5, 0);
    const bd = await call("/api/board/aero-endless", undefined, a);
    assert.strictEqual(Math.floor((await call("/api/board/aero-endless", undefined, c)).j.me.s / A.WAVE_UNIT), 6);
    const order = bd.j.rows.filter((r) => /^Endless_/.test(r.name)).map((r) => r.name);
    assert.deepStrictEqual(order, ["Endless_C", "Endless_B", "Endless_A"]);
    assert.strictEqual(Math.floor(bd.j.me.s / A.WAVE_UNIT), 5, "clearing 4 waves and dying on the 5th reaches wave 5");
    assert.ok(bd.j.wave);
    // a score from last week stays on the all-time board but not on this week's
    const p = Object.values(S.DB.players.list).find((x) => x.name === "Endless_C");
    S.DB.boards["aero-endless7"][p.id][1] = Date.now() - 8 * 24 * 3600000;
    assert.ok(!(await call("/api/board/aero-endless7", undefined, c)).j.me);
    assert.ok((await call("/api/board/aero-endless", undefined, c)).j.me);
    // a lower score this week still goes on this week's board
    await play(c, 2, 0);
    assert.strictEqual(Math.floor((await call("/api/board/aero-endless7", undefined, c)).j.me.s / A.WAVE_UNIT), 3);
    assert.strictEqual(Math.floor((await call("/api/board/aero-endless", undefined, c)).j.me.s / A.WAVE_UNIT), 6);
  } finally { clockOff(); }
});
test("Aero 2000: a game played before logging in can be claimed after", async () => {
  clockOn();
  try {
    const g = await aeroStory(undefined, 0.5);
    for (let i = 0; i < A.waveCount(1); i++) assert.strictEqual((await g.wave(1, i)).code, 200);
    const k = await named("Aero_Guest");
    const c = await call("/api/aero/claim", { run: g.s.j.run, token: g.s.j.token }, k);
    assert.strictEqual(c.code, 200);
    assert.strictEqual(c.j.score, g.score);
    assert.ok(c.j.recorded);
    assert.strictEqual((await call("/api/aero/claim", { run: g.s.j.run, token: g.s.j.token }, await named("Aero_Other"))).code, 409);
  } finally { clockOff(); }
});
test("Friends and messages: requests, DMs only between friends, filtered, private lists, block, report", async () => {
  const soc = (p, body, key) => call("/api/social" + p, body, key);
  const a = await named("Pal_Ann"), b = await named("Pal_Ben"), c = await named("Pal_Cat");
  assert.strictEqual((await soc("/me")).code, 401);
  let m = (await soc("/me", undefined, a)).j;
  assert.deepStrictEqual([m.friends, m.places, m.settings.showFriends, m.dmOk], [[], [], true, true]);
  // not friends yet: no messages, and their list isn't shown
  assert.strictEqual((await soc("/dm", { name: "Pal_Ben", text: "hi" }, a)).code, 403);
  assert.strictEqual((await soc("/request", { name: "Pal_Ann" }, a)).code, 400);
  assert.strictEqual((await soc("/request", { name: "Nobody_Here" }, a)).code, 404);
  assert.deepStrictEqual((await soc("/request", { name: "pal_ben" }, a)).j.outgoing, ["Pal_Ben"]);
  assert.deepStrictEqual((await soc("/me", undefined, b)).j.incoming, ["Pal_Ann"]);
  const acc = (await soc("/accept", { name: "Pal_Ann" }, b)).j.friends[0];
  assert.strictEqual(acc.name, "Pal_Ann");
  // ([2026-12-27] with its id and when it was last online, for the Account page's friends list)
  assert.ok(Number.isInteger(acc.id) && acc.id > 0 && acc.last > 0, JSON.stringify(acc));
  // a message: filtered, unread for the other one until opened
  assert.strictEqual((await soc("/dm", { name: "Pal_Ben", text: "my email is someone@example.com" }, a)).code, 200);
  assert.strictEqual((await soc("/me", undefined, b)).j.unread, 1);
  const d = (await soc("/dm?name=Pal_Ann", undefined, b)).j;
  assert.ok(!d.msgs[0].x.includes("example.com") && d.msgs[0].x.includes("###") && d.msgs[0].mine === false);
  assert.strictEqual((await soc("/me", undefined, b)).j.unread, 0);
  assert.strictEqual((await soc("/dm", { name: "Pal_Ben", text: "x".repeat(501) }, a)).code, 400);
  // the list: shown until its owner turns it off
  assert.strictEqual((await soc("/friends?name=Pal_Ann", undefined, c)).j.shown, true);
  await soc("/settings", { showFriends: false }, a);
  assert.strictEqual((await soc("/friends?name=Pal_Ann", undefined, c)).j.shown, false);
  await soc("/settings", { showFriends: true, requests: false }, a);
  assert.deepStrictEqual((await soc("/friends?name=Pal_Ann", undefined, c)).j.friends, ["Pal_Ben"]);
  assert.strictEqual((await soc("/request", { name: "Pal_Ann" }, c)).code, 403);
  // report: kept for Digits and Kineto, who can remove the messages; nobody is banned by it
  assert.strictEqual((await soc("/report", { name: "Pal_Ann", reason: "mean", id: d.msgs[0].id }, b)).code, 200);
  assert.strictEqual((await soc("/report", { name: "Pal_Cat" }, b)).code, 400);
  const k = await kin();
  assert.strictEqual((await call("/api/admin/social/reports", {}, b)).code, 403);
  const rep = (await call("/api/admin/social/reports", {}, k)).j.open[0];
  assert.deepStrictEqual([rep.by, rep.of, rep.msgs.length], ["Pal_Ben", "Pal_Ann", 1]);
  assert.strictEqual((await call("/api/admin/social/report", { id: rep.id, action: "delete" }, k)).code, 200);
  assert.strictEqual((await soc("/dm?name=Pal_Ann", undefined, b)).j.msgs.length, 0);
  assert.strictEqual((await call("/api/me", undefined, a)).j.player.name, "Pal_Ann");
  // block: no longer friends, and a new request looks sent but never arrives
  await soc("/settings", { requests: true }, a);
  assert.deepStrictEqual((await soc("/block", { name: "Pal_Ann" }, b)).j.friends, []);
  assert.strictEqual((await soc("/dm", { name: "Pal_Ben", text: "hello?" }, a)).code, 403);
  assert.strictEqual((await soc("/request", { name: "Pal_Ben" }, a)).code, 200);
  assert.deepStrictEqual((await soc("/me", undefined, b)).j.incoming, []);
});
test("Friends: messages vanish after 24 hours; group chats of friends who are all friends; a profile can be reported alone", async () => {
  const soc = (p, body, key) => call("/api/social" + p, body, key);
  const a = await named("Grp_Ann"), b = await named("Grp_Ben"), c = await named("Grp_Cat"), d = await named("Grp_Dee");
  const pal = async (x, xn, y, yn) => { await soc("/request", { name: yn }, x); await soc("/accept", { name: xn }, y); };
  await pal(a, "Grp_Ann", b, "Grp_Ben"); await pal(a, "Grp_Ann", c, "Grp_Cat"); await pal(b, "Grp_Ben", c, "Grp_Cat"); await pal(a, "Grp_Ann", d, "Grp_Dee");
  const k = await kin();
  clockOn();
  try {
    // messages last a day
    assert.strictEqual((await soc("/dm", { name: "Grp_Ben", text: "see you soon" }, a)).code, 200);
    assert.strictEqual((await soc("/me", undefined, b)).j.unread, 1);
    wait(23 * 3600000);
    assert.strictEqual((await soc("/me", undefined, b)).j.unread, 1, "still there at 23 hours");
    wait(2 * 3600000);
    assert.strictEqual((await soc("/me", undefined, b)).j.unread, 0, "gone, and nothing left to read");
    assert.strictEqual((await soc("/dm?name=Grp_Ann", undefined, b)).j.msgs.length, 0);
    assert.strictEqual((await soc("/poll", undefined, b)).j.dms.length, 0);

    // a group chat: at least two friends, and they must be friends with each other
    assert.strictEqual((await soc("/group/new", { name: "Pair", members: ["Grp_Ben"] }, a)).code, 400);
    const odd = await soc("/group/new", { members: ["Grp_Ben", "Grp_Dee"] }, a);
    assert.strictEqual(odd.code, 403, "Dee isn't friends with Ben");
    const made = await soc("/group/new", { name: "The  Three", members: ["Grp_Ben", "@Grp_Cat"] }, a);
    assert.strictEqual(made.code, 200, JSON.stringify(made.j));
    const gid = made.j.group;
    assert.deepStrictEqual((await soc("/me", undefined, c)).j.groups.map((g) => g.name), ["The Three"]);
    assert.strictEqual((await soc("/group?id=" + gid, undefined, d)).code, 404, "not a member");
    assert.strictEqual((await soc("/group/send", { id: gid, text: "hi all, mail me at someone@example.com" }, d)).code, 404);
    assert.strictEqual((await soc("/group/send", { id: gid, text: "hi all, mail me at someone@example.com" }, a)).code, 200);
    let m = (await soc("/me", undefined, b)).j;
    assert.deepStrictEqual([m.unread, m.groups[0].unread], [1, 1]);
    const news = (await soc("/poll", undefined, b)).j.dms[0];
    assert.deepStrictEqual([news.group, news.name], [gid, "Grp_Ann"]);
    const room = (await soc("/group?id=" + gid, undefined, b)).j;
    assert.ok(room.msgs[0].x.includes("###") && !room.msgs[0].x.includes("example.com"), "filtered");
    assert.deepStrictEqual([room.msgs[0].from, room.msgs[0].mine, room.members.length], ["Grp_Ann", false, 3]);
    assert.strictEqual((await soc("/me", undefined, b)).j.unread, 0, "read");
    // adding someone: a friend of everyone in it
    assert.strictEqual((await soc("/group/add", { id: gid, name: "Grp_Dee" }, a)).code, 403, "Dee isn't friends with Ben and Cat");
    await pal(b, "Grp_Ben", d, "Grp_Dee"); await pal(c, "Grp_Cat", d, "Grp_Dee");
    const add = await soc("/group/add", { id: gid, name: "Grp_Dee" }, b);
    assert.strictEqual(add.code, 200, "now Dee is friends with all three: " + JSON.stringify(add.j));
    assert.strictEqual(add.j.members.length, 4);
    // reporting one message in a group
    assert.strictEqual((await soc("/group/report", { id: gid, msg: room.msgs[0].id, reason: "mean" }, a)).code, 400, "not your own message");
    assert.strictEqual((await soc("/group/report", { id: gid, msg: room.msgs[0].id, reason: "mean" }, b)).code, 200);
    const rep = (await call("/api/admin/social/reports", {}, k)).j.open.find((r) => r.group);
    assert.deepStrictEqual([rep.by, rep.of, rep.group], ["Grp_Ben", "Grp_Ann", "The Three"]);
    assert.strictEqual((await call("/api/admin/social/report", { id: rep.id, action: "delete" }, k)).code, 200);
    assert.strictEqual((await soc("/group?id=" + gid, undefined, c)).j.msgs.length, 0);
    // a block takes the other person out of it
    await soc("/block", { name: "Grp_Cat" }, a);
    assert.deepStrictEqual((await soc("/group?id=" + gid, undefined, a)).j.members.map((x) => x.name).sort(), ["Grp_Ann", "Grp_Ben", "Grp_Dee"]);
    assert.strictEqual((await soc("/group?id=" + gid, undefined, c)).code, 404);
    // leaving; with one person left it is over
    assert.strictEqual((await soc("/group/leave", { id: gid }, b)).code, 200);
    assert.strictEqual((await soc("/group?id=" + gid, undefined, a)).code, 200);
    assert.strictEqual((await soc("/group/leave", { id: gid }, d)).code, 200);
    assert.strictEqual((await soc("/group?id=" + gid, undefined, a)).code, 404);
    // group messages last a day too
    await soc("/unblock", { name: "Grp_Cat" }, a);
    await pal(a, "Grp_Ann", c, "Grp_Cat");
    const g2 = await soc("/group/new", { members: ["Grp_Ben", "Grp_Cat"] }, a);
    assert.strictEqual(g2.code, 200, JSON.stringify(g2.j));
    await soc("/group/send", { id: g2.j.group, text: "this will go" }, a);
    wait(25 * 3600000);
    assert.strictEqual((await soc("/group?id=" + g2.j.group, undefined, b)).j.msgs.length, 0);
  } finally { clockOff(); }
  // a profile on its own
  assert.strictEqual((await soc("/report", { name: "Grp_Cat", profile: true, reason: "other" }, d)).code, 200);
  assert.strictEqual((await soc("/report", { name: "Grp_Dee", profile: true }, d)).code, 400, "not yourself");
  assert.strictEqual((await soc("/report", { name: "Nobody_Here", profile: true }, d)).code, 404);
  const pr = (await call("/api/admin/social/reports", {}, k)).j.open.find((r) => r.profile);
  assert.deepStrictEqual([pr.by, pr.of, pr.msgs.length], ["Grp_Dee", "Grp_Cat", 0]);
  assert.strictEqual((await call("/api/admin/social/report", { id: pr.id, action: "delete" }, k)).code, 400, "no messages to remove");
  assert.strictEqual((await call("/api/admin/social/report", { id: pr.id, action: "dismiss" }, k)).code, 200);
});

// ---------------- [2026-12-21] DASH's holiday event stats ----------------
test("DASH holiday event: one per account, a device only until it signs in", async () => {
  const before = (await adm("/holiday")).j;
  const d1 = "dev_" + crypto.randomBytes(12).toString("hex"), d2 = "dev_" + crypto.randomBytes(12).toString("hex");
  const send = (b, dev, key) => callDev("/api/dash/holiday", b, dev, key);
  assert.strictEqual((await call("/api/dash/holiday", { f: 3 })).code, 400, "nobody");
  // two guest devices
  assert.strictEqual((await send({ f: 4 }, d1)).code, 200);
  assert.strictEqual((await send({ f: 2 }, d1)).code, 200); // (kept as the most found)
  assert.strictEqual((await send({ f: 99 }, d2)).code, 200); // (at most 20)
  let h = (await adm("/holiday")).j;
  assert.strictEqual(h.people, before.people + 2);
  assert.strictEqual(h.devices, before.devices + 2);
  assert.strictEqual(h.found[4], before.found[4] + 1);
  assert.strictEqual(h.found[20], before.found[20] + 1);
  // the first device signs in: its record becomes the account's (still one person)
  const n = await call("/api/name", { name: "Holly_Jolly", pass: PW });
  assert.strictEqual((await send({ f: 1 }, d1, n.j.key)).code, 200);
  h = (await adm("/holiday")).j;
  assert.strictEqual(h.people, before.people + 2);
  assert.strictEqual(h.accounts, before.accounts + 1);
  assert.strictEqual(h.devices, before.devices + 1);
  assert.strictEqual(h.found[4], before.found[4] + 1, "the device's 4 came along");
  // the same account on another device: still one person
  assert.strictEqual((await send({ f: 20, w: true }, "dev_" + crypto.randomBytes(12).toString("hex"), n.j.key)).code, 200);
  h = (await adm("/holiday")).j;
  assert.strictEqual(h.people, before.people + 2);
  assert.strictEqual(h.won, before.won + 1);
  assert.strictEqual(h.avg, Math.round(((before.avg * before.people) + 40) / (before.people + 2) * 10) / 10);
  assert.ok("holiday" in (await adm("/stats")).j);
});

test("new accounts: 4 a day per device, so a class on one address can all sign up", async () => {
  const make = (name, dev, ip) => callDev("/api/name", { name, pass: PW, mode: "create" }, dev, undefined, ip);
  const dev = (n) => "dev_class_" + String(n).padStart(12, "0"), school = "203.0.113.9";
  clockOn();
  try {
    for (let i = 0; i < 4; i++) assert.strictEqual((await make("Same_dev_" + i, dev(0), school)).code, 200);
    const fifth = await make("Same_dev_x", dev(0), school);
    assert.strictEqual(fifth.code, 429, "4 a day on one device");
    assert.match(fifth.j.error, /this device/);
    assert.strictEqual((await make("Same_dev_y", dev(0), "203.0.113.10")).code, 429, "from another address too");
    for (let i = 1; i <= 26; i++) assert.strictEqual((await make("Pupil_" + i, dev(i), school)).code, 200, "pupil " + i);
    assert.strictEqual((await make("Pupil_x", dev(27), school)).code, 429, "the 31st in a minute from one address");
    skew += 61000;
    for (let i = 28; i < 38; i++) assert.strictEqual((await make("Pupil_" + i, dev(i), school)).code, 200, "pupil " + i);
    const full = await make("Pupil_y", dev(38), school);
    assert.strictEqual(full.code, 429, "the 41st in an hour, however many devices it says it is");
    assert.match(full.j.error, /internet connection/);
    skew += 86400000 + 61000;
    assert.strictEqual((await make("Same_dev_z", dev(0), school)).code, 200, "the next day");
  } finally { clockOff(); }
});

test("new accounts: ones deleted or banned the same day still count for their device, after a restart too", async () => {
  const make = (name, dev, ip) => callDev("/api/name", { name, pass: PW, mode: "create" }, dev, undefined, ip);
  const d = "dev_alts_0000000000001";
  clockOn();
  try {
    skew += 5 * 86400000; // (past the days the other tests used up)
    for (let i = 0; i < 4; i++) assert.strictEqual((await make("Alt_acct_" + i, d, "203.0.113." + (30 + i))).code, 200);
    assert.strictEqual((await adm("/delete", { name: "Alt_acct_0" })).code, 200);
    assert.strictEqual((await adm("/delete", { name: "Alt_acct_1" })).code, 200);
    assert.strictEqual((await adm("/ban", { name: "Alt_acct_2" })).code, 200);
    S.forgetCounters(); // (as a restart does)
    const again = await make("Alt_acct_x", d, "203.0.113.40");
    assert.strictEqual(again.code, 429, "deleting or banning them doesn't make room");
    assert.match(again.j.error, /this device/);
    skew += 86400000 + 61000;
    assert.strictEqual((await make("Alt_acct_y", d, "203.0.113.41")).code, 200, "the next day");
  } finally { clockOff(); }
});

test("new accounts with no device id are 4 a day from one address, and one IPv6 /64 counts as one address", async () => {
  const make = (name, ip) => call("/api/name", { name, pass: PW, mode: "create" }, undefined, ip);
  clockOn();
  try {
    skew += 172800000; // (past the day the test above used up)
    for (let i = 0; i < 4; i++) assert.strictEqual((await make("Flood_v4_" + i, "203.0.113.11")).code, 200);
    assert.strictEqual((await make("Flood_v4_y", "203.0.113.11")).code, 429, "4 a day");
    assert.strictEqual((await make("Other_house", "203.0.113.12")).code, 200, "someone else still can");
    for (let i = 0; i < 4; i++) assert.strictEqual((await make("Flood_v6_" + i, "2001:db8:5:6::" + (i + 1))).code, 200);
    assert.strictEqual((await make("Flood_v6_x", "2001:0db8:0005:0006:ffff:1:2:3")).code, 429, "another address in the same /64");
    assert.strictEqual((await make("Next_net", "2001:db8:5:7::1")).code, 200, "the next /64 is its own");
  } finally { clockOff(); }
});

test("/block: the device can look but not do anything, its address makes no new accounts; /unblock", async () => {
  const bad = "dev_blocked_AAAAAAAAAAA", other = "dev_innocent_BBBBBBBBBB", ip = "198.51.100.20";
  const k = (await callDev("/api/name", { name: "Stuffer", pass: PW, mode: "create" }, bad, undefined, ip)).j.key;
  const n = (await callDev("/api/name", { name: "Neighbour", pass: PW, mode: "create" }, other, undefined, ip)).j.key;
  await callDev("/api/me", undefined, bad, k, ip); // (an address is noted when the account is used)
  const done = await adm("/block", { name: "Stuffer" });
  assert.strictEqual(done.code, 200);
  assert.strictEqual(done.j.devices, 1);
  assert.strictEqual(done.j.addresses, 1);
  assert.strictEqual((await callDev("/api/save", { game: "maze", data: "x", v: 0 }, bad, k, ip)).code, 403);
  assert.strictEqual((await callDev("/api/name", { name: "Stuffer_2", pass: PW, mode: "create" }, "dev_fresh_CCCCCCCCCCCCC", undefined, ip)).code, 403);
  assert.strictEqual((await callDev("/api/save", { game: "maze", data: "x", base: 0 }, other, n, ip)).code, 200, "others there carry on");
  assert.strictEqual((await adm("/unblock", { name: "Stuffer" })).j.removed, 2);
  assert.strictEqual((await callDev("/api/name", { name: "Stuffer_2", pass: PW, mode: "create" }, bad, undefined, ip)).code, 200);
  // an IP ban: nothing from that address, not even looking; elsewhere the same account is fine
  assert.strictEqual((await adm("/block", { name: "Stuffer", full: true })).code, 200);
  assert.strictEqual((await callDev("/api/board/dash", undefined, other, n, ip)).code, 403);
  assert.strictEqual((await callDev("/api/me", undefined, other, n, ip)).code, 403);
  assert.strictEqual((await callDev("/api/me", undefined, other, n, "198.51.100.21")).code, 200);
  await adm("/unblock", { name: "Stuffer" });
  assert.strictEqual((await callDev("/api/me", undefined, other, n, ip)).code, 200);
  // [2026-12-26] for a number of days: all of it is over after them, the device too
  clockOn();
  try {
    assert.strictEqual((await adm("/block", { name: "Stuffer", days: 1, full: true })).code, 200);
    assert.strictEqual((await callDev("/api/save", { game: "maze", data: "x", v: 0 }, bad, k, "198.51.100.22")).code, 403, "the device, elsewhere");
    assert.strictEqual((await callDev("/api/me", undefined, other, n, ip)).code, 403);
    skew += 86400000 + 61000;
    assert.strictEqual((await callDev("/api/me", undefined, other, n, ip)).code, 200, "the address, a day later");
    assert.notStrictEqual((await callDev("/api/save", { game: "maze", data: "x", v: 0 }, bad, k, "198.51.100.22")).code, 403, "the device, a day later");
  } finally { clockOff(); }
});

// [2026-12-23] /banall: says who first; then the one named is banned and the others on their address are deleted
test("banall: lists, then bans and deletes every account on their address; staff are left alone", async () => {
  const mk = async (name, ip) => (await call("/api/name", { name, pass: PW, mode: "create" }, undefined, ip)).j.key;
  const bad = await mk("All_Bad", "203.0.113.77"), alt = await mk("All_Alt", "203.0.113.77"), other = await mk("All_Other", "198.51.100.9");
  await call("/api/me", undefined, bad, "203.0.113.77"); await call("/api/me", undefined, alt, "203.0.113.77"); await call("/api/me", undefined, other, "198.51.100.9");
  assert.strictEqual((await call("/api/banall", { name: "All_Bad" }, other)).code, 403, "developers only");
  let r = await call("/api/banall", { name: "All_Bad" }, await kin());
  assert.deepStrictEqual(r.j.others, ["All_Alt"]);
  assert.ok(Object.values(S.DB.players.list).some((x) => x.name === "All_Bad"), "only asking changes nothing");
  assert.strictEqual((await call("/api/banall", { name: "Kineto", confirm: true }, await kin())).code, 403);
  r = await call("/api/banall", { name: "All_Bad", confirm: true, why: "spam accounts" }, await kin());
  assert.strictEqual(r.code, 200);
  const left = Object.values(S.DB.players.list).map((x) => x.name);
  assert.ok(!left.includes("All_Bad") && !left.includes("All_Alt") && left.includes("All_Other"));
  assert.ok(Object.values(S.DB.deleted.list).some((x) => x.name === "All_Alt"), "kept for 30 days");
  assert.strictEqual((await call("/api/me", undefined, alt, "203.0.113.77")).code, 403, "the address is banned");
  assert.strictEqual((await call("/api/me", undefined, other, "198.51.100.9")).code, 200);
});

// [2026-12-23] /delete on the admin port: an account goes without its name being banned, and can come back
test("admin /delete: gone, then put back with /undelete", async () => {
  await call("/api/name", { name: "Del_Me", pass: PW, mode: "create" }, undefined, "198.51.100.77");
  const here = () => Object.values(S.DB.players.list).some((p) => p.lc === "del_me");
  assert.strictEqual(here(), true);
  assert.strictEqual((await adm("/delete", { name: "Del_Me" })).code, 200);
  assert.strictEqual(here(), false);
  assert.strictEqual((await adm("/undelete", { name: "Del_Me" })).code, 200);
  assert.strictEqual(here(), true);
});

test("a ban keeps the account's addresses: the list names the other accounts on them, without the addresses", async () => {
  const ip = "192.0.2.55";
  const mk = async (name) => (await call("/api/name", { name, pass: PW, mode: "create" }, undefined, ip)).j.key;
  for (const n of ["Keeper_One", "Keeper_Two"]) await call("/api/me", undefined, await mk(n), ip);
  const k = await kin();
  assert.strictEqual((await call("/api/admin/ban", { name: "Keeper_One" }, k)).code, 200);
  const list = (await call("/api/admin/banned", {}, k)).j.banned;
  const x = list.find((y) => y.name === "Keeper_One");
  assert.deepStrictEqual(x.others, ["Keeper_Two"]);
  assert.ok(!("ips" in x) && !JSON.stringify(list).includes(ip), "no address is sent");
});

test("IP + device ban for a name that is already banned; Unban lifts it", async () => {
  const k = await kin(), ip = "198.51.100.231", dev = "trolldevice000000001";
  const made = await callDev("/api/name", { name: "Gone_Troll", pass: PW, mode: "create" }, dev, undefined, ip);
  assert.strictEqual(made.code, 200, JSON.stringify(made.j));
  await callDev("/api/me", {}, dev, made.j.key, ip);
  await callDev("/api/name", { name: "Gone_Troll", pass: PW, mode: "signin" }, dev, undefined, ip);
  assert.strictEqual((await call("/api/ban", { name: "Gone_Troll" }, k)).code, 200);
  const row = async () => (await call("/api/admin/banned", {}, k)).j.banned.find((x) => x.name === "Gone_Troll");
  assert.ok((await row()).canBlock && !("devices" in (await row())));
  const r = await call("/api/admin/block", { name: "Gone_Troll" }, k);
  assert.strictEqual(r.code, 200);
  assert.ok(r.j.addresses >= 1);
  assert.ok((await row()).ipBanned);
  assert.strictEqual((await call("/api/board/maze", undefined, undefined, ip)).code, 403);
  // the browser keeps it: blocked from another address too, until Unban
  const elsewhere = async () => (await fetch(base + "/api/board/maze", { headers: { Origin: "https://digitsandkineto.com", "CF-Connecting-IP": "198.51.100.232", "X-DK-Held": "gone_troll" } })).status;
  assert.strictEqual((await call("/api/board/maze", undefined, undefined, ip)).j.held, "gone_troll");
  assert.strictEqual(await elsewhere(), 403);
  assert.strictEqual((await call("/api/admin/unban", { name: "Gone_Troll" }, k)).code, 200);
  assert.strictEqual((await call("/api/board/maze", undefined, undefined, ip)).code, 200);
  assert.strictEqual(await elsewhere(), 200);
});

test("a new account has its address from the start (a script that never comes back too); signing in adds the address to the account signed in", async () => {
  const r = await call("/api/name", { name: "Ip_FromStart", pass: PW, mode: "create" }, undefined, "9.9.9.9");
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const p = Object.values(S.DB.players.list).find((x) => x.name === "Ip_FromStart");
  assert.deepStrictEqual((p.ips || []).map((x) => x.ip), ["9.9.9.9"], "recorded at sign-up");
  const s2 = await call("/api/name", { name: "Ip_FromStart", pass: PW, mode: "login" }, undefined, "1.0.0.1");
  assert.strictEqual(s2.code, 200, JSON.stringify(s2.j));
  assert.deepStrictEqual(p.ips.map((x) => x.ip), ["9.9.9.9", "1.0.0.1"], "and at sign-in");
});

test("built-in names aren't games or boards, a request can't carry its own toString, and a report name can't be markup", async () => {
  const ip = "9.8.7.6";
  const r = await call("/api/name", { name: "Sec_Check", pass: PW, mode: "create" }, undefined, ip);
  assert.strictEqual(r.code, 200, JSON.stringify(r.j));
  const k = r.j.key;
  for (const game of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.strictEqual((await call("/api/save", { game, data: "x", base: 0 }, k, ip)).code, 400, game);
    assert.strictEqual((await call("/api/save/erase", { game }, k, ip)).code, 400, game);
    assert.strictEqual((await call("/api/timed/start", { game }, k, ip)).code, 400, game);
    assert.strictEqual((await call("/api/board/" + game, undefined, undefined, ip)).code, 404, game);
  }
  assert.ok((await call("/api/maze/done", { run: { toString: 1 }, token: { toString: 1 } }, k, ip)).code < 500);
  assert.strictEqual((await call("/api/report", { name: "<svg onload=a()>", lines: [] }, k, ip)).code, 200);
  assert.ok(Object.values(S.DB.reports.list).every((e) => !/[<>]/.test(e.name)));
});

test("the word filter answers quickly on any text, however long: the server does one thing at a time", () => {
  const F = require("./scores-filter");
  for (const unit of ["f.", "s5", "a ", "a.", "@", "http://a."]) {
    const t = process.hrtime.bigint(), out = F.clean(unit.repeat(1500000 / unit.length), () => false);
    const ms = Number(process.hrtime.bigint() - t) / 1e6;
    assert.ok(ms < 3000 && out.length <= 12000, JSON.stringify(unit) + " took " + Math.round(ms) + " ms");
  }
  assert.strictEqual(F.words("plain words, the class passed"), "plain words, the class passed");
});

test("sign out everywhere, keys that go unused, short passcodes and guessing", async () => {
  const make = (name) => call("/api/name", { name, pass: "a-long-password", mode: "create" }, undefined, "10.7.0.1");
  const first = (await make("keytester")).j.key;
  const second = (await call("/api/name", { name: "keytester", pass: "a-long-password", mode: "login" }, undefined, "10.7.0.2")).j.key;
  assert.ok(first && second && first !== second);
  await call("/api/signout", { all: true }, first);
  for (const k of [first, second]) assert.strictEqual((await call("/api/me", undefined, k)).j.player, null);

  const key = (await call("/api/name", { name: "keytester", pass: "a-long-password", mode: "login" }, undefined, "10.7.0.3")).j.key;
  const real = Date.now;
  delete process.env.DK_TEST_KEEP_KEYS;
  try {
    Date.now = () => real() + 179 * 86400000;
    assert.strictEqual((await call("/api/me", undefined, key)).j.player.name, "keytester", "used within 180 days");
    Date.now = () => real() + 360 * 86400000;
    assert.strictEqual((await call("/api/me", undefined, key)).j.player, null, "unused for more than 180 days");
  } finally { Date.now = real; }

  // 40 wrong passwords in a day: a new address can't try again, the account's own can
  await make("guessed_at");
  for (let i = 0; i < 40; i++) {
    Date.now = () => real() + i * 61000;
    await call("/api/name", { name: "guessed_at", pass: "wrong-" + i, mode: "login" }, undefined, "10.8." + i + ".1");
  }
  Date.now = () => real() + 41 * 61000;
  try {
    assert.strictEqual((await call("/api/name", { name: "guessed_at", pass: "a-long-password", mode: "login" }, undefined, "10.9.0.1")).code, 429);
    assert.strictEqual((await call("/api/name", { name: "guessed_at", pass: "a-long-password", mode: "login" }, undefined, "10.7.0.1")).code, 200);
  } finally { Date.now = real; }
});
