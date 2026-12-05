#!/usr/bin/env node
"use strict";
// D&K scores server (the dk-scores service): usernames and leaderboards for every D&K
// game, at https://party.digitsandkineto.com/scores (the party tunnel sends /scores here).
// Node only, no packages. A separate service from the party server: a bug here can't
// take parties down, and it can't write the party server's files.
//
// The server never trusts a score a browser sends: each game's score is worked out here
// (Wumpus Hunt: the server makes each cave and judges every move, see scores-wumpus.js).
//
// Players: one name for every game, 3-16 letters, numbers or _; unique (capitals don't
// count). Setting a name gives the device a secret key (the server keeps only its hash).
// An optional passcode lets the name be used on another device. Scores are kept under the
// player's number, so a new name shows everywhere at once. Each player record has room to
// grow into full accounts later (email, password, saves): nothing here depends on the name.
//
// Storage (DATA_DIR): players.json, boards.json. Only each player's best per board.
// The admin port (ADMIN_PORT, this Pi only, never through the tunnel) is for the
// dk-scores command: it needs the token in DATA_DIR/admin.token.
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const W = require("./scores-wumpus");
const M = require("./scores-maze");

const PORT = Number(process.env.PORT) || 8790;
const ADMIN_PORT = Number(process.env.ADMIN_PORT) || 8791;
const HOST = process.env.HOST || "127.0.0.1";
const DATA_DIR = process.env.DATA_DIR || "/var/lib/dk-scores";
const ADMINS_FILE = process.env.ADMINS_FILE || "/var/lib/dash-party/admins.json"; // (read only: the DASH admin keys)
const PREFIX = "/scores";
const ORIGINS = (process.env.ALLOW_ORIGINS || "https://digitsandkineto.com,https://www.digitsandkineto.com").split(",").map((s) => s.trim()).filter(Boolean);
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const QUIET = !!process.env.QUIET;

const log = (...a) => { if (!QUIET) console.log(new Date().toISOString(), ...a); };
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const rnd = () => crypto.randomBytes(6).readUIntBE(0, 6) / 2 ** 48; // [0, 1), unguessable
const now = () => Date.now();

fs.mkdirSync(DATA_DIR, { recursive: true });
const FILES = { players: path.join(DATA_DIR, "players.json"), boards: path.join(DATA_DIR, "boards.json") };
function readJson(f, fallback) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return fallback; } }
function writeJson(f, data) {
  const tmp = f + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

// ---------------- data ----------------
// players: { next, list: { id: { id, name, lc, keys: [sha], pass, at, hide, dev } } }
//   (room for later: email, pw, news, saves)
// boards: { boardId: { id: [score, at] } }   (each player's best)
const DB = { players: readJson(FILES.players, { next: 1, list: {} }), boards: readJson(FILES.boards, {}) };
const dirty = new Set();
function save(which) { dirty.add(which); }
function flush() {
  for (const w of dirty) {
    try { writeJson(FILES[w], DB[w]); } catch (e) { log("SAVE FAILED", w, e.message); }
  }
  dirty.clear();
}
setInterval(flush, 2000).unref();
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { flush(); saveRuns(); process.exit(0); });

const byKey = new Map(); // key hash -> player id
const byName = new Map(); // lower-case name -> player id
for (const p of Object.values(DB.players.list)) {
  for (const k of p.keys || []) byKey.set(k, p.id);
  byName.set(p.lc, p.id);
}

// The boards: higher or lower is better. More games join later.
const BOARDS = {
  wumpus: { game: "Wumpus Hunt", what: "Longest win streak (points)", better: "high" },
  maze: { game: "Maze Man 2", what: "Highest level reached", better: "high" }
};

// ---------------- names ----------------
// (the same rules as the DASH Parkour party server: developers' names need an admin key,
// and some names are never allowed)
const DEV_NAMES = ["digitsofpi", "kineto"];
const LOOK = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b", "@": "a", $: "s", "|": "i", "!": "i", l: "i" };
const devName = (n) => {
  const t = String(n || "").toLowerCase().replace(/[0134578@$|!l]/g, (c) => LOOK[c]).replace(/[^a-z]/g, "");
  return DEV_NAMES.find((d) => t.includes(d)) || "";
};
const BLOCKED_NAMES = ["epstein", "hitler", "nazi", "swastika", "holocaust", "binladen", "alqaeda", "columbine", "schoolshoot", "massshoot", "pedophil", "paedophil", "kkk", "kukluxklan", "whitepower", "siegheil", "heilhitler", "himmler", "goebbels", "rapist", "molest",
  "fuck", "shit", "bitch", "cunt", "nigg", "fag", "slut", "whore", "penis", "vagina", "dick", "pussy", "porn", "sex"];
