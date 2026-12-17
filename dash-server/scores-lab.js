"use strict";
// [2026-12-16] DK Code Lab on the scores server: programs people write in the browser
// (ProcessingJS, p5.js, or HTML with its CSS and JS), kept under the D&K account that made them.
// See docs/code-lab (DECISIONS.md is the reference). Programs (make, open, save, hide, delete),
// the lists (Recent, Votes, Hot, a creator's programs, search), votes, spin-offs, comments
// (votes, pin, lock), and reports on programs and on comments, for the admin page.
//
// Who: the account from the X-DK-Key header (playerFor in scores-server.js), never a name or
// an id the browser sends. Banned and temp-banned accounts are stopped before they get here
// (a temp ban can still open programs, as it can see the boards). A program whose account is
// gone (banned) stays, hidden from the lists, under the name it was last saved with.
//
// Storage (DATA_DIR/lab), kept apart from the JSON files the server rewrites every 2 seconds,
// because the Pi's microSD card wears with every write:
//   p/xx/ID.lab      one file per program (xx: the id's first two letters), written only when
//                    that program changes, to a .tmp file and then renamed over the old one:
//                    "DKL1", the details' length (4 bytes), the details (gzip JSON), then the
//                    files (brotli JSON). Changing only the details (hiding it) keeps the
//                    compressed files as they are.
//   c/xx/ID.json.gz  a program's comments (and whether they're locked), when they change
//   index.json.gz    every program's details (no source), each account's makes today, and
//                    the deleted programs that have spin-offs (their title and author, for the
//                    spin-offs' credit): for the lists, written every 15 seconds when something
//                    changed. The program files are the truth: at the start anything the
//                    index missed or got wrong is read back from them.
//   votes.json.gz    the program votes: { programId: { accountId: at } }, every 15 seconds
//   reports.json.gz  reports on programs, each with r/ID.lab: the program's file as it was
//                    when it was reported (what the reporter saw, even if it changes after)
//   creports.json.gz reports on comments (apart from the program reports and from reports.json,
//                    the chat reports)
//   contests.json.gz contests (Digits and Kineto and the helpers post them; people enter their
//                    programs), written when one changes
// The backups (dk-backup) copy all of DATA_DIR, so this too. A crash loses at most the last
// 15 seconds of votes and list order (never a program or a comment).
//
// A program's source is at most 1 MB as typed (UTF-8 bytes, an HTML program's 3 files
// together). The MIT header the server puts at the top of each file doesn't count: it isn't
// kept with the source, it's added whenever a program is sent, and taken off again when it
// comes back (so it can't be edited away).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const F = require("./scores-filter");

// the formats and their files
const FORMATS = { pjs: ["js"], p5: ["js"], html: ["html", "css", "js"] };
const FORMAT_NAMES = { pjs: "ProcessingJS", p5: "p5.js", html: "HTML" };
const SRC_MAX = 1024 * 1024; // the source as typed (bytes)
// (a request carries the source as JSON, which can be up to about twice as long: quotes and
// new lines become two characters)
const BODY_MAX = 3 * 1024 * 1024;
const BODY_CUT = 16 * 1024 * 1024; // (past this an upload isn't read to the end: cut off)
const SMALL_MAX = 8192; // (every other Code Lab request)
const TITLE_MAX = 80, DESC_MAX = 2000, COMMENT_MAX = 1000, NOTE_MAX = 500;
const COMMENTS_MAX = 2000; // (on one program)
const ACCOUNT_MAX = 50 * 1024 * 1024; // each account's programs together, as stored (compressed)
// per account: makes an hour and a day (the day's count is kept on disk: the other limits
// are in memory, like the rest of the server's, and start again when it restarts)
const LIMITS = {
  createHour: 10, createDay: 30, saveHour: 60, hideHour: 60, deleteHour: 30, voteHour: 120,
  comment10: 10, commentDay: 100, commentEditHour: 30, commentVoteHour: 120, pinHour: 60,
  reportHour: 5, reportHourStaff: 20, contestDay: 20, contestHour: 30
};
const CONTEST_TITLE_MAX = 100, CONTEST_DESC_MAX = 5000;
// [2026-12-16] What a program can be reported for. The full list waits for the project
// guidelines: change it here (the website asks for it, /api/lab/config).
const REPORT_REASONS = { ai: "AI-generated", inappropriate: "Inappropriate", stolen: "Stolen or plagiarized" };
const REPORT_DAYS = 30; // (reports go after 30 days, as the chat reports do)
// [2026-12-16] Hot: votes, less and less as a program gets older:
//   hot = votes / (hours since it was made + HOT_OFFSET) ^ HOT_GRAVITY
// (the usual time-decayed form). A bigger HOT_GRAVITY lets new programs take over sooner.
const HOT_GRAVITY = 1.8, HOT_OFFSET = 2;
const PAGE = 30;
const INDEX_EVERY = 15000;
const MIT = "Released under the MIT license: https://opensource.org/licenses/MIT";

// ids: 12 lower-case letters and numbers for programs (unguessable: a hidden program opens
// only by its link, and the same on any file system), 10 for comments and reports
const ID_RE = /^[a-z0-9]{12}$/, SUB_RE = /^[a-z0-9]{10}$/;
const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
function newId(taken, n = 12) {
  for (;;) {
    let s = "";
    for (const x of crypto.randomBytes(n * 2)) { if (x < 252) s += ID_CHARS[x % 36]; if (s.length === n) break; }
    if (s.length === n && !taken(s)) return s;
  }
}

// ---- the MIT header ----
// copy: [{ y, n }], each author's year and name (an original program has one; a spin-off keeps
// its parent's and adds its own). In the file's own comments: <!-- --> for HTML, /* */ for
// the rest. (Names are letters, numbers and _: they can't end a comment.)
function header(kind, copy) {
  const lines = copy.map((c) => "Copyright (c) " + c.y + " " + c.n).concat(MIT);
  return kind === "html" ? "<!--\n" + lines.map((l) => "  " + l).join("\n") + "\n-->\n" : "/*\n" + lines.map((l) => " * " + l).join("\n") + "\n */\n";
}
// a file as it comes back from the editor: the header taken off (also with Windows line ends)
function stripHeader(kind, s, copy) {
  const h = header(kind, copy);
  if (s.startsWith(h)) return s.slice(h.length);
  const hw = h.replace(/\n/g, "\r\n");
  return s.startsWith(hw) ? s.slice(hw.length) : s;
}
const withHeaders = (files, copy) => { const o = {}; for (const k of Object.keys(files)) o[k] = header(k, copy) + files[k]; return o; };

