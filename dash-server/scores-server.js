#!/usr/bin/env node
"use strict";
// D&K scores server (the dk-scores service): the D&K accounts and the leaderboards for
// every D&K game, at https://party.digitsandkineto.com/scores (the party tunnel sends /scores here).
// Node only, no packages. A separate service from the party server: a bug here can't
// take parties down, and it can't write the party server's files.
//
// The server never trusts a score a browser sends: each game's score is worked out here
// (Wumpus Hunt: the server makes each cave and judges every move, see scores-wumpus.js;
// Maze Man 2: it replays every level, scores-maze.js; Generic Platformer, Path of Light
// and Funny Physics 3D: it times every level itself and checks the positions,
// scores-timed.js; Funny Physics 3D's own timer is used when it agrees with the server's).
// DASH Parkour's playtime is counted here too, from the game's check-ins (see "playtime"),
// and its speedruns are timed and checked like the other timed games (scores-dash.js);
// a DASH time that would make its board's top 20 waits for Digits or Kineto to watch its
// recording ("Pending") before it shows.
//
// Accounts (the D&K Accounts): a username for every game, 3-16 letters, numbers or _;
// unique (capitals don't count), and a password (8-64 characters, required). Making an
// account or logging in gives the device a secret key (the server keeps only its hash), so
// one log-in in a browser counts for every game on the website. A forgotten password is
// reset once Digits or Kineto approve it (see "forgotten passwords"). Scores are kept under
// the player's number, so a new name shows everywhere at once. Each player record has room
// to grow (email, news): nothing here depends on the name.
//
// Storage (DATA_DIR): players.json, boards.json. Only each player's best per board.
// denied.json: a score that failed a check shows (to that player only) for 24 hours.
// play.json: DASH Parkour's playtime, for players and for devices with no name yet.
// review.json and recs/: DASH runs waiting for review, and their recordings.
// The admin port (ADMIN_PORT, this Pi only, never through the tunnel) is for the
// dk-scores command: it needs the token in DATA_DIR/admin.token.
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const W = require("./scores-wumpus");
const M = require("./scores-maze");
const T = require("./scores-timed");
const A = require("./scores-aero");
const D = require("./scores-dash");
// (an older watchdog installs only the files it knew: without this one there are no places)
let GEO;
try { GEO = require("./scores-geo"); } catch (e) { GEO = { open: () => false, lookup: () => null, info: () => null }; }

// (not 8790/8791: the news server has those on the same Pi)
const PORT = Number(process.env.PORT) || 8792;
const ADMIN_PORT = Number(process.env.ADMIN_PORT) || 8793;
const HOST = process.env.HOST || "127.0.0.1";
const DATA_DIR = process.env.DATA_DIR || "/var/lib/dk-scores";
const ADMINS_FILE = process.env.ADMINS_FILE || "/var/lib/dash-party/admins.json"; // (read only: the DASH admin keys)
const PREFIX = "/scores";
const ORIGINS = (process.env.ALLOW_ORIGINS || "https://digitsandkineto.com,https://www.digitsandkineto.com,https://learn.digitsandkineto.com,https://math.digitsandkineto.com").split(",").map((s) => s.trim()).filter(Boolean);
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const QUIET = !!process.env.QUIET;
// the website (the review links in phone notices go there) and the party server's phone
// notice settings (dash-party notify on), which these notices use too
const SITE = process.env.SITE || ORIGINS[0] || "https://digitsandkineto.com";
const NOTIFY_FILE = process.env.NOTIFY_FILE || path.join(path.dirname(ADMINS_FILE), "notify.json");

const log = (...a) => { if (!QUIET) console.log(new Date().toISOString(), ...a); };
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const sameText = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const rnd = () => crypto.randomBytes(6).readUIntBE(0, 6) / 2 ** 48; // [0, 1), unguessable
const now = () => Date.now();

fs.mkdirSync(DATA_DIR, { recursive: true });
const FILES = { players: path.join(DATA_DIR, "players.json"), boards: path.join(DATA_DIR, "boards.json"), denied: path.join(DATA_DIR, "denied.json"), play: path.join(DATA_DIR, "play.json"), review: path.join(DATA_DIR, "review.json"), saves: path.join(DATA_DIR, "saves.json"), resets: path.join(DATA_DIR, "resets.json"), banned: path.join(DATA_DIR, "banned.json"), reports: path.join(DATA_DIR, "reports.json"), bugs: path.join(DATA_DIR, "bugs.json"), daily: path.join(DATA_DIR, "daily.json"), deleted: path.join(DATA_DIR, "deleted.json"), aero: path.join(DATA_DIR, "aero.json"), notices: path.join(DATA_DIR, "notices.json"), holiday: path.join(DATA_DIR, "holiday.json") };
const RECS_DIR = path.join(DATA_DIR, "recs");
// [2026-12-16] DK Code Lab's programs (scores-lab.js): their own files in DATA_DIR/lab, not here.
// (Its reports' phone notices open the admin page at CODELAB_ADMIN: Code Lab is on the test
// site for now. The function is wrapped: notifySend comes further down.)
// [2026-12-18] the admins' chat (Digits and Kineto, and [2026-12-26] the helpers): scores-admin-chat.js
const ACHAT = require("./scores-admin-chat").open({ dir: DATA_DIR, now: () => Date.now() });
const LAB = require("./scores-lab").open({ dir: path.join(DATA_DIR, "lab"), log, now: () => Date.now(), notify: (...a) => notifySend(...a), adminUrl: SITE.replace(/\/$/, "") + (process.env.CODELAB_ADMIN || "/admin/"),
  // ([2026-12-17] for names on Code Lab: DEV and HELPER, and the devs' own looks; profiles by username)
  tell: (id, n) => tellPlayer(id, n),
  infoOf: (id) => { const p = DB.players.list[id]; return p ? { role: roleOf(p) || undefined, dev: p.dev || undefined } : null; },
  idOfName: (lc) => idOfName(lc) });
// [2026-12-20] friends and direct messages (scores-friends.js), and each account's good leaderboard places
if (require.main === module) require("./scores-thumbcheck").warm(); // (loads the thumbnail model)
const SOCIAL = require("./scores-friends").open({ dir: path.join(DATA_DIR, "social"), log, now: () => Date.now(), notify: (...a) => notifySend(...a), adminUrl: SITE.replace(/\/$/, "") + "/admin/",
  clean: (x) => require("./scores-filter").clean(x), nameOf: (id) => (DB.players.list[id] || {}).name || "", idOfName: (lc) => idOfName(lc),
  hasEmail: (id) => !!(DB.players.list[id] || {}).email, roleOf: (id) => roleOf(DB.players.list[id]) || undefined, places: (p) => goodPlaces(p), online: (id) => PROFILE.shownOnline(id), chat: process.env.SOCIAL_CHAT === "1",
  // [2026-12-27] (each friend's picture and last online, for the Account page)
  card: (id) => { const pr = (LAB.profiles() || {})[id], p = DB.players.list[id]; return { id: Number(id), ...(pr && pr.av ? { av: pr.av } : {}), ...(p ? (p.hideOn ? { hideOn: true } : { last: PROFILE.lastOn(p) }) : {}) }; },
  snap: (id) => { const pr = LAB.profiles()[id] || {}; return { display: pr.display || "", bio: pr.bio || "" }; } });
// [2026-12-21] messages are thrown away after 24 hours: at the start, then every half hour
try { SOCIAL.sweep(); } catch (e) { log("SOCIAL: sweep failed:", e.message); }
setInterval(() => { try { SOCIAL.sweep(); } catch (e) { log("SOCIAL: sweep failed:", e.message); } }, 30 * 60000).unref();
// the places worth showing on the account: top 10 and in the better half, on a board with 5 players
// or more (not playtime, deaths or this week's). Someone who hasn't played gets none, and nothing is shown.
function goodPlaces(p) {
  const out = [];
  for (const [board, B] of Object.entries(BOARDS)) {
    if (B.dur || B.count || /7$/.test(board)) continue;
    const rows = ranked(board, p);
    const i = rows.findIndex((r) => r.id === p.id);
    if (i < 0 || rows.length < 5 || i + 1 > 10 || i + 1 > Math.ceil(rows.length / 2)) continue;
    out.push({ board, game: B.game, what: B.what, r: i + 1, of: rows.length, s: rows[i].s, ...(B.time ? { time: true } : {}), ...(B.wave ? { wave: true } : {}) });
  }
  return out.sort((a, z) => a.r - z.r || z.of - a.of).slice(0, 5);
}
function readJson(f, fallback) { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return fallback; } }
function writeJson(f, data) {
  const tmp = f + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, f);
}

// ---------------- data ----------------
// players: { next, list: { id: { id, name, lc, keys: [sha], pass, at, hide, dev, adminPass, helper, seen } } }
//   (room for later: email, news; adminPass: Digitsofpi's and Kineto's first password is
//   their DASH admin code, until they sign in once: from then on it's an ordinary password;
//   helper: a helper Digits and Kineto appointed (reviews runs, kicks); seen: the devices
//   that signed in, see sawDevice)
// resets: { list: { id: { id, pid, dev, tok, at, state, by, decidedAt, seen, nowIn } } }
// boards: { boardId: { id: [score, at] } }   (each player's best)
// denied: { boardId: { id: [score, at, why] } }   (shown to that player for 24 hours)
// play: { dash: { p: { id: rec }, dev: { deviceHash: rec } } }, rec = { all, d: { day: ms }, at }
// review: { list: { id: { id, board, pid, ms, at, run, rec, z, gt, mode, notified } } }   (DASH runs to watch)
// reports: { list: { id: { id, at, by, byRole, name, pid, lines: [{ n, x }], party, state, decidedBy, decidedAt, flag: [i] } } }
//   ([2026-12-09] a helper's /report in DASH: the player and their chat lines, for Digits and
//   Kineto to ban or dismiss; kept 30 days. [2026-12-15] the whole chat in order, everyone's
//   lines as typed: n the name, x the line (older reports: lines are the player's own, as
//   text). flag: the lines Digits or Kineto marked when banning, shown to the banned player)
// bugs: { list: { id: { id, at, by, pid, text, game, where, ua, state, decidedBy, decidedAt } } }
//   ([2026-12-12] /bugreport in DASH: a signed-in player's bug, for the admin page's Bugs tab;
//   kept 60 days)
// holiday: { p: { playerId: rec }, dev: { device: rec } }   ([2026-12-21] DASH's holiday event, for
//   the Stats tab and dk-scores event: rec { f: presents found 0-20, w: won (Santa Dash),
//   at }. One per account; a device only while it's never been signed in (its record joins
//   the account's the first time it reports signed in). The main game only, not /test.)
// daily: { used: { day: n } }   ([2026-12-12] the accounts used each day, kept once a day is
//   counted: play.json keeps each player's days for only PLAY_DAYS days)
// players[id].lock: { until, at, by, secs }   ([2026-12-12] a temp ban, see tempBan)
// deleted: { list: { id: { id, name, lc, at, until, player, boards, denied, play, saves } } }
//   ([2026-12-14] an account its player deleted (the Account page): everything kept for it,
//   for 30 days so Digits and Kineto can put it back if asked; then gone for good)
// saves: { playerId: { game: { d, v, at } } }   (each player's game progress: the same on every
//   device signed in to the name; v counts up with each change)
const DB = { players: readJson(FILES.players, { next: 1, list: {} }), boards: readJson(FILES.boards, {}), denied: readJson(FILES.denied, {}), play: readJson(FILES.play, {}), review: readJson(FILES.review, { list: {} }), saves: readJson(FILES.saves, {}), resets: readJson(FILES.resets, { list: {} }), banned: readJson(FILES.banned, { names: {} }), reports: readJson(FILES.reports, { list: {} }), bugs: readJson(FILES.bugs, { list: {} }), daily: readJson(FILES.daily, { used: {} }), deleted: readJson(FILES.deleted, { list: {} }), aero: readJson(FILES.aero, { runs: {} }), notices: readJson(FILES.notices, {}), holiday: readJson(FILES.holiday, { p: {}, dev: {} }) };
// [2026-12-21] account profiles, online status and profile settings (scores-profile.js)
let aeroLive = new Date(2027, 0, 11).getTime(); // (tests move it: setAeroLive)
const PROFILE = require("./scores-profile").open({ DB, save: (w) => save(w), now: () => Date.now(), roleOf: (p) => roleOf(p), lockLeft: (p) => lockLeft(p),
  idOfName: (lc) => idOfName(lc), games: { dash: "DASH Parkour", wumpus: "Wumpus Hunt", maze: "Maze Man 2", gp: "Generic Platformer", pol: "Path of Light", aero: "Aero 2000", fph: "Funny Physics 3D" },
  places: (p) => goodPlaces(p), areFriends: (a, b) => SOCIAL.areFriends(a, b),
  // [2026-12-27] Aero 2000 isn't on profiles until it comes out: January 11, 2027, midnight (the Pi's time)
  hiddenGame: (g) => g === "aero" && Date.now() < aeroLive });
const dirty = new Set();
function save(which) { dirty.add(which); }
function flush() {
  for (const w of dirty) {
    try { writeJson(FILES[w], DB[w]); } catch (e) { log("SAVE FAILED", w, e.message); }
  }
  dirty.clear();
}
setInterval(flush, 2000).unref();
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { flush(); saveRuns(); LAB.flush(); process.exit(0); });

const PE = require("./scores-pe").open({ dir: DATA_DIR, now: () => Date.now(), body: (req, max) => body(req, max), over: (k, who, max, ms) => over(k, who, max, ms),
  nameOf: (id) => (DB.players.list[id] || {}).name || "", shut: (id) => { const p = DB.players.list[id]; return !!(p && lockLeft(p)); },
  // a report counts towards hiding a game once the account is 3 days old, and once per device
  voice: (id) => { const p = DB.players.list[id]; return p && Date.now() - (p.at || 0) >= 3 * 86400000 ? (p.made ? "d" + p.made : "p" + id) : ""; },
  told: (id, g) => notifySend("Platformer level hidden by reports", "Hidden until a moderator checks it: \"" + g.name + "\" by " + ((DB.players.list[g.by] || {}).name || "?"), "", "warning") });

const byKey = new Map(); // key hash -> player id
const byName = new Map(); // lower-case name -> player id
for (const p of Object.values(DB.players.list)) {
  for (const k of p.keys || []) byKey.set(k, p.id);
  byName.set(p.lc, p.id);
}
// [2026-12-15] a banned (deleted) account's device keys -> its username (lower case), so
// the game and the Account page can still show that browser why it was banned
const byBannedKey = new Map();
for (const [lc, e] of Object.entries(DB.banned.names)) for (const k of (e && e.keys) || []) byBannedKey.set(k, lc);

// The boards: higher or lower is better. More games join later.
const BOARDS = {
  wumpus: { game: "Wumpus Hunt", what: "Longest win streak (points)", better: "high" },
  maze: { game: "Maze Man 2", what: "Highest level reached", better: "high" }
};
// the timed games: times in milliseconds (time: true), the total first, then each level
for (const [g, game, what] of [["gp", "Generic Platformer", "Total time (best of each level)"], ["pol", "Path of Light", "Total time (one go)"]]) {
  BOARDS[g + "-total"] = { game, what, better: "low", time: true };
  for (let i = 1; i <= 9; i++) BOARDS[g + "-" + i] = { game, what: "Level " + i, better: "low", time: true };
}
// [2026-12-19] Funny Physics 3D: one level, start to portal (the game's own timer, checked)
BOARDS["fph"] = { game: "Funny Physics 3D", what: "Fastest time", better: "low", time: true };
// DASH Parkour's speedruns: a board per level (dash-1 is 1-1 ... dash-16 is X-4, the final
// chase included), each area's total and the full game's (the sum of a player's best level
// times, once every level of it has one). Only players who have beaten the game show on
// them (dash: true); their times are kept from the start all the same.
const DASH_AREAS = ["1", "2", "3", "X"];
for (let i = 0; i < 16; i++) BOARDS["dash-" + (i + 1)] = { game: "DASH Parkour", what: DASH_AREAS[i >> 2] + "-" + ((i % 4) + 1), better: "low", time: true, dash: true };
DASH_AREAS.forEach((a, k) => { BOARDS["dash-a" + a.toLowerCase()] = { game: "DASH Parkour", what: "Area " + a + " (its 4 levels)", better: "low", time: true, dash: true, rows: () => dashSum(k * 4, k * 4 + 4) }; });
BOARDS["dash-total"] = { game: "DASH Parkour", what: "Full game (best time of every level)", better: "low", time: true, dash: true, rows: () => dashSum(0, 16) };
// [2026-12-08] every game's playtime and counts (worked out from play.json: dur = a length
// of time in ms): playtime and deaths, all time and the last 7 days, and Wumpus Hunt's rooms
// entered and Maze Man 2's mazes entered (all time)
const GAME_NAMES = { dash: "DASH Parkour", wumpus: "Wumpus Hunt", maze: "Maze Man 2", gp: "Generic Platformer", pol: "Path of Light", aero: "Aero 2000", fph: "Funny Physics 3D" };
for (const [g, game] of Object.entries(GAME_NAMES)) {
  BOARDS[g + "-play"] = { game, what: "Playtime (all time)", better: "high", dur: true, rows: () => playRows(g, 0) };
  BOARDS[g + "-play7"] = { game, what: "Playtime (this week)", better: "high", dur: true, rows: () => playRows(g, "week") };
  BOARDS[g + "-deaths"] = { game, what: "Deaths (all time)", better: "high", count: true, rows: () => playRows(g + ":deaths", 0) };
  BOARDS[g + "-deaths7"] = { game, what: "Deaths (this week)", better: "high", count: true, rows: () => playRows(g + ":deaths", "week") };
}
BOARDS["wumpus-rooms"] = { game: "Wumpus Hunt", what: "Rooms entered (all time)", better: "high", count: true, rows: () => playRows("wumpus:rooms", 0) };
BOARDS["maze-mazes"] = { game: "Maze Man 2", what: "Mazes entered (all time)", better: "high", count: true, rows: () => playRows("maze:mazes", 0) };
// [2026-12-15] Aero 2000: the story's high score and Endless (the wave reached, the score
// breaking ties: see A.endlessScore), all time and this week (Sunday to Saturday, the Pi's
// time: a "-7" board only shows scores from this week)
BOARDS["aero-hi"] = { game: "Aero 2000", what: "High score", better: "high" };
BOARDS["aero-hi7"] = { game: "Aero 2000", what: "High score (this week)", better: "high", rows: () => thisWeek("aero-hi7") };
BOARDS["aero-endless"] = { game: "Aero 2000", what: "Endless: wave reached", better: "high", wave: true };
BOARDS["aero-endless7"] = { game: "Aero 2000", what: "Endless: wave reached (this week)", better: "high", wave: true, rows: () => thisWeek("aero-endless7") };
// [2026-12-27] no built-in names: "constructor" isn't a board or a game
Object.setPrototypeOf(BOARDS, null);
Object.setPrototypeOf(GAME_NAMES, null);

// ---------------- names ----------------
// (the same rules as the DASH Parkour party server: developers' names need an admin key,
// and some names are never allowed)
const DEV_NAMES = ["digitsofpi", "kineto"];
// [2026-12-09] other names of an account: signing in with one signs in to that account (its
// own name is still the one shown); nobody can make one or rename to it
const NAME_ALIASES = { digitsofpi314159: "digitsofpi" };
const idOfName = (lc) => byName.get(NAME_ALIASES[lc] || lc);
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
  if (blockedName(name) || DB.banned.names[name.toLowerCase()]) return "That name isn't allowed. Pick another one.";
  // ([2026-12-14] a deleted account's name stays taken for its 30 days: it can be put back)
  if (deletedByName(name.toLowerCase())) return "That username is taken. Pick another one.";
  return "";
}
let admins = readJson(ADMINS_FILE, []);
fs.watchFile(ADMINS_FILE, { interval: 10000 }, () => { admins = readJson(ADMINS_FILE, admins); seedAdmins(); });
function adminFor(key) {
  if (!key || String(key).length < 8) return null;
  const h = sha(String(key));
  return admins.find((a) => a && a.hash && sameText(a.hash, h)) || null;
}
// Digitsofpi's and Kineto's usernames are made at the start, with their DASH admin code
// as the first password. Signing in with it once makes it an ordinary password (kept
// hashed, changed on the Account page): from then on the admin keys aren't needed.
const DEV_SHOWN = { digitsofpi: "Digitsofpi", kineto: "Kineto" };
function seedAdmins() {
  for (const a of admins) {
    if (!a || !DEV_SHOWN[a.name]) continue;
    const id = byName.get(a.name);
    if (id) {
      const p = DB.players.list[id];
      if (p.dev !== a.name || (!p.pass && !p.adminPass)) { p.dev = a.name; if (!p.pass) p.adminPass = true; save("players"); }
      continue;
    }
    const p = { id: DB.players.next++, name: DEV_SHOWN[a.name], lc: a.name, keys: [], pass: "", adminPass: true, at: now(), hide: false, dev: a.name };
    DB.players.list[p.id] = p;
    byName.set(p.lc, p.id);
    save("players");
    log("admin username made:", p.name);
  }
}
seedAdmins();
// a password that signs in to p: theirs, or (Digitsofpi, Kineto, the first time) their
// admin code, which then becomes their password
async function passOk(p, pass) {
  if (!pass) return false;
  if (p.adminPass && !p.pass) {
    const a = adminFor(pass);
    if (!a || a.name !== p.dev) return false;
    p.pass = await hashPass(pass);
    delete p.adminPass;
    save("players");
    log("admin code is now the password of", p.name);
    return true;
  }
  return !!p.pass && (await checkPass(pass, p.pass));
}
// who runs things: "dev" (Digitsofpi and Kineto: everything), "helper" (appointed by them:
// review runs, kick players in DASH) or ""
// [2026-12-30] Raid lockdown: sign-ups are closed. Posting is only for staff, for accounts that can
// auto-hide by reporting (LAB.reputable) and have also written LOCK_SAID comments, and for players on
// LOCK_SPOTS leaderboards. It can be set for later, ends by itself, and is kept in a file so a
// restart doesn't lift it.
const LOCK_FILE = path.join(DATA_DIR, "lockdown.json");
const LOCK_MAX = 72 * 3600000;
const LOCK_SIGNUP = "Sorry, sign ups are closed right now.", LOCK_POST = "Sorry, you can't post right now.";
// everything that puts something new in front of other people (voting and reporting stay open)
const LOCK_PATHS = /^\/api\/(lab\/(create|spinoff|save|build|media|avatar|profile|comment|comment\/edit|sub\/(new|post|edit)|contest\/(new|enter|update|edit)|live\/(chat|op)|collab\/invite|docs\/submit)|pe\/publish)$/;
let lock = { from: 0, until: 0 };
try { const l = JSON.parse(fs.readFileSync(LOCK_FILE, "utf8")); lock = { from: +l.from || 0, until: +l.until || 0 }; } catch (e) {}
// (a leaderboard spot: on a game's board, at any place. Play time, deaths and this week's copies don't count)
const LOCK_SPOTS = 5, LOCK_SAID = 3;
// may this account post during a lockdown?
const lockOk = (p) => !!roleOf(p) || spotsOf(p) >= LOCK_SPOTS || LAB.trusted(p.id, LOCK_SAID, (id) => (DB.players.list[id] || {}).name || "", (id) => (DB.players.list[id] || {}).at || 0);
const spotsOf = (p) => Object.entries(BOARDS).filter(([board, B]) => !(B.dur || B.count || /7$/.test(board)) && ranked(board, p).some((r) => r.id === p.id)).length;
const lockedDown = () => lock.from <= Date.now() && lock.until > Date.now();
const lockInfo = () => (lock.until > Date.now() ? { from: lock.from, until: lock.until } : { from: 0, until: 0 });
// { hours } (from now; 0 is off), or { from, until } in ms for later
function setLockdown(b, by) {
  const t = Date.now();
  let from = 0, until = 0;
  if (b.until !== undefined) { from = Math.max(t, Number(b.from) || t); until = Math.min(from + LOCK_MAX, Number(b.until) || 0); }
  else if (Number(b.hours) > 0) { from = t; until = t + Math.min(LOCK_MAX, Number(b.hours) * 3600000); }
  lock = until > from ? { from, until } : { from: 0, until: 0 };
  fs.writeFileSync(LOCK_FILE, JSON.stringify({ ...lock, by }));
  log("LOCKDOWN", lock.until ? new Date(lock.from).toISOString() + " to " + new Date(lock.until).toISOString() : "off", "by", by);
  return lockInfo();
}
const roleOf = (p) => (!p ? "" : p.dev && DEV_SHOWN[p.dev] ? "dev" : p.helper ? "helper" : "");