const BLOCKED_EXACT = ["isis", "pedo", "pedos", "ass", "cum", "tit", "tits"];
const NAME_OK = ["nazir", "nazim", "nazira", "nazima", "therapist", "dickens", "sussex", "essex", "middlesex", "scunthorpe", "cockpit"];
const nameLetters = (n) => String(n || "").toLowerCase().replace(/[0134578@$|!l]/g, (c) => LOOK[c]).replace(/[^a-z]/g, "");
const squeeze = (t) => t.replace(/(.)\1+/g, "$1");
const BLOCKED_N = BLOCKED_NAMES.map((w) => [nameLetters(w), squeeze(nameLetters(w))]);
const BLOCKED_E = BLOCKED_EXACT.map(nameLetters);
const NAME_OK_N = NAME_OK.map(nameLetters);
function blockedName(n) {
  let t = nameLetters(n);
  for (const ok of NAME_OK_N) t = t.split(ok).join("-");
  const q = squeeze(t);
  return !!(BLOCKED_N.find(([w, ws]) => t.includes(w) || (ws.length >= 4 && q.includes(ws))) || BLOCKED_E.includes(t) || BLOCKED_E.includes(q));
}
function nameProblem(name) {
  if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) return "A name is 3 to 16 letters, numbers or _ (no spaces).";
  if (blockedName(name)) return "That name isn't allowed. Pick another one.";
  return "";
}
let admins = readJson(ADMINS_FILE, []);
fs.watchFile(ADMINS_FILE, { interval: 10000 }, () => { admins = readJson(ADMINS_FILE, admins); });
function adminFor(key) {
  if (!key || String(key).length < 8) return null;
  const h = sha(String(key));
  return admins.find((a) => a && a.hash && sameText(a.hash, h)) || null;
}

// passcodes: scrypt, salted
function hashPass(pass) {
  return new Promise((ok, no) => {
    const salt = crypto.randomBytes(16);
    crypto.scrypt(String(pass), salt, 32, (e, h) => (e ? no(e) : ok("s1$" + salt.toString("hex") + "$" + h.toString("hex"))));
  });
}
function checkPass(pass, stored) {
  return new Promise((ok) => {
    const [v, salt, h] = String(stored || "").split("$");
    if (v !== "s1" || !salt || !h) return ok(false);
    crypto.scrypt(String(pass), Buffer.from(salt, "hex"), 32, (e, got) => ok(!e && sameText(got.toString("hex"), h)));
  });
}
function newKey(p) {
  const k = crypto.randomBytes(24).toString("base64url");
  const h = sha(k);
  p.keys = (p.keys || []).concat(h).slice(-10); // (up to 10 devices: the oldest drops out)
  byKey.clear();
  for (const q of Object.values(DB.players.list)) for (const kk of q.keys || []) byKey.set(kk, q.id);
  return k;
}
function playerFor(req) {
  const k = String(req.headers["x-dk-key"] || "");
  if (k.length < 20) return null;
  const id = byKey.get(sha(k));
  return id ? DB.players.list[id] || null : null;
}
const pub = (p) => (p ? { name: p.name, pass: !!p.pass } : null);

// ---------------- limits ----------------
// Per address (a whole school can share one, so these are wide): requests per 10 s, new
// names and games per hour, wrong passcodes per minute. Per game: moves per 3 s.
const buckets = new Map();
function over(kind, who, max, ms) {
  const k = kind + "|" + who, t = now();
  let b = buckets.get(k);
  if (!b || t - b.t > ms) b = { t, n: 0 };
  b.n++;
  buckets.set(k, b);
  return b.n > max;
}
setInterval(() => { const t = now(); for (const [k, b] of buckets) if (t - b.t > 3600000) buckets.delete(k); }, 600000).unref();