// ---- text in ----
const chars = (s) => Array.from(s).length;
const oneLine = (v) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
const manyLines = (v) => String(v == null ? "" : v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
// a program's files from a request: { files, size } or { error } or { tooBig, size }. copies:
// the headers it may come back with (a spin-off: its parent's too)
function filesIn(fmt, given, ...copies) {
  if (!given || typeof given !== "object" || Array.isArray(given)) return { error: "The program's code is missing." };
  const files = {};
  let size = 0;
  for (const k of FORMATS[fmt]) {
    let v = given[k] === undefined ? "" : given[k];
    if (typeof v !== "string") return { error: "The program's code is missing." };
    for (const c of copies) v = stripHeader(k, v, c);
    files[k] = v;
    size += Buffer.byteLength(v, "utf8");
  }
  return size > SRC_MAX ? { tooBig: true, size } : { files, size };
}
const sha = (files) => crypto.createHash("sha256").update(JSON.stringify(files)).digest("hex");

// ---- a request's body, read here (not with the server's body(), which drops anything over
// its limit without saying so): { body } or { tooBig, cut } or { bad } ----
function readBody(req, max) {
  return new Promise((done) => {
    const chunks = [];
    let n = 0, over = false, fin = false;
    const end = (v) => { if (!fin) { fin = true; done(v); } };
    if ((Number(req.headers["content-length"]) || 0) > BODY_CUT) return end({ tooBig: true, cut: true });
    req.on("data", (c) => {
      n += c.length;
      if (n > max) { over = true; chunks.length = 0; if (n > BODY_CUT) end({ tooBig: true, cut: true }); return; }
      if (!over) chunks.push(c);
    });
    req.on("end", () => {
      if (over) return end({ tooBig: true });
      try {
        const b = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        end(b && typeof b === "object" && !Array.isArray(b) ? { body: b } : { bad: true });
      } catch (e) { end({ bad: true }); }
    });
    req.on("error", () => end({ bad: true, gone: true }));
    req.on("close", () => end({ bad: true, gone: true }));
  });
}

// ---- files ----
const brotliOpts = (len) => ({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: len } });
const squeeze = (buf) => new Promise((ok, no) => zlib.brotliCompress(buf, brotliOpts(buf.length), (e, z) => (e ? no(e) : ok(z))));
const unsqueeze = (buf) => new Promise((ok, no) => zlib.brotliDecompress(buf, (e, b) => (e ? no(e) : ok(b))));
const MAGIC = Buffer.from("DKL1");
function pack(meta, zfiles) {
  const zm = zlib.gzipSync(Buffer.from(JSON.stringify(meta)));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(zm.length);
  return Buffer.concat([MAGIC, len, zm, zfiles]);
}
function unpack(buf) {
  if (buf.length < 8 || !buf.subarray(0, 4).equals(MAGIC)) throw new Error("not a Code Lab program file");
  const n = buf.readUInt32BE(4);
  return { meta: JSON.parse(zlib.gunzipSync(buf.subarray(8, 8 + n))), zfiles: buf.subarray(8 + n) };
}
// a file written whole: to .tmp, then renamed over the old one
function writeWhole(f, buf) {
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  fs.writeFileSync(f + ".tmp", buf, { mode: 0o600 });
  fs.renameSync(f + ".tmp", f);
}
function readGz(f, fallback) { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(f))); } catch (e) { return fallback; } }
const writeGz = (f, data) => writeWhole(f, zlib.gzipSync(Buffer.from(JSON.stringify(data))));