// passwords (every account has one): 8 to 64 characters, scrypt, salted. (Older passcodes
// of 4 to 7 characters still sign in; changing one needs 8.)
const PASS_MIN = 8, PASS_MAX = 64;
const passProblem = (pass) => (pass.length < PASS_MIN || pass.length > PASS_MAX ? "A password is " + PASS_MIN + " to " + PASS_MAX + " characters." : "");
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
// every signed-in device of this account but the one holding `keep` (its hash) has to log in again
function signOutOthers(p, keep) {
  for (const h of p.keys || []) if (h !== keep) byKey.delete(h);
  p.keys = (p.keys || []).filter((h) => h === keep);
  keepUsed(p);
}
// [2026-12-27] a sign-in key stops working once it has gone unused: 30 days for Digits,
// Kineto and the helpers (theirs can ban and delete), 180 for everyone else.
// p.used: { key hash: when it was last used }
const KEY_IDLE_STAFF = 30 * 86400000, KEY_IDLE = 180 * 86400000;
function keepUsed(p) {
  const t = now(), used = {};
  for (const h of p.keys || []) used[h] = (p.used || {})[h] || t;
  p.used = used;
}
function keyOwner(k) {
  k = String(k || "");
  if (k.length < 20) return null;
  const h = sha(k), id = byKey.get(h), p = id ? DB.players.list[id] || null : null;
  if (!p) return null;
  const t = now(), last = (p.used || {})[h];
  if (last && !process.env.DK_TEST_KEEP_KEYS && t - last > (roleOf(p) ? KEY_IDLE_STAFF : KEY_IDLE)) {
    p.keys = (p.keys || []).filter((x) => x !== h);
    byKey.delete(h);
    keepUsed(p);
    save("players");
    return null;
  }
  if (!last || t - last > 3600000) { (p.used || (p.used = {}))[h] = t; save("players"); }
  return p;
}
// (keys from before this count from today: one nobody ever uses must run out too)
{
  let stamped = 0;
  for (const p of Object.values(DB.players.list)) if ((p.keys || []).some((h) => !(p.used && p.used[h]))) { keepUsed(p); stamped++; }
  if (stamped) save("players");
}
// [2026-12-27] wrong passwords for one username in a day. After 40, only a device or address
// that account has signed in from can try again that day, so a stranger can't keep its owner
// out; a phone notice at 20
const WRONG_DAY = 40, wrongDay = new Map(); // name -> { t, n }
const wrongToday = (lc) => { const w = wrongDay.get(lc); return w && now() - w.t < 86400000 ? w.n : 0; };
function countWrong(p) {
  const n = wrongToday(p.lc) + 1;
  wrongDay.set(p.lc, { t: n === 1 ? now() : wrongDay.get(p.lc).t, n });
  if (wrongDay.size > 5000) for (const [k, w] of wrongDay) if (now() - w.t >= 86400000) wrongDay.delete(k);
  if (n === 20 || n === WRONG_DAY) notifySend("Password guessing", n + " wrong passwords today for " + p.name + (n === WRONG_DAY ? ": new devices can't try it again until tomorrow." : "."), SITE.replace(/\/$/, "") + "/admin/", "lock");
}
function newKey(p) {
  const k = crypto.randomBytes(24).toString("base64url");
  const h = sha(k);
  p.keys = (p.keys || []).concat(h).slice(-10); // (up to 10 devices: the oldest drops out)
  keepUsed(p);
  byKey.clear();
  for (const q of Object.values(DB.players.list)) for (const kk of q.keys || []) byKey.set(kk, q.id);
  return k;
}
function playerFor(req) {
  return keyOwner(req.headers["x-dk-key"]);
}
// (only ever sent to the account's own browser, so its email is in it)
const pub = (p) => (p ? { name: p.name, pass: !!(p.pass || p.adminPass), email: p.email || "", ...(roleOf(p) ? { role: roleOf(p) } : {}), ...(p.dev ? { dev: p.dev } : {}), ...(lockLeft(p) ? { locked: p.lock.until } : {}) } : null);
// [2026-12-12] a temp ban (Digits and Kineto give it in seconds: the admin page, or /tempban
// NAME SECONDS in DASH): until it ends the account can't sign in, play multiplayer, post
// times or save; its times and progress are kept (a /ban deletes them). /unban ends it early.
const lockLeft = (p) => (p && p.lock && p.lock.until > now() ? p.lock.until - now() : 0);
function howLong(ms) {
  const s = Math.max(1, Math.ceil(ms / 1000));
  const u = s >= 86400 * 2 ? [86400, "day"] : s >= 7200 ? [3600, "hour"] : s >= 120 ? [60, "minute"] : [1, "second"];
  const n = Math.ceil(s / u[0]);
  return n + " " + u[1] + (n === 1 ? "" : "s");
}
const lockText = (p) => "This account is temporarily banned for " + howLong(lockLeft(p)) + " more (for breaking the rules).";
// ([2026-12-15] msgs: the report lines Digits or Kineto marked, shown to the player in the
// ban box; none (a ban from the game's chat, or the Players tab): "banned by an admin")
function tempBan(p, secs, by, msgs, why) {
  if (DEV_SHOWN[p.lc]) return "That's a developer: their account can't be banned.";
  secs = Math.floor(Number(secs));
  if (!(secs >= 1 && secs <= 10 * 365 * 86400)) return "Give the seconds as a number from 1 up.";
  p.lock = { until: now() + secs * 1000, at: now(), by: by || "", secs, msgs: cleanMsgs(msgs), ...(cleanWhy(why) ? { why: cleanWhy(why) } : {}) };
  save("players");
  LAB.banTold(p.id, secs, p.lock.why);
  log("TEMP BANNED", p.name, "for", secs + "s", "by", by || "?");
  partyKick(p.name);
  return "";
}
const cleanMsgs = (m) => (Array.isArray(m) ? m : []).slice(0, 40).map((x) => String(x == null ? "" : x).replace(/[\u0000-\u001f]+/g, " ").slice(0, 300)).filter(Boolean);
// [2026-12-15] what the ban box shows the banned player (their own browser only): the
// username, until (0: for good), and the marked lines (none: "banned by an admin")
const banView = (name, until, msgs, why) => ({ name, until: until || 0, msgs: cleanMsgs(msgs), ...(why ? { why } : {}) });
const cleanWhy = (x) => String(x == null ? "" : x).replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, 300);
// [2026-12-23] notices: what a player is told once, wherever they are on the site (something of
// theirs was hidden or turned down, and why). Kept until they close it; they come with
// /api/social/poll, which every page asks (dk-friends.js draws them, with friend requests).
const NOTICES_MAX = 20;
function tellPlayer(pid, n) {
  const p = DB.players.list[pid];
  if (!p || !n || !n.text) return;
  const list = (DB.notices[pid] || []).slice();
  list.push({ id: crypto.randomBytes(6).toString("base64url"), at: now(), text: String(n.text).slice(0, 200), ...(n.why ? { why: cleanWhy(n.why) } : {}) });
  DB.notices[pid] = list.slice(-NOTICES_MAX);
  save("notices");
}
// [2026-12-15] a ban or temp ban takes them out of any party they're in now (the party
// server on this Pi; before, only a ban typed in that party's own chat did): fire and forget
const PARTY_ADMIN = process.env.PARTY_ADMIN === undefined ? "http://127.0.0.1:8787" : process.env.PARTY_ADMIN;
function partyKick(name) {
  if (!PARTY_ADMIN) return;
  let u;
  try { u = new URL("/api/acct-kick", PARTY_ADMIN); } catch (e) { return; }
  const s = JSON.stringify({ name });
  const req = http.request(u, { method: "POST", timeout: 4000, headers: { "X-Admin-Token": ADMIN_TOKEN, "Content-Type": "application/json", "Content-Length": Buffer.byteLength(s) } }, (res) => {
    let t = "";
    res.on("data", (c) => { if (t.length < 2048) t += c; });
    res.on("end", () => { try { const j = JSON.parse(t); if (j.n) log("PARTY KICK", name, "out of", j.n, "part" + (j.n === 1 ? "y" : "ies")); } catch (e) {} });
  });
  req.on("timeout", () => req.destroy(new Error("timed out")));
  req.on("error", (e) => log("PARTY KICK: the party server didn't answer (" + e.message + ")"));
  req.end(s);
}
const tempBanText = (p) => "Temp banned " + p.name + " for " + howLong(p.lock.until - now()) + " (their times and progress are kept; /unban ends it early).";
// [2026-12-07] the account's email: asked when an account is made (accounts made before
// that add one on the Account page). For password resets by email, once the Pi can send
// them (until then the reset request goes to Digits and Kineto, as before); never shown
// to anyone else, and the updates subscription is separate (the news service, Mailrelay).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AGE_TEXT = "To add an email, tick \"I'm 13 or older\".";
function emailProblem(e) {
  if (!e) return "Type your email address (for resetting your password).";
  if (e.length > 254 || !EMAIL_RE.test(e)) return "That email address doesn't look right.";
  return "";
}
// the devices that signed in to an account (their hashed device ids, how often, first and
// last time): a password reset request says whether the device asking ever did
const SEEN_MAX = 30;
function sawDevice(p, device) {
  if (!p || !device) return;
  const s = (p.seen = p.seen || {});
  const e = s[device] || (s[device] = { n: 0, first: now(), last: 0 });
  e.n++;
  e.last = now();
  const ids = Object.keys(s);
  if (ids.length > SEEN_MAX) { ids.sort((x, y) => s[x].last - s[y].last); for (const id of ids.slice(0, ids.length - SEEN_MAX)) delete s[id]; }
}
// this browser's device id (made by dk-scores.js, kept only as its hash): playtime before
// a name is set is kept under it
function devOf(req) {
  const d = String(req.headers["x-dk-dev"] || "");
  return /^[A-Za-z0-9_-]{16,64}$/.test(d) ? sha("dev:" + d) : "";
}