// ---------------- boards ----------------
function better(board, a, b) { return BOARDS[board].better === "low" ? a < b : a > b; }
function record(board, p, score) {
  if (!p || !(score > 0)) return false;
  const b = (DB.boards[board] = DB.boards[board] || {});
  const cur = b[p.id];
  if (cur && !better(board, score, cur[0])) return false;
  b[p.id] = [score, now()];
  save("boards");
  return true;
}
function ranked(board, viewer, all) {
  const b = DB.boards[board] || {};
  const rows = [];
  for (const id of Object.keys(b)) {
    const p = DB.players.list[id];
    if (!p || (p.hide && !all && (!viewer || viewer.id !== p.id))) continue;
    rows.push({ id: p.id, name: p.name, s: b[id][0], at: b[id][1], dev: p.dev || undefined, hide: p.hide || undefined });
  }
  const sign = BOARDS[board].better === "low" ? 1 : -1;
  rows.sort((x, y) => sign * (x.s - y.s) || x.at - y.at);
  return rows;
}
function boardView(board, viewer, n) {
  const rows = ranked(board, viewer);
  const out = { board, ...BOARDS[board], players: rows.length, rows: [] };
  rows.slice(0, n).forEach((r, i) => out.rows.push({ r: i + 1, name: r.name, s: r.s, at: r.at, dev: r.dev, me: viewer && viewer.id === r.id ? true : undefined }));
  if (viewer) {
    const i = rows.findIndex((r) => r.id === viewer.id);
    if (i >= 0) {
      const worse = rows.filter((r) => r.s !== rows[i].s && !better(board, r.s, rows[i].s)).length;
      out.me = { r: i + 1, s: rows[i].s, of: rows.length, betterThan: rows.length > 1 ? Math.round((worse / (rows.length - 1)) * 100) : 100 };
    }
  }
  return out;
}

// ---------------- Wumpus Hunt runs ----------------
// A run is one win streak: rounds (caves) one after another until a death. Leaving a
// round half-way (or never coming back) ends the run too, so a hard cave can't be
// skipped. Each win adds the mode's points; the player's board best follows the run.
const runs = new Map(); // id -> { id, token, ip, pid, streak, round, cave, seq, last, endedAt }
// a round left alone for 30 minutes ends the streak; between rounds (after a win, on the
// title screen) it waits 12 hours
const RUN_IDLE = 30 * 60000, RUN_BETWEEN = 12 * 3600000, CLAIM_FOR = 15 * 60000, MAX_RUNS = 5000;
// games going on survive a restart of the server: saved when it stops, read back (and the
// file removed, so a crash later can't bring back an old cave) when it starts
const RUNS_FILE = path.join(DATA_DIR, "runs.json");
function saveRuns() {
  const strip = (m) => [...m.values()].map((r) => ({ ...r, lastOut: null }));
  try { writeJson(RUNS_FILE, { wumpus: strip(runs), maze: strip(mazeRuns) }); } catch (e) { log("SAVE FAILED runs", e.message); }
}
function loadRuns() {
  const saved = readJson(RUNS_FILE, {});
  const wl = Array.isArray(saved) ? saved : saved.wumpus || []; // (an array: before Maze Man 2)
  for (const r of wl) if (r && r.id && r.cave) runs.set(r.id, Object.assign(r, { lastOut: null }));
  for (const r of (Array.isArray(saved) ? [] : saved.maze || [])) if (r && r.id && r.level) mazeRuns.set(r.id, Object.assign(r, { lastOut: null }));
  try { fs.unlinkSync(RUNS_FILE); } catch (e) {}
}
// Maze Man 2: a run is one go from level 1 until a death. The server only learns of the
// levels finished, so a run just stops when the player does: it's dropped after 6 hours.
const mazeRuns = new Map(); // id -> { id, token, ip, pid, level, seed, larrySeed, last, endedAt, why }
const MAZE_IDLE = 6 * 3600000;
loadRuns();
function sweepRuns(t = now()) {
  for (const [id, r] of runs) {
    if (!r.endedAt && t - r.last > (r.cave.won ? RUN_BETWEEN : RUN_IDLE)) endRun(r, "idle");
    if (r.endedAt && t - r.endedAt > CLAIM_FOR) runs.delete(id);
  }
  for (const [id, r] of mazeRuns) {
    if (!r.endedAt && t - r.last > MAZE_IDLE) { r.endedAt = t; r.why = "idle"; }
    if (r.endedAt && t - r.endedAt > CLAIM_FOR) mazeRuns.delete(id);
  }
}
setInterval(sweepRuns, 60000).unref();
// A streak goes on the board once it ends (a death, leaving a round half-way, the page
// closing, or left too long), not while it goes on: no live "on a streak".
function endRun(r, why) {
  if (r.endedAt) return;
  r.endedAt = now();
  r.why = why;
  const p = r.pid && DB.players.list[r.pid];
  r.recorded = p ? record("wumpus", p, r.streak) : false;
}
function runFor(body, map) {
  const r = (map || runs).get(String(body.run || ""));
  return r && sameText(r.token, String(body.token || "")) ? r : null;
}
const seed32 = () => crypto.randomBytes(4).readUInt32BE(0);
// a Maze Man 2 level as the game gets it (the next one after a level checks out)
function mazeLevel(r) { return { run: r.id, ...M.levelFor(r.level, r.seed, r.larrySeed) }; }
// the steps of a level: base64 of two signed bytes a tick, gzipped when the browser can
function mazeSteps(b) {
  let buf = Buffer.from(String(b.steps || ""), "base64");
  if (b.z) buf = zlib.gunzipSync(buf, { maxOutputLength: MAZE_MAX_TICKS * 2 + 2 });
  if (buf.length > MAZE_MAX_TICKS * 2) throw new Error("too long");
  return new Int8Array(buf.buffer, buf.byteOffset, buf.length);
}
const MAZE_MAX_TICKS = 60 * 60 * 120; // (2 hours of play in one level)
function caveOut(r, extra) {
  return { run: r.id, round: r.round, seq: r.seq, mode: r.cave.mode, streak: r.streak, ended: !!r.endedAt, ...W.view(r.cave), ...extra };
}