function open(opts) {
  const DIR = opts.dir;
  const log = opts.log || (() => {});
  const now = opts.now || Date.now;
  const notify = opts.notify || (() => {});
  const ADMIN_URL = opts.adminUrl || "";
  const PDIR = path.join(DIR, "p"), CDIR = path.join(DIR, "c"), RDIR = path.join(DIR, "r");
  const INDEX_FILE = path.join(DIR, "index.json.gz"), VOTES_FILE = path.join(DIR, "votes.json.gz");
  const REPORTS_FILE = path.join(DIR, "reports.json.gz"), CREPORTS_FILE = path.join(DIR, "creports.json.gz");
  fs.mkdirSync(PDIR, { recursive: true, mode: 0o700 });
  const fileOf = (id) => path.join(PDIR, id.slice(0, 2), id + ".lab");
  const cfileOf = (id) => path.join(CDIR, id.slice(0, 2), id + ".json.gz");
  const snapOf = (rid) => path.join(RDIR, rid + ".lab");

  // ---- the index ----
  // programs: { id: meta }, meta = { id, by, name, format, title, desc, raw, copy, parent, at,
  //   up, v, hidden, mod, size, zs, h, votes }: by the account id, name its username when last
  //   saved (kept for when the account is gone), raw the title and description as typed (only
  //   when the filter changed them: for moderators), parent (a spin-off) { id, title, name, by }
  //   as it was when the spin-off was made, at made, up last saved, v the version (each save
  //   adds 1), hidden by its owner, mod hidden by a moderator ({ by, at }), size the source's
  //   bytes as typed, zs its compressed bytes (for each account's space), h the files' hash (a
  //   save that changes nothing writes nothing), votes the count (from votes.json.gz)
  // days: { accountId: [day, n] }   (programs made today)
  // gone: { id: { title, name, by, at } }   (a deleted program that had spin-offs)
  let I = { programs: {}, days: {}, gone: {} };
  const dayKey = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  let V = {}; // votes: { programId: { accountId: at } }
  let dirty = false, votesDirty = false;
  const usedBy = new Map(); // account id -> its programs' bytes on disk
  const kids = new Map(); // program id -> Set of its spin-offs' ids
  const busy = new Set(); // programs being written now
  const addKid = (m) => { if (m.parent) { if (!kids.has(m.parent.id)) kids.set(m.parent.id, new Set()); kids.get(m.parent.id).add(m.id); } };
  const dropKid = (m) => { const s = m.parent && kids.get(m.parent.id); if (s) { s.delete(m.id); if (!s.size) kids.delete(m.parent.id); } };
  function load() {
    const saved = readGz(INDEX_FILE, null);
    I = { programs: (saved && saved.programs) || {}, days: (saved && saved.days) || {}, gone: (saved && saved.gone) || {} };
    const at = (saved && saved.at) || 0;
    // the program files are the truth: one the index missed or that changed after the index
    // was written is read back; an index entry with no file goes; a .tmp left by a crash goes
    const seen = new Set();
    let fixed = 0;
    for (const shard of fs.readdirSync(PDIR)) {
      const sd = path.join(PDIR, shard);
      let names;
      try { names = fs.readdirSync(sd); } catch (e) { continue; }
      for (const f of names) {
        const fp = path.join(sd, f);
        if (f.endsWith(".tmp")) { try { fs.unlinkSync(fp); } catch (e) {} continue; }
        const m = /^([a-z0-9]{12})\.lab$/.exec(f);
        if (!m) continue;
        seen.add(m[1]);
        if (I.programs[m[1]] && fs.statSync(fp).mtimeMs < at) continue;
        try { I.programs[m[1]] = unpack(fs.readFileSync(fp)).meta; fixed++; } catch (e) { log("CODE LAB: can't read", fp, e.message); }
      }
    }
    for (const id of Object.keys(I.programs)) if (!seen.has(id)) { delete I.programs[id]; fixed++; }
    V = readGz(VOTES_FILE, {});
    for (const pid of Object.keys(V)) if (!I.programs[pid]) { delete V[pid]; votesDirty = true; }
    usedBy.clear();
    kids.clear();
    for (const m of Object.values(I.programs)) {
      usedBy.set(m.by, (usedBy.get(m.by) || 0) + m.zs);
      m.votes = V[m.id] ? Object.keys(V[m.id]).length : 0;
      addKid(m);
    }
    if (fixed && saved) log("CODE LAB: the index was missing " + fixed + " change(s); read back from the program files");
    if (fixed) dirty = true;
  }
  function flush() {
    if (dirty) {
      dirty = false;
      try {
        const today = dayKey(now());
        for (const pid of Object.keys(I.days)) if (I.days[pid][0] !== today) delete I.days[pid];
        writeGz(INDEX_FILE, { at: now(), ...I });
      } catch (e) { dirty = true; log("CODE LAB: INDEX SAVE FAILED", e.message); }
    }
    if (votesDirty) {
      votesDirty = false;
      try { writeGz(VOTES_FILE, V); } catch (e) { votesDirty = true; log("CODE LAB: VOTES SAVE FAILED", e.message); }
    }
  }
  load();
  flush();
  setInterval(flush, INDEX_EVERY).unref();

  // the reports (each file written when it changes: reports are few)
  const R = { p: readGz(REPORTS_FILE, {}), c: readGz(CREPORTS_FILE, {}) };
  const saveReports = (k) => writeGz(k === "p" ? REPORTS_FILE : CREPORTS_FILE, R[k]);
  function reportsPrune() {
    const old = now() - REPORT_DAYS * 86400000;
    for (const k of ["p", "c"]) {
      let n = 0;
      for (const r of Object.values(R[k])) if (r.at < old) { delete R[k][r.id]; if (k === "p") try { fs.unlinkSync(snapOf(r.id)); } catch (e) {} n++; }
      if (n) saveReports(k);
    }
  }
  reportsPrune();
  setInterval(reportsPrune, 3600000).unref();

  // ---- contests: { id: { id, title, desc, by, name, at, ends, closed, entries: [{ pid, by,
  // at }], winners: [pid] } }: ends 0 for no end; one entry per account (entering again swaps it)
  const CONTESTS_FILE = path.join(DIR, "contests.json.gz");
  const K = readGz(CONTESTS_FILE, {});
  const saveK = () => writeGz(CONTESTS_FILE, K);
  const contestOpen = (k) => !k.closed && (!k.ends || now() < k.ends);
  function contestView(k, me, nameOf, full) {
    const live = k.entries.filter((e) => { const m = I.programs[e.pid]; return m && listed(m, nameOf); });
    const mine = me && k.entries.find((e) => e.by === me.id);
    const out = { id: k.id, title: k.title, description: k.desc, by: { id: k.by, name: nameOf(k.by) || k.name }, at: k.at, ends: k.ends || 0, open: contestOpen(k), ...(k.closed ? { closed: true } : {}), entries: live.length, ...(mine ? { mine: mine.pid } : {}) };
    if (full) {
      const win = (k.winners || []).filter((pid) => live.some((e) => e.pid === pid));
      const place = (pid) => (win.indexOf(pid) < 0 ? 1e9 : win.indexOf(pid));
      out.winners = win;
      out.programs = live.slice().sort((a, z) => place(a.pid) - place(z.pid) || a.at - z.at).map((e) => ({ ...card(I.programs[e.pid], nameOf), entered: e.at, ...(win.indexOf(e.pid) >= 0 ? { winner: win.indexOf(e.pid) + 1 } : {}) }));
    }
    return out;
  }
  // a contest's title, rules and end from a request (Digits and Kineto and the helpers only:
  // not filtered, links and all)
  function contestIn(b, k) {
    const title = b.title === undefined && k ? k.title : oneLine(b.title);
    const desc = b.description === undefined && k ? k.desc : manyLines(b.description);
    if (!title) return { error: "Give the contest a title." };
    if (chars(title) > CONTEST_TITLE_MAX) return { error: "A contest's title is up to " + CONTEST_TITLE_MAX + " characters." };
    if (chars(desc) > CONTEST_DESC_MAX) return { error: "A contest's rules are up to " + CONTEST_DESC_MAX + " characters." };
    const ends = b.ends === undefined && k ? k.ends : b.ends ? (typeof b.ends === "number" ? b.ends : Date.parse(String(b.ends))) : 0;
    if (ends && !(ends > 0)) return { error: "That end date couldn't be read." };
    return { title, desc, ends: Math.floor(ends || 0) };
  }

  function writeFile(meta, zfiles) { writeWhole(fileOf(meta.id), pack(meta, zfiles)); }
  async function readFiles(id) {
    const { zfiles } = unpack(await fs.promises.readFile(fileOf(id)));
    return { zfiles, files: JSON.parse((await unsqueeze(zfiles)).toString("utf8")) };
  }
  // the meta as kept: the index's and the file's are the same, and after a write the index's
  // is replaced
  function keep(meta, oldZs) {
    meta.votes = V[meta.id] ? Object.keys(V[meta.id]).length : 0;
    I.programs[meta.id] = meta;
    usedBy.set(meta.by, (usedBy.get(meta.by) || 0) - (oldZs || 0) + meta.zs);
    dirty = true;
  }
  // only the details change (hidden, a moderator's hide): the compressed files are kept
  async function setMeta(m, changes) {
    busy.add(m.id);
    try {
      const { zfiles } = await readFiles(m.id);
      if (I.programs[m.id] !== m) return null;
      const next = { ...m, ...changes };
      for (const k of Object.keys(changes)) if (changes[k] === undefined) delete next[k];
      delete next.votes;
      writeFile(next, zfiles);
      keep(next, m.zs);
      return next;
    } finally { busy.delete(m.id); }
  }
  // a program goes for good, with its comments and votes (its spin-offs stay: they keep its
  // title and author)
  function removeProgram(m, by) {
    try { fs.unlinkSync(fileOf(m.id)); } catch (e) { if (e.code !== "ENOENT") throw e; }
    try { fs.unlinkSync(cfileOf(m.id)); } catch (e) {}
    ccache.delete(m.id);
    if (kids.has(m.id)) I.gone[m.id] = { title: m.title, name: m.name, by: m.by, at: now() };
    delete I.programs[m.id];
    dropKid(m);
    if (V[m.id]) { delete V[m.id]; votesDirty = true; }
    usedBy.set(m.by, (usedBy.get(m.by) || 0) - m.zs);
    dirty = true;
    lists.at = 0;
    log("CODE LAB: deleted", m.id, "(" + m.title + ") by", by);
  }
  const madeToday = (pid) => { const d = I.days[pid]; return d && d[0] === dayKey(now()) ? d[1] : 0; };

  // ---- what a browser sees ----
  // a spin-off's parent, as it is now (or as it was, once it's deleted)
  function parentView(m, nameOf) {
    if (!m.parent) return null;
    const p = I.programs[m.parent.id];
    if (p) return { id: p.id, title: p.title, name: nameOf(p.by) || p.name };
    const g = I.gone[m.parent.id] || m.parent;
    return { id: m.parent.id, title: g.title, name: nameOf(g.by) || g.name, gone: true };
  }
  // the original program at the top of a spin-off chain (as far as the chain still goes)
  function originView(m, nameOf) {
    let p = m, n = 0;
    while (p.parent && n++ < 200) { const up = I.programs[p.parent.id]; if (!up) break; p = up; }
    if (p === m || (m.parent && p.id === m.parent.id)) return null;
    return { id: p.id, title: p.title, name: nameOf(p.by) || p.name, ...(p.parent ? { gone: true } : {}) };
  }
  const visibleKids = (id, nameOf) => [...(kids.get(id) || [])].map((k) => I.programs[k]).filter((k) => k && listed(k, nameOf));
  function view(m, files, me, nameOf) {
    const C = cfOf(m.id);
    return {
      id: m.id, format: m.format, title: m.title, description: m.desc,
      author: { id: m.by, name: nameOf(m.by) || m.name },
      at: m.at, up: m.up, v: m.v, hidden: !!(m.hidden || m.mod), ...(m.mod ? { modHidden: true } : {}),
      size: m.size, max: SRC_MAX, copy: m.copy.map((c) => "Copyright (c) " + c.y + " " + c.n),
      votes: m.votes || 0, ...(me && V[m.id] && V[m.id][me.id] ? { voted: true } : {}),
      parent: parentView(m, nameOf), origin: originView(m, nameOf), spinoffs: visibleKids(m.id, nameOf).length,
      comments: C.list.filter((c) => !c.del && nameOf(c.by)).length, ...(C.lock ? { locked: true } : {}),
      ...(me && me.id === m.by ? { mine: true } : {}),
      ...(files ? { files: withHeaders(files, m.copy) } : {})
    };
  }
  // a program in a list
  const card = (m, nameOf) => ({ id: m.id, format: m.format, title: m.title, author: { id: m.by, name: nameOf(m.by) || m.name }, at: m.at, up: m.up, votes: m.votes || 0, ...(m.parent ? { spinoff: true } : {}), ...(m.hidden || m.mod ? { hidden: true } : {}) });
  // in the lists: not hidden (by its owner or a moderator), and its account is still there
  const listed = (m, nameOf) => !m.hidden && !m.mod && !!nameOf(m.by);
  const hot = (m, t) => (m.votes || 0) / Math.pow(Math.max(0, t - m.at) / 3600000 + HOT_OFFSET, HOT_GRAVITY);
  // the three lists, sorted again at most every 10 seconds
  const lists = { at: 0, recent: [], votes: [], hot: [] };
  function sorted(kind, nameOf) {
    const t = now();
    if (t - lists.at > 10000) {
      const all = Object.values(I.programs).filter((m) => listed(m, nameOf));
      lists.recent = all.slice().sort((a, b) => b.at - a.at);
      lists.votes = all.slice().sort((a, b) => (b.votes || 0) - (a.votes || 0) || b.at - a.at);
      const h = new Map(all.map((m) => [m.id, hot(m, t)]));
      lists.hot = all.slice().sort((a, b) => h.get(b.id) - h.get(a.id) || b.at - a.at);
      lists.at = t;
    }
    return lists[kind];
  }
  const page = (arr, url, nameOf) => {
    const pg = Math.max(0, Math.min(1000, Math.floor(Number(url.searchParams.get("page")) || 0)));
    return { programs: arr.slice(pg * PAGE, pg * PAGE + PAGE).map((m) => card(m, nameOf)), page: pg, more: arr.length > pg * PAGE + PAGE };
  };
  // search: titles that match first (the whole title, then titles starting with it, then a
  // word starting with it, then anywhere in it), then creators whose name matches; each by votes
  function search(q, nameOf) {
    const qq = q.toLowerCase();
    const tiers = [[], [], [], [], []];
    for (const m of Object.values(I.programs)) {
      if (!listed(m, nameOf)) continue;
      const t = m.title.toLowerCase();
      const k = t === qq ? 0 : t.startsWith(qq) ? 1 : (" " + t).includes(" " + qq) ? 2 : t.includes(qq) ? 3 : (nameOf(m.by) || "").toLowerCase().includes(qq) ? 4 : -1;
      if (k >= 0) tiers[k].push(m);
    }
    return [].concat(...tiers.map((x) => x.sort((a, b) => (b.votes || 0) - (a.votes || 0) || b.at - a.at)));
  }
  // a title and description from a request: { title, desc, raw } or { error }
  function textsIn(b, m) {
    const title = b.title === undefined && m ? null : oneLine(b.title);
    const desc = b.description === undefined && m ? null : manyLines(b.description);
    if (title !== null && chars(title) > TITLE_MAX) return { error: "A title is up to " + TITLE_MAX + " characters." };
    if (desc !== null && chars(desc) > DESC_MAX) return { error: "A description is up to " + DESC_MAX + " characters." };
    const raw = { ...((m && m.raw) || {}) };
    const out = {};
    if (title !== null) { out.title = F.clean(title || "Untitled"); if (out.title !== (title || "Untitled")) raw.title = title; else delete raw.title; }
    if (desc !== null) { out.desc = F.clean(desc); if (out.desc !== desc) raw.desc = desc; else delete raw.desc; }
    out.raw = Object.keys(raw).length ? raw : undefined;
    return out;
  }

  // ---- comments ----
  // a program's comments file: { lock, list: [c] }, c = { id, by, name, x, raw, hist, at, up,
  //   del, pin, v, s }: x what everyone sees (filtered), raw as typed (only when the filter
  //   changed it), hist what it said before each edit (as typed, the last 5: for moderators),
  //   up when it was last edited, del { at, by } a deleted comment (kept for moderation, never
  //   shown), pin pinned by the program's owner, v { accountId: 1 or -1 } its votes, s their sum
  const ccache = new Map(); // (the last 300 programs' comments read)
  function cfOf(id) {
    let C = ccache.get(id);
    if (!C) {
      C = readGz(cfileOf(id), null) || { lock: false, list: [] };
      ccache.set(id, C);
      if (ccache.size > 300) ccache.delete(ccache.keys().next().value);
    }
    return C;
  }
  const saveC = (id, C) => { writeGz(cfileOf(id), C); ccache.set(id, C); };
  function cview(c, me, owner, nameOf) {
    return {
      id: c.id, kind: c.k || "tip", ...(c.re ? { re: c.re } : {}), author: { id: c.by, name: nameOf(c.by) || c.name }, text: c.x, at: c.at,
      ...(c.up ? { edited: c.up } : {}), ...(c.pin ? { pin: true } : {}), score: c.s || 0,
      ...(me && c.v && c.v[me.id] ? { myVote: c.v[me.id] } : {}), ...(me && me.id === c.by ? { mine: true } : {}), ...(c.by === owner ? { owner: true } : {})
    };
  }
  // shown: not deleted, and its account is still there; pinned first, then by votes, then newest
  const shownComments = (C, nameOf) => C.list.filter((c) => !c.del && nameOf(c.by)).sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || (b.s || 0) - (a.s || 0) || b.at - a.at);
  function commentIn(v) {
    const raw = manyLines(v);
    if (!raw) return { error: "Write something first." };
    if (chars(raw) > COMMENT_MAX) return { error: "A comment is up to " + COMMENT_MAX + " characters." };
    const x = F.clean(raw);
    return { x, raw: x !== raw ? raw : undefined };
  }

  // ---- the routes: /api/lab/... (scores-server.js sends them here) ----
  // ctx: { me, role, ip, ok, fail, over, nameOf }, from scores-server.js
  async function handle(req, res, url, p0, ctx) {
    const { me, ok, fail, over, nameOf } = ctx;
    const c = p0.slice(8); // "/program", "/create"...
    const TOO_BIG = "That program is too big: a program's code can be up to 1 MB.";
    const GONE = "There's no program at that link (it may have been deleted).";
    if (req.method === "GET") {
      if (over("labget", ctx.ip, 600, 60000)) return fail(429, "Too many requests. Slow down a little.");
      const id = String(url.searchParams.get("id") || "");
      // ---- what the website needs to know: the formats, the limits, the report reasons ----
      if (c === "/config") return ok({ formats: FORMAT_NAMES, max: SRC_MAX, titleMax: TITLE_MAX, descMax: DESC_MAX, commentMax: COMMENT_MAX, reasons: REPORT_REASONS, ...(me ? { me: { id: me.id, name: me.name } } : {}) });
      // ---- a program, with its code (anyone with its link) ----
      if (c === "/program") {
        const m = ID_RE.test(id) && I.programs[id];
        if (!m) return fail(404, GONE, { gone: true });
        const { files } = await readFiles(id);
        return ok({ program: view(m, files, me, nameOf) });
      }
      // ---- the lists: Recent, Votes, Hot (?page=) ----
      if (c === "/list") {
        const sort = String(url.searchParams.get("sort") || "hot");
        if (!["recent", "votes", "hot"].includes(sort)) return fail(400, "Recent, Votes or Hot.");
        return ok({ sort, ...page(sorted(sort, nameOf), url, nameOf) });
      }
      // ---- search: ?q= ----
      if (c === "/search") {
        if (over("labfind", ctx.ip, 40, 10000)) return fail(429, "Too many searches. Slow down a little.");
        const q = oneLine(url.searchParams.get("q")).slice(0, 60);
        if (!q) return ok({ q, programs: [], page: 0, more: false });
        return ok({ q, ...page(search(q, nameOf), url, nameOf) });
      }
      // ---- a creator's programs, hidden ones too (?id= their account number). A moderator's
      // hide: only the creator sees those. An account that's gone: nothing. ----
      if (c === "/by") {
        const aid = Math.floor(Number(id));
        const name = nameOf(aid);
        if (!name) return fail(404, "There's no D&K account like that (or it's gone).", { gone: true });
        const mine = !!me && me.id === aid;
        const arr = Object.values(I.programs).filter((m) => m.by === aid && (!m.mod || mine)).sort((a, b) => b.at - a.at);
        return ok({ author: { id: aid, name }, ...page(arr, url, nameOf) });
      }
      // ---- a program's spin-offs (direct ones, not hidden): most votes first ----
      if (c === "/spinoffs") {
        if (!ID_RE.test(id)) return fail(404, GONE, { gone: true });
        const arr = visibleKids(id, nameOf).sort((a, b) => (b.votes || 0) - (a.votes || 0) || b.at - a.at);
        return ok(page(arr, url, nameOf));
      }
      // ---- contests: all of them (open ones first, newest first); one with its entries ----
      const isStaff = ctx.role === "dev" || ctx.role === "helper";
      if (c === "/contests") return ok({ contests: Object.values(K).sort((a, z) => (contestOpen(z) ? 1 : 0) - (contestOpen(a) ? 1 : 0) || z.at - a.at).slice(0, 200).map((k) => contestView(k, me, nameOf, false)), ...(isStaff ? { staff: true } : {}) });
      if (c === "/contest") {
        const k = K[id];
        if (!k) return fail(404, "There's no contest at that link (it may have been deleted).", { gone: true });
        return ok({ contest: contestView(k, me, nameOf, true), ...(isStaff ? { staff: true } : {}) });
      }
      // ---- a program's comments ----
      if (c === "/comments") {
        const m = ID_RE.test(id) && I.programs[id];
        if (!m) return fail(404, GONE, { gone: true });
        const C = cfOf(id);
        // (Tips & Thanks and Questions, each comment with its replies, oldest first)
        const shown = shownComments(C, nameOf);
        const top = shown.filter((x) => !x.re).slice(0, 500);
        const tops = new Set(top.map((x) => x.id));
        const replies = shown.filter((x) => x.re && tops.has(x.re)).sort((a, z) => a.at - z.at);
        const comments = top.map((x) => ({ ...cview(x, me, m.by, nameOf), replies: replies.filter((r) => r.re === x.id).map((r) => cview(r, me, m.by, nameOf)) }));
        return ok({ comments, ...(C.lock ? { locked: true } : {}), ...(me && me.id === m.by ? { mine: true } : {}) });
      }
      return fail(404, "Not found.");
    }
    if (req.method !== "POST") return fail(404, "Not found.");
    // (signed in first: a big upload from nobody isn't read at all)
    if (!me) { res.setHeader("Connection", "close"); return fail(401, "Sign in to your D&K account to use Code Lab."); }
    const big = c === "/create" || c === "/save" || c === "/spinoff";
    const got = await readBody(req, big ? BODY_MAX : SMALL_MAX);
    if (got.tooBig) {
      if (got.cut) res.setHeader("Connection", "close");
      return fail(413, big ? TOO_BIG : "That request is too big.", { tooBig: true, max: SRC_MAX });
    }
    if (got.gone) return;
    if (got.bad) return fail(400, "That request couldn't be read.");
    const b = got.body;
    const pkey = "p" + me.id;
    const staff = ctx.role === "dev" || ctx.role === "helper";

    // ---- a new program: { format, title, description, files, hidden }, or a spin-off of a
    // program: { id, title, description, files, hidden } (files: the code as it is in the
    // editor now; left out: the program's saved code) ----
    if (c === "/create" || c === "/spinoff") {
      let parent = null;
      if (c === "/spinoff") {
        parent = ID_RE.test(String(b.id || "")) && I.programs[String(b.id)];
        if (!parent) return fail(404, GONE, { gone: true });
      }
      if (over("labmake", pkey, LIMITS.createHour, 3600000)) return fail(429, "That's a lot of new programs. Wait a while.");
      if (madeToday(me.id) >= LIMITS.createDay) return fail(429, "That's " + LIMITS.createDay + " new programs today, the most for a day. Try again tomorrow.");
      const fmt = parent ? parent.format : String(b.format || "");
      if (!FORMATS[fmt]) return fail(400, "Pick ProcessingJS, p5.js or HTML.");
      const t = textsIn(parent && b.title === undefined ? { ...b, title: parent.title } : b, null);
      if (t.error) return fail(400, t.error);
      const at = now(), y = new Date(at).getFullYear();
      // (a spin-off keeps every copyright line before it, and adds its own)
      const pc = parent ? parent.copy : [];
      const last = pc[pc.length - 1];
      const copy = last && last.n === me.name && last.y === y ? pc.slice() : pc.concat({ y, n: me.name });
      let files, size;
      if (parent && b.files === undefined) { files = (await readFiles(parent.id)).files; size = parent.size; }
      else {
        const fi = parent ? filesIn(fmt, b.files, parent.copy, copy) : filesIn(fmt, b.files, copy);
        if (fi.error) return fail(400, fi.error);
        if (fi.tooBig) return fail(413, TOO_BIG, { tooBig: true, max: SRC_MAX, size: fi.size });
        files = fi.files; size = fi.size;
      }
      const zfiles = await squeeze(Buffer.from(JSON.stringify(files)));
      if ((usedBy.get(me.id) || 0) + zfiles.length > ACCOUNT_MAX) return fail(403, "Your programs have used all of your Code Lab space. Delete some to make more.", { full: true });
      const id = newId((x) => !!I.programs[x] || fs.existsSync(fileOf(x)));
      const meta = { id, by: me.id, name: me.name, format: fmt, title: t.title, desc: t.desc, ...(t.raw ? { raw: t.raw } : {}), copy, ...(parent ? { parent: { id: parent.id, title: parent.title, name: nameOf(parent.by) || parent.name, by: parent.by } } : {}), at, up: at, v: 1, hidden: !!b.hidden, size, zs: zfiles.length, h: sha(files) };
      writeFile(meta, zfiles);
      keep(meta, 0);
      addKid(meta);
      lists.at = 0;
      I.days[me.id] = [dayKey(at), madeToday(me.id) + 1];
      log("CODE LAB: made", id, FORMAT_NAMES[fmt], parent ? "(a spin-off of " + parent.id + ")" : "", "by", me.name, size + " bytes");
      return ok({ program: view(meta, files, me, nameOf) });
    }

    // ---- contests ----
    if (c.startsWith("/contest/")) {
      const k = K[String(b.id || "")];
      // enter one of your programs: { id, pid }, or take your entry out: { id, out: true }
      if (c === "/contest/enter") {
        if (!k) return fail(404, "That contest is gone.", { gone: true });
        if (!contestOpen(k)) return fail(403, "This contest is closed.", { closed: true });
        if (over("labcontest", pkey, LIMITS.contestHour, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
        const entries = k.entries.filter((e) => e.by !== me.id);
        if (!b.out) {
          const m = ID_RE.test(String(b.pid || "")) && I.programs[String(b.pid)];
          if (!m) return fail(404, GONE, { gone: true });
          if (m.by !== me.id) return fail(403, "You can only enter your own programs.");
          if (m.hidden || m.mod) return fail(400, "That program is hidden: show it in the lists first, so everyone can see your entry.");
          entries.push({ pid: m.id, by: me.id, at: now() });
        }
        K[k.id] = { ...k, entries };
        saveK();
        return ok({ contest: contestView(K[k.id], me, nameOf, true) });
      }
      // the rest: Digits and Kineto and the helpers
      if (!staff) return fail(403, "Only Digits and Kineto and the helpers can post contests.");
      if (c === "/contest/new") {
        if (over("labcnew", pkey, LIMITS.contestDay, 86400000)) return fail(429, "That's a lot of contests for one day.");
        const t = contestIn(b, null);
        if (t.error) return fail(400, t.error);
        const cid = newId((x) => !!K[x], 10);
        K[cid] = { id: cid, title: t.title, desc: t.desc, by: me.id, name: me.name, at: now(), ends: t.ends, closed: false, entries: [], winners: [] };
        saveK();
        log("CODE LAB: contest", cid, "(" + t.title + ") by", me.name);
        return ok({ contest: contestView(K[cid], me, nameOf, true) });
      }
      if (!k) return fail(404, "That contest is gone.", { gone: true });
      // change it: { id, title, description, ends, closed }
      if (c === "/contest/edit") {
        const t = contestIn(b, k);
        if (t.error) return fail(400, t.error);
        K[k.id] = { ...k, title: t.title, desc: t.desc, ends: t.ends, closed: b.closed === undefined ? k.closed : !!b.closed };
        saveK();
        return ok({ contest: contestView(K[k.id], me, nameOf, true) });
      }
      // the winners, in order: { id, winners: [programId...] } (entries only)
      if (c === "/contest/winners") {
        const want = Array.isArray(b.winners) ? b.winners.map(String) : [];
        const winners = want.filter((pid, i) => want.indexOf(pid) === i && k.entries.some((e) => e.pid === pid)).slice(0, 20);
        K[k.id] = { ...k, winners };
        saveK();
        log("CODE LAB: contest", k.id, "winners", winners.join(","), "by", me.name);
        return ok({ contest: contestView(K[k.id], me, nameOf, true) });
      }
      if (c === "/contest/delete") {
        delete K[k.id];
        saveK();
        log("CODE LAB: contest", k.id, "(" + k.title + ") deleted by", me.name);
        return ok({ ok: true });
      }
      return fail(404, "Not found.");
    }

    // the rest: a program
    const id = String(b.id || "");
    const m = ID_RE.test(id) && I.programs[id];
    if (!m) return fail(404, GONE, { gone: true });

    // ---- vote for it, or take the vote back: { id, on } (one vote per account) ----
    if (c === "/vote") {
      if (over("labvote", pkey, LIMITS.voteHour, 3600000)) return fail(429, "That's a lot of votes. Wait a few minutes.");
      const on = !!b.on, had = !!(V[id] && V[id][me.id]);
      if (on !== had) {
        if (on) (V[id] = V[id] || {})[me.id] = now();
        else { delete V[id][me.id]; if (!Object.keys(V[id]).length) delete V[id]; }
        m.votes = V[id] ? Object.keys(V[id]).length : 0;
        votesDirty = true;
      }
      return ok({ votes: m.votes || 0, voted: on });
    }

    // ---- comments: write one { id, text, kind } (kind: "tip", Tips & Thanks, or "q", a
    // Question), or a reply to one { id, text, re } (one level: a reply has no replies) ----
    if (c === "/comment") {
      const C = cfOf(id);
      if (C.lock) return fail(403, "Comments on this program are locked.", { locked: true });
      if (over("labc10", pkey, LIMITS.comment10, 600000) || over("labcday", pkey, LIMITS.commentDay, 86400000)) return fail(429, "That's a lot of comments. Wait a while.");
      const ci = commentIn(b.text);
      if (ci.error) return fail(400, ci.error);
      if (C.list.length >= COMMENTS_MAX) return fail(403, "This program has all the comments it can hold.");
      let kind = b.kind === "q" ? "q" : "tip", re = null;
      if (b.re !== undefined && b.re !== null && b.re !== "") {
        const to = C.list.find((y) => y.id === String(b.re) && !y.del);
        if (!to) return fail(404, "The comment you're replying to is gone.", { gone: true });
        if (to.re) return fail(400, "Reply to the comment itself, not to a reply.");
        re = to.id;
        kind = to.k || "tip";
      }
      const x = { id: newId((k) => C.list.some((y) => y.id === k), 10), by: me.id, name: me.name, k: kind, ...(re ? { re } : {}), x: ci.x, ...(ci.raw ? { raw: ci.raw } : {}), at: now(), s: 0 };
      saveC(id, { ...C, list: C.list.concat(x) });
      return ok({ comment: cview(x, me, m.by, nameOf) });
    }
    // a comment of this program: { id, cid }
    const commentOf = (C) => { const cid = String(b.cid || ""); return SUB_RE.test(cid) ? C.list.find((x) => x.id === cid && !x.del) : null; };
    const NO_COMMENT = "That comment is gone.";
    // ---- edit your comment: { id, cid, text } ----
    if (c === "/comment/edit") {
      const C = cfOf(id), x = commentOf(C);
      if (!x) return fail(404, NO_COMMENT, { gone: true });
      if (x.by !== me.id) return fail(403, "That's someone else's comment.");
      if (over("labcedit", pkey, LIMITS.commentEditHour, 3600000)) return fail(429, "That's a lot of edits. Wait a while.");
      const ci = commentIn(b.text);
      if (ci.error) return fail(400, ci.error);
      const y = { ...x, x: ci.x, up: now(), hist: (x.hist || []).concat(x.raw || x.x).slice(-5) };
      if (ci.raw) y.raw = ci.raw; else delete y.raw;
      saveC(id, { ...C, list: C.list.map((z) => (z === x ? y : z)) });
      return ok({ comment: cview(y, me, m.by, nameOf) });
    }
    // ---- delete your comment (kept for moderation, never shown again): { id, cid } ----
    if (c === "/comment/delete") {
      const C = cfOf(id), x = commentOf(C);
      if (!x) return fail(404, NO_COMMENT, { gone: true });
      if (x.by !== me.id) return fail(403, "That's someone else's comment.");
      saveC(id, { ...C, list: C.list.map((z) => (z === x ? { ...x, del: { at: now(), by: me.name } } : z)) });
      return ok({ ok: true });
    }
    // ---- vote on a comment: { id, cid, v } (1 up, -1 down, 0 take it back; one per account) ----
    if (c === "/comment/vote") {
      const C = cfOf(id), x = commentOf(C);
      if (!x) return fail(404, NO_COMMENT, { gone: true });
      const v = Number(b.v) > 0 ? 1 : Number(b.v) < 0 ? -1 : 0;
      if (((x.v && x.v[me.id]) || 0) === v) return ok({ score: x.s || 0, myVote: v });
      if (over("labcvote", pkey, LIMITS.commentVoteHour, 3600000)) return fail(429, "That's a lot of votes. Wait a few minutes.");
      const votes = { ...(x.v || {}) };
      if (v) votes[me.id] = v; else delete votes[me.id];
      const y = { ...x, v: votes, s: Object.values(votes).reduce((a, n) => a + n, 0) };
      saveC(id, { ...C, list: C.list.map((z) => (z === x ? y : z)) });
      return ok({ score: y.s, myVote: v });
    }
    // ---- report a comment: { id, cid, note } (for Digits and Kineto: the admin page) ----
    if (c === "/comment/report") {
      const C = cfOf(id), x = commentOf(C);
      if (!x) return fail(404, NO_COMMENT, { gone: true });
      if (x.by === me.id) return fail(400, "That's your own comment.");
      if (Object.values(R.c).some((r) => r.cid === x.id && r.byId === me.id && r.state === "open")) return ok({ ok: true, text: "You reported this comment already. Digits and Kineto will take a look." });
      if (over("labrep", pkey, staff ? LIMITS.reportHourStaff : LIMITS.reportHour, 3600000)) return fail(429, "That's a lot of reports. Wait a while.");
      const r = { id: newId((k) => !!R.c[k], 10), at: now(), by: me.name, byId: me.id, byRole: ctx.role || "player", pid: id, title: m.title, cid: x.id, author: { id: x.by, name: nameOf(x.by) || x.name }, text: x.raw || x.x, shown: x.x, hist: x.hist || [], note: manyLines(b.note).slice(0, NOTE_MAX), state: "open" };
      R.c[r.id] = r;
      saveReports("c");
      log("CODE LAB: comment report", r.id, me.name, "reported", r.author.name, "on", id);
      notify("Comment report: " + r.author.name, me.name + " reported a comment by " + r.author.name + " on \"" + m.title + "\":\n" + r.text.slice(0, 200), ADMIN_URL + "?labcreport=" + r.id, "warning");
      return ok({ ok: true, text: "Reported. Digits and Kineto will take a look." });
    }
    // ---- report the program: { id, reason, note }. A copy of the program as it is now is
    // kept with the report. Reporting never bans or deletes anything by itself. ----
    if (c === "/report") {
      const reason = String(b.reason || "");
      if (!REPORT_REASONS[reason]) return fail(400, "Pick a reason: " + Object.values(REPORT_REASONS).join(", ") + ".");
      if (m.by === me.id) return fail(400, "That's your own program.");
      if (Object.values(R.p).some((r) => r.pid === id && r.byId === me.id && r.state === "open")) return ok({ ok: true, text: "You reported this program already. Digits and Kineto will take a look." });
      if (over("labrep", pkey, staff ? LIMITS.reportHourStaff : LIMITS.reportHour, 3600000)) return fail(429, "That's a lot of reports. Wait a while.");
      const r = { id: newId((k) => !!R.p[k], 10), at: now(), by: me.name, byId: me.id, byRole: ctx.role || "player", pid: id, title: m.title, author: { id: m.by, name: nameOf(m.by) || m.name }, v: m.v, reason, note: manyLines(b.note).slice(0, NOTE_MAX), state: "open" };
      fs.mkdirSync(RDIR, { recursive: true, mode: 0o700 });
      fs.copyFileSync(fileOf(id), snapOf(r.id));
      R.p[r.id] = r;
      saveReports("p");
      log("CODE LAB: program report", r.id, me.name, "reported", id, "(" + reason + ")");
      notify("Code Lab report: " + m.title, me.name + " reported \"" + m.title + "\" by " + r.author.name + ": " + REPORT_REASONS[reason] + (r.note ? "\n" + r.note.slice(0, 200) : ""), ADMIN_URL + "?labreport=" + r.id, "warning");
      return ok({ ok: true, text: "Reported. Digits and Kineto will take a look." });
    }

    // the rest: one of your own programs
    if (m.by !== me.id) return fail(403, "That's someone else's program. Make a spin-off to change it.", { mine: false });
    if (busy.has(id)) return fail(409, "Still saving the last change. Try again in a moment.", { busy: true });

    // ---- save: { id, v, files, title, description } (each left out stays as it is). v: the
    // version this editor has (another tab or device saved meanwhile: 409 with the version
    // now, nothing written) ----
    if (c === "/save") {
      if (over("labsave", pkey, LIMITS.saveHour, 3600000)) return fail(429, "That's a lot of saves. Wait a few minutes.");
      if (Number(b.v) !== m.v) return fail(409, "This program was saved from somewhere else meanwhile. Open it again to get that version.", { stale: true, v: m.v });
      const t = textsIn(b, m);
      if (t.error) return fail(400, t.error);
      let fi = null;
      if (b.files !== undefined) {
        fi = filesIn(m.format, b.files, m.copy);
        if (fi.error) return fail(400, fi.error);
        if (fi.tooBig) return fail(413, TOO_BIG, { tooBig: true, max: SRC_MAX, size: fi.size });
      }
      const next = { ...m, ...(t.title !== undefined ? { title: t.title } : {}), ...(t.desc !== undefined ? { desc: t.desc } : {}), name: me.name };
      delete next.votes;
      if (t.raw) next.raw = t.raw; else delete next.raw;
      const filesChange = fi && sha(fi.files) !== m.h;
      if (!filesChange && next.title === m.title && next.desc === m.desc && JSON.stringify(next.raw) === JSON.stringify(m.raw) && next.name === m.name) {
        return ok({ program: view(m, fi ? fi.files : null, me, nameOf), same: true }); // (nothing changed: nothing written)
      }
      busy.add(id);
      try {
        let zfiles;
        if (filesChange) {
          zfiles = await squeeze(Buffer.from(JSON.stringify(fi.files)));
          if ((usedBy.get(me.id) || 0) - m.zs + zfiles.length > ACCOUNT_MAX) return fail(403, "Your programs have used all of your Code Lab space. Delete some to make more.", { full: true });
          next.size = fi.size;
          next.h = sha(fi.files);
        } else zfiles = (await readFiles(id)).zfiles;
        if (I.programs[id] !== m) return fail(409, "This program changed meanwhile. Open it again.", { stale: true }); // (deleted or saved while this one compressed)
        next.v = m.v + 1;
        next.up = now();
        next.zs = zfiles.length;
        writeFile(next, zfiles);
        keep(next, m.zs);
        if (next.title !== m.title) lists.at = 0;
      } finally { busy.delete(id); }
      return ok({ program: view(I.programs[id], null, me, nameOf) });
    }

    // ---- hide or show it in the lists: { id, hidden } (a program a moderator hid stays
    // hidden) ----
    if (c === "/hide") {
      if (over("labhide", pkey, LIMITS.hideHour, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
      const hidden = !!b.hidden;
      if (!hidden && m.mod) return fail(403, "A moderator hid this program, so it stays hidden.", { modHidden: true });
      if (hidden === !!m.hidden) return ok({ program: view(m, null, me, nameOf) });
      const next = await setMeta(m, { hidden });
      if (!next) return fail(409, "This program changed meanwhile. Open it again.", { stale: true });
      lists.at = 0;
      return ok({ program: view(next, null, me, nameOf) });
    }

    // ---- delete it, for good, with its comments and votes (its spin-offs stay) ----
    if (c === "/delete") {
      if (over("labdel", pkey, LIMITS.deleteHour, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
      removeProgram(m, me.name);
      return ok({ ok: true, deleted: id });
    }

    // ---- the comments on your program: pin one { id, cid, pin }, or lock them all { id, lock }
    // (locked: nobody can write a new one) ----
    if (c === "/comment/pin" || c === "/comments/lock") {
      if (over("labpin", pkey, LIMITS.pinHour, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
      const C = cfOf(id);
      if (c === "/comments/lock") {
        saveC(id, { ...C, lock: !!b.lock });
        return ok({ locked: !!b.lock });
      }
      const x = commentOf(C);
      if (!x) return fail(404, NO_COMMENT, { gone: true });
      if (x.re) return fail(400, "A reply can't be pinned: pin the comment it answers.");
      const y = { ...x };
      if (b.pin) y.pin = true; else delete y.pin;
      saveC(id, { ...C, list: C.list.map((z) => (z === x ? y : z)) });
      return ok({ pin: !!y.pin });
    }
    return fail(404, "Not found.");
  }

  // ---- the admin page's Code Lab tab (Digits and Kineto: scores-server.js checks that), as
  // /api/admin/lab/...: [code, answer] ----
  async function admin(c, b, me, nameOf) {
    const by = me.name;
    const sortR = (list) => list.sort((x, y) => (x.state === "open" ? 0 : 1) - (y.state === "open" ? 0 : 1) || y.at - x.at).slice(0, 100);
    // the reports: on programs, and on comments (open ones first, newest first, 100 of each)
    if (c === "/reports") {
      return [200, {
        programs: sortR(Object.values(R.p)).map((r) => { const m = I.programs[r.pid]; return { ...r, reasonText: REPORT_REASONS[r.reason] || r.reason, now: m ? { title: m.title, raw: m.raw || null, hidden: !!m.hidden, mod: !!m.mod, v: m.v } : null }; }),
        comments: sortR(Object.values(R.c)).map((r) => { const C = I.programs[r.pid] ? cfOf(r.pid) : null; const x = C && C.list.find((y) => y.id === r.cid); return { ...r, now: x ? { text: x.raw || x.x, deleted: !!x.del } : null }; }),
        reasons: REPORT_REASONS
      }];
    }
    // the code as it was when it was reported (to read, never run on the admin page)
    if (c === "/snapshot") {
      const r = R.p[String(b.id || "")];
      if (!r) return [404, { error: "That report is gone." }];
      let buf;
      try { buf = fs.readFileSync(snapOf(r.id)); } catch (e) { return [404, { error: "That report's copy of the program is gone." }]; }
      const { meta, zfiles } = unpack(buf);
      const files = JSON.parse((await unsqueeze(zfiles)).toString("utf8"));
      return [200, { format: meta.format, title: meta.title, raw: meta.raw || null, description: meta.desc, files: withHeaders(files, meta.copy), v: meta.v }];
    }
    // decide a program report: dismiss, hide (a moderator's hide: its owner can't show it
    // again) or delete. Never a ban: that stays the Players tab's and the chat reports'.
    if (c === "/report") {
      const r = R.p[String(b.id || "")];
      if (!r) return [404, { error: "That report is gone." }];
      if (r.state !== "open") return [409, { error: "Already " + r.state + (r.decidedBy ? " by " + r.decidedBy : "") + "." }];
      const action = String(b.action || "");
      if (!["dismiss", "hide", "delete"].includes(action)) return [400, { error: "dismiss, hide or delete" }];
      const m = I.programs[r.pid];
      if (action !== "dismiss" && !m) return [409, { error: "That program is gone already (its owner deleted it): dismiss the report." }];
      if (action !== "dismiss" && busy.has(m.id)) return [409, { error: "The program is being saved right now. Try again." }];
      let text = "Dismissed.";
      if (action === "hide") {
        if (!m.mod && !(await setMeta(m, { mod: { by, at: now() } }))) return [409, { error: "The program changed meanwhile. Try again." }];
        lists.at = 0;
        text = "Hidden: it's out of the lists, and only a moderator can show it again.";
      } else if (action === "delete") {
        removeProgram(m, by + " (a report)");
        text = "Deleted, with its comments and votes.";
      }
      const state = { dismiss: "dismissed", hide: "hidden", delete: "deleted" }[action];
      // (the program's other open reports are decided with it, unless it was only dismissed)
      for (const x of Object.values(R.p)) if (x === r || (action !== "dismiss" && x.pid === r.pid && x.state === "open")) Object.assign(x, { state, decidedBy: by, decidedAt: now() });
      saveReports("p");
      log("ADMIN", by, state, "Code Lab report", r.id, "on", r.pid);
      return [200, { ok: true, text }];
    }
    // a moderator's hide undone (the owner's own hide stays as it was)
    if (c === "/unhide") {
      const m = I.programs[String(b.id || "")];
      if (!m) return [404, { error: "That program is gone." }];
      if (m.mod && !(await setMeta(m, { mod: undefined }))) return [409, { error: "The program changed meanwhile. Try again." }];
      lists.at = 0;
      log("ADMIN", by, "showed Code Lab program", m.id, "again");
      return [200, { ok: true, text: m.hidden ? "The moderator's hide is off (its owner has it hidden too)." : "It's back in the lists." }];
    }
    // decide a comment report: dismiss, or delete the comment (kept for moderation)
    if (c === "/creport") {
      const r = R.c[String(b.id || "")];
      if (!r) return [404, { error: "That report is gone." }];
      if (r.state !== "open") return [409, { error: "Already " + r.state + (r.decidedBy ? " by " + r.decidedBy : "") + "." }];
      const action = String(b.action || "");
      if (!["dismiss", "delete"].includes(action)) return [400, { error: "dismiss or delete" }];
      if (action === "delete" && I.programs[r.pid]) {
        const C = cfOf(r.pid);
        if (C.list.some((x) => x.id === r.cid && !x.del)) saveC(r.pid, { ...C, list: C.list.map((x) => (x.id === r.cid ? { ...x, del: { at: now(), by, mod: true } } : x)) });
      }
      const state = action === "delete" ? "deleted" : "dismissed";
      for (const x of Object.values(R.c)) if (x === r || (action === "delete" && x.cid === r.cid && x.state === "open")) Object.assign(x, { state, decidedBy: by, decidedAt: now() });
      saveReports("c");
      log("ADMIN", by, state, "Code Lab comment report", r.id);
      return [200, { ok: true, text: action === "delete" ? "The comment is deleted." : "Dismissed." }];
    }
    return [404, { error: "Not found." }];
  }

  return { handle, admin, flush, load, relist: () => { lists.at = 0; }, contests: () => K, index: () => I, votes: () => V, reports: () => R, fileOf, used: (pid) => usedBy.get(pid) || 0 };
}

module.exports = { open, FORMATS, SRC_MAX, BODY_MAX, LIMITS, ACCOUNT_MAX, REPORT_REASONS, HOT_GRAVITY, HOT_OFFSET, header, stripHeader, unpack };