// ---------------- limits ----------------
// Per address (a whole school can share one, so these are wide): requests per 10 s, new
// names and games per hour, wrong passwords per minute. Per game: moves per 3 s.
const buckets = new Map();
// [2026-12-09] each account's last few internet addresses (90 days), for Digitsofpi and
// Kineto only (the Players tab: spam accounts, where players are): p.ips = [{ ip, first,
// last, n }], newest last. The site's account box says so. Where an address is comes from
// the GeoIP database on the Pi (scores-geo.js; dk-geoip downloads it): nothing is sent away.
const IPS_KEEP = 5, IPS_DAYS = 90, IPS_EVERY = 10 * 60000;
function ipSeen(p, ip) {
  if (!p || !ip || ip === "?" || /^(127\.|::1$|::ffff:127\.)/.test(ip)) return;
  const t = now(), list = (p.ips = p.ips || []);
  let e = list.find((x) => x.ip === ip);
  if (e && t - e.last < IPS_EVERY) return; // (not every request: once in a while is enough)
  if (!e) { e = { ip, first: t, last: t, n: 0 }; list.push(e); }
  e.last = t; e.n++;
  list.sort((a, b) => a.last - b.last);
  while (list.length > IPS_KEEP) list.shift();
  save("players");
}
function ipsPrune() {
  const old = now() - IPS_DAYS * 86400000;
  let n = 0;
  for (const p of Object.values(DB.players.list)) {
    if (!p.ips) continue;
    const keep = p.ips.filter((x) => x.last >= old);
    if (keep.length !== p.ips.length) { n += p.ips.length - keep.length; p.ips = keep; }
    if (!p.ips.length) delete p.ips;
  }
  if (n) save("players");
  let m = 0;
  for (const e of Object.values((DB.banned && DB.banned.names) || {})) {
    if (!e.ips) continue;
    const keep = e.ips.filter((x) => x.last >= old);
    if (keep.length !== e.ips.length) { m += e.ips.length - keep.length; e.ips = keep; }
    if (!e.ips.length) delete e.ips;
  }
  if (m) save("banned");
}
ipsPrune();
setInterval(ipsPrune, 3600000).unref();
const GEO_FILE = process.env.GEOIP_FILE || path.join(DATA_DIR, "geo", "dbip-city-lite.mmdb");
GEO.open(GEO_FILE);
fs.watchFile(GEO_FILE, { interval: 60000 }, () => GEO.open(GEO_FILE)).unref(); // (dk-geoip put a new one in)
function geoOf(ip) { const g = GEO.lookup(ip); return g ? g : null; }
// the accounts that used an address (in the last 90 days)
function ipOwners() {
  const m = new Map();
  for (const p of Object.values(DB.players.list)) for (const x of p.ips || []) { if (!m.has(x.ip)) m.set(x.ip, []); m.get(x.ip).push(p); }
  return m;
}
const OOPS = []; // [2026-12-09] the last 50 game errors (/api/oops), newest last
// [2026-12-18] adaptive: scores-guard.js lowers a limit for an address or account that keeps hitting
// limits, holds it off for a while if it doesn't stop, and cuts the sign-in and new-account limits
// for everyone while many are hitting limits at once (an attack)
const GUARD = require("./scores-guard").limits(() => Date.now());
// [2026-12-22] what an address is counted as: one IPv6 connection has a whole /64 of addresses to
// hop between, so its first four groups count as one address (IPv4 and everything else as it is)
function netKey(who) {
  const m = /^(ip)?([0-9a-f]*:[0-9a-f:]*)$/i.exec(String(who));
  if (!m || m[2] === "::1") return String(who);
  const [h, t] = m[2].toLowerCase().split("::");
  const head = h ? h.split(":") : [], tail = t ? t.split(":") : [];
  const full = t === undefined ? head : head.concat(Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), tail);
  return (m[1] || "") + full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "") || "0").join(":") + "::";
}
function over(kind, who, max, ms) {
  who = netKey(who);
  const k = kind + "|" + who, t = now();
  let b = buckets.get(k);
  if (!b || t - b.t > ms) b = { t, n: 0, ms };
  b.n++;
  buckets.set(k, b);
  const hit = b.n > GUARD.adjust(kind, who, max);
  if (hit) GUARD.strike(kind, who);
  return hit;
}
// (only looks: true if `kind` has already had `max` within `ms`)
function tooMany(kind, who, max, ms) { const b = buckets.get(kind + "|" + netKey(who)); return !!b && now() - b.t <= ms && b.n >= max; }
// (a count is kept for as long as its limit looks back: the day-long ones for a day)
setInterval(() => { const t = now(); for (const [k, b] of buckets) if (t - b.t > b.ms) buckets.delete(k); }, 600000).unref();
// [2026-12-22] new accounts. [2026-12-26] The limit is per device, since a whole school shares one
// address. A script can make up a new device id every time, so each address still has a ceiling
// (roomy enough for a class signing up at once), and so does the whole site
const CAPTCHA = require("./scores-altcha");
const CAPTCHA_ON = process.env.DK_TEST_NETS !== "1" || process.env.DK_TEST_CAPTCHA === "1";
const notHuman = () => "Finish the \"are you human\" check, then try again. (If there's no check, reload the page.)";
const DEVICE_DAY = 4, NET_MINUTE = 30, NET_HOUR = 40, NET_DAY = 60;
const BUSY_NET = "Too many new accounts from this internet connection right now. Try again later, or write to hello@digitsandkineto.com.";
const BUSY_DEVICE = "Too many new accounts on this device (" + DEVICE_DAY + " a day). Try again tomorrow, or write to hello@digitsandkineto.com.";
// why a new account is turned away, or "". A request with no device id (storage off, or a script
// leaving it out) is counted by its address, DEVICE_DAY a day
function tooManyNewAccounts(ip, device) {
  if (ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1") return over("newname", ip, 500, 3600000) ? BUSY_NET : ""; // (this computer: the tests)
  // (no exemption for a home network: only the tests, which make hundreds of accounts, switch one on)
  const home = process.env.DK_TEST_NETS === "1" && /^(10\.|192\.168\.)/.test(ip);
  if (home) return over("newname", ip, 10, 3600000) ? BUSY_NET : "";
  // (counted on the accounts too: a restart forgets the counters. [2026-12-26] Deleted and banned ones
  // made today count as well: deleting someone's new accounts doesn't give their device more)
  const recent = (p) => !!p && p.at > now() - 86400000;
  const today = Object.values(DB.players.list).filter(recent)
    .concat(Object.values(DB.deleted.list).map((e) => e.player).filter(recent))
    .concat(Object.values(DB.banned.names).map((e) => (e.born ? { at: e.born, from: e.from, made: e.made } : null)).filter(recent));
  const net = netKey(ip), here = today.filter((p) => p.from === net);
  // (first, so one device trying again and again doesn't use up its school's count)
  if ((device ? today.filter((p) => p.made === device) : here.filter((p) => !p.made)).length >= DEVICE_DAY) return BUSY_DEVICE;
  if (over("newnameburst", ip, NET_MINUTE, 60000) || over("newname", ip, NET_HOUR, 3600000) || here.length >= NET_DAY || over("newnameday", ip, NET_DAY, 86400000)) return BUSY_NET;
  // (the counter too: an account made and deleted again still counts)
  if (over("newnamedev", device || ip, DEVICE_DAY, 86400000)) return BUSY_DEVICE;
  return over("newnameall", "all", 60, 3600000) || over("newnamealld", "all", 200, 86400000) ? "Too many new accounts right now. Try again later." : "";
}
// [2026-12-22] blocks against someone who comes back with new accounts (/block on the admin port):
// a blocked device (browser) can look but not do anything; a blocked address can't make accounts
// (the others already on it keep theirs), and that one runs out, since addresses change hands.
// With full: true it is an IP ban: nothing at all from that address (staff aside)
DB.banned.devices = DB.banned.devices || {};
DB.banned.ips = DB.banned.ips || {};
function blocked(kind, key) { const e = key && DB.banned[kind][key]; return !!e && (!e.until || e.until > now()); }
// [2026-12-26] timed: the devices are blocked for those days too (a block for "1 day" is over after a day),
// not until someone lifts it
function blockPlayer(p, by, days, full, timed) {
  if (DEV_SHOWN[p.lc]) return null;
  const until = now() + Math.max(1, Math.min(365, Math.floor(Number(days)) || 30)) * 86400000;
  const devices = Object.keys(p.seen || {}), ips = [...new Set((p.ips || []).map((x) => netKey(x.ip)))];
  for (const d of devices) DB.banned.devices[d] = { for: p.lc, at: now(), by, ...(timed ? { until } : {}) };
  for (const i of ips) DB.banned.ips[i] = { for: p.lc, at: now(), by, until, all: full === true };
  save("banned");
  log("BLOCKED", p.name, "devices:", devices.length, "addresses:", ips.length, full === true ? "(IP ban)" : "", "by", by || "?");
  return { devices: devices.length, addresses: ips.length, until };
}
// [2026-12-23] ban someone and delete every account on their device or address. The one named is banned as usual; the
// others are deleted the recoverable way (undelete NAME, for 30 days: a school or a family shares an address); their
// device is blocked and their address banned. Staff are never touched. go false: only says who it would be.
function banAll(p, by, why, go) {
  if (DEV_SHOWN[p.lc] || roleOf(p)) return { error: "That's staff: they can't be banned this way." };
  const devices = new Set(Object.keys(p.seen || {})), ips = new Set((p.ips || []).map((x) => netKey(x.ip)));
  const others = Object.values(DB.players.list).filter((q) => q !== p && !DEV_SHOWN[q.lc] && !roleOf(q)
    && (Object.keys(q.seen || {}).some((d) => devices.has(d)) || (q.ips || []).some((x) => ips.has(netKey(x.ip)))));
  const names = others.map((q) => q.name);
  if (!go) return { name: p.name, others: names };
  blockPlayer(p, by, 365, true);
  const bad = banPlayer(p, by, [], why);
  if (bad) return { error: bad };
  for (const q of others) { deleteAccount(q, by); partyKick(q.name); }
  log("BANNED WITH EVERY ACCOUNT ON THEIR DEVICE OR ADDRESS:", p.name, "and", names.join(", ") || "(no others)", "by", by || "?");
  return { name: p.name, others: names };
}
const banAllText = (r, done) => (done ? "Banned " + r.name + " and deleted " : r.name + " would be banned, and ") + r.others.length + (r.others.length === 1 ? " other account" : " other accounts") + (done ? "" : " on their device or address deleted") + (r.others.length ? ": " + r.others.join(", ") : "") + (done && r.others.length ? " (each can be put back for 30 days)" : "") + ".";
function unblockName(name, by) {
  const lc = String(name || "").toLowerCase();
  let n = 0;
  for (const kind of ["devices", "ips"]) for (const [k, e] of Object.entries(DB.banned[kind])) if (e.for === lc) { delete DB.banned[kind][k]; n++; }
  if (n) { save("banned"); log("UNBLOCKED", lc, "by", by || "?"); }
  return n;
}
// (reports go after 30 days)
setInterval(() => { const t = now(); let n = 0; for (const e of Object.values(DB.reports.list)) if (t - e.at > 30 * 86400000) { delete DB.reports.list[e.id]; n++; } if (n) save("reports"); }, 3600000).unref();
// (bug reports go after 60 days)
setInterval(() => { const t = now(); let n = 0; for (const e of Object.values(DB.bugs.list)) if (t - e.at > 60 * 86400000) { delete DB.bugs.list[e.id]; n++; } if (n) save("bugs"); }, 3600000).unref();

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
// [2026-12-15] this week's boards: Sunday at midnight (the Pi's time) to Saturday night. Each
// player's best this week; a score from an earlier week is replaced by any score this week.
function weekStart(t) { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - d.getDay()).getTime(); }
function thisWeek(board) {
  const out = {}, from = weekStart(now()), b = DB.boards[board] || {};
  for (const id of Object.keys(b)) if (b[id][1] >= from) out[id] = b[id];
  return out;
}
function recordWeek(board, p, score) {
  if (!p || !(score > 0)) return false;
  const b = (DB.boards[board] = DB.boards[board] || {}), cur = b[p.id];
  if (cur && cur[1] >= weekStart(now()) && !better(board, score, cur[0])) return false;
  b[p.id] = [score, now()];
  save("boards");
  return true;
}
// a score that failed a check: only that player sees it ("Denied"), for 24 hours
const DENIED_FOR = 24 * 3600000;
function deny(board, p, score, why) {
  if (!p || !BOARDS[board]) return;
  (DB.denied[board] = DB.denied[board] || {})[p.id] = [score, now(), String(why || "")];
  save("denied");
}
function ranked(board, viewer, all) {
  const b = BOARDS[board].rows ? BOARDS[board].rows() : DB.boards[board] || {};
  const rows = [];
  for (const id of Object.keys(b)) {
    const p = DB.players.list[id];
    if (!p || (p.hide && !all && (!viewer || viewer.id !== p.id))) continue;
    rows.push({ id: p.id, name: p.name, s: b[id][0], at: b[id][1], dev: p.dev || undefined, role: roleOf(p) || undefined, hide: p.hide || undefined });
  }
  const sign = BOARDS[board].better === "low" ? 1 : -1;
  rows.sort((x, y) => sign * (x.s - y.s) || x.at - y.at);
  return rows;
}
function findPlayers(q0) {
  const q = q0.trim().toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 16);
  if (!q) return { players: [] };
  const roleQ = q === "dev" || q === "devs" || q === "developer" ? "dev" : q === "helper" || q === "helpers" ? "helper" : "";
  const hits = Object.values(DB.players.list).filter((p) => !p.hide && (p.lc.includes(q) || (roleQ && roleOf(p) === roleQ)));
  if (!hits.length) return { players: [] };
  const want = new Set(hits.map((p) => p.id));
  const spots = new Map();
  for (const board of Object.keys(BOARDS)) {
    ranked(board, null).forEach((r, i) => {
      if (!want.has(r.id)) return;
      if (!spots.has(r.id)) spots.set(r.id, []);
      spots.get(r.id).push({ board, r: i + 1, s: r.s });
    });
  }
  const out = hits.filter((p) => spots.has(p.id)).map((p) => {
    const sp = spots.get(p.id).sort((a, b) => a.r - b.r);
    return { name: p.name, role: roleOf(p) || undefined, dev: p.dev || undefined, boards: sp.length, spots: sp.slice(0, 3), starts: p.lc.startsWith(q) };
  });
  out.sort((a, b) => (b.name.toLowerCase() === q) - (a.name.toLowerCase() === q) || b.starts - a.starts || a.spots[0].r - b.spots[0].r || b.boards - a.boards);
  return { players: out.slice(0, 8).map(({ starts, ...x }) => x) };
}
function boardView(board, viewer, n) {
  const rows = ranked(board, viewer);
  const out = { board, ...BOARDS[board], players: rows.length, rows: [] };
  rows.slice(0, n).forEach((r, i) => out.rows.push({ r: i + 1, name: r.name, s: r.s, at: r.at, dev: r.dev, role: r.role, me: viewer && viewer.id === r.id ? true : undefined }));
  if (viewer) {
    const i = rows.findIndex((r) => r.id === viewer.id);
    if (i >= 0) {
      const worse = rows.filter((r) => r.s !== rows[i].s && !better(board, r.s, rows[i].s)).length;
      out.me = { r: i + 1, s: rows[i].s, of: rows.length, betterThan: rows.length > 1 ? Math.round((worse / (rows.length - 1)) * 100) : 100 };
    }
    const d = DB.denied[board] && DB.denied[board][viewer.id];
    if (d && now() - d[1] < DENIED_FOR) out.denied = { s: d[0], at: d[1], why: d[2] };
    if (BOARDS[board].dash) {
      const pe = pendingOf(board, viewer.id);
      if (pe) out.pending = { s: pe.ms, at: pe.at };
    }
  }
  return out;
}
// ---------------- DASH Parkour: totals, review ----------------
// an area's (or the full game's) total: the sum of each level's best, levels from..to-1
function dashSum(from, to) {
  const out = {};
  const first = DB.boards["dash-" + (from + 1)] || {};
  for (const id of Object.keys(first)) {
    let sum = 0, at = 0, ok = true;
    for (let i = from; i < to && ok; i++) {
      const s = DB.boards["dash-" + (i + 1)] && DB.boards["dash-" + (i + 1)][id];
      if (!s) ok = false; else { sum += s[0]; at = Math.max(at, s[1]); }
    }
    if (ok) out[id] = [sum, at];
  }
  return out;
}
// would this time make the board's top 20 (among the players shown, not counting p)?
function dashTop20(board, ms, p) {
  const rows = ranked(board, null).filter((r) => !p || r.id !== p.id);
  return rows.filter((r) => r.s <= ms).length < 20;
}
function pendingOf(board, pid) {
  let best = null;
  for (const e of Object.values(DB.review.list)) if (e.board === board && e.pid === pid && (!best || e.ms < best.ms)) best = e;
  return best;
}
const recFile = (id) => path.join(RECS_DIR, id + ".bin");
function dropReview(e) {
  delete DB.review.list[e.id];
  reviewAlertDown();
  save("review");
  try { fs.unlinkSync(recFile(e.id)); } catch (er) {}
}
// a DASH time that checked out, for player p: on the board, or waiting for review (a
// top-20 time). held: a review entry already made for it (with its recording). Returns
// { recorded, pending, entry }
function dashTime(board, p, ms, held, info) {
  const cur = DB.boards[board] && DB.boards[board][p.id];
  if (cur && ms >= cur[0]) { if (held) dropReview(held); return { recorded: false, pending: false }; }
  // ([2026-12-08] Digits's and Kineto's own runs go straight on: no review)
  if (roleOf(p) === "dev" || !dashTop20(board, ms, p) && !(info && info.lag)) { if (held) dropReview(held); return { recorded: record(board, p, ms), pending: false }; }
  const old = pendingOf(board, p.id);
  if (old && old !== held && old.ms <= ms) { if (held) dropReview(held); return { recorded: false, pending: true, entry: old }; }
  if (old && old !== held) dropReview(old);
  const e = held || { id: crypto.randomBytes(12).toString("base64url"), board, ms, at: now(), run: "", rec: false, z: false, ...info };
  e.pid = p.id;
  DB.review.list[e.id] = e;
  save("review");
  if (e.rec) reviewNotice(e);
  return { recorded: false, pending: true, entry: e };
}
// ---- phone notices (ntfy, the party server's settings) ----
let notifyConf = readJson(NOTIFY_FILE, null);
fs.watchFile(NOTIFY_FILE, { interval: 10000 }, () => { notifyConf = readJson(NOTIFY_FILE, null); }).unref();
function notifySend(title, body, click, tags) {
  const c = notifyConf;
  if (!c || !c.topic || !/^[\w-]{8,64}$/.test(c.topic)) return;
  let u;
  try { u = new URL("/" + c.topic, c.server || "https://ntfy.sh"); } catch (e) { return; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return;
  const ascii = (x) => String(x).replace(/[^\x20-\x7e]/g, "?");
  const headers = { Title: ascii(title), Tags: tags || "stopwatch", Priority: "default", "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(body) };
  if (click) headers.Click = click;
  const req = require(u.protocol === "https:" ? "https" : "http").request(u, { method: "POST", timeout: 8000, headers });
  req.on("response", (res) => { if (res.statusCode >= 300) log("notify: ntfy said", res.statusCode); res.resume(); });
  req.on("timeout", () => req.destroy(new Error("timed out")));
  req.on("error", (e) => log("notify: couldn't reach ntfy:", e.message));
  req.end(body);
}
const reviewLink = (e) => SITE.replace(/\/$/, "") + "/admin/?run=" + e.id;
const secs = (ms) => (Math.round(ms / 10) / 100).toFixed(2) + "s";
function reviewNotice(e) {
  if (e.notified || !e.pid || !e.rec) return;
  const p = DB.players.list[e.pid];
  if (!p) return;
  e.notified = now();
  save("review");
  log("DASH run to review:", p && p.name, e.board, e.ms + "ms", e.id);
  reviewAlert();
}
// [2026-12-08] Digits and Kineto: no phone notice for each run (that was spam), one when 10
// runs are waiting, then at 20, 30... Once the list gets shorter, it can alert again.
const REVIEW_ALERT_EVERY = 10;
const reviewWaiting = () => Object.values(DB.review.list).filter((e) => e.notified).length;
function reviewAlert() {
  const n = reviewWaiting(), step = Math.floor(n / REVIEW_ALERT_EVERY) * REVIEW_ALERT_EVERY;
  if (step < REVIEW_ALERT_EVERY || step <= (DB.review.alerted || 0)) return;
  DB.review.alerted = step;
  save("review");
  notifySend(n + " DASH runs to review", n + " DASH Parkour runs are waiting for you to approve or deny them. Tap to open them.", SITE.replace(/\/$/, "") + "/admin/");
}
// (after a run is decided or dropped: the next alert is at the next 10 from where it is now)
function reviewAlertDown() {
  const step = Math.floor(reviewWaiting() / REVIEW_ALERT_EVERY) * REVIEW_ALERT_EVERY;
  if ((DB.review.alerted || 0) > step) { DB.review.alerted = step; save("review"); }
}
// approve (on the board, if it's still their best) or deny (they see "Denied" for a day)
function reviewDecide(e, okay, by) {
  const p = DB.players.list[e.pid];
  dropReview(e);
  if (!p) return { done: "gone" };
  if (okay) {
    // [2026-12-09] a run whose game clock fell behind (the steady check) goes on with the
    // time it really took: the game's time plus how far its clock fell behind
    const lag = e.lag > 0 ? Math.round(e.lag) : 0;
    const recorded = record(e.board, p, e.ms + lag);
    log("DASH run approved by", by, p.name, e.board, e.ms + lag + "ms" + (lag ? " (the game's " + e.ms + "ms + " + lag + "ms its clock fell behind)" : ""));
    return { done: "approved", recorded, ms: e.ms + lag, lag };
  }
  deny(e.board, p, e.ms, "didn't pass the review");
  log("DASH run denied by", by, p.name, e.board, e.ms + "ms");
  return { done: "denied" };
}

// ---------------- forgotten passwords ----------------
// "Forgot password?" sends Digits and Kineto a phone notice saying whether the device asking
// ever signed in to that account; they approve or deny it on the website's account page
// (with a DASH admin key) or with dk-scores. Once it's approved, that same device (the
// request's secret token is kept in its browser) chooses a new password and is signed in.
// A request is kept 7 days (an approved or denied one: 7 days after the decision).
const RESET_KEEP = 7 * 24 * 3600000;
const resetOld = (e, t = now()) => t - (e.decidedAt || e.at) > RESET_KEEP;
const resetLink = (e) => SITE.replace(/\/$/, "") + "/admin/?reset=" + e.id;
const shortDay = (t) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
function resetLine(e, p) {
  const s = e.seen;
  const dev = e.nowIn ? "signed in to " + p.name + " right now"
    : s ? "signed in to " + p.name + " before, " + (s.n === 1 ? "once" : s.n + " times") + ", last on " + shortDay(s.last)
    : "never signed in to " + p.name;
  return "Password reset request for " + p.name + ". This device: " + dev + ".";
}
function resetView(e) {
  const p = DB.players.list[e.pid];
  return { id: e.id, name: p ? p.name : "", at: e.at, state: e.state, by: e.by || "", decidedAt: e.decidedAt || 0, line: p ? resetLine(e, p) : "", seen: e.seen || null, nowIn: !!e.nowIn, created: p ? p.at : 0 };
}
function resetNotice(e, p) {
  log("password reset asked:", p.name, e.id);
  notifySend("D&K account: password reset", resetLine(e, p) + " Tap to approve or deny it.", resetLink(e), "key");
}
function resetDecide(e, okay, by) {
  if (e.state !== "open") return;
  e.state = okay ? "approved" : "denied";
  e.by = by;
  e.decidedAt = now();
  save("resets");
  log("password reset", e.state, "by", by, (DB.players.list[e.pid] || {}).name, e.id);
}
// the device's own request: its id, its token and this device
function resetFor(b, device) {
  const e = DB.resets.list[String(b.id || "")];
  if (!e || resetOld(e) || !device || e.dev !== device || !sameText(sha(String(b.token || "")), e.tok) || !DB.players.list[e.pid]) return null;
  return e;
}

// ---------------- playtime ----------------
// DASH Parkour counts the time spent playing levels. The game checks in about every 10
// seconds with the time it played since the last one (only while a level is played, no
// menu is open, and a key was pressed in the last 2 minutes). The server never adds more
// than the real time since that player's (or device's) last check-in, and never more
// than 15 seconds at once: a second tab, or a check-in that says more, adds nothing more.
// No daily limit. Without a name it's kept under the device (for a year after it was
// last played), and added to the player once the device has a name.
// The counts ride along with a check-in ({ game, ms, c: { deaths: 2 } }): each one has a
// most-per-second (rate), so a check-in can't add more than could really have happened
// since the last one (and never more than a minute's worth).
const PLAY_COUNTS = { dash: { deaths: 2 }, wumpus: { deaths: 1, rooms: 6 }, maze: { deaths: 2, mazes: 1 }, gp: { deaths: 2 }, pol: { deaths: 2 }, aero: { deaths: 1 }, fph: { deaths: 2 } };
const PLAY_GAMES = Object.keys(PLAY_COUNTS), PLAY_MAX = 15000, PLAY_DEV_KEEP = 365 * 24 * 3600000, PLAY_DAYS = 8;
const PLAY_KEYS = PLAY_GAMES.concat(...PLAY_GAMES.map((g) => Object.keys(PLAY_COUNTS[g]).map((w) => g + ":" + w)));
const dayKey = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
function playOf(game) { return (DB.play[game] = DB.play[game] || { p: {}, dev: {} }); }
function playRec(game, kind, id) { const g = playOf(game); return (g[kind][id] = g[kind][id] || { all: 0, d: {}, at: 0 }); }
// only the last PLAY_DAYS days are kept day by day (for "last 7 days")
function playPrune(rec, t) {
  const keep = new Set();
  for (let i = 0; i < PLAY_DAYS; i++) keep.add(dayKey(t - i * 24 * 3600000));
  for (const k of Object.keys(rec.d)) if (!keep.has(k)) delete rec.d[k];
}
// a device's time joins its player's (when the device gets a name)
function playMerge(dev, p) {
  if (!dev || !p) return;
  for (const game of PLAY_KEYS) {
    const g = playOf(game), d = g.dev[dev];
    if (!d) continue;
    const r = playRec(game, "p", p.id);
    r.all += d.all;
    for (const [k, ms] of Object.entries(d.d)) r.d[k] = (r.d[k] || 0) + ms;
    r.at = Math.max(r.at, d.at);
    delete g.dev[dev];
    save("play");
  }
}
// a check-in: { game, ms } (ms: the game's own count since its last check-in)
function playTick(game, rec, ms, t) {
  const add = Math.max(0, Math.min(Number(ms) || 0, PLAY_MAX, t - (rec.at || 0)));
  rec.at = t;
  if (add > 0) {
    rec.all += Math.round(add);
    const k = dayKey(t);
    rec.d[k] = (rec.d[k] || 0) + Math.round(add);
  }
  playPrune(rec, t);
  save("play");
  return Math.round(add);
}
// a count from a check-in: rec is the count's own record (its .at is its last check-in)
function countTick(rec, n, rate, t) {
  const since = Math.min(60000, t - (rec.at || 0));
  // (rounded: a check-in a few milliseconds over a second still allows a second's worth)
  const add = Math.max(0, Math.min(Math.floor(Number(n) || 0), Math.round(rate * since / 1000)));
  rec.at = t;
  if (add > 0) {
    rec.all += add;
    const k = dayKey(t);
    rec.d[k] = (rec.d[k] || 0) + add;
  }
  playPrune(rec, t);
  save("play");
  return add;
}
// a playtime board's rows (players only): all time (days 0), the last `days` days, or
// ([2026-12-12] "week") this week: Sunday to today (the Pi's time), so it starts again
// from nothing every Sunday at midnight (the "-play7" and "-deaths7" boards)
const weekDays = (t) => { const d = new Date(t); return Array.from({ length: d.getDay() + 1 }, (_, i) => dayKey(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i, 12).getTime())); };
function playRows(game, days) {
  const out = {}, g = playOf(game), t = now();
  const want = days === "week" ? new Set(weekDays(t)) : days ? new Set(Array.from({ length: days }, (_, i) => dayKey(t - i * 24 * 3600000))) : null;
  for (const [id, r] of Object.entries(g.p)) {
    let s = r.all;
    if (want) { s = 0; for (const [k, ms] of Object.entries(r.d)) if (want.has(k)) s += ms; }
    if (s >= (game.includes(":") ? 1 : 1000)) out[id] = [s, r.at];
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
  try { writeJson(RUNS_FILE, { wumpus: strip(runs), maze: strip(mazeRuns), timed: strip(timedRuns) }); } catch (e) { log("SAVE FAILED runs", e.message); }
}
function loadRuns() {
  const saved = readJson(RUNS_FILE, {});
  const wl = Array.isArray(saved) ? saved : saved.wumpus || []; // (an array: before Maze Man 2)
  for (const r of wl) if (r && r.id && r.cave) runs.set(r.id, Object.assign(r, { lastOut: null }));
  for (const r of (Array.isArray(saved) ? [] : saved.maze || [])) if (r && r.id && r.level) mazeRuns.set(r.id, Object.assign(r, { lastOut: null }));
  for (const r of (Array.isArray(saved) ? [] : saved.timed || [])) if (r && r.id && (T.GAMES[r.game] || r.game === "dash")) timedRuns.set(r.id, Object.assign(r, { lastOut: null }));
  try { fs.unlinkSync(RUNS_FILE); } catch (e) {}
}
// ---------------- Aero 2000 runs ----------------
// [2026-12-15] A story run is kept 30 days from its start (it's in the game's save, which
// follows the account, so CONTINUE can finish it on any device); an Endless run 6 hours
// after its last event. Kept in aero.json (a story run outlives a restart).
// run: { id, token, ip, pid, mode, at, last, seq, world, wave, score, worldScore, bossScore,
//        posted (the story score last put on the boards), val (Endless: its board score),
//        endedAt, why, lastOut }
const AERO_STORY_KEEP = 30 * 24 * 3600000, AERO_ENDLESS_IDLE = 6 * 3600000, AERO_MAX = 20000;
const aeroRuns = () => DB.aero.runs;
function aeroSweep(t = now()) {
  const list = aeroRuns();
  let n = 0;
  for (const [id, r] of Object.entries(list)) {
    const gone = r.mode === "story" ? t - r.at > AERO_STORY_KEEP : t - r.last > AERO_ENDLESS_IDLE;
    if (gone || (r.endedAt && t - r.endedAt > CLAIM_FOR)) { delete list[id]; n++; }
  }
  const ids = Object.keys(list);
  if (ids.length > AERO_MAX) {
    ids.sort((a, b) => list[a].last - list[b].last).slice(0, ids.length - AERO_MAX).forEach((id) => delete list[id]);
    n++;
  }
  if (n) save("aero");
}
setInterval(aeroSweep, 600000).unref();
function aeroRunFor(b) {
  const r = aeroRuns()[String(b.run || "")];
  return r && sameText(r.token, String(b.token || "")) ? r : null;
}
// where a story run picks up after a death or a CONTINUE: the start of its world, or the
// start of the King Origma fight
function aeroCheckpoint(r, boss) {
  if (boss && r.world === 3 && r.bossScore != null) { r.wave = A.bossIndex(); r.score = r.bossScore; }
  else { r.wave = 0; r.score = r.worldScore; }
}
function aeroState(r) {
  return { run: r.id, mode: r.mode, world: r.world, wave: r.wave, score: r.score, boss: r.mode === "story" && r.world === 3 && r.wave === A.bossIndex(), at: r.at, ended: !!r.endedAt };
}
function aeroDeny(r, why, board, score) {
  r.endedAt = now(); r.why = "denied: " + why;
  log("AERO denied", r.id, r.mode, "world", r.world, "wave", r.wave, why);
  deny(board, r.pid && DB.players.list[r.pid], score, why);
}
// the story's score goes on the boards at the end of each world (and when King Origma falls)
function aeroPost(r) {
  r.posted = r.score;
  const p = r.pid && DB.players.list[r.pid];
  if (!p) return {};
  return { recorded: record("aero-hi", p, r.score), week: recordWeek("aero-hi7", p, r.score) };
}
// Endless: the run ends (a death, quitting, or the page closed); wave = the wave reached
function aeroEndless(r, wave, why) {
  r.endedAt = now(); r.why = why;
  if (wave < 1) return {};
  r.val = A.endlessScore(wave, r.score);
  const p = r.pid && DB.players.list[r.pid];
  if (!p) return {};
  return { recorded: record("aero-endless", p, r.val), week: recordWeek("aero-endless7", p, r.val) };
}
function aeroEvent(r, b, ok, fail) {
  const t = now(), ms = t - r.last, e = String(b.e || ""), score = Math.floor(Number(b.score));
  const board = r.mode === "story" ? "aero-hi" : "aero-endless";
  if (e === "retry" || e === "resume") {
    if (r.mode !== "story") return fail(400, "Endless has no checkpoints.");
    aeroCheckpoint(r, !!b.boss);
    r.last = t;
    return ok({ ok: true, ...aeroState(r) });
  }
  if (e === "quit" || e === "end") {
    r.last = t;
    if (r.mode === "story") return ok({ ok: true });
    return ok({ ok: true, ...aeroEndless(r, r.wave, e === "end" ? "closed" : "quit") });
  }
  if (!Number.isFinite(score) || score < 0) return fail(400, "What score is that?");
  const gain = score - r.score;
  if (e === "wave") {
    if (Number(b.wave) !== r.wave || (r.mode === "story" && Number(b.world) !== r.world)) return fail(409, "Out of step.", { ...aeroState(r) });
    const w = r.mode === "story" ? A.storyWave(r.world, r.wave) : A.endlessCap(r.wave + 1);
    if (!w) return fail(409, "Out of step.", { ...aeroState(r) });
    const early = A.ahead(r.early, ms, w.ms);
    const why = gain < 0 ? "the score went down" : gain > w.most ? "more points than the wave has" : A.tooFast(ms, w.ms) || early > A.SLACK_MS ? "the wave was over too soon" : "";
    if (why) { aeroDeny(r, why, board, r.mode === "story" ? score : A.endlessScore(r.wave + 1, score)); return fail(409, "That wave didn't check out, so this game doesn't count any more.", { denied: true, gone: true }); }
    r.score = score; r.wave++; r.last = t; r.early = early;
    const out = { ok: true };
    if (r.mode === "story") {
      if (r.world === 3 && r.wave === A.bossIndex()) r.bossScore = r.score;
      if (r.wave >= A.waveCount(r.world)) {
        // the end of a world: on the boards, and the next world starts from here
        Object.assign(out, aeroPost(r), { posted: r.score });
        r.world++; r.wave = 0; r.worldScore = r.score; r.bossScore = null;
      }
    }
    return ok(out);
  }
  if (e === "boss") {
    if (r.mode !== "story" || r.world !== 3 || r.wave !== A.bossIndex()) return fail(409, "Out of step.", { ...aeroState(r) });
    const why = gain < 0 ? "the score went down" : gain > A.bossMost(ms) ? "more points than the fight has" : A.tooFast(ms, A.BOSS_MS) ? "the fight was over too soon" : "";
    if (why) { aeroDeny(r, why, board, score); return fail(409, "That fight didn't check out, so this game doesn't count any more.", { denied: true, gone: true }); }
    r.score = score; r.last = t; r.endedAt = t; r.why = "won";
    return ok({ ok: true, won: true, ...aeroPost(r), posted: r.score });
  }
  if (e === "die") {
    if (r.mode !== "endless") { r.last = t; return ok({ ok: true }); }
    if (Number(b.wave) !== r.wave) return fail(409, "Out of step.", { ...aeroState(r) });
    const w = A.endlessCap(r.wave + 1);
    if (gain < 0 || gain > w.kills) { aeroDeny(r, gain < 0 ? "the score went down" : "more points than the wave has", board, A.endlessScore(r.wave + 1, score)); return fail(409, "That wave didn't check out, so this game doesn't count.", { denied: true, gone: true }); }
    r.score = score; r.last = t;
    return ok({ ok: true, ...aeroEndless(r, r.wave + 1, "died") });
  }
  return fail(400, "Unknown event.");
}
// Maze Man 2: a run is one go from level 1 until a death. The server only learns of the
// levels finished, so a run just stops when the player does: it's dropped after 6 hours.
const mazeRuns = new Map(); // id -> { id, token, ip, pid, level, seed, larrySeed, last, endedAt, why }
const MAZE_IDLE = 6 * 3600000;
// Generic Platformer: a run is a visit to the game (a ticket from its title screen), with
// any number of levels played. Path of Light: a run is one go from level 1 to the end.
// Either is dropped 6 hours after the game last checked in.
const timedRuns = new Map(); // id -> { id, token, ip, pid, game, seed, level, act, runAt, pausePos, pts, seq, lvT0, bad, results, denials, last, endedAt }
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
  for (const [id, r] of timedRuns) {
    if (!r.endedAt && t - r.last > MAZE_IDLE) { r.endedAt = t; r.why = "idle"; }
    if (r.endedAt && t - r.endedAt > CLAIM_FOR) timedRuns.delete(id);
  }
  for (const e of Object.values(DB.review.list)) {
    // (a time made before a name was set, never claimed)
    if (!e.pid && !timedRuns.has(e.run)) dropReview(e);
  }
  for (const game of Object.keys(DB.play)) {
    const g = DB.play[game];
    for (const [id, r] of Object.entries(g.dev || {})) if (t - r.at > PLAY_DEV_KEEP) { delete g.dev[id]; save("play"); }
  }
  for (const e of Object.values(DB.resets.list)) if (resetOld(e, t)) { delete DB.resets.list[e.id]; save("resets"); }
  for (const board of Object.keys(DB.denied)) {
    for (const id of Object.keys(DB.denied[board])) if (t - DB.denied[board][id][1] >= DENIED_FOR) { delete DB.denied[board][id]; save("denied"); }
    if (!Object.keys(DB.denied[board]).length) delete DB.denied[board];
  }
}
setInterval(sweepRuns, 60000).unref();

// ---------------- a ban, and wiping the boards ----------------
// /ban (in DASH, or dk-scores ban): the account goes with everything kept for it (scores,
// runs waiting for review, "Denied" notes, playtime, saved progress, reset requests, its
// games going on now), and its username can't be used again. Their Wi-Fi and device
// aren't blocked. Digits's and Kineto's accounts can't be banned.
// [2026-12-25] IP and device ban for a name that is already banned (its account is gone, so this
// works from what the ban kept). Nothing at all from those addresses, for a year; Unban lifts it.
function blockBanned(name, by) {
  const lc = String(name || "").toLowerCase(), e = DB.banned.names[lc];
  if (!e) return null;
  const until = now() + 365 * 86400000;
  const devices = e.devices || [], ips = [...new Set((e.ips || []).map((x) => netKey(x.ip)))];
  if (!devices.length && !ips.length) return null;
  for (const d of devices) DB.banned.devices[d] = { for: lc, at: now(), by };
  for (const i of ips) DB.banned.ips[i] = { for: lc, at: now(), by, until, all: true };
  save("banned");
  log("BLOCKED", e.name, "devices:", devices.length, "addresses:", ips.length, "(IP ban)", "by", by || "?");
  return { devices: devices.length, addresses: ips.length, until };
}
function banPlayer(p, by, msgs, why) {
  if (DEV_SHOWN[p.lc]) return "That's a developer: their account can't be banned.";
  for (const board of Object.keys(DB.boards)) delete DB.boards[board][p.id];
  for (const board of Object.keys(DB.denied)) delete DB.denied[board][p.id];
  for (const e of Object.values(DB.review.list)) if (e.pid === p.id) dropReview(e);
  for (const g of Object.values(DB.play)) if (g && g.p) delete g.p[p.id];
  delete DB.saves[p.id];
  for (const e of Object.values(DB.resets.list)) if (e.pid === p.id) delete DB.resets.list[e.id];
  for (const m of [runs, mazeRuns, timedRuns]) for (const [id, r] of m) if (r.pid === p.id) m.delete(id);
  delete DB.players.list[p.id];
  byName.delete(p.lc);
  for (const k of p.keys || []) byKey.delete(k);
  LAB.takeAccounts([p.id]); // ([2026-12-25] its votes and subscriptions go too)
  // ([2026-12-15] with its device keys and the marked lines, for the ban box)
  // ([2026-12-25] and its addresses, for the same 90 days as a live account's, to find its other accounts)
  DB.banned.names[p.lc] = { name: p.name, at: now(), by: by || "", ...(p.at ? { born: p.at } : {}), ...(p.from ? { from: p.from } : {}), ...(p.made ? { made: p.made } : {}), keys: (p.keys || []).slice(), ...(p.seen ? { devices: Object.keys(p.seen) } : {}), ...(p.ips && p.ips.length ? { ips: p.ips.map((x) => ({ ...x })) } : {}), msgs: cleanMsgs(msgs), ...(cleanWhy(why) ? { why: cleanWhy(why) } : {}) };
  if (DB.notices[p.id]) { delete DB.notices[p.id]; save("notices"); }
  for (const k of p.keys || []) byBannedKey.set(k, p.lc);
  for (const w of ["boards", "denied", "review", "play", "saves", "resets", "players", "banned"]) save(w);
  saveRuns();
  log("BANNED", p.name, "by", by || "?", "(account and everything kept for it deleted)");
  partyKick(p.name);
  return "";
}
function unbanName(name, by) {
  const lc = String(name || "").toLowerCase();
  // ([2026-12-12] a temp ban too: it ends now)
  const lp = findPlayer(String(name || "").trim());
  if (lp && lockLeft(lp)) {
    delete lp.lock;
    save("players");
    log("TEMP BAN ENDED", lp.name, "by", by || "?");
    return true;
  }
  if (!DB.banned.names[lc]) return false;
  for (const k of DB.banned.names[lc].keys || []) byBannedKey.delete(k);
  for (const kind of ["devices", "ips"]) for (const [k, v] of Object.entries(DB.banned[kind] || {})) if (v.for === lc) delete DB.banned[kind][k];
  delete DB.banned.names[lc];
  save("banned");
  log("UNBANNED the username", lc, "by", by || "?");
  return true;
}
// ---------------- [2026-12-14] deleting an account ----------------
// The Account page's DELETE ACCOUNT (the username, the password, and DELETE typed): the account
// goes from everywhere at once (its scores, playtime, saved progress, runs waiting for review,
// reset requests, its games going on now) and every device signed in to it is signed out (the
// games go back to each device's own progress, as when signing out). What was kept for it waits
// in deleted.json for 30 days, so Digits and Kineto can put it back if the player asks
// (dk-scores undelete NAME, or the admin page's Players tab); then it's gone for good. Its
// username stays taken until then. (Runs waiting for review are dropped, not kept.)
const DELETE_DAYS = 30;
const deletedByName = (lc) => Object.values(DB.deleted.list).find((e) => e.lc === lc) || null;
function deleteAccount(p, by) {
  if (DEV_SHOWN[p.lc]) return "A developer's account can't be deleted.";
  const t = now();
  const kept = { id: p.id, name: p.name, lc: p.lc, at: t, until: t + DELETE_DAYS * 86400000, by: by || p.name, player: { ...p, keys: [] }, boards: {}, denied: {}, play: {}, saves: DB.saves[p.id] || null };
  for (const board of Object.keys(DB.boards)) if (DB.boards[board][p.id]) { kept.boards[board] = DB.boards[board][p.id]; delete DB.boards[board][p.id]; }
  for (const board of Object.keys(DB.denied)) if (DB.denied[board][p.id]) { kept.denied[board] = DB.denied[board][p.id]; delete DB.denied[board][p.id]; }
  for (const [g, G] of Object.entries(DB.play)) if (G && G.p && G.p[p.id]) { kept.play[g] = G.p[p.id]; delete G.p[p.id]; }
  delete DB.saves[p.id];
  for (const e of Object.values(DB.review.list)) if (e.pid === p.id) dropReview(e);
  for (const e of Object.values(DB.resets.list)) if (e.pid === p.id) delete DB.resets.list[e.id];
  for (const m of [runs, mazeRuns, timedRuns]) for (const [id, r] of m) if (r.pid === p.id) m.delete(id);
  delete DB.players.list[p.id];
  byName.delete(p.lc);
  for (const k of p.keys || []) byKey.delete(k);
  kept.lab = LAB.takeAccounts([p.id])[p.id] || {}; // ([2026-12-25] off the counts now; back with a restore)
  DB.deleted.list[p.id] = kept;
  for (const w of ["boards", "denied", "review", "play", "saves", "resets", "players", "deleted"]) save(w);
  saveRuns();
  log("ACCOUNT DELETED", p.name, "by", kept.by, "(kept " + DELETE_DAYS + " days, until " + new Date(kept.until).toISOString().slice(0, 10) + ")");
  return "";
}
// put a deleted account back (within its 30 days): everything as it was, signed out everywhere
function undeleteAccount(name, by) {
  const e = deletedByName(String(name || "").trim().toLowerCase());
  if (!e) return { error: "No deleted account called " + String(name || "").slice(0, 16) + " (or its 30 days are over)." };
  if (byName.has(e.lc) || DB.players.list[e.id]) return { error: "The username " + e.name + " is in use again: rename that account first." };
  const p = { ...e.player, keys: [] };
  DB.players.list[p.id] = p;
  byName.set(p.lc, p.id);
  for (const [board, v] of Object.entries(e.boards || {})) (DB.boards[board] = DB.boards[board] || {})[p.id] = v;
  for (const [board, v] of Object.entries(e.denied || {})) (DB.denied[board] = DB.denied[board] || {})[p.id] = v;
  for (const [g, rec] of Object.entries(e.play || {})) playOf(g).p[p.id] = rec;
  if (e.saves) DB.saves[p.id] = e.saves;
  LAB.giveBack(p.id, e.lab);
  delete DB.deleted.list[e.id];
  for (const w of ["boards", "denied", "play", "saves", "players", "deleted"]) save(w);
  log("ACCOUNT PUT BACK", p.name, "by", by || "?");
  return { name: p.name };
}
// after 30 days: gone for good
function deletedPrune(t = now()) {
  let n = 0;
  for (const e of Object.values(DB.deleted.list)) if (t >= e.until) { delete DB.deleted.list[e.id]; SOCIAL.forget(e.id); n++; log("DELETED FOR GOOD", e.name, "(30 days after it was deleted)"); }
  if (n) save("deleted");
  return n;
}
setInterval(deletedPrune, 3600000).unref();
// [2026-12-25] at start: the votes and subscriptions of accounts banned or deleted before they went
// with them. Only ids that were really given out, and never when there are no players at all
function goneSweep() {
  if (!Object.keys(DB.players.list).length) return 0;
  const gone = LAB.voterIds().filter((id) => id > 0 && id < DB.players.next && !DB.players.list[id]);
  const was = LAB.takeAccounts(gone);
  let kept = 0;
  for (const id of gone) { const e = DB.deleted.list[id]; if (e && was[id] && !e.lab) { e.lab = was[id]; kept++; } }
  if (kept) save("deleted");
  if (gone.length) log("CODE LAB: removed the votes and subscriptions of", gone.length, "banned or deleted accounts");
  return gone.length;
}
goneSweep();

// every board starts again from nothing: the scores, runs waiting for review, "Denied"
// notes and playtime. Accounts and saved progress stay. Games going on now: a Wumpus
// streak starts again from 0; Maze Man 2 and timed games stop counting (the games ask
// for a new one by themselves).
function wipeBoards(by) {
  const n = Object.values(DB.boards).reduce((a, b) => a + Object.keys(b).length, 0);
  DB.boards = {};
  DB.denied = {};
  for (const e of Object.values(DB.review.list)) dropReview(e);
  DB.play = {};
  for (const r of runs.values()) { r.streak = 0; r.recorded = false; }
  for (const m of [mazeRuns, timedRuns]) for (const r of m.values()) if (!r.endedAt) { r.endedAt = now(); r.why = "wiped"; r.results = {}; r.denials = []; r.held = {}; }
  for (const w of ["boards", "denied", "review", "play"]) save(w);
  saveRuns();
  log("ADMIN wiped every board (" + n + " scores) by", by || "?");
  return n;
}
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
// ---- the timed games ----
// the level's clock: time played (not paused) since the level started, in ms
function activeMs(r, t) { return r.act + (r.runAt ? t - r.runAt : 0); }
// a position from the game: it must be reachable from where the player was. The first
// thing that doesn't check out marks the level (it's denied at the goal).
function timedStep(r, G, a, pos) {
  if (r.bad) return;
  if (!r.runAt) { // (paused: nothing moves)
    if (r.pausePos && Math.hypot(pos[0] - r.pausePos[0], pos[1] - r.pausePos[1], pos[2] - r.pausePos[2]) > G.stillD) r.bad = "moved while paused";
    return;
  }
  const p = [a, pos[0], pos[1], pos[2]];
  // from the start of the level, and from each of the last minute's positions (so the
  // slack for the internet's delays can't add up)
  for (let i = 0; i < r.pts.length; i++) {
    const why = T.reachable(G, r.pts[i], p);
    if (why) { r.bad = why; return; }
  }
  r.pts.push(p);
  if (r.pts.length > 61) r.pts.splice(1, 1);
}
// Generic Platformer's total: the sum of a player's best time on every level
function gpTotal(p) {
  let sum = 0;
  for (const lv of T.GAMES.gp.levels) {
    const s = DB.boards["gp-" + lv] && DB.boards["gp-" + lv][p.id];
    if (!s) return {};
    sum += s[0];
  }
  const totalRecorded = record("gp-total", p, sum);
  return { total: DB.boards["gp-total"][p.id][0], totalRecorded };
}
function caveOut(r, extra) {
  return { run: r.id, round: r.round, seq: r.seq, mode: r.cave.mode, streak: r.streak, ended: !!r.endedAt, ...W.view(r.cave), ...extra };
}

// ---------------- HTTP ----------------
function send(res, code, obj, origin) {
  const h = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (origin) { h["Access-Control-Allow-Origin"] = origin; h.Vary = "Origin"; h["Access-Control-Allow-Headers"] = "Content-Type, X-DK-Key, X-DK-Dev, X-DK-Held"; h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"; h["Access-Control-Max-Age"] = "600"; }
  res.writeHead(code, h);
  res.end(code === 204 ? undefined : JSON.stringify(obj));
}
// [2026-12-27] what a request sends can't carry these: an object with its own "toString" crashed the request
const plain = (k, v) => (k === "toString" || k === "valueOf" || k === "__proto__" ? undefined : v);
function body(req, max) {
  return new Promise((ok) => {
    let s = "", done = false;
    const fin = (v) => { if (!done) { done = true; ok(v); } };
    req.on("data", (c) => { s += c; if (s.length > (max || 4096)) { fin({}); req.destroy(); } });
    req.on("end", () => { try { fin(JSON.parse(s || "{}", plain) || {}); } catch (e) { fin({}); } });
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
  if (over("req", ip, 1000, 10000) && !roleOf(playerFor(req))) return fail(429, "Too many requests. Slow down a little.");

  if (req.method === "GET" && p0 === "/api/health") return ok({ ok: true, what: "D&K scores", players: Object.keys(DB.players.list).length, runs: runs.size + mazeRuns.size + timedRuns.size });

  const me = playerFor(req);
  const device = devOf(req);
  if (me) ipSeen(me, ip);
  const ipBan = blocked("ips", netKey(ip)) && DB.banned.ips[netKey(ip)];
  if (ipBan && ipBan.all && !roleOf(me) && p0 !== "/api/signout") return fail(403, "This internet connection has been blocked. If you think that's a mistake, write to hello@digitsandkineto.com.", { held: ipBan.for });
  // [2026-12-25] the browser remembers the ban (dk-scores.js sends it back), so a new address
  // doesn't get around it. It counts only while that IP ban stands: Unban lifts this too.
  const held = String(req.headers["x-dk-held"] || "").toLowerCase();
  if (held && !roleOf(me) && p0 !== "/api/signout" && Object.values(DB.banned.ips || {}).some((v) => v.for === held && v.all && v.until > now())) return fail(403, "This browser has been blocked. If you think that's a mistake, write to hello@digitsandkineto.com.", { held });
  if (req.method === "POST" && blocked("devices", device) && !roleOf(me) && p0 !== "/api/signout" && p0 !== "/api/oops") return fail(403, "This device has been blocked. If you think that's a mistake, write to hello@digitsandkineto.com.");
  // [2026-12-18] an address or account that kept hitting limits is held off for a while (not staff)
  if (!roleOf(me)) {
    const w = Math.max(GUARD.wait(netKey(ip)), me ? GUARD.wait("p" + me.id) : 0);
    if (w) { res.setHeader("Retry-After", String(w)); return fail(429, "Too many requests from here. Wait " + (w >= 90 ? Math.ceil(w / 60) + " minutes" : w + " seconds") + " and try again.", { wait: w }); }
  }
  if (req.method === "POST" && me && LOCK_PATHS.test(p0) && lockedDown() && !lockOk(me)) return fail(503, LOCK_POST);
  // ([2026-12-15] a temp-banned or banned account: why, for the ban box)
  if (req.method === "GET" && p0 === "/api/me") {
    if (me) return ok({ player: pub(me), ...(lockLeft(me) ? { ban: banView(me.name, me.lock.until, me.lock.msgs, me.lock.why) } : {}) });
    const k = String(req.headers["x-dk-key"] || ""), blc = k.length >= 20 && byBannedKey.get(sha(k)), be = blc && DB.banned.names[blc];
    return ok({ player: null, ...(be ? { ban: banView(be.name, 0, be.msgs, be.why), held: blc } : {}) });
  }
  if (me && !lockLeft(me)) PROFILE.seen(me);
  // [2026-12-12] a temp-banned account: only looking (the boards, search, [2026-12-16] Code Lab's
  // programs) and signing out
  if (me && lockLeft(me) && !(req.method === "GET" && (p0.startsWith("/api/board/") || p0 === "/api/find" || p0.startsWith("/api/lab/"))) && p0 !== "/api/signout" && p0 !== "/api/oops" && p0 !== "/api/delete") return fail(403, lockText(me), { locked: me.lock.until, ban: banView(me.name, me.lock.until, me.lock.msgs, me.lock.why) }); // ([2026-12-14] deleting too)

  if (req.method === "GET" && p0.startsWith("/api/board/")) {
    const board = p0.slice(11);
    if (!BOARDS[board]) return fail(404, "No such board.");
    const n = Math.max(1, Math.min(100, Number(url.searchParams.get("n")) || 100));
    return ok(boardView(board, me, n));
  }
  // ---- [2026-12-09] the leaderboard page's search: players by name (or "dev", "helper"),
  // each with their best places on the boards ----
  if (req.method === "GET" && p0 === "/api/captcha") {
    if (over("captcha", ip, 120, 60000)) return fail(429, "Too many requests. Slow down a little.");
    return ok({ altcha: await CAPTCHA.make() });
  }
  if (req.method === "GET" && p0 === "/api/find") {
    if (over("find", ip, 40, 10000) && !roleOf(me)) return fail(429, "Too many searches. Slow down a little.");
    return ok(findPlayers(String(url.searchParams.get("q") || "")));
  }
  // ---- a player's saved progress for a game (the same on all their devices) ----
  if (req.method === "GET" && p0.startsWith("/api/save/")) {
    const game = p0.slice(10);
    if (!SAVE_GAMES[game]) return fail(404, "No such game.");
    if (!me) return fail(401, "Set a name first.");
    if (over("saveget", "p" + me.id, 60, 60000)) return fail(429, "Too fast.");
    const s = DB.saves[me.id] && DB.saves[me.id][game];
    return ok({ data: s && s.d ? s.d : null, v: s ? s.v : 0, ep: s ? s.ep || 0 : 0, ...(me.grant && game.startsWith("dash-parkour") ? { grant: me.grant } : {}) });
  }
  if (req.method === "GET" && p0.startsWith("/api/dash/rec/")) {
    if (over("drecget", ip, 120, 60000) && !roleOf(me)) return fail(429, "Too many requests. Slow down a little.");
    const e = DB.review.list[p0.slice(14)];
    if (!e || !e.pid) return fail(404, "That run has been dealt with already (or is too old).", { gone: true });
    return ok(reviewView(e));
  }
  // [2026-12-16] DK Code Lab (scores-lab.js): it reads its own requests (a program is up to 1 MB,
  // and one that's too big gets a 413 that says so)
  // the Platformer Engine's shared games (scores-pe.js)
  if (p0.startsWith("/api/pe/")) return PE.handle(req, res, url, p0, { me, role: roleOf(me), ip, ok, fail });
  if (p0.startsWith("/api/lab/")) return LAB.handle(req, res, url, p0, { me, shut: (id) => { const p = DB.players.list[id]; return p ? PROFILE.shut(p, me) : ""; }, role: roleOf(me), ip, ok, fail, over, nameOf: (id) => (DB.players.list[id] || {}).name || "", born: (id) => (DB.players.list[id] || {}).at || 0, helpers: () => Object.values(DB.players.list).filter((x) => roleOf(x) === "helper").map((x) => x.id), devices: (id) => Object.keys((DB.players.list[id] || {}).seen || {}), people: (q, n) => { const out = []; for (const x of Object.values(DB.players.list)) { if (x.lc && x.lc.startsWith(q)) out.push(x); } for (const x of Object.values(DB.players.list)) { if (out.length >= 40) break; if (x.lc && !x.lc.startsWith(q) && x.lc.includes(q)) out.push(x); } return out.slice(0, n).map((x) => x.id); }, hasName: (n) => { const lc = String(n).toLowerCase(); return Object.values(DB.players.list).some((x) => x.lc === lc); } });
  // [2026-12-21] someone's account profile (public; what shows is decided in scores-profile.js)
  if (req.method === "GET" && p0 === "/api/profile") {
    if (over("profile", ip, 120, 60000) && !roleOf(me)) return fail(429, "Too many requests. Slow down a little.");
    const [code, obj] = PROFILE.view(url.searchParams.get("name"), me);
    return code === 200 ? ok(obj) : fail(code, obj.error);
  }
  // [2026-12-20] friends and messages: signed in only
  if (p0.startsWith("/api/social/")) {
    if (!me) return fail(401, "Sign in to your D&K account first.");
    if (req.method !== "GET" && req.method !== "POST") return fail(404, "Not found.");
    const sb = req.method === "POST" ? await body(req, 8192) : {};
    const [code, obj] = SOCIAL.handle(req.method, p0.slice(11), sb, (k) => url.searchParams.get(k), me, over);
    if (code === 200 && p0 === "/api/social/poll" && (DB.notices[me.id] || []).length) return ok({ ...obj, notices: DB.notices[me.id] });
    return code === 200 ? ok(obj) : fail(code, obj.error);
  }
  if (req.method !== "POST") return fail(404, "Not found.");
  const b = await body(req, p0 === "/api/admin/chat/send" && roleOf(me) ? 640000 : p0 === "/api/maze/done" ? 1600000 : p0 === "/api/dash/rec" ? REC_MAX * 1.4 + 4096 : p0 === "/api/save" ? SAVE_MAX + 4096 : p0 === "/api/report" ? 48000 : 4096); // (a level's steps can be long)

  // ---- [2026-12-23] a notice closed: { id } ----
  if (p0 === "/api/notices/seen") {
    if (!me) return fail(401, "Log in first.");
    const left = (DB.notices[me.id] || []).filter((x) => x.id !== String(b.id || ""));
    if (left.length) DB.notices[me.id] = left; else delete DB.notices[me.id];
    save("notices");
    return ok({ ok: true });
  }
  // ---- [2026-12-21] your profile's settings, and the DASH badges the game says you earned ----
  if (p0 === "/api/profile/settings" || p0 === "/api/dash/badges") {
    if (!me) return fail(401, "Log in first.");
    if (over("profset", "p" + me.id, 40, 60000)) return fail(429, "Too fast. Wait a moment.");
    const [code, obj] = p0 === "/api/dash/badges" ? PROFILE.badges(me, b) : PROFILE.settings(me, b);
    if (p0 === "/api/dash/badges" && code === 200) {
      // [2026-12-23] Built Different: #1 of at least 5 players on a level's board (the server's to say)
      if (!(me.got || []).includes("builtDifferent") && Array.from({ length: 16 }, (_, i) => ranked("dash-" + (i + 1), me)).some((rows) => rows.length >= 5 && rows[0].id === me.id)) {
        PROFILE.badges(me, { got: ["builtDifferent"] });
        obj.earned = ["builtDifferent"];
      }
      obj.got = me.got || []; // (the game takes on what another device earned)
    }
    return code === 200 ? ok(obj) : fail(code, obj.error);
  }
  // ---- [2026-12-09] a game hit an error in a frame (it keeps going now): to the journal,
  // and the last 50 for the admin page, to find what froze people's games ----
  if (p0 === "/api/oops") {
    if (over("oops", ip, 10, 3600000)) return ok({ ok: false });
    const t = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f]+/g, " ").slice(0, n);
    const o = { at: now(), game: t(b.game, 20), msg: t(b.msg, 300), stack: t(b.stack, 1500), where: t(b.where, 300), n: Math.max(0, Math.min(1e6, Number(b.n) || 0)), who: me ? me.name : "" };
    OOPS.push(o);
    if (OOPS.length > 50) OOPS.shift();
    console.log("[oops] " + o.game + " " + (o.who || "guest") + " | " + o.msg + " | " + o.where + " | " + o.stack.replace(/\s+/g, " ").slice(0, 600));
    return ok({ ok: true });
  }
  // ---- save a game's progress: only on top of the version this device last had (another
  // device saved meanwhile: 409 with theirs, to combine and send again) ----
  // ep counts the times it was erased (DASH Parkour's save files): a device that had it
  // before an erase drops its own copy instead of combining it in
  if (p0 === "/api/save") {
    const game = String(b.game || "");
    if (!SAVE_GAMES[game]) return fail(400, "No such game.");
    if (!me) return fail(401, "Set a name first.");
    const data = b.data;
    if (typeof data !== "string" || !data || data.length > SAVE_GAMES[game]) return fail(400, "That save can't be kept.");
    if (over("save", "p" + me.id, 30, 60000)) return fail(429, "Too many saves. Slow down a little.");
    const mine = (DB.saves[me.id] = DB.saves[me.id] || {});
    const cur = mine[game], v = cur ? cur.v : 0, ep = cur ? cur.ep || 0 : 0;
    if (Number(b.base) !== v) return fail(409, "Saved from another device meanwhile.", { data: cur && cur.d ? cur.d : null, v, ep, stale: true });
    mine[game] = { d: data, v: v + 1, ep, at: now() };
    save("saves");
    return ok({ v: v + 1, ep });
  }
  // a save erased (a DASH Parkour save file started over): on every device signed in
  if (p0 === "/api/save/erase") {
    const game = String(b.game || "");
    if (!SAVE_GAMES[game]) return fail(400, "No such game.");
    if (!me) return fail(401, "Set a name first.");
    if (over("save", "p" + me.id, 30, 60000)) return fail(429, "Too many saves. Slow down a little.");
    const mine = (DB.saves[me.id] = DB.saves[me.id] || {});
    const cur = mine[game], v = cur ? cur.v : 0, ep = (cur ? cur.ep || 0 : 0) + 1;
    mine[game] = { d: "", v: v + 1, ep, at: now() };
    save("saves");
    log("save erased:", me.name, game);
    return ok({ v: v + 1, ep });
  }
  // ---- an account: make one ("create"), log in to one ("login"), or change your name ("rename") ----
  // (mode left out, as older pages send it: logs in to a name that exists, makes one that doesn't)
  if (p0 === "/api/name") {
    const name = String(b.name || "").trim();
    const lc = name.toLowerCase();
    const mode = ["login", "create", "rename"].includes(b.mode) ? b.mode : "";
    // ([2026-12-14] a deleted account, within its 30 days)
    if (mode !== "rename" && !idOfName(lc) && deletedByName(lc)) return fail(410, "That account was deleted. To get it back (within 30 days of deleting it), write to hello@digitsandkineto.com.", { deleted: true });
    const bad = nameProblem(name);
    if (bad) return fail(400, bad);
    const dev = devName(name);
    const owner = idOfName(lc);
    if (NAME_ALIASES[lc] && mode !== "login" && me && me.id === owner) return ok({ player: pub(me) }); // (already that account: nothing changes)
    if (owner && (mode === "create" || (mode === "rename" && (!me || me.id !== owner)))) return fail(409, "That username is taken. Pick another one.", { taken: true });
    if (!owner && mode === "login") return fail(404, "There's no account called " + name + ".", { none: true });
    if (owner && (!me || me.id !== owner)) {
      // someone's account: its password signs this device in
      const p = DB.players.list[owner];
      const hasPass = !!(p.pass || p.adminPass);
      if (!b.pass) return fail(409, hasPass ? "That username is taken. If it's yours, type its password." : "That username is taken. Pick another one.", { taken: true, pass: hasPass });
      if (over("pass", ip, 5, 60000) || over("passname", lc, 10, 60000)) return fail(429, "Too many tries. Wait a minute.");
      const known = !!(device && p.seen && p.seen[device]) || (p.ips || []).some((x) => netKey(x.ip) === netKey(ip));
      if (!known && wrongToday(p.lc) >= WRONG_DAY) return fail(429, "Too many wrong passwords for this account today. Try again tomorrow, or press REQUEST RESET.");
      if (!(await passOk(p, b.pass))) { countWrong(p); return fail(403, "Wrong password.", { taken: true, pass: hasPass }); }
      if (lockLeft(p)) return fail(403, lockText(p), { locked: p.lock.until, ban: banView(p.name, p.lock.until, p.lock.msgs, p.lock.why) });
      // [2026-12-27] an old passcode of 4 to 7 characters: a new password before going in
      // (only pages that can ask for one say so; older copies of the games sign in as before)
      if (b.can === "newpass" && String(b.pass).length < PASS_MIN) {
        const fresh = String(b.newPass || "");
        if (!fresh) return fail(409, "Your password is short, so it's easy to guess. Choose a new one.", { newPass: true });
        const badFresh = passProblem(fresh);
        if (badFresh) return fail(400, badFresh, { newPass: true });
        p.pass = await hashPass(fresh);
        signOutOthers(p, "");
      }
      const key = newKey(p);
      sawDevice(p, device);
      ipSeen(p, ip); // ([2026-12-25] the account signed in, not the one this device had before)
      save("players");
      playMerge(device, p);
      log("signed in:", p.name);
      return ok({ key, player: pub(p) });
    }
    if (dev && !(me && me.dev === dev)) return fail(403, "That name belongs to the game's makers. Pick another one.", { dev: true });
    if (mode === "rename" && !me) return fail(401, "Log in first.");
    if (me && mode !== "create") {
      // a new name for the same player (the scores stay)
      if (me.name !== name && lockedDown() && !lockOk(me)) return fail(403, "Sorry, names can't be changed right now.");
      if (me.name !== name && over("rename", String(me.id), 5, 3600000)) return fail(429, "Too many name changes. Try again later.");
      byName.delete(me.lc);
      me.name = name; me.lc = lc; me.dev = dev || "";
      byName.set(lc, me.id);
      save("players");
      playMerge(device, me);
      return ok({ player: pub(me) });
    }
    if (lockedDown()) return fail(503, LOCK_SIGNUP);
    // a new account: a password is required; an email too unless they skip it ([2026-12-07]
    // SKIP: then a forgotten password is reset by hand, as before)
    const pass = String(b.pass || "");
    if (!pass) return fail(400, "Choose a password (" + PASS_MIN + " to " + PASS_MAX + " characters).", { needPass: true });
    const badPass = passProblem(pass);
    if (badPass) return fail(400, badPass, { needPass: true });
    const email = String(b.email || "").trim().toLowerCase();
    const badEmail = email ? emailProblem(email) : "";
    if (badEmail) return fail(400, badEmail, { needEmail: true });
    // [2026-12-14] an email only from someone 13 or older (the box ticked; [2026-12-28] no parent option)
    if (email && b.age !== true) return fail(400, AGE_TEXT, { needAge: true });
    if (blocked("ips", netKey(ip))) return fail(403, "New accounts are switched off for this internet connection. If you need one, write to hello@digitsandkineto.com.");
    // [2026-12-26] the honeypot: a box people never see, so only a bot fills it. It gets the same
    // answer as a wrong picture code, to teach it nothing
    if (String(b.hp || "").trim()) { watchHit(ip, "trap"); return fail(400, notHuman(), { needCaptcha: true }); }
    // [2026-12-26] the picture code (the tests make hundreds of accounts, so they switch it off)
    if (CAPTCHA_ON && !(await CAPTCHA.check(b.cap && b.cap.payload))) return fail(400, notHuman(), { needCaptcha: true });
    // (the name can have been taken while the check was verified)
    if (byName.has(lc)) return fail(409, "That username was just taken. Try another.");
    const busy = tooManyNewAccounts(ip, device);
    if (busy) { watchHit(ip, "cap"); return fail(429, busy); }
    watchLast.at = 0; // (a new account: look again next time)
    const p = { id: DB.players.next++, name, lc, keys: [], pass: await hashPass(pass), email, at: now(), from: netKey(ip), ...(device ? { made: device } : {}), hide: false, dev: dev || "" };
    DB.players.list[p.id] = p;
    byName.set(lc, p.id);
    const key = newKey(p);
    sawDevice(p, device);
    // [2026-12-25] its address from the start: a script that makes accounts and never comes back left them with
    // none, so the Players tab couldn't show where they came from and an IP ban couldn't reach them
    ipSeen(p, ip);
    save("players");
    playMerge(device, p);
    log("new player:", name);
    return ok({ key, player: pub(p) });
  }
  // ---- your password: set or change (never removed: every account has one) ----
  if (p0 === "/api/pass") {
    if (!me) return fail(401, "Log in first.");
    const pass = String(b.pass || "");
    const badPass = passProblem(pass);
    if (badPass) return fail(400, badPass);
    // [2026-12-27] a signed-in device alone isn't enough to change it: the current password too
    if (me.pass || me.adminPass) {
      if (over("passchange", String(me.id), 10, 3600000)) return fail(429, "Too many tries. Wait a while.");
      if (!(await passOk(me, String(b.old || "")))) return fail(403, b.old ? "Your current password is wrong." : "Type your current password too (reload the page if there's no box for it).");
    }
    me.pass = await hashPass(pass);
    delete me.adminPass;
    signOutOthers(me, sha(String(req.headers["x-dk-key"])));
    save("players");
    return ok({ player: pub(me) });
  }
  // ---- your email: add or change it (your password first) ----
  if (p0 === "/api/email") {
    if (!me) return fail(401, "Log in first.");
    const email = String(b.email || "").trim().toLowerCase();
    const badEmail = emailProblem(email);
    if (badEmail) return fail(400, badEmail);
    if (b.age !== true) return fail(400, AGE_TEXT, { needAge: true }); // ([2026-12-14])
    if (over("pass", ip, 5, 60000) || over("email", String(me.id), 10, 3600000)) return fail(429, "Too many tries. Wait a minute.");
    if (!(await passOk(me, String(b.pass || "")))) return fail(403, "Wrong password.");
    me.email = email;
    save("players");
    return ok({ player: pub(me) });
  }
  // ---- a forgotten password: ask (Digits and Kineto get a phone notice) ----
  if (p0 === "/api/forgot") {
    const p = findPlayer(String(b.name || "").trim());
    if (!p) return fail(404, "There's no account called " + String(b.name || "").trim().slice(0, 16) + ".", { none: true });
    if (p.adminPass) return fail(400, "This account's password is its DASH admin code.");
    if (!device) return fail(400, "This browser can't keep a reset request (its storage is turned off).");
    const token = crypto.randomBytes(18).toString("base64url");
    // (the same device asking again: the same request, no second notice)
    const again = Object.values(DB.resets.list).find((e) => e.pid === p.id && e.dev === device && e.state !== "denied" && !resetOld(e));
    if (again) {
      again.tok = sha(token);
      save("resets");
      return ok({ id: again.id, token, state: again.state, name: p.name });
    }
    if (over("forgot", ip, 5, 3600000) || over("forgotname", p.lc, 3, 24 * 3600000)) return fail(429, "Too many reset requests. Try again later.");
    const seen = p.seen && p.seen[device];
    const e = { id: crypto.randomBytes(9).toString("base64url"), pid: p.id, dev: device, tok: sha(token), at: now(), state: "open", seen: seen ? { n: seen.n, first: seen.first, last: seen.last } : null, nowIn: !!(me && me.id === p.id) };
    DB.resets.list[e.id] = e;
    save("resets");
    resetNotice(e, p);
    return ok({ id: e.id, token, state: e.state, name: p.name });
  }
  // where this device's request is: open, approved or denied
  if (p0 === "/api/forgot/state") {
    if (tooMany("resetbad", ip, 20, 60000)) return fail(429, "Too many tries. Wait a minute.");
    const e = resetFor(b, device);
    if (!e) { over("resetbad", ip, 20, 60000); return fail(404, "That reset request is gone (too old, or already used).", { gone: true }); }
    return ok({ state: e.state, name: DB.players.list[e.pid].name });
  }
  // approved: this device chooses the new password, and is signed in
  if (p0 === "/api/forgot/finish") {
    if (tooMany("resetbad", ip, 20, 60000)) return fail(429, "Too many tries. Wait a minute.");
    const e = resetFor(b, device);
    if (!e) { over("resetbad", ip, 20, 60000); return fail(404, "That reset request is gone (too old, or already used).", { gone: true }); }
    if (e.state !== "approved") return fail(409, e.state === "denied" ? "Digits and Kineto denied this reset request." : "Digits and Kineto haven't approved it yet.", { state: e.state });
    const pass = String(b.pass || "");
    const badPass = passProblem(pass);
    if (badPass) return fail(400, badPass);
    const p = DB.players.list[e.pid];
    p.pass = await hashPass(pass);
    delete DB.resets.list[e.id];
    save("resets");
    signOutOthers(p, ""); // ([2026-12-27] a reset signs out whoever was in)
    const key = newKey(p);
    sawDevice(p, device);
    save("players");
    playMerge(device, p);
    log("password reset done:", p.name);
    return ok({ key, player: pub(p) });
  }
  // ---- forget this device ----
  if (p0 === "/api/signout") {
    if (me) {
      const h = sha(String(req.headers["x-dk-key"]));
      // [2026-12-27] all: true is "Sign out everywhere": every device, this one too
      if (b.all === true) signOutOthers(me, "");
      else {
        me.keys = (me.keys || []).filter((k) => k !== h);
        byKey.delete(h);
        keepUsed(me);
      }
      save("players");
    }
    return ok({ player: null });
  }
  // ---- [2026-12-14] delete your account (the Account page): your username, your password and
  // DELETE typed. Every device signed in to it is signed out; kept 30 days (see deleteAccount) ----
  if (p0 === "/api/delete") {
    if (!me) return fail(401, "Log in first.");
    if (roleOf(me) === "dev" || DEV_SHOWN[me.lc]) return fail(403, "Digits and Kineto's accounts are permanent: they can't be deleted."); // [2026-12-16]
    if (String(b.confirm || "") !== "DELETE") return fail(400, "Type DELETE (in capitals) in the box.");
    if (String(b.name || "").trim().toLowerCase() !== me.lc) return fail(400, "That isn't the username of the account you're signed in to.");
    if (over("pass", ip, 5, 60000)) return fail(429, "Too many tries. Wait a minute.");
    if (!(await passOk(me, String(b.pass || "")))) return fail(403, "Wrong password.");
    const bad = deleteAccount(me, me.name);
    if (bad) return fail(403, bad);
    return ok({ ok: true, player: null, until: DB.deleted.list[me.id].until });
  }

  // ---- playtime (DASH Parkour) ----
  if (p0 === "/api/play/tick") {
    const game = String(b.game || "");
    if (!PLAY_GAMES.includes(game)) return fail(400, "Unknown game.");
    if (!me && !device) return fail(400, "Who is playing?");
    if (over("ptick", me ? "p" + me.id : device, 30, 60000)) return fail(429, "Too fast.");
    if (me) playMerge(device, me);
    const who = me ? ["p", me.id] : ["dev", device], t = now();
    const rec = playRec(game, who[0], who[1]);
    const counts = {};
    if (b.c && typeof b.c === "object") {
      for (const [what, rate] of Object.entries(PLAY_COUNTS[game])) {
        if (b.c[what] === undefined) continue;
        counts[what] = countTick(playRec(game + ":" + what, who[0], who[1]), b.c[what], rate, t);
      }
    }
    const added = b.ms ? playTick(game, rec, b.ms, t) : 0;
    return ok({ ok: true, added, all: rec.all, counts, counted: !!me });
  }

  // [2026-12-21] DASH's holiday event: { f: presents found (0-20), w: won } (the main game sends
  // it when it changes, and when it opens during the event). Kept as the most found.
  if (p0 === "/api/dash/holiday") {
    if (!me && !device) return fail(400, "Who is playing?");
    if (over("hol", me ? "p" + me.id : device, 20, 60000)) return fail(429, "Too fast.");
    const f = Math.max(0, Math.min(20, Math.floor(Number(b.f) || 0))), w = b.w === true, H = DB.holiday, t = now();
    const put = (r) => { r = r || { f: 0, w: false, at: 0 }; r.f = Math.max(r.f, f); r.w = r.w || w; r.at = t; return r; };
    if (me) {
      let r = put(H.p[me.id]);
      const d = device && H.dev[device];
      if (d) { r.f = Math.max(r.f, d.f); r.w = r.w || d.w; delete H.dev[device]; }
      H.p[me.id] = r;
    } else H.dev[device] = put(H.dev[device]);
    save("holiday");
    return ok({ ok: true });
  }

  // ---- Wumpus Hunt ----
  if (p0 === "/api/wumpus/start") {
    const mode = String(b.mode || "");
    if (!W.MODES.includes(mode)) return fail(400, "Unknown mode.");
    let r = runFor(b);
    const round = Number(b.round) || 0;
    if (r && !r.endedAt && r.round === round && r.cave && r.seq === 0 && r.cave.mode === mode) {
      return ok({ ...caveOut(r), cave: W.pack(r.cave, r.id) }); // (the same start again: its answer was lost)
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
    return ok({ ...caveOut(r), token: r.token, cave: W.pack(r.cave, r.id) });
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
    try { res1 = W.act(r.cave, String(b.a || ""), String(b.d || "")); } catch (e) { return fail(400, e.message); }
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

  // ---- [2026-12-15] Aero 2000 ----
  // a new run (mode "story" or "endless"), or a story run picked up again (CONTINUE: the
  // run's id and token from the save)
  if (p0 === "/api/aero/start") {
    if (b.resume) {
      const r = aeroRunFor({ run: b.resume, token: b.token });
      if (!r || r.mode !== "story" || r.endedAt) return fail(404, "That game is too old to count now.", { gone: true });
      if (me && !r.pid) r.pid = me.id;
      aeroCheckpoint(r, !!b.boss);
      r.last = now(); r.seq = 0; r.lastOut = null;
      save("aero");
      return ok({ token: r.token, ...aeroState(r) });
    }
    const mode = String(b.mode || "");
    if (mode !== "story" && mode !== "endless") return fail(400, "Unknown mode.");
    if (over("runs", ip, 600, 3600000) || over("aerostart", ip, 120, 3600000)) return fail(429, "Too many games from here. Try again later.");
    const t = now();
    const r = { id: crypto.randomBytes(9).toString("base64url"), token: crypto.randomBytes(18).toString("base64url"), ip, pid: me ? me.id : 0, mode, at: t, last: t, seq: 0, world: 1, wave: 0, score: 0, worldScore: 0, bossScore: null, posted: 0, val: 0, endedAt: 0, why: "", lastOut: null };
    aeroRuns()[r.id] = r;
    save("aero");
    return ok({ token: r.token, ...aeroState(r) });
  }
  // what happens, in order (seq): wave (a wave cleared, with the score then), boss (King
  // Origma falls), retry (story: back to the checkpoint after a death), die (Endless: the
  // end), quit, end (the page closed: sent as a beacon)
  if (p0 === "/api/aero/ev") {
    const r = aeroRunFor(b);
    if (!r) return fail(404, "This game isn't counted any more.", { gone: true });
    const seq = Number(b.seq) || 0;
    if (b.e !== "end" && seq <= r.seq) return ok(seq === r.seq && r.lastOut ? r.lastOut : { ok: true, late: true }); // (sent again, or overtaken)
    if (r.endedAt) return fail(409, "This game doesn't count any more.", { gone: true });
    if (over("aev", r.id, 30, 10000) || over("aevip", ip, 1200, 60000)) return fail(429, "Too fast.");
    if (b.e !== "end") r.seq = seq;
    r.lastOut = null;
    let out = null;
    const res = aeroEvent(r, b, (o) => { out = o; return o; }, (code, msg, extra) => { out = { code, msg, extra }; return out; });
    save("aero");
    if (res.code) return fail(res.code, res.msg, res.extra);
    r.lastOut = res;
    return ok(res);
  }
  // after a game: "log in to put this on the leaderboard"
  if (p0 === "/api/aero/claim") {
    if (!me) return fail(401, "Set a name first.");
    const r = aeroRunFor(b);
    if (!r) return fail(404, "That game is too old to count now.");
    if (r.pid && r.pid !== me.id) return fail(409, "That game already counted for another name.");
    r.pid = me.id;
    save("aero");
    const out = { mode: r.mode };
    if (r.mode === "story" && r.posted > 0) Object.assign(out, { score: r.posted, recorded: record("aero-hi", me, r.posted), week: recordWeek("aero-hi7", me, r.posted) });
    if (r.mode === "endless" && r.val > 0) Object.assign(out, { val: r.val, recorded: record("aero-endless", me, r.val), week: recordWeek("aero-endless7", me, r.val) });
    return ok(out);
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
      deny("maze", r.pid && DB.players.list[r.pid], r.level + 1, res.why);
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

  // ---- Generic Platformer, Path of Light and Funny Physics 3D ----
  // the ticket: the game asks for it on its title screen (Path of Light's random levels
  // are built from its seed)
  if (p0 === "/api/timed/start") {
    const game = String(b.game || "");
    if (!T.GAMES[game] && game !== "dash") return fail(400, "Unknown game.");
    if (over("runs", ip, 600, 3600000)) return fail(429, "Too many games from here. Try again later.");
    if (timedRuns.size >= MAX_RUNS) return fail(503, "Too busy right now. This game won't count.");
    const r = { id: crypto.randomBytes(9).toString("base64url"), token: crypto.randomBytes(18).toString("base64url"), ip, pid: me ? me.id : 0, game, born: now(), seed: seed32(), level: -1, started: false, act: 0, runAt: 0, pausePos: null, pts: [], seq: 0, lvT0: 0, bad: "", results: {}, denials: [], last: now(), endedAt: 0 };
    timedRuns.set(r.id, r);
    return ok({ run: r.id, token: r.token, seed: r.seed });
  }
  // what happens in the game, in order (seq): go (a level starts), spawn (back at the
  // start), cp (where the player is, about once a second), pause, resume, goal
  if (p0 === "/api/timed/ev") {
    const r = runFor(b, timedRuns);
    if (!r) return fail(404, "This game isn't counted any more.", { gone: true });
    const seq = Number(b.seq) || 0;
    if (seq <= r.seq) return ok(seq === r.seq && r.lastOut ? r.lastOut : { ok: true, late: true }); // (sent again, or overtaken)
    if (r.endedAt) return fail(409, "This game doesn't count any more.", { gone: true });
    if (over("tev", r.id, 60, 10000) || over("tevip", ip, 3000, 60000)) return fail(429, "Too fast.");
    const G = T.GAMES[r.game], t = now(), e = String(b.e || "");
    let a = activeMs(r, t);
    r.seq = seq; r.lastOut = null; r.last = t;
    if (r.game === "dash") return dashEvent(r, b, e, t, a, ok, fail);
    if (e === "go") {
      const lv = Number(b.level);
      if (!G.levels.includes(lv)) return fail(400, "No such level.");
      if (G.oneGo && (r.started || lv !== G.levels[0])) { r.endedAt = t; r.why = "started again"; return fail(409, "This go has started already.", { gone: true }); }
      r.started = true;
      r.level = lv; r.bad = ""; r.act = 0; r.lvT0 = 0; r.own = 0;
      r.runAt = b.paused ? 0 : t;
      r.pausePos = b.paused ? G.spawn() : null;
      r.pts = [[0, ...G.spawn()]];
      return ok({ ok: true, level: lv });
    }
    if (r.level === -1) return fail(409, "No level is going.", { level: -1 });
    if (e === "spawn") {
      if (G.restartOnSpawn) { r.act = 0; r.lvT0 = 0; r.own = 0; r.bad = ""; if (r.runAt) r.runAt = t; }
      if (!r.runAt) r.pausePos = G.spawn();
      r.pts = [[G.restartOnSpawn ? 0 : a, ...G.spawn()]];
      return ok({ ok: true });
    }
    const pos = T.posOf(b);
    if (!pos) return fail(400, "Where is that?");
    // [platformer] positions and times go by the game's own clock when it's believable
    const serverA = a;
    if (G.ownClock) {
      const g = T.ownClockMs(G, a, b.gameMs, t - (r.born || 0), r.own || 0);
      if (g !== null) { r.own = g; a = g; }
    }
    if (e === "cp") { timedStep(r, G, a, pos); return ok({ ok: true }); }
    if (e === "pause") {
      timedStep(r, G, a, pos);
      if (r.runAt) { r.act = serverA; r.runAt = 0; r.pausePos = pos; }
      return ok({ ok: true });
    }
    if (e === "resume") {
      timedStep(r, G, a, pos);
      if (!r.runAt) { r.runAt = t; r.pausePos = null; if (!r.bad) r.pts.push([a, pos[0], pos[1], pos[2]]); }
      return ok({ ok: true });
    }
    if (e !== "goal") return fail(400, "Unknown event.");
    const lv = Number(b.level);
    if (lv !== r.level) return fail(409, "Out of step.", { level: r.level });
    timedStep(r, G, a, pos);
    let ms = Math.round(a - r.lvT0);
    const board = G.board(lv);
    if (G.gameClock) ms = T.gameClockMs(ms, b.gameMs); // [2026-12-19] Funny Physics 3D: the game's timer, if it agrees
    const why = r.bad || (G.atGoal(lv, r.seed, pos) ? "" : "not at the goal") || (ms < T.minMs(r.game, lv, r.seed) ? "faster than the level allows" : "");
    const p = r.pid && DB.players.list[r.pid];
    if (why) {
      log("TIMED denied", r.game, r.id, "level", lv, why, ms + "ms");
      r.denials.push([board, ms, why]);
      deny(board, p, ms, why);
      r.level = -1;
      if (G.oneGo) { r.endedAt = t; r.why = "denied: " + why; }
      r.lastOut = { denied: true, why, level: lv, ms, gone: G.oneGo || undefined };
      return ok(r.lastOut);
    }
    r.results[board] = Math.min(r.results[board] || Infinity, ms);
    const out = { ok: true, level: lv, ms, counted: !!p };
    if (p) { out.recorded = record(board, p, ms); out.best = DB.boards[board][p.id][0]; }
    if (!G.oneGo) {
      r.level = -1;
      if (p && r.game === "gp") Object.assign(out, gpTotal(p));
    } else {
      const i = G.levels.indexOf(lv);
      if (i === G.levels.length - 1) {
        // the end of the go: its whole time (deaths included, pauses not)
        const total = Math.round(a);
        r.results[r.game + "-total"] = total;
        out.total = total;
        if (p) { out.totalRecorded = record(r.game + "-total", p, total); out.totalBest = DB.boards[r.game + "-total"][p.id][0]; }
        r.level = -1; r.endedAt = t; r.why = "won";
      } else {
        r.level = G.levels[i + 1]; r.lvT0 = a;
        r.pts = [[a, ...G.spawn()]];
      }
    }
    r.lastOut = out;
    return ok(out);
  }
  // after a level or a game: "set a username to put this on the leaderboard"
  if (p0 === "/api/timed/claim") {
    if (!me) return fail(401, "Set a name first.");
    const r = runFor(b, timedRuns);
    if (!r) return fail(404, "That game is too old to count now.");
    if (r.pid && r.pid !== me.id) return fail(409, "That game already counted for another name.");
    r.pid = me.id;
    if (r.game === "dash") return ok(dashClaim(r, me));
    const recorded = [];
    for (const [board, ms] of Object.entries(r.results)) if (record(board, me, ms)) recorded.push(board);
    for (const [board, ms, why] of r.denials) deny(board, me, ms, why);
    const out = { recorded };
    if (r.game === "gp") Object.assign(out, gpTotal(me));
    return ok(out);
  }
  // ---- DASH Parkour: a run's recording, and its review ----
  // the recording of a top-20 run (the server asked for it at the finish)
  if (p0 === "/api/dash/rec") {
    const r = runFor(b, timedRuns);
    if (!r || r.game !== "dash") return fail(404, "This game isn't counted any more.", { gone: true });
    const e = DB.review.list[String(b.id || "")];
    if (!e || e.run !== r.id) return fail(404, "Nothing is waiting for that.");
    if (e.rec) return ok({ ok: true, again: true });
    if (over("drec", ip, 60, 3600000)) return fail(429, "Too many recordings from here.");
    let buf;
    try { buf = Buffer.from(String(b.data || ""), "base64"); } catch (er) { buf = null; }
    if (!buf || buf.length < 10 || buf.length > REC_MAX) return fail(400, "That recording can't be kept.");
    fs.mkdirSync(RECS_DIR, { recursive: true, mode: 0o700 });
    fs.writeFileSync(recFile(e.id), buf, { mode: 0o600 });
    e.rec = true; e.z = !!b.z;
    save("review");
    reviewNotice(e);
    return ok({ ok: true });
  }
  // ---- Digits and Kineto ("dev") and the helpers they appoint, signed in to their D&K
  // accounts (no admin keys): the website's /admin page, and DASH ----
  const role = roleOf(me);
  const GONE = "That run has been dealt with already (or is too old).";
  const staffNo = (need) => (!me ? "Sign in to your D&K account first." : !role || (need === "dev" && role !== "dev") ? (need === "dev" ? "Only Digits and Kineto can do that." : "Only Digits, Kineto and their helpers can do that.") : "");
  const staffCheck = (need) => {
    const no = staffNo(need);
    if (no) return fail(me ? 403 : 401, no, { staff: false });
    if (over("staff", "p" + me.id, 240, 60000)) return fail(429, "Too fast. Wait a moment.");
    return null;
  };
  // [2026-12-08] a helper can't approve their own run (another helper, Digits or Kineto can)
  const ownRun = (e) => b.ok && e.pid === me.id && role !== "dev";
  const OWN_RUN = "You can't approve your own run. Another helper, Digits or Kineto can.";
  if (p0.startsWith("/api/admin/")) {
    const c = p0.slice(10); // "/me", "/pending"...
    if (c === "/me") return ok({ player: pub(me), role });
    // (helpers too: it ends by itself and can be switched off again)
    if (c === "/lockdown") {
      const no = staffCheck("");
      if (no !== null) return no;
      if (b.hours !== undefined) return ok(setLockdown({ hours: b.hours }, me.name));
      return ok(lockInfo());
    }
    // [2026-12-26] everything waiting for this staff member, in one list (the admin page's Tasks)
    if (c === "/tasks") {
      const no = staffCheck("");
      if (no !== null) return no;
      // (brief: what Code Lab's notifications need, without the pictures and texts)
      return ok({ role, tasks: (await staffTasks(me, role)).map(({ data, ...t }) => (b.brief ? t : { ...t, data })) });
    }
    // [2026-12-18] the admins' chat: Digits and Kineto, checked here. [2026-12-26] And the helpers,
    // who see what was said from when they were let in
    if (c === "/chat/send" || c === "/chat/poll" || c === "/chat/typing" || c === "/chat/pic") {
      const no = staffCheck();
      if (no !== null) return no;
      if (c === "/chat/typing") {
        ACHAT.type(me, b.on !== false);
        return ok({ ok: true });
      }
      if (c === "/chat/pic") {
        const data = ACHAT.pic(b.id, role !== "dev");
        return data ? ok({ pic: data }) : fail(404, "That picture is gone.");
      }
      if (c === "/chat/send") {
        if (b.pic && over("adminpic", "p" + me.id, 20, 600000)) return fail(429, "That's a lot of pictures. Wait a few minutes.");
        if (over("adminchat", "p" + me.id, 30, 10000)) return fail(429, "Slow down a little.");
        const [code, obj] = ACHAT.send(me, b.text, b.pic);
        return code === 200 ? ok(obj) : fail(code, obj.error);
      }
      return ok(await ACHAT.poll(me, b.after, Number(b.wait) || 0, role !== "dev", b.seen));
    }
    // [2026-12-18] who is being held off, how hard the site is being hit: Digits and Kineto
    if (c === "/guard") {
      const no = staffCheck("dev");
      if (no !== null) return no;
      if (b.unblock) { GUARD.unblock(String(b.unblock)); log("GUARD: let", String(b.unblock).slice(0, 60), "through again (by", me.name + ")"); }
      return ok(GUARD.state());
    }
    // [2026-12-16] Code Lab's reports (scores-lab.js): Digits and Kineto, and ([2026-12-19]) the helpers for what can be undone (scores-lab.js decides which)
    // [2026-12-20] reported messages: Digits and Kineto only
    if (c.startsWith("/social/")) {
      const no = staffCheck("dev");
      if (no !== null) return no;
      const [code, obj] = SOCIAL.admin(c.slice(7), b, me);
      return code === 200 ? ok(obj) : fail(code, obj.error);
    }
    if (c.startsWith("/lab/")) {
      const no = staffCheck("");
      if (no !== null) return no;
      const [code, obj] = await LAB.admin(c.slice(4), b, me, (id) => (DB.players.list[id] || {}).name || "", (name) => { const lc = String(name).replace(/^@/, "").trim().toLowerCase(); const p = Object.values(DB.players.list).find((x) => x.lc === lc); return p ? p.id : 0; }, role);
      return code === 200 ? ok(obj) : fail(code, obj.error || "That didn't work.", obj);
    }
    // ([2026-12-26] and Users, to read only: without emails, addresses or places, which the
    // site tells players only Digits and Kineto see)
    const reads = ["/players", "/player", "/banned", "/deleted", "/helpers", "/votes"].includes(c);
    const forHelpers = c === "/pending" || c === "/run" || c === "/review" || c === "/stats" || reads; // ([2026-12-09] /stats: only numbers)
    const no = staffCheck(forHelpers ? "" : "dev");
    if (no !== null) return no;
    if (c === "/pending") return ok({ games: pendingGroups(), role });
    if (c === "/run" || c === "/review") {
      const e = DB.review.list[String(b.id || "")];
      if (!e || !e.pid) return fail(404, GONE, { gone: true });
      if (c === "/review") return ownRun(e) ? fail(403, OWN_RUN, { own: true }) : ok(reviewDecide(e, !!b.ok, me.name));
      const v = { ...reviewView(e, !!b.nodata), ...reviewInfo(e), ...(e.pid === me.id && role !== "dev" ? { own: true } : {}) };
      return ok(v);
    }
    // the rest: the same commands as dk-scores on the Pi (Digits and Kineto only)
    const [code, obj] = await adminCmd(c, b, (k) => (b[k] === undefined ? null : String(b[k])), b.board !== undefined, me.name);
    return code === 200 ? ok(role === "dev" || !reads ? obj : helperView(c, obj)) : fail(code, obj.error || "That didn't work.", obj);
  }
  // DASH's review page: would the run be #1
  if (p0 === "/api/dash/review-info") {
    const no = staffCheck("");
    if (no !== null) return no;
    const e = DB.review.list[String(b.id || "")];
    if (!e || !e.pid) return fail(404, GONE, { gone: true });
    return ok(reviewInfo(e));
  }
  // [2026-12-09] /report NAME in DASH: the player's name and their chat lines go to Digits and
  // Kineto (the admin page's Reports, and a phone notice). [2026-12-10] Any signed-in player
  // can (it was helpers only): 5 an hour, and one player once every 30 minutes, so a phone
  // isn't flooded (helpers, Digits and Kineto: 20 an hour)
  if (p0 === "/api/report") {
    if (!me) return fail(401, "Sign in to your D&K account to report someone.");
    const staff = !staffNo("");
    const name = String(b.name || "").replace(/[<>"'&\u0000-\u001f]/g, "").trim().slice(0, 16); // ([2026-12-27] it shows on the admin page)
    if (!name) return fail(400, "Who? Type /report and the player's name.");
    if (name.toLowerCase() === me.lc) return fail(400, "That's you!");
    if (!staff && over("report1", "p" + me.id + ":" + name.toLowerCase(), 1, 1800000)) return ok({ ok: true, text: "You reported " + name + " a moment ago. Digits and Kineto will take a look." });
    if (over("report", "p" + me.id, staff ? 20 : 5, 3600000)) return fail(429, "That's a lot of reports. Wait a while.");
    // ([2026-12-15] the whole chat, everyone's lines in order: { n, x }; an older game sends
    // just the player's own lines, as text)
    const tx = (v) => String(v == null ? "" : v).replace(/[\u0000-\u001f]+/g, " ");
    const lines = (Array.isArray(b.lines) ? b.lines : []).slice(-60).map((x) => (x && typeof x === "object" ? { n: tx(x.n).slice(0, 16), x: tx(x.x).slice(0, 300) } : { n: name, x: tx(x).slice(0, 300) })).filter((x) => x.n && x.x);
    const p = findPlayer(name);
    const e = { id: crypto.randomBytes(9).toString("base64url"), at: now(), by: me.name, byRole: roleOf(me) || "player", name: p ? p.name : name, pid: p ? p.id : 0, lines, party: String(b.party || "").slice(0, 40), state: "open" };
    const theirs = lines.filter((x) => x.n.toLowerCase() === name.toLowerCase()).map((x) => x.x);
    DB.reports.list[e.id] = e;
    save("reports");
    log("REPORT", me.name, "reported", e.name, theirs.length + " of their lines in " + lines.length + " chat lines", e.id);
    notifySend("Report: " + e.name, me.name + " reported " + e.name + (theirs.length ? ":\n" + theirs.slice(-3).join("\n") : lines.length ? " (they wrote nothing in that chat)" : " (no chat lines)"), SITE.replace(/\/$/, "") + "/admin/?report=" + e.id, "warning");
    return ok({ ok: true, text: "Reported " + e.name + (lines.length ? " with the chat" : "") + ". Digits and Kineto will take a look." });
  }
  // [2026-12-12] /bugreport in DASH: a signed-in player's bug (a few a day), for the admin
  // page's Bugs tab. (Not bugs, or suggestions: the box warns that's a ban.)
  if (p0 === "/api/bug") {
    if (!me) return fail(401, "Sign in to your D&K account to report a bug.");
    const t = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0009\u000b-\u001f]+/g, " ").trim().slice(0, n);
    const text = t(b.text, 1000);
    if (text.length < 10) return fail(400, "Tell us a bit more: what happened, and where?");
    const staff = !staffNo("");
    if (over("bug", "p" + me.id, staff ? 30 : 3, 3600000) || (!staff && over("bugday", "p" + me.id, 8, 86400000))) return fail(429, "That's a lot of bug reports. Try again later.");
    const e = { id: crypto.randomBytes(9).toString("base64url"), at: now(), by: me.name, byRole: roleOf(me) || "player", pid: me.id, text, game: t(b.game, 20) || "dash", where: t(b.where, 200), ua: t(req.headers["user-agent"], 200), state: "open" };
    DB.bugs.list[e.id] = e;
    save("bugs");
    log("BUG", me.name, e.where, "|", text.replace(/\s+/g, " ").slice(0, 200));
    notifySend("Bug: " + me.name, text.slice(0, 300) + (e.where ? "\n(" + e.where + ")" : ""), SITE.replace(/\/$/, "") + "/admin/?bug=" + e.id, "beetle");
    return ok({ ok: true, text: "Thanks! Your bug report went to Digits and Kineto." });
  }
  // [2026-12-12] /tempban NAME SECONDS in DASH (Digits and Kineto)
  if (p0 === "/api/tempban") {
    const no = staffCheck("dev");
    if (no !== null) return no;
    const name = String(b.name || "").trim();
    const p = findPlayer(name);
    if (!p) return fail(404, "There's no D&K account called " + name + ".");
    const bad = tempBan(p, b.secs, me.name, [], b.why);
    if (bad) return fail(400, bad);
    return ok({ ok: true, text: tempBanText(p) });
  }
  // /banall in DASH (Digits and Kineto): { name } says who; { name, confirm: true } does it
  if (p0 === "/api/banall") {
    const no = staffCheck("dev");
    if (no !== null) return no;
    const p = findPlayer(String(b.name || "").trim());
    if (!p) return fail(404, "There's no D&K account called " + String(b.name || "").slice(0, 16) + ".");
    const r = banAll(p, me.name, b.why, b.confirm === true);
    if (r.error) return fail(403, r.error);
    return ok({ ok: true, ...r, text: banAllText(r, b.confirm === true) });
  }
  // /ban and /unban in DASH (Digits and Kineto)
  if (p0 === "/api/ban" || p0 === "/api/unban") {
    const no = staffCheck("dev");
    if (no !== null) return no;
    const name = String(b.name || "").trim();
    if (p0 === "/api/unban") { const lp = findPlayer(name), wasLock = !!lockLeft(lp); return ok({ ok: true, text: unbanName(name, me.name) ? (wasLock ? lp.name + "'s temp ban is over." : name + " can be used as a username again.") : name + " isn't banned." }); }
    const p = findPlayer(name);
    if (!p) return fail(404, "There's no D&K account called " + name + ".");
    const bad = banPlayer(p, me.name, [], b.why);
    if (bad) return fail(403, bad);
    return ok({ ok: true, text: "Banned " + p.name + ": their account and all its times are gone, and nobody can use that username again." });
  }
  // a password reset request: see it, or approve or deny it (Digits and Kineto)
  if (p0 === "/api/reset/info" || p0 === "/api/reset/decide") {
    const no = staffCheck("dev");
    if (no !== null) return no;
    const e = DB.resets.list[String(b.id || "")];
    if (!e || resetOld(e) || !DB.players.list[e.pid]) return fail(404, "That reset request is gone (too old, or the new password is already set).", { gone: true });
    if (p0 === "/api/reset/decide") resetDecide(e, !!b.ok, me.name);
    return ok(resetView(e));
  }
  // approve or deny a run (Digits, Kineto and the helpers)
  if (p0 === "/api/dash/review") {
    const no = staffCheck("");
    if (no !== null) return no;
    const e = DB.review.list[String(b.id || "")];
    if (!e || !e.pid) return fail(404, GONE, { gone: true });
    return ownRun(e) ? fail(403, OWN_RUN, { own: true }) : ok(reviewDecide(e, !!b.ok, me.name));
  }
  return fail(404, "Not found.");
}
const REC_MAX = 3 * 1024 * 1024;
// the games whose progress is kept with the name, and how long a save may be
const SAVE_GAMES = { dash: 65536, dash2: 65536, dash3: 65536, maze: 512, pol: 512, aero: 512, dkpe: 65536 }; // (dash, dash2, dash3: DASH's 3 save files; dkpe: the Platformer Engine's levels)
Object.setPrototypeOf(SAVE_GAMES, null);
const SAVE_MAX = 65536;
// [2026-12-26] what a helper is shown of the Users answers
function helperView(c, o) {
  if (c === "/player") { const { email, ips, geoDb, ...rest } = o; return rest; }
  if (c === "/banned") return { banned: o.banned.map(({ others, ipBanned, canBlock, ...x }) => x) };
  if (c === "/votes") return { programs: o.programs.map((g) => ({ ...g, voters: g.voters.map(({ group, ...v }) => v) })) };
  return o;
}
// [2026-12-26] the tasks waiting for a staff member: helpers get the runs (not their own) and Code
// Lab's queues; Digits and Kineto also get password resets and the chat, message and bug reports
// the order of the cards: reports about people first, documentation last; oldest first within each
const RANK = { staffchat: 1, message: 1, chat: 1, comment: 1, program: 1, subpost: 1, watch: 2, reset: 3, avatar: 4, asset: 4, bug: 5, contest: 6, run: 7, doc: 8 };
async function staffTasks(me, role) {
  const nameOf = (id) => (DB.players.list[id] || {}).name || "";
  const out = [];
  for (const g of pendingGroups()) for (const r of g.runs) {
    const e = DB.review.list[r.id];
    if (role !== "dev" && e.pid === me.id) continue;
    out.push({ kind: "run", id: r.id, at: r.at, title: r.what + " by " + r.name, data: { ...r, game: g.game } });
  }
  out.push(...(await LAB.tasks(me, nameOf, role)));
  // [2026-12-28] unread messages in the admins' chat
  const u = ACHAT.unread(me, role !== "dev");
  if (u.n) out.push({ kind: "staffchat", id: u.last, at: u.at, title: u.n + " unread message" + (u.n === 1 ? "" : "s") + " in the admin chat", data: { n: u.n } });
  if (role === "dev") {
    const cmd = (c) => adminCmd(c, {}, () => null, false, me.name)[1];
    for (const w of watchList()) if (WATCH.isNew(w.marks, watch.seen[w.id])) out.push({ kind: "watch", id: w.id, at: w.at, title: "Suspicious accounts: " + (w.accounts.slice(0, 3).map((a) => a.name).join(", ") || "sign-up bot"), data: w });
    for (const v of cmd("/resets").resets) if (v.state === "open") out.push({ kind: "reset", id: v.id, at: v.at, title: "Password reset: " + v.name, data: v });
    for (const v of cmd("/reports").reports) if (v.state === "open") out.push({ kind: "chat", id: v.id, at: v.at, title: "Chat report: " + v.name, data: v });
    for (const v of cmd("/bugs").bugs) if (v.state === "open") out.push({ kind: "bug", id: v.id, at: v.at, title: "Bug report from " + v.by, data: v });
    for (const v of SOCIAL.admin("/reports", {}, me)[1].open) out.push({ kind: "message", id: v.id, at: v.at, title: "Message report: " + v.of, data: v });
  }
  return out.map((t) => ({ ...t, id: String(t.id) })).sort((x, y) => (RANK[x.kind] || 9) - (RANK[y.kind] || 9) || x.at - y.at);
}
// [2026-12-26] Gautham_regional's bug report: every level's time beaten, no Parkour Master. Digits: give it.
for (const p of Object.values(DB.players.list)) if (p.lc === "gautham_regional" && !p.grant) {
  p.grant = ["parkourMaster"];
  p.got = [...new Set([...(p.got || []), "parkourMaster"])];
  save("players");
}
// [2026-12-26] the honeypot's catches and the suspicious-address warnings (scores-watch.js)
const WATCH = require("./scores-watch");
const WATCH_FILE = path.join(DATA_DIR, "watch.json");
const watch = readJson(WATCH_FILE, { hits: [], seen: {}, told: {} });
const watchSave = () => { try { fs.writeFileSync(WATCH_FILE, JSON.stringify(watch), { mode: 0o600 }); } catch (e) { log("watch: couldn't save:", e.message); } };
function watchHit(ip, kind) {
  watch.hits = watch.hits.filter((h) => now() - h.at < 86400000).slice(-500);
  watch.hits.push({ net: netKey(ip), kind, at: now() });
  watchSave();
}
let watchLast = { at: 0, list: [] };
function watchList(fresh) {
  if (!fresh && now() - watchLast.at < 60000) return watchLast.list;
  watchLast = {
    at: now(),
    list: WATCH.find({
      now: now(), netKey, accounts: Object.values(DB.players.list).filter((p) => !p.dev), banned: Object.values(DB.banned.names),
      votes: LAB.votes(), programs: Object.values(LAB.index().programs), comments: LAB.recentComments(now() - 7 * 86400000), hits: watch.hits
    })
  };
  return watchLast.list;
}
function watchTell() {
  let changed = false;
  for (const w of watchList(true)) {
    if (!WATCH.isNew(w.marks, watch.seen[w.id]) || !WATCH.isNew(w.marks, watch.told[w.id])) continue;
    watch.told[w.id] = w.marks;
    changed = true;
    const names = w.accounts.slice(0, 4).map((a) => a.name).join(", ") || "no accounts yet";
    notifySend("Suspicious accounts", names + ": " + w.why[0], SITE.replace(/\/$/, "") + "/admin/?task=watch:" + w.id, "warning");
  }
  if (changed) watchSave();
}
setInterval(() => { try { watchTell(); } catch (e) { log("watch: check failed:", e.message); } }, 5 * 60000).unref();
// what a reviewer sees beside a run: would it be #1
function lastOnline(p) {
  let t = 0;
  for (const d of Object.values(p.seen || {})) if (d.last > t) t = d.last;
  for (const x of p.ips || []) if (x.last > t) t = x.last;
  return t || p.at;
}
function reviewInfo(e) {
  const p = DB.players.list[e.pid];
  const first = ranked(e.board, null).filter((r) => !p || r.id !== p.id)[0];
  return { first: !first || e.ms < first.s };
}
// the runs waiting for review, by game: the game with the most first, each game's oldest
// run first (only runs whose recording arrived: there's nothing to watch before)
function pendingGroups() {
  const g = {};
  for (const e of Object.values(DB.review.list)) {
    if (!e.pid || !e.rec) continue;
    const game = (BOARDS[e.board] && BOARDS[e.board].game) || "Other";
    const p = DB.players.list[e.pid] || {};
    (g[game] = g[game] || []).push({ id: e.id, board: e.board, what: BOARDS[e.board] ? BOARDS[e.board].what : e.board, name: p.name || "?", ms: e.ms, at: e.at });
  }
  return Object.entries(g).map(([game, list]) => ({ game, runs: list.sort((x, y) => x.at - y.at) })).sort((x, y) => y.runs.length - x.runs.length || x.runs[0].at - y.runs[0].at);
}
// a run to watch (the review link): who, what, and the recording
function reviewView(e, nodata) {
  const p = DB.players.list[e.pid];
  const cur = p && DB.boards[e.board] && DB.boards[e.board][p.id];
  let data = null;
  if (e.rec && !nodata) { try { data = fs.readFileSync(recFile(e.id)).toString("base64"); } catch (er) {} }
  const top = ranked(e.board, null).slice(0, 20).map((x) => ({ name: x.name, s: x.s }));
  return { id: e.id, board: e.board, what: BOARDS[e.board] && BOARDS[e.board].what, level: Number(e.board.slice(5)) - 1, name: p ? p.name : null, won: !!(p && p.dashWon), ms: e.ms, gt: e.gt, mode: e.mode, lag: e.lag || 0, at: e.at, best: cur ? cur[0] : null, top, data, z: !!e.z };
}

// ---------------- DASH Parkour runs ----------------
// The ticket covers a visit (any number of levels). Events, in order: go (a level starts:
// level 0-15, paused, w: the save says the game is beaten), pause / resume (the game's run
// clock stopped / runs again; why: menu, dead, light, hold, scene, hidden), cp (where Dash
// is, about once a second), touch (a checkpoint, i), launch (on a launcher, i), spawn (back
// at the start or a checkpoint), stage (X-4: s = 1, 2, "v" the vortex, 3 the chase), goal.
// Every event but go carries Dash's position: x, y.
const dashPos = (b) => { const x = Number(b.x), y = Number(b.y); return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) < 1e6 && Math.abs(y) < 1e6 ? [x, y] : null; };
function dashWon(r, b) {
  if (!b.w) return;
  r.won = true;
  const p = r.pid && DB.players.list[r.pid];
  if (p) markWon(p);
}
function markWon(p) {
  if (p.dashWon) return;
  p.dashWon = now(); save("players"); log("beat DASH Parkour:", p.name);
  for (const e of Object.values(DB.review.list)) if (e.pid === p.id) reviewNotice(e); // (their runs waiting)
}
// [2026-12-08] A level's time is the game's own clock (gt: 60ths of a second, shown in
// hundredths rounded down, like the game shows it). The server's clock only checks it: the
// server starts when "go" arrives and stops when "goal" arrives, and the game's events go one
// at a time, so a slow or backed-up connection moved its time by up to seconds either way
// (a 19.08 s run came out 16.06 s; a race was lost by 0.05 s the game didn't see). The game's
// time is used unless it says the level took much less time than the server saw (by over a
// second and 5%): then the server's time is the one that counts.
const DASH_GT_SLACK_MS = 1000, DASH_GT_SLACK = 0.05;
function dashMs(gt, serverMs) {
  const f = Number(gt), server = Math.round(serverMs);
  if (!(Number.isFinite(f) && f > 0)) return server;
  const game = Math.floor((f * 100) / 60 + 1e-6) * 10;
  return game >= server - DASH_GT_SLACK_MS - server * DASH_GT_SLACK ? game : server;
}
// (once: the runs already waiting for review get the game's time too; one that is then no
// faster than the player's best on the board isn't a record, and goes)
function retimeReviews() {
  let n = 0, gone = 0;
  for (const e of Object.values(DB.review.list)) {
    if (e.gtv || !e.gt) continue;
    e.gtv = 1;
    const ms = dashMs(e.gt, e.ms);
    if (ms === e.ms) continue;
    n++;
    const cur = e.pid && DB.boards[e.board] && DB.boards[e.board][e.pid];
    if (cur && ms >= cur[0]) { dropReview(e); gone++; continue; }
    e.ms = ms;
  }
  save("review");
  if (n) log("DASH runs waiting for review re-timed by the game's clock:", n, gone ? "(" + gone + " no longer a best, taken off)" : "");
}
retimeReviews();
// [2026-12-09] DASH times set before the game's clock timed runs (live Dec 9 03:15:50 UTC)
// could be shorter than the run really took: once, each gets 0.5 s added (1.5 s on the
// boss levels, 1-4 2-4 3-4 X-4), instead of wiping the boards. The added amount is kept
// as the entry's third item; the boards as they were go to boards.before-nerf.json.
const DASH_CLOCK_LIVE = Date.UTC(2026, 11, 9, 3, 15, 50);
const DASH_NERF_DONE = path.join(DATA_DIR, "dash-nerf-20261209.done");
function nerfOldDash() {
  if (fs.existsSync(DASH_NERF_DONE)) return 0;
  try { writeJson(path.join(DATA_DIR, "boards.before-nerf.json"), DB.boards); } catch (e) { log("nerf: backup failed, not done:", e.message); return 0; }
  let n = 0;
  for (let i = 1; i <= 16; i++) {
    const b = DB.boards["dash-" + i];
    if (!b) continue;
    const add = i % 4 === 0 ? 1500 : 500;
    for (const id of Object.keys(b)) {
      const e = b[id];
      if (!(e[1] < DASH_CLOCK_LIVE) || e[2]) continue;
      e[0] += add;
      e[2] = add;
      n++;
    }
  }
  save("boards");
  flush();
  fs.writeFileSync(DASH_NERF_DONE, new Date().toISOString() + " " + n + "\n", { mode: 0o600 });
  log("DASH times set before the game's clock:", n, "got 0.5 s (boss levels 1.5 s) added");
  return n;
}
nerfOldDash();
// [2026-12-09] the steady check: the game's clock against the server's. Each check-in (cp,
// about once a second) and the finish carry the game's clock (gt, in 60ths of a second).
// Within a stretch of play (from a resume to the next pause) both clocks run together:
// server time - game time stays the same, except that a check-in can arrive late (the
// network, or one waiting behind another), which only ever adds. So the smallest of the
// first few against the smallest of the last few is how far the game's clock fell behind
// (a slowed or stopped game: the time it shows is shorter than the run took). More than
// DASH_LAG_MS over the level: the time goes to Digits and Kineto to watch, with a note.
const DASH_LAG_MS = 400, DASH_LAG_K = 5;
function lagAdd(r, t, gt) {
  const f = Number(gt);
  if (!r.runAt || !Number.isFinite(f) || f < 0) return;
  const o = t - (f * 1000) / 60;
  const st = r.lagSt || (r.lagSt = { first: [], last: [] });
  if (st.first.length < DASH_LAG_K) st.first.push(o);
  st.last.push(o);
  if (st.last.length > DASH_LAG_K) st.last.shift();
}
function lagEnd(r) {
  const st = r.lagSt;
  r.lagSt = null;
  if (!st || st.first.length < 2) return;
  r.lag = (r.lag || 0) + Math.max(0, Math.min(...st.last) - Math.min(...st.first));
}
function dashEvent(r, b, e, t, a, ok, fail) {
  if (e === "go") {
    const lv = Number(b.level);
    if (!(Number.isInteger(lv) && lv >= 0 && lv < 16)) return fail(400, "No such level.");
    r.level = lv; r.act = 0; r.lvT0 = 0; r.lag = 0; r.lagSt = null;
    r.runAt = b.paused ? 0 : t;
    r.d = D.start(lv, t);
    r.mode = String(b.mode || "").slice(0, 10);
    dashWon(r, b);
    return ok({ ok: true, level: lv });
  }
  if (r.level === -1 || !r.d) return fail(409, "No level is going.", { level: -1 });
  const pos = dashPos(b);
  if (!pos) return fail(400, "Where is that?");
  if (e === "pause") { lagAdd(r, t, b.gt); lagEnd(r); if (r.runAt) { r.act = a; r.runAt = 0; } D.event(r.d, "pause", b, t, pos[0], pos[1]); return ok({ ok: true }); }
  if (e === "resume") { if (!r.runAt) r.runAt = t; lagEnd(r); lagAdd(r, t, b.gt); D.event(r.d, "resume", b, t, pos[0], pos[1]); return ok({ ok: true }); }
  if (e !== "goal") {
    if (!["cp", "touch", "launch", "spawn", "stage", "cut"].includes(e)) return fail(400, "Unknown event.");
    if (e === "cp") lagAdd(r, t, b.gt);
    D.event(r.d, e, b, t, pos[0], pos[1]);
    return ok({ ok: true });
  }
  const lv = Number(b.level);
  if (lv !== r.level) return fail(409, "Out of step.", { level: r.level });
  D.step(r.d, t, pos[0], pos[1]);
  dashWon(r, b);
  lagAdd(r, t, b.gt);
  lagEnd(r);
  const lag = Math.round(r.lag || 0);
  r.lag = 0;
  const ms = dashMs(b.gt, a), board = "dash-" + (lv + 1);
  if (ms !== Math.round(a)) log("DASH time", r.id, "level", lv + 1, ms + "ms by the game's clock (the server's", Math.round(a) + "ms)");
  const p = r.pid && DB.players.list[r.pid];
  // [2026-12-10] Digitsofpi or Kineto used admin tools that help (fly, noclip, invincible...,
  // or the orbital cannon on a boss) in this level: they were testing, so it doesn't count
  const adm = String(b.adm || "").split(",").map((x) => x.replace(/[^a-z]/g, "")).filter(Boolean).slice(0, 12);
  const admWhy = adm.length && p && roleOf(p) === "dev" ? "admin tools used (" + adm.join(", ") + ")" : "";
  const why = r.d.bad || (D.atGoal(lv, r.d.stage, pos[0], pos[1]) ? "" : "not at the finish") || (ms < D.minMs(lv) ? "faster than the level allows" : "") || admWhy;
  r.level = -1;
  const gt = Math.round(Number(b.gt) || 0);
  if (why) {
    log("DASH denied", r.id, BOARDS[board].what, why, ms + "ms (the game said " + Math.round((gt * 1000) / 60) + ")");
    r.denials.push([board, ms, why]);
    deny(board, p, ms, why);
    r.lastOut = { denied: true, why, level: lv, ms };
    return ok(r.lastOut);
  }
  r.results[board] = Math.min(r.results[board] || Infinity, ms);
  const out = { ok: true, level: lv, ms, counted: !!p };
  const info = { run: r.id, gt, mode: r.mode };
  if (lag > DASH_LAG_MS) { info.lag = lag; log("DASH steady check:", r.id, BOARDS[board].what, "the game's clock fell", lag + "ms behind the server's: to review"); }
  if (p) {
    const res = dashTime(board, p, ms, null, info);
    out.recorded = res.recorded;
    if (res.pending) { out.pending = true; out.pendingMs = res.entry.ms; if (res.entry.run === r.id && !res.entry.rec) out.rec = res.entry.id; }
    if (DB.boards[board] && DB.boards[board][p.id]) out.best = DB.boards[board][p.id][0];
  } else if (dashTop20(board, ms, null) || info.lag) {
    // (a top-20 time before a name is set: its recording is kept until the go is claimed)
    const held = r.held && r.held[board] && DB.review.list[r.held[board]];
    if (!held || ms < held.ms) {
      if (held) dropReview(held);
      const ent = { id: crypto.randomBytes(12).toString("base64url"), board, ms, at: now(), pid: 0, rec: false, z: false, ...info };
      DB.review.list[ent.id] = ent;
      save("review");
      (r.held = r.held || {})[board] = ent.id;
      out.rec = ent.id;
    }
  }
  r.lastOut = out;
  return ok(out);
}
// after levels played with no name: "set a username to put this on the leaderboard"
function dashClaim(r, me) {
  if (r.won) dashWon(r, { w: 1 });
  const recorded = [], pending = [];
  for (const [board, ms] of Object.entries(r.results)) {
    const held = r.held && r.held[board] && DB.review.list[r.held[board]];
    const res = dashTime(board, me, held && held.ms === ms ? held.ms : ms, held && held.ms === ms ? held : null, { run: r.id, mode: r.mode });
    if (res.recorded) recorded.push(board);
    if (res.pending) pending.push(board);
  }
  for (const [board, ms, why] of r.denials) deny(board, me, ms, why);
  return { recorded, pending };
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
function findPlayer(name) { const id = idOfName(String(name || "").toLowerCase()); return id ? DB.players.list[id] : null; }
// the admin commands: dk-scores on the Pi (the admin port), and Digits and Kineto on the
// website's /admin page (signed in to their accounts). a: "/status"...; b: what was sent;
// [2026-12-10] accounts used on a day (key k): the different accounts that played any game
// signed in (every game checks in while it's played, under the account)
function usedOn(k) {
  const ids = new Set();
  for (const g of Object.keys(GAME_NAMES)) for (const [id, r] of Object.entries((DB.play[g] || { p: {} }).p)) if (r.d && r.d[k] > 0) ids.add(id);
  return ids.size;
}
// [2026-12-12] the last 7 days' counts kept in daily.json (hourly, and with the Stats tab), so
// they're still there once play.json has let those days go
function usedSnap(t) {
  let ch = false;
  for (let i = 0; i < 7; i++) {
    const k = dayKey(t - i * 86400000), n = usedOn(k);
    if (DB.daily.used[k] !== n && (n || DB.daily.used[k] !== undefined)) { DB.daily.used[k] = n; ch = true; }
  }
  for (const k of Object.keys(DB.daily.used)) if (t - new Date(k + "T12:00:00").getTime() > 400 * 86400000) { delete DB.daily.used[k]; ch = true; }
  if (ch) save("daily");
}
setInterval(() => usedSnap(now()), 3600000).unref();
// [2026-12-21] DASH's holiday event: each account counts once, and each device that was never
// signed in counts once. people: how many started it (sent anything); avg: presents per person;
// won: how many found all 20 (Santa Dash); found: how many people have each count (0-20)
function holidayStats() {
  const H = DB.holiday, mine = Object.entries(H.p).filter(([id]) => DB.players.list[id]).map(([, r]) => r), recs = mine.concat(Object.values(H.dev));
  const found = Array(21).fill(0);
  let sum = 0;
  for (const r of recs) { sum += r.f; found[r.f]++; }
  return { people: recs.length, accounts: mine.length, devices: Object.keys(H.dev).length, avg: recs.length ? Math.round((sum / recs.length) * 10) / 10 : 0, won: recs.filter((r) => r.w).length, found };
}
// q(name): a search parameter; post: sent with POST; by: who, for the log. Gives [code, obj].
function adminCmd(a, b, q, post, by) {
  const R = (code, obj) => [code, obj];
  if (a === "/status") {
    return R(200, { pending: Object.values(DB.review.list).filter((e) => e.pid).length, players: Object.keys(DB.players.list).length, hidden: Object.values(DB.players.list).filter((p) => p.hide).length, runs: runs.size, mazeRuns: mazeRuns.size, timedRuns: timedRuns.size, playDevices: Object.keys(playOf("dash").dev).length, boards: Object.fromEntries(Object.keys(BOARDS).map((k) => [k, Object.keys(BOARDS[k].rows ? BOARDS[k].rows() : DB.boards[k] || {}).length])) });
  }
  // [2026-12-09] the Stats tab (helpers too): only counts, no names or addresses
  if (a === "/stats") {
    const t = now(), list = Object.values(DB.players.list);
    const days = [];
    // [2026-12-10] accounts used that day: the different accounts that played any game signed in
    // (every game checks in while it's played, under the account)
    // ([2026-12-12] the last 7 days are counted now; older days from daily.json, as play.json
    // keeps each player's days for only PLAY_DAYS days)
    usedSnap(t);
    for (let i = 13; i >= 0; i--) {
      const k = dayKey(t - i * 86400000);
      days.push({ day: k, accounts: list.filter((p) => dayKey(p.at) === k).length, used: i < 7 ? usedOn(k) : DB.daily.used[k] });
    }
    const games = Object.keys(GAME_NAMES).map((g) => {
      const G = DB.play[g] || { p: {} }, recs = Object.values(G.p), d7 = new Set(Array.from({ length: 7 }, (_, i) => dayKey(t - i * 86400000)));
      let all = 0, week = 0, players7 = 0;
      for (const r of recs) {
        all += r.all;
        let w = 0;
        for (const [k, ms] of Object.entries(r.d)) if (d7.has(k)) w += ms;
        week += w;
        if (w >= 60000) players7++;
      }
      const deaths = DB.play[g + ":deaths"] || { p: {} }, dAll = Object.values(deaths.p).reduce((x, r) => x + r.all, 0);
      return { game: g, name: GAME_NAMES[g], playMs: all, play7Ms: week, players: recs.filter((r) => r.all >= 60000).length, players7, deaths: dAll };
    });
    const boards = Object.keys(BOARDS).filter((k) => !BOARDS[k].dur && !BOARDS[k].count).map((k) => ({ board: k, game: BOARDS[k].game, what: BOARDS[k].what, n: Object.keys(BOARDS[k].rows ? BOARDS[k].rows() : DB.boards[k] || {}).length })).filter((x) => x.n);
    return R(200, {
      accounts: list.length, withEmail: list.filter((p) => p.email).length, beatDash: list.filter((p) => p.dashWon).length, helpers: list.filter((p) => p.helper).length, hidden: list.filter((p) => p.hide).length,
      banned: Object.keys(DB.banned.names).length, tempBanned: list.filter((p) => lockLeft(p)).length, bugsOpen: Object.values(DB.bugs.list).filter((e) => e.state === "open").length, waiting: Object.values(DB.review.list).filter((e) => e.pid).length, reportsOpen: Object.values(DB.reports.list).filter((e) => e.state === "open").length,
      going: { wumpus: runs.size, maze: mazeRuns.size, timed: timedRuns.size }, days, games, boards, oops: OOPS.length, holiday: holidayStats()
    });
  }
  if (a === "/holiday") return R(200, holidayStats());
  if (a === "/board") {
    const board = String(q("b") || "wumpus");
    if (!BOARDS[board]) return R(404, { error: "No such board: " + Object.keys(BOARDS).join(", ") });
    return R(200, { time: !!BOARDS[board].time, dur: !!BOARDS[board].dur, rows: ranked(board, null, true).slice(0, 100).map((r) => ({ name: r.name, s: r.s, at: r.at, hide: !!r.hide })) });
  }
  if (a === "/pending") {
    return R(200, { runs: Object.values(DB.review.list).filter((e) => e.pid).sort((x, y) => x.at - y.at).map((e) => ({ id: e.id, board: e.board, what: BOARDS[e.board] && BOARDS[e.board].what, name: (DB.players.list[e.pid] || {}).name, won: !!(DB.players.list[e.pid] || {}).dashWon, ms: e.ms, at: e.at, rec: !!e.rec, link: reviewLink(e) })) });
  }
  if (a === "/review") {
    const e = DB.review.list[String(b.id || "")];
    if (!e || !e.pid) return R(404, { error: "No run waiting with that id." });
    return R(200, { ok: true, ...reviewDecide(e, !!b.ok, by) });
  }
  if (a === "/resets") {
    return R(200, { resets: Object.values(DB.resets.list).filter((e) => !resetOld(e) && DB.players.list[e.pid]).sort((x, y) => x.at - y.at).map(resetView).map((v) => ({ ...v, link: resetLink(v) })) });
  }
  if (a === "/reset") {
    const e = DB.resets.list[String(b.id || "")];
    if (!e || resetOld(e) || !DB.players.list[e.pid]) return R(404, { error: "No reset request with that id." });
    if (e.state !== "open") return R(409, { error: "Already " + e.state + (e.by ? " by " + e.by : "") + "." });
    resetDecide(e, !!b.ok, by);
    return R(200, { ok: true, state: e.state, name: DB.players.list[e.pid].name });
  }
  if (a === "/players") {
    const qq = String(q("q") || b.q || "").toLowerCase();
    const made = {};
    for (const m of Object.values(LAB.index().programs)) made[m.by] = (made[m.by] || 0) + 1;
    return R(200, { players: Object.values(DB.players.list).filter((p) => !qq || p.lc.includes(qq)).sort((x, y) => y.at - x.at).slice(0, 200).map((p) => ({ name: p.name, at: p.at, last: lastOnline(p), online: !!PROFILE.online(p.id), programs: made[p.id] || 0, pass: !!(p.pass || p.adminPass), hide: !!p.hide, devices: (p.keys || []).length, role: roleOf(p), won: !!p.dashWon, locked: lockLeft(p) ? p.lock.until : 0 })) });
  }
  // the helpers: list, or appoint / remove one ({ name, on })
  if (a === "/helpers") return R(200, { helpers: Object.values(DB.players.list).filter((p) => p.helper).map((p) => ({ name: p.name, since: p.helper })) });
  if (a === "/helper") {
    const p = findPlayer(b.name);
    if (!p) return R(404, { error: "There's no D&K account called " + String(b.name || "").slice(0, 16) + "." });
    if (roleOf(p) === "dev") return R(400, { error: p.name + " is a developer already." });
    if (b.on) p.helper = p.helper || now(); else delete p.helper;
    save("players");
    log("ADMIN", by, b.on ? "made a helper:" : "took helper away from", p.name);
    return R(200, { ok: true, text: b.on ? p.name + " is a helper now." : p.name + " isn't a helper any more." });
  }
  if (a === "/wipe") {
    if (b.sure !== "WIPE") return R(400, { error: "Send sure: WIPE." });
    return R(200, { ok: true, n: wipeBoards(by) });
  }
  // [2026-12-08] take the "Denied" notes off now (everyone's, or one player's with name)
  if (a === "/undeny") {
    let n = 0;
    const who = b.name ? findPlayer(b.name) : null;
    if (b.name && !who) return R(404, { error: "No player called " + b.name });
    for (const board of Object.keys(DB.denied)) {
      for (const id of Object.keys(DB.denied[board])) if (!who || Number(id) === who.id) { delete DB.denied[board][id]; n++; }
      if (!Object.keys(DB.denied[board]).length) delete DB.denied[board];
    }
    save("denied");
    log("ADMIN cleared", n, "Denied notes", who ? "of " + who.name : "", "(" + by + ")");
    return R(200, { ok: true, n });
  }
  if (a === "/unban") return R(200, { ok: true, was: unbanName(b.name, by) });
  if (a === "/unblock") return R(200, { ok: true, removed: unblockName(b.name, by) });
  // [2026-12-14] deleted accounts (their 30 days), and putting one back
  if (a === "/deleted") return R(200, { deleted: Object.values(DB.deleted.list).sort((x, y) => y.at - x.at).map((e) => ({ name: e.name, at: e.at, until: e.until, by: e.by })) });
  if (a === "/undelete") {
    const r = undeleteAccount(b.name, by);
    return r.error ? R(404, { error: r.error }) : R(200, { ok: true, name: r.name, text: r.name + "'s account is back, with its scores and progress. They sign in again with their password." });
  }
  // [2026-12-25] who voted for someone's programs, by the username on the programs, so it still
  // works after a ban. No addresses are sent: voters that used the same one get the same group number
  if (a === "/votes") {
    const lc = String(b.name || "").replace(/^@/, "").trim().toLowerCase(), acc = findPlayer(lc);
    const mine = Object.values(LAB.index().programs).filter((m) => (acc && m.by === acc.id) || String(m.name || "").toLowerCase() === lc);
    const V = LAB.votes(), ids = [...new Set(mine.flatMap((m) => Object.keys(V[m.id] || {})))];
    const byIp = new Map();
    for (const id of ids) for (const k of new Set(((DB.players.list[id] || {}).ips || []).map((x) => netKey(x.ip)))) { if (!byIp.has(k)) byIp.set(k, []); byIp.get(k).push(id); }
    const group = {};
    let n = 0;
    for (const same of [...byIp.values()].filter((x) => x.length > 1).sort((x, y) => y.length - x.length)) {
      const g = same.map((id) => group[id]).find(Boolean) || ++n;
      for (const id of same) group[id] = group[id] || g;
    }
    const voter = (id, at) => { const p = DB.players.list[id]; return p ? { name: p.name, joined: p.at, voted: at, devices: (p.keys || []).length, ...(group[id] ? { group: group[id] } : {}) } : { name: "(account gone)", voted: at }; };
    return R(200, { programs: mine.filter((m) => V[m.id]).map((m) => ({ id: m.id, title: m.title, voters: Object.entries(V[m.id]).sort((x, y) => x[1] - y[1]).map(([id, at]) => voter(id, at)) })) });
  }
  // [2026-12-09] one account in full (the Players tab): its addresses (where, and which other
  // accounts used them), email, playtime by game
  if (a === "/player") {
    const p = findPlayer(b.name);
    if (!p) return R(404, { error: "There's no D&K account called " + String(b.name || "").slice(0, 16) + "." });
    const own = ipOwners();
    const ips = (p.ips || []).slice().reverse().map((x) => ({ ...x, geo: geoOf(x.ip), others: (own.get(x.ip) || []).filter((o) => o.id !== p.id).map((o) => o.name) }));
    const games = Object.keys(GAME_NAMES).map((g) => { const r = playOf(g).p[p.id]; return { game: g, name: GAME_NAMES[g], ms: r ? r.all : 0, last: r ? r.at : 0 }; }).filter((x) => x.ms > 0).sort((x, y) => y.ms - x.ms);
    // ([2026-12-09] each of their scores, for Remove on the admin page's Players tab)
    const scores = [];
    for (const k of Object.keys(DB.boards)) {
      const e = DB.boards[k][p.id], B = BOARDS[k];
      if (e && B && !B.rows) scores.push({ board: k, game: B.game, what: B.what, s: e[0], at: e[1], time: !!B.time, dur: !!B.dur, wave: !!B.wave });
    }
    const votes = LAB.votes();
    const programs = Object.values(LAB.index().programs).filter((m) => m.by === p.id).map((m) => ({ id: m.id, title: m.title, hidden: !!(m.hidden || m.mod), votes: Object.keys(votes[m.id] || {}).length })).sort((x, y) => y.votes - x.votes).slice(0, 200);
    return R(200, { last: lastOnline(p), online: !!PROFILE.online(p.id), programs, name: p.name, email: p.email || "", at: p.at, role: roleOf(p), locked: lockLeft(p) ? p.lock.until : 0, hide: !!p.hide, won: !!p.dashWon, devices: (p.keys || []).length, ips, games, playMs: games.reduce((t, x) => t + x.ms, 0), boards: scores.length, scores, geoDb: GEO.info() });
  }
  // the map: where the accounts are (each address's place, counted once per account), and
  // the addresses several accounts used
  if (a === "/geo") {
    const own = ipOwners(), places = new Map(), shared = [];
    for (const [ip, ps] of own) {
      const g = geoOf(ip);
      if (ps.length > 1) shared.push({ ip, names: ps.map((x) => x.name), geo: g });
      if (!g || g.lat == null) continue;
      const k = g.lat + "," + g.lon;
      const pl = places.get(k) || { lat: g.lat, lon: g.lon, city: g.city, region: g.region, country: g.country, ids: new Set() };
      for (const x of ps) pl.ids.add(x.id);
      places.set(k, pl);
    }
    const out = [...places.values()].map(({ ids, ...x }) => ({ ...x, n: ids.size, names: [...ids].slice(0, 12).map((id) => DB.players.list[id].name) })).sort((x, y) => y.n - x.n);
    shared.sort((x, y) => y.names.length - x.names.length);
    const withIp = Object.values(DB.players.list).filter((p) => p.ips && p.ips.length).length;
    // ([2026-12-27] the accounts that share an email: names only, never the address. Deleted ones
    // too, for their 30 days; a banned account keeps no email. /geo is Digits and Kineto only)
    const byEmail = new Map();
    const addEmail = (pl, gone) => { if (!pl || !pl.email) return; if (!byEmail.has(pl.email)) byEmail.set(pl.email, []); byEmail.get(pl.email).push({ name: pl.name, ...(gone ? { deleted: true } : {}) }); };
    for (const pl of Object.values(DB.players.list)) addEmail(pl);
    for (const e of Object.values(DB.deleted.list)) addEmail(e.player, true);
    const emails = [...byEmail.values()].filter((x) => x.length > 1).sort((x, y) => y.length - x.length);
    return R(200, { places: out, shared: shared.slice(0, 50), emails, accounts: withIp, geoDb: GEO.info() });
  }
  // [2026-12-09] the reports: open ones first, then the last 30 days' decided ones
  if (a === "/reports") {
    const all = Object.values(DB.reports.list).sort((x, y) => (x.state === "open" ? 0 : 1) - (y.state === "open" ? 0 : 1) || y.at - x.at);
    return R(200, { reports: all.slice(0, 100).map((e) => ({ ...e, account: !!(e.pid && DB.players.list[e.pid]) })) });
  }
  if (a === "/report") {
    const e = DB.reports.list[String(b.id || "")];
    if (!e) return R(404, { error: "That report is gone." });
    if (e.state !== "open") return R(409, { error: "Already " + e.state + (e.decidedBy ? " by " + e.decidedBy : "") + "." });
    let text = "Dismissed.";
    // ([2026-12-15] flag: the numbers of the player's own lines Digits or Kineto marked; the
    // ban box shows them to the player, as typed)
    const flag = (Array.isArray(b.flag) ? b.flag : []).map(Number).filter((i, j, a) => Number.isInteger(i) && e.lines[i] && a.indexOf(i) === j && (typeof e.lines[i] === "string" || String(e.lines[i].n).toLowerCase() === e.name.toLowerCase())).sort((x, y) => x - y);
    const msgs = (b.tempban || b.ban) ? flag.map((i) => (typeof e.lines[i] === "string" ? e.lines[i] : e.lines[i].x)) : [];
    // ([2026-12-12] tempban: seconds, a temp ban instead; the report is kept as "temp banned")
    if (b.tempban) {
      const p = e.pid && DB.players.list[e.pid];
      if (!p) return R(404, { error: e.name + " has no D&K account to ban (kick them from the party instead)." });
      const bad = tempBan(p, b.tempban, by, msgs, b.why);
      if (bad) return R(400, { error: bad });
      text = tempBanText(p);
    } else if (b.ban) {
      const p = e.pid && DB.players.list[e.pid];
      if (p) {
        const bad = banPlayer(p, by, msgs, b.why);
        if (bad) return R(403, { error: bad });
        text = "Banned " + p.name + ": their account and all its times are gone, and nobody can use that username again.";
      } else text = e.name + " has no D&K account to ban (kick them from the party instead).";
    }
    e.state = b.tempban ? "temp banned" : b.ban ? "banned" : "dismissed";
    if (msgs.length) e.flag = flag;
    e.decidedBy = by;
    e.decidedAt = now();
    save("reports");
    log("ADMIN", by, e.state, "report", e.id, "on", e.name);
    return R(200, { ok: true, text });
  }
  // [2026-12-12] the bug reports (/bugreport in DASH): open ones first; mark one fixed or
  // not a bug (state "fixed" | "notbug"), or back to open
  if (a === "/bugs") {
    const all = Object.values(DB.bugs.list).sort((x, y) => (x.state === "open" ? 0 : 1) - (y.state === "open" ? 0 : 1) || y.at - x.at);
    return R(200, { bugs: all.slice(0, 200).map((e) => ({ ...e, account: !!(e.pid && DB.players.list[e.pid]) })) });
  }
  // [2026-12-26] Dismiss on a "Suspicious accounts" card: what it showed is seen, and it
  // stays away until something new turns up
  if (a === "/watch") {
    const w = watchList(true).find((x) => x.id === b.id);
    if (w) { watch.seen[w.id] = [...new Set([...(watch.seen[w.id] || []), ...w.marks])]; watchSave(); }
    return R(200, { ok: true });
  }
  if (a === "/bug") {
    const e = DB.bugs.list[String(b.id || "")];
    if (!e) return R(404, { error: "That bug report is gone." });
    const st = String(b.state || "");
    if (!["fixed", "notbug", "open"].includes(st)) return R(400, { error: "fixed, notbug or open" });
    e.state = st;
    e.decidedBy = st === "open" ? "" : by;
    e.decidedAt = st === "open" ? 0 : now();
    save("bugs");
    log("ADMIN", by, "bug", e.id, st);
    return R(200, { ok: true });
  }
  if (a === "/oops") return R(200, { oops: OOPS.slice().reverse() });
  if (a === "/lockdown") return R(200, post ? setLockdown(b, by) : lockInfo());
  // [2026-12-30] a thumbnail the PC check didn't like (dk-flag on the Pi)
  // (a shared Platformer Engine game has no moderator queue: it is hidden, and staff show or remove it in the game)
  if (a === "/pcflag" && b.kind === "pe") {
    const g = Object.prototype.hasOwnProperty.call(PE.games, String(b.id)) && PE.games[String(b.id)];
    if (!g) return R(404, { error: "No shared game by that id." });
    PE.hold(String(b.id));
    const what = "Hidden until a moderator checks it: \"" + g.name + "\" by " + ((DB.players.list[g.by] || {}).name || "?") + ": " + String(b.note || "").slice(0, 200);
    notifySend("Platformer level flagged by the PC check", what, "", "warning");
    log("PC CHECK: platformer game", String(b.id), what);
    return R(200, { ok: true });
  }
  if (a === "/pcflag") return LAB.pcFlag(b.id, b.note).then((ok) => ok ? R(200, { ok: true }) : R(404, { error: "No program with a thumbnail by that id." }));
  if (a === "/banned") return R(200, { banned: Object.values(DB.banned.names).map(({ keys, ips, devices, born, from, made, ...x }) => { const own = new Set((ips || []).map((y) => netKey(y.ip))); const others = own.size ? Object.values(DB.players.list).filter((p) => (p.ips || []).some((y) => own.has(netKey(y.ip)))).map((p) => p.name) : []; const lc = String(x.name).toLowerCase(), held = [...own].some((i) => blocked("ips", i) && DB.banned.ips[i].all) || Object.values(DB.banned.devices).some((v) => v.for === lc); return { ...x, ...(others.length ? { others } : {}), ...(held ? { ipBanned: true } : own.size || (devices || []).length ? { canBlock: true } : {}) }; }).concat(Object.values(DB.players.list).filter((p) => lockLeft(p)).map((p) => ({ name: p.name, at: p.lock.at, by: p.lock.by, until: p.lock.until }))) }); // ([2026-12-12] with the temp bans: until)
  if (a === "/block" && !findPlayer(b.name)) {
    const done = blockBanned(b.name, by);
    return done ? R(200, { ok: true, ...done }) : R(404, { error: "Nothing kept to block for " + b.name });
  }
  const p = findPlayer(b.name);
  if (!p) return R(404, { error: "No player called " + b.name });
  if (a === "/ban") {
    const bad = banPlayer(p, by, [], b.why);
    return bad ? R(403, { error: bad }) : R(200, { ok: true });
  }
  // [2026-12-23] delete an account without banning its name: it can be put back for 30 days (/undelete)
  if (a === "/delete") {
    const bad = deleteAccount(p, by);
    if (bad) return R(403, { error: bad });
    partyKick(p.name);
    return R(200, { ok: true, text: p.name + "'s account is deleted. /undelete puts it back for 30 days." });
  }
  if (a === "/banall") {
    const r = banAll(p, by, b.why, b.confirm === true);
    return r.error ? R(403, { error: r.error }) : R(200, { ok: true, ...r, text: banAllText(r, b.confirm === true) });
  }
  if (a === "/block") {
    const done = blockPlayer(p, by, b.days, b.full, !!b.days);
    return done ? R(200, { ok: true, ...done }) : R(403, { error: "That's a developer: they can't be blocked." });
  }
  if (a === "/tempban") {
    const bad = tempBan(p, b.secs, by, [], b.why);
    return bad ? R(400, { error: bad }) : R(200, { ok: true, text: tempBanText(p), until: p.lock.until });
  }
  if (a === "/rename") {
    const nn = String(b.to || "");
    const bad = nameProblem(nn);
    if (bad) return R(400, { error: bad });
    if (NAME_ALIASES[nn.toLowerCase()] || byName.has(nn.toLowerCase()) && byName.get(nn.toLowerCase()) !== p.id) return R(409, { error: "That name is taken." });
    byName.delete(p.lc);
    p.name = nn; p.lc = nn.toLowerCase();
    byName.set(p.lc, p.id);
    save("players");
    log("ADMIN renamed to", nn);
    tellPlayer(p.id, { text: "Your username was changed to " + nn + " by a moderator.", why: b.why || "It broke the rules." });
    return R(200, { ok: true });
  }
  // all of a player's DASH Parkour runs: its boards' times, runs waiting for review, "Denied"
  // notes (playtime, progress and the account stay).
  if (a === "/erase") {
    let n = 0;
    for (const board of Object.keys(DB.boards)) if (/^dash-\d+$/.test(board) && DB.boards[board][p.id]) { delete DB.boards[board][p.id]; n++; }
    for (const e of Object.values(DB.review.list)) if (e.pid === p.id && /^dash-/.test(e.board)) { dropReview(e); n++; }
    for (const board of Object.keys(DB.denied)) if (/^dash-/.test(board) && DB.denied[board][p.id]) { delete DB.denied[board][p.id]; n++; }
    for (const r of timedRuns.values()) if (r.game === "dash" && r.pid === p.id) { r.results = {}; r.denials = []; r.held = {}; }
    save("boards"); save("denied");
    log("ADMIN erased the DASH runs of", p.name, "(" + n + ")");
    if (n) tellPlayer(p.id, { text: "Your DASH Parkour times were erased by a moderator.", why: b.why || "It broke the rules." });
    return R(200, { ok: true, n });
  }
  // [2026-12-14] put a time back on a timed board (a run denied or removed by mistake):
  // it goes on if it's better than what they have there. ms: the time in milliseconds.
  if (a === "/restore") {
    const board = String(b.board || ""), ms = Math.round(Number(b.ms));
    if (!BOARDS[board] || !BOARDS[board].time || BOARDS[board].rows) return R(404, { error: "Not a timed board: " + board });
    if (!(ms > 0 && ms < 24 * 3600000)) return R(400, { error: "That time doesn't look right." });
    const cur = DB.boards[board] && DB.boards[board][p.id];
    const recorded = record(board, p, ms);
    if (!recorded) return R(409, { error: p.name + " already has " + (cur[0] / 1000).toFixed(2) + "s on " + BOARDS[board].what + " (that's as good or better)." });
    if (DB.denied[board] && DB.denied[board][p.id]) { delete DB.denied[board][p.id]; save("denied"); }
    log("ADMIN put back", p.name, board, ms + "ms", "(" + by + ")");
    return R(200, { ok: true, what: BOARDS[board].what, ms });
  }
  if (a === "/hide") {
    if (b.on && !p.hide) tellPlayer(p.id, { text: "Your scores are now hidden from the leaderboards by a moderator.", why: b.why || "It broke the rules." });
    p.hide = !!b.on;
    save("players");
    log("ADMIN", p.hide ? "hid" : "unhid", p.name);
    return R(200, { ok: true });
  }
  if (a === "/remove") {
    const board = String(b.board || "");
    // (playtime: all of it, all time and the last 7 days)
    // (a count: all of it too)
    const pm = /^(\w+)-(play|deaths|rooms|mazes)7?$/.exec(board);
    if (pm && PLAY_COUNTS[pm[1]]) {
      const g = playOf(pm[2] === "play" ? pm[1] : pm[1] + ":" + pm[2]);
      if (!g.p[p.id]) return R(404, { error: p.name + " has nothing on " + board });
      delete g.p[p.id];
      save("play");
      log("ADMIN removed", p.name, "from", board);
      tellPlayer(p.id, { text: "A moderator removed your entry from the " + board + " leaderboard.", why: b.why || "It broke the rules." });
      return R(200, { ok: true });
    }
    if (!DB.boards[board] || !DB.boards[board][p.id]) return R(404, { error: p.name + " has no score on " + board });
    delete DB.boards[board][p.id];
    // (Generic Platformer's total is the sum of every level: without one it goes too)
    if (/^gp-\d$/.test(board) && DB.boards["gp-total"]) delete DB.boards["gp-total"][p.id];
    save("boards");
    log("ADMIN removed", p.name, "from", board);
    tellPlayer(p.id, { text: "A moderator removed your score from the " + board + " leaderboard.", why: b.why || "It broke the rules." });
    return R(200, { ok: true });
  }
  return R(404, { error: "Not found." });
}
const admin = http.createServer(async (req, res) => {
  const reply = (code, obj) => send(res, code, obj);
  if (!sameText(String(req.headers["x-admin-token"] || ""), ADMIN_TOKEN)) return reply(403, { error: "no" });
  const url = new URL(req.url, "http://x");
  const b = req.method === "POST" ? await body(req) : {};
  // the party server: who a D&K key (DASH) or a username and password (its old pages) is
  // [2026-12-21] the party server: are these two accounts friends? (for friends-only parties)
  if (url.pathname === "/friends") {
    const x = findPlayer(String(b.a || "")), y = findPlayer(String(b.b || ""));
    return reply(200, { friends: !!x && !!y && !lockLeft(y) && SOCIAL.areFriends(x.id, y.id) });
  }
  if (url.pathname === "/who" || url.pathname === "/check") {
    let p = null;
    if (url.pathname === "/who") p = keyOwner(b.key);
    else { const p1 = findPlayer(String(b.name || "").trim()); p = p1 && (await passOk(p1, String(b.pass || ""))) ? p1 : null; }
    if (p && lockLeft(p)) return reply(200, { name: "", role: "", locked: p.lock.until, text: lockText(p) }); // ([2026-12-12] a temp ban: no multiplayer)
    return reply(200, p ? { name: p.name, dev: p.dev || "", role: roleOf(p) } : { name: "", role: "" });
  }
  // (await: a command can answer later, as /pcflag does)
  const [code, obj] = await adminCmd(url.pathname, b, (k) => url.searchParams.get(k), req.method === "POST", "dk-scores");
  return reply(code, obj);
});

if (require.main === module) {
  server.listen(PORT, HOST, () => log("D&K scores on http://" + HOST + ":" + PORT + PREFIX));
  admin.listen(ADMIN_PORT, "127.0.0.1", () => log("admin on 127.0.0.1:" + ADMIN_PORT));
}
// (the tests: what a restart forgets)
const forgetCounters = () => buckets.clear();
module.exports = { adminCmd, setAeroLive: (t) => { aeroLive = t; }, forgetCounters, LAB, aeroSweep, goneSweep, deletedPrune, ipsPrune, nerfOldDash, DASH_CLOCK_LIVE, server, admin, flush, DB, runs, mazeRuns, timedRuns, saveRuns, loadRuns, sweepRuns, dayKey, BOARDS, dashTime, dashMs, retimeReviews, reviewNotice, dropReview };