// ---------------- HTTP ----------------
function send(res, code, obj, origin) {
  const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (origin) { h["Access-Control-Allow-Origin"] = origin; h.Vary = "Origin"; h["Access-Control-Allow-Headers"] = "Content-Type, X-DK-Key"; h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"; h["Access-Control-Max-Age"] = "600"; }
  res.writeHead(code, h);
  res.end(code === 204 ? undefined : JSON.stringify(obj));
}
function body(req, max) {
  return new Promise((ok) => {
    let s = "", done = false;
    const fin = (v) => { if (!done) { done = true; ok(v); } };
    req.on("data", (c) => { s += c; if (s.length > (max || 4096)) { fin({}); req.destroy(); } });
    req.on("end", () => { try { fin(JSON.parse(s || "{}") || {}); } catch (e) { fin({}); } });
    req.on("error", () => fin({}));
    req.on("close", () => fin({}));
  });
}
const clientIp = (req) => {
  const a = req.socket.remoteAddress || "";
  const local = a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
  return String((local && req.headers["cf-connecting-ip"]) || a || "?");
};

async function handle(req, res) {
  const o = String(req.headers.origin || "");
  const origin = ORIGINS.includes(o) || LOCAL_ORIGIN.test(o) ? o : "";
  const fail = (code, msg, extra) => send(res, code, { error: msg, ...extra }, origin);
  const ok = (obj) => send(res, 200, obj, origin);
  const url = new URL(req.url, "http://x");
  let p0 = url.pathname;
  if (p0.startsWith(PREFIX + "/")) p0 = p0.slice(PREFIX.length);
  const ip = clientIp(req);
  if (req.method === "OPTIONS") return send(res, 204, null, origin);
  if (over("req", ip, 1000, 10000)) return fail(429, "Too many requests. Slow down a little.");

  if (req.method === "GET" && p0 === "/api/health") return ok({ ok: true, what: "D&K scores", players: Object.keys(DB.players.list).length, runs: runs.size + mazeRuns.size });

  const me = playerFor(req);
  if (req.method === "GET" && p0 === "/api/me") return ok({ player: pub(me) });

  if (req.method === "GET" && p0.startsWith("/api/board/")) {
    const board = p0.slice(11);
    if (!BOARDS[board]) return fail(404, "No such board.");
    const n = Math.max(1, Math.min(100, Number(url.searchParams.get("n")) || 100));
    return ok(boardView(board, me, n));
  }
  if (req.method !== "POST") return fail(404, "Not found.");
  const b = await body(req, p0 === "/api/maze/done" ? 1600000 : 4096); // (a level's steps can be long)

  // ---- a name: make one, sign in with a passcode, or change yours ----
  if (p0 === "/api/name") {
    const name = String(b.name || "").trim();
    const lc = name.toLowerCase();
    const bad = nameProblem(name);
    if (bad) return fail(400, bad);
    const dev = devName(name);
    const owner = byName.get(lc);
    if (owner && (!me || me.id !== owner)) {
      // someone's name: their passcode signs this device in
      const p = DB.players.list[owner];
      if (!b.pass) return fail(409, p.pass ? "That name is taken. If it's yours, type its passcode." : "That name is taken. Pick another one.", { taken: true, pass: !!p.pass });
      if (over("pass", ip, 5, 60000) || over("passname", lc, 10, 60000)) return fail(429, "Too many tries. Wait a minute.");
      if (!p.pass || !(await checkPass(b.pass, p.pass))) return fail(403, "Wrong passcode.", { taken: true, pass: !!p.pass });
      const key = newKey(p);
      save("players");
      log("signed in:", p.name);
      return ok({ key, player: pub(p) });
    }
    if (dev && !(adminFor(b.admin) && adminFor(b.admin).name === dev)) return fail(403, "That name belongs to the game's makers. Pick another one.", { dev: true });
    if (me) {
      // a new name for the same player (the scores stay)
      if (me.name !== name && over("rename", String(me.id), 5, 3600000)) return fail(429, "Too many name changes. Try again later.");
      byName.delete(me.lc);
      me.name = name; me.lc = lc; me.dev = dev || "";
      byName.set(lc, me.id);
      save("players");
      return ok({ player: pub(me) });
    }
    if (over("newname", ip, 60, 3600000)) return fail(429, "Too many new names from here. Try again later.");
    const p = { id: DB.players.next++, name, lc, keys: [], pass: "", at: now(), hide: false, dev: dev || "" };
    if (b.pass) {
      if (String(b.pass).length < 4 || String(b.pass).length > 64) return fail(400, "A passcode is 4 to 64 characters.");
      p.pass = await hashPass(b.pass);
    }
    DB.players.list[p.id] = p;
    byName.set(lc, p.id);
    const key = newKey(p);
    save("players");
    log("new player:", name);
    return ok({ key, player: pub(p) });
  }
  // ---- your passcode: set, change or remove ("") ----
  if (p0 === "/api/pass") {
    if (!me) return fail(401, "Set a name first.");
    const pass = String(b.pass || "");
    if (pass && (pass.length < 4 || pass.length > 64)) return fail(400, "A passcode is 4 to 64 characters.");
    me.pass = pass ? await hashPass(pass) : "";
    save("players");
    return ok({ player: pub(me) });
  }
  // ---- forget this device ----
  if (p0 === "/api/signout") {
    if (me) {
      const h = sha(String(req.headers["x-dk-key"]));
      me.keys = (me.keys || []).filter((k) => k !== h);
      byKey.delete(h);
      save("players");
    }
    return ok({ player: null });
  }

  // ---- Wumpus Hunt ----
  if (p0 === "/api/wumpus/start") {
    const mode = String(b.mode || "");
    if (!W.MODES.includes(mode)) return fail(400, "Unknown mode.");
    let r = runFor(b);
    const round = Number(b.round) || 0;
    if (r && !r.endedAt && r.round === round && r.cave && r.seq === 0 && r.cave.mode === mode) {
      return ok(caveOut(r)); // (the same start again: its answer was lost)
    }
    if (r && !r.endedAt && r.cave && !r.cave.won) endRun(r, "left"); // (leaving a round ends the streak)
    if (r && !r.endedAt && r.round + 1 !== round) endRun(r, "left");
    if (!r || r.endedAt || r.round + 1 !== round) {
      if (over("runs", ip, 600, 3600000)) return fail(429, "Too many games from here. Try again later.");
      if (runs.size >= MAX_RUNS) return fail(503, "Too busy right now. This game won't count.");
      r = { id: crypto.randomBytes(9).toString("base64url"), token: crypto.randomBytes(18).toString("base64url"), ip, pid: me ? me.id : 0, streak: 0, round: 0, cave: null, seq: 0, last: now(), endedAt: 0 };
      runs.set(r.id, r);
    }
    if (me && !r.pid) r.pid = me.id;
    r.round++;
    r.cave = W.newCave(mode, rnd);
    r.seq = 0;
    r.lastOut = null;
    r.last = now();
    return ok({ ...caveOut(r), token: r.token });
  }
  if (p0 === "/api/wumpus/act") {
    const r = runFor(b);
    if (!r || !r.cave) return fail(404, "This game isn't counted any more.", { gone: true });
    const seq = Number(b.seq);
    if (seq === r.seq - 1 && r.lastOut) return ok(r.lastOut); // (the same move again: its answer was lost)
    if (r.endedAt || r.cave.over || r.cave.won) return fail(409, "This round is over.", caveOut(r));
    if (seq !== r.seq) return fail(409, "Out of step.", caveOut(r));
    if (over("act", r.id, 60, 3000)) return fail(429, "Too fast.");
    let res1;
    try { res1 = W.act(r.cave, String(b.a || ""), String(b.d || ""), rnd); } catch (e) { return fail(400, e.message); }
    r.seq++;
    r.last = now();
    let gained = 0;
    if (res1.won) {
      gained = W.MODE_POINTS[r.cave.mode];
      r.streak += gained;
    }
    if (res1.over) endRun(r, res1.over);
    r.lastOut = caveOut(r, { did: res1, gained, ...(res1.over ? { recorded: !!r.recorded } : {}) });
    return ok(r.lastOut);
  }
  // after a game: "set a username to put this on the leaderboard"
  if (p0 === "/api/wumpus/claim") {
    if (!me) return fail(401, "Set a name first.");
    const r = runFor(b);
    if (!r) return fail(404, "That game is too old to count now.");
    if (r.pid && r.pid !== me.id) return fail(409, "That game already counted for another name.");
    r.pid = me.id;
    // (a streak still going counts for this name when it ends)
    const recorded = r.endedAt ? record("wumpus", me, r.streak) : false;
    return ok({ streak: r.streak, recorded, ended: !!r.endedAt });
  }
  // the page closed (sent with navigator.sendBeacon): the streak ends here
  if (p0 === "/api/wumpus/end") {
    const r = runFor(b);
    if (r) endRun(r, "closed");
    return ok({ ok: true });
  }

  // ---- Maze Man 2 ----
  // a new go from level 1: the server makes the maze (reaching level 1 counts as level 1)
  if (p0 === "/api/maze/start") {
    if (over("runs", ip, 600, 3600000)) return fail(429, "Too many games from here. Try again later.");
    if (mazeRuns.size >= MAX_RUNS) return fail(503, "Too busy right now. This game won't count.");
    const r = { id: crypto.randomBytes(9).toString("base64url"), token: crypto.randomBytes(18).toString("base64url"), ip, pid: me ? me.id : 0, level: 1, seed: seed32(), larrySeed: seed32(), last: now(), endedAt: 0 };
    mazeRuns.set(r.id, r);
    if (me) record("maze", me, 1);
    return ok({ ...mazeLevel(r), token: r.token });
  }
  // the exit of a level: its steps are replayed here; if they check out, the next level
  if (p0 === "/api/maze/done") {
    const r = runFor(b, mazeRuns);
    if (!r) return fail(404, "This game isn't counted any more.", { gone: true });
    const lv = Number(b.level);
    if (lv === r.level - 1 && r.lastOut) return ok(r.lastOut); // (the same level again: its answer was lost)
    if (r.endedAt) return fail(409, "This game doesn't count any more.", { gone: true });
    if (lv !== r.level) return fail(409, "Out of step.", { level: r.level });
    if (over("mazedone", r.id, 20, 60000) || over("mazedoneip", ip, 600, 3600000)) return fail(429, "Too fast.");
    let steps;
    try { steps = mazeSteps(b); } catch (e) { return fail(400, "Those steps can't be read."); }
    const res = M.replay(r.level, r.seed, r.larrySeed, steps);
    r.last = now();
    if (!res.ok) {
      // (a browser playing by the rules never gets here: the replay is the game itself)
      r.endedAt = now(); r.why = "denied: " + res.why;
      log("MAZE denied", r.id, "level", r.level, res.why, "at tick", res.tick, "of", steps.length >> 1);
      return fail(409, "That level didn't check out, so this game doesn't count any more.", { denied: true, gone: true });
    }
    r.level++;
    r.seed = seed32(); r.larrySeed = seed32();
    const p = r.pid && DB.players.list[r.pid];
    if (p) record("maze", p, r.level);
    r.lastOut = { ...mazeLevel(r), checked: res.ticks, endLarrys: res.larrys };
    return ok(r.lastOut);
  }
  // after a game: "set a username to put this on the leaderboard"
  if (p0 === "/api/maze/claim") {
    if (!me) return fail(401, "Set a name first.");
    const r = runFor(b, mazeRuns);
    if (!r) return fail(404, "That game is too old to count now.");
    if (r.pid && r.pid !== me.id) return fail(409, "That game already counted for another name.");
    r.pid = me.id;
    return ok({ level: r.level, recorded: record("maze", me, r.level) });
  }
  return fail(404, "Not found.");
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    log("ERROR", e && e.stack || e);
    try { send(res, 500, { error: "Something went wrong." }); } catch (e2) {}
  });
});
server.headersTimeout = 15000;
server.requestTimeout = 20000;

// ---------------- admin (this Pi only, for the dk-scores command) ----------------
const TOKEN_FILE = path.join(DATA_DIR, "admin.token");
if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(24).toString("hex") + "\n", { mode: 0o600 });
const ADMIN_TOKEN = fs.readFileSync(TOKEN_FILE, "utf8").trim();
function findPlayer(name) { const id = byName.get(String(name || "").toLowerCase()); return id ? DB.players.list[id] : null; }
const admin = http.createServer(async (req, res) => {
  const reply = (code, obj) => send(res, code, obj);
  if (!sameText(String(req.headers["x-admin-token"] || ""), ADMIN_TOKEN)) return reply(403, { error: "no" });
  const url = new URL(req.url, "http://x");
  const b = req.method === "POST" ? await body(req) : {};
  const a = url.pathname;
  if (a === "/status") {
    return reply(200, { players: Object.keys(DB.players.list).length, hidden: Object.values(DB.players.list).filter((p) => p.hide).length, runs: runs.size, mazeRuns: mazeRuns.size, boards: Object.fromEntries(Object.keys(BOARDS).map((k) => [k, Object.keys(DB.boards[k] || {}).length])) });
  }
  if (a === "/board") {
    const board = String(url.searchParams.get("b") || "wumpus");
    if (!BOARDS[board]) return reply(404, { error: "No such board: " + Object.keys(BOARDS).join(", ") });
    return reply(200, { rows: ranked(board, null, true).slice(0, 100).map((r) => ({ name: r.name, s: r.s, at: r.at, hide: !!r.hide })) });
  }
  if (a === "/players") {
    const q = String(url.searchParams.get("q") || "").toLowerCase();
    return reply(200, { players: Object.values(DB.players.list).filter((p) => !q || p.lc.includes(q)).slice(0, 200).map((p) => ({ name: p.name, at: p.at, pass: !!p.pass, hide: !!p.hide, devices: (p.keys || []).length })) });
  }
  const p = findPlayer(b.name);
  if (!p) return reply(404, { error: "No player called " + b.name });
  if (a === "/rename") {
    const nn = String(b.to || "");
    const bad = nameProblem(nn);
    if (bad) return reply(400, { error: bad });
    if (byName.has(nn.toLowerCase()) && byName.get(nn.toLowerCase()) !== p.id) return reply(409, { error: "That name is taken." });
    byName.delete(p.lc);
    p.name = nn; p.lc = nn.toLowerCase();
    byName.set(p.lc, p.id);
    save("players");
    log("ADMIN renamed to", nn);
    return reply(200, { ok: true });
  }
  if (a === "/hide") {
    p.hide = !!b.on;
    save("players");
    log("ADMIN", p.hide ? "hid" : "unhid", p.name);
    return reply(200, { ok: true });
  }
  if (a === "/remove") {
    const board = String(b.board || "");
    if (!DB.boards[board] || !DB.boards[board][p.id]) return reply(404, { error: p.name + " has no score on " + board });
    delete DB.boards[board][p.id];
    save("boards");
    log("ADMIN removed", p.name, "from", board);
    return reply(200, { ok: true });
  }
  if (a === "/nopass") {
    p.pass = "";
    save("players");
    return reply(200, { ok: true });
  }
  return reply(404, { error: "Not found." });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => log("D&K scores on http://" + HOST + ":" + PORT + PREFIX));
  admin.listen(ADMIN_PORT, "127.0.0.1", () => log("admin on 127.0.0.1:" + ADMIN_PORT));
}
module.exports = { server, admin, flush, DB, runs, mazeRuns, saveRuns, loadRuns, sweepRuns };
