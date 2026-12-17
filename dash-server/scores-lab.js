"use strict";
// [2026-12-16] DK Code Lab on the scores server: programs people write in the browser
// (ProcessingJS, p5.js, or HTML with its CSS and JS), kept under the D&K account that made them.
// See docs/code-lab (DECISIONS.md is the reference). Phase 1: make, open, save, hide and
// delete a program. Lists, votes, spin-offs, comments and reports come in later phases.
//
// Who: the account from the X-DK-Key header (playerFor in scores-server.js), never a name or
// an id the browser sends. Banned and temp-banned accounts are stopped before they get here
// (a temp ban can still open programs, as it can see the boards).
//
// Storage (DATA_DIR/lab), kept apart from the JSON files the server rewrites every 2 seconds,
// because the Pi's microSD card wears with every write:
//   p/xx/ID.lab    one file per program (xx: the id's first two letters), written only when
//                  that program changes, to a .tmp file and then renamed over the old one:
//                  "DKL1", the details' length (4 bytes), the details (gzip JSON), then the
//                  files (brotli JSON). Changing only the details (hiding it) keeps the
//                  compressed files as they are.
//   index.json.gz  every program's details (no source) and each account's makes today: for
//                  the lists, written every 15 seconds when something changed. The program
//                  files are the truth: at the start anything the index missed or got wrong
//                  is read back from them.
// The backups (dk-backup) copy all of DATA_DIR, so this too.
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
const TITLE_MAX = 80, DESC_MAX = 2000;
const ACCOUNT_MAX = 50 * 1024 * 1024; // each account's programs together, as stored (compressed)
// per account: makes an hour and a day (the day's count is kept on disk: the other limits
// are in memory, like the rest of the server's, and start again when it restarts), saves,
// hides and deletes an hour
const LIMITS = { createHour: 10, createDay: 30, saveHour: 60, hideHour: 60, deleteHour: 30 };
const INDEX_EVERY = 15000;
const MIT = "Released under the MIT license: https://opensource.org/licenses/MIT";

// ids: 12 lower-case letters and numbers (unguessable: a hidden program opens only by its
// link, and the same on any file system)
const ID_RE = /^[a-z0-9]{12}$/;
const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";
function newId(taken) {
  for (;;) {
    let s = "";
    for (const x of crypto.randomBytes(24)) { if (x < 252) s += ID_CHARS[x % 36]; if (s.length === 12) break; }
    if (s.length === 12 && !taken(s)) return s;
  }
}

// ---- the MIT header ----
// copy: [{ y, n }], each author's year and name (an original program has one; a spin-off,
// Phase 4, keeps its parent's and adds its own). In the file's own comments: <!-- --> for
// HTML, /* */ for the rest. (Names are letters, numbers and _: they can't end a comment.)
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
// a program's files from a request: { files, size } or { error } or { tooBig, size }
function filesIn(fmt, given, copy) {
  if (!given || typeof given !== "object" || Array.isArray(given)) return { error: "The program's code is missing." };
  const files = {};
  let size = 0;
  for (const k of FORMATS[fmt]) {
    const v = given[k] === undefined ? "" : given[k];
    if (typeof v !== "string") return { error: "The program's code is missing." };
    files[k] = stripHeader(k, v, copy);
    size += Buffer.byteLength(files[k], "utf8");
  }
  return size > SRC_MAX ? { tooBig: true, size } : { files, size };
}
const sameFiles = (a, b) => JSON.stringify(a) === JSON.stringify(b);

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

// ---- program files ----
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

function open(opts) {
  const DIR = opts.dir;
  const log = opts.log || (() => {});
  const now = opts.now || Date.now;
  const PDIR = path.join(DIR, "p");
  const INDEX_FILE = path.join(DIR, "index.json.gz");
  fs.mkdirSync(PDIR, { recursive: true, mode: 0o700 });
  const fileOf = (id) => path.join(PDIR, id.slice(0, 2), id + ".lab");

  // ---- the index ----
  // programs: { id: meta }, meta = { id, by, name, format, title, desc, raw, copy, at, up, v,
  //   hidden, mod, size, zs, h }: by the account id, name its username when last saved (kept
  //   for when the account is gone), raw the title and description as typed (only when the
  //   filter changed them: for moderators), at made, up last saved, v the version (each save
  //   adds 1), hidden by its owner, mod hidden by a moderator ({ by, at }), size the source's
  //   bytes as typed, zs its compressed bytes (for each account's space), h the files' hash (a save that changes nothing
  //   writes nothing)
  // days: { accountId: [day, n] }   (programs made today)
  let I = { programs: {}, days: {} };
  const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
  let dirty = false;
  const usedBy = new Map(); // account id -> its programs' bytes on disk
  const busy = new Set(); // programs being written now
  function load() {
    let saved = null;
    try { saved = JSON.parse(zlib.gunzipSync(fs.readFileSync(INDEX_FILE))); } catch (e) {}
    I = { programs: (saved && saved.programs) || {}, days: (saved && saved.days) || {} };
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
    usedBy.clear();
    for (const m of Object.values(I.programs)) usedBy.set(m.by, (usedBy.get(m.by) || 0) + m.zs);
    if (fixed && saved) log("CODE LAB: the index was missing " + fixed + " change(s); read back from the program files");
    if (fixed) dirty = true;
  }
  function flush() {
    if (!dirty) return;
    dirty = false;
    try {
      const tmp = INDEX_FILE + ".tmp";
      const today = dayKey(now());
      for (const pid of Object.keys(I.days)) if (I.days[pid][0] !== today) delete I.days[pid];
      fs.writeFileSync(tmp, zlib.gzipSync(Buffer.from(JSON.stringify({ at: now(), ...I }))), { mode: 0o600 });
      fs.renameSync(tmp, INDEX_FILE);
    } catch (e) { dirty = true; log("CODE LAB: INDEX SAVE FAILED", e.message); }
  }
  load();
  flush();
  setInterval(flush, INDEX_EVERY).unref();

  // a program's file, written whole (to .tmp, then renamed over the old one)
  function writeFile(meta, zfiles) {
    const f = fileOf(meta.id);
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    const buf = pack(meta, zfiles);
    fs.writeFileSync(f + ".tmp", buf, { mode: 0o600 });
    fs.renameSync(f + ".tmp", f);
  }
  async function readFiles(id) {
    const { zfiles } = unpack(await fs.promises.readFile(fileOf(id)));
    return { zfiles, files: JSON.parse((await unsqueeze(zfiles)).toString("utf8")) };
  }
  // the meta as kept: the index's and the file's are the same, and after a write the index's
  // is replaced
  function keep(meta, oldZs) {
    I.programs[meta.id] = meta;
    usedBy.set(meta.by, (usedBy.get(meta.by) || 0) - (oldZs || 0) + meta.zs);
    dirty = true;
  }
  const madeToday = (pid) => { const d = I.days[pid]; return d && d[0] === dayKey(now()) ? d[1] : 0; };

  // what a browser sees of a program
  function view(m, files, me, nameOf) {
    return {
      id: m.id, format: m.format, title: m.title, description: m.desc,
      author: { id: m.by, name: nameOf(m.by) || m.name },
      at: m.at, up: m.up, v: m.v, hidden: !!(m.hidden || m.mod), ...(m.mod ? { modHidden: true } : {}),
      size: m.size, max: SRC_MAX, copy: m.copy.map((c) => "Copyright (c) " + c.y + " " + c.n),
      ...(me && me.id === m.by ? { mine: true } : {}),
      ...(files ? { files: withHeaders(files, m.copy) } : {})
    };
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

  // ---- the routes: /api/lab/... (scores-server.js sends them here) ----
  // ctx: { me, ip, ok, fail, over, nameOf }, from scores-server.js
  async function handle(req, res, url, p0, ctx) {
    const { me, ok, fail, over } = ctx;
    const c = p0.slice(8); // "/program", "/create"...
    const TOO_BIG = "That program is too big: a program's code can be up to 1 MB.";
    if (req.method === "GET") {
      // ---- a program, with its code (anyone with its link) ----
      if (c === "/program") {
        if (over("labget", ctx.ip, 240, 60000)) return fail(429, "Too many requests. Slow down a little.");
        const id = String(url.searchParams.get("id") || "");
        const m = ID_RE.test(id) && I.programs[id];
        if (!m) return fail(404, "There's no program at that link (it may have been deleted).", { gone: true });
        const { files } = await readFiles(id);
        return ok({ program: view(m, files, me, ctx.nameOf) });
      }
      return fail(404, "Not found.");
    }
    if (req.method !== "POST") return fail(404, "Not found.");
    // (signed in first: a big upload from nobody isn't read at all)
    if (!me) { res.setHeader("Connection", "close"); return fail(401, "Sign in to your D&K account to use Code Lab."); }
    const big = c === "/create" || c === "/save";
    const got = await readBody(req, big ? BODY_MAX : SMALL_MAX);
    if (got.tooBig) {
      if (got.cut) res.setHeader("Connection", "close");
      return fail(413, big ? TOO_BIG : "That request is too big.", { tooBig: true, max: SRC_MAX });
    }
    if (got.gone) return;
    if (got.bad) return fail(400, "That request couldn't be read.");
    const b = got.body;
    const pkey = "p" + me.id;

    // ---- a new program: { format, title, description, files, hidden } ----
    if (c === "/create") {
      if (over("labmake", pkey, LIMITS.createHour, 3600000)) return fail(429, "That's a lot of new programs. Wait a while.");
      if (madeToday(me.id) >= LIMITS.createDay) return fail(429, "That's " + LIMITS.createDay + " new programs today, the most for a day. Try again tomorrow.");
      const fmt = String(b.format || "");
      if (!FORMATS[fmt]) return fail(400, "Pick ProcessingJS, p5.js or HTML.");
      const t = textsIn(b, null);
      if (t.error) return fail(400, t.error);
      const at = now();
      const copy = [{ y: new Date(at).getFullYear(), n: me.name }];
      const fi = filesIn(fmt, b.files, copy);
      if (fi.error) return fail(400, fi.error);
      if (fi.tooBig) return fail(413, TOO_BIG, { tooBig: true, max: SRC_MAX, size: fi.size });
      const zfiles = await squeeze(Buffer.from(JSON.stringify(fi.files)));
      if ((usedBy.get(me.id) || 0) + zfiles.length > ACCOUNT_MAX) return fail(403, "Your programs have used all of your Code Lab space. Delete some to make more.", { full: true });
      const id = newId((x) => !!I.programs[x] || fs.existsSync(fileOf(x)));
      const meta = { id, by: me.id, name: me.name, format: fmt, title: t.title, desc: t.desc, ...(t.raw ? { raw: t.raw } : {}), copy, at, up: at, v: 1, hidden: !!b.hidden, size: fi.size, zs: 0, h: sha(fi.files) };
      meta.zs = zfiles.length;
      writeFile(meta, zfiles);
      keep(meta, 0);
      I.days[me.id] = [dayKey(at), madeToday(me.id) + 1];
      log("CODE LAB: made", id, FORMAT_NAMES[fmt], "by", me.name, fi.size + " bytes");
      return ok({ program: view(meta, fi.files, me, ctx.nameOf) });
    }

    // the rest: one of your own programs
    const id = String(b.id || "");
    const m = ID_RE.test(id) && I.programs[id];
    if (!m) return fail(404, "There's no program at that link (it may have been deleted).", { gone: true });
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
      if (t.raw) next.raw = t.raw; else delete next.raw;
      const filesChange = fi && sha(fi.files) !== m.h;
      if (!filesChange && next.title === m.title && next.desc === m.desc && JSON.stringify(next.raw) === JSON.stringify(m.raw) && next.name === m.name) {
        return ok({ program: view(m, fi ? fi.files : null, me, ctx.nameOf), same: true }); // (nothing changed: nothing written)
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
      } finally { busy.delete(id); }
      return ok({ program: view(next, null, me, ctx.nameOf) });
    }

    // ---- hide or show it in the lists: { id, hidden } (a program a moderator hid stays
    // hidden) ----
    if (c === "/hide") {
      if (over("labhide", pkey, LIMITS.hideHour, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
      const hidden = !!b.hidden;
      if (!hidden && m.mod) return fail(403, "A moderator hid this program, so it stays hidden.", { modHidden: true });
      if (hidden === !!m.hidden) return ok({ program: view(m, null, me, ctx.nameOf) });
      busy.add(id);
      try {
        const { zfiles } = await readFiles(id);
        if (I.programs[id] !== m) return fail(409, "This program changed meanwhile. Open it again.", { stale: true });
        const next = { ...m, hidden };
        writeFile(next, zfiles);
        keep(next, m.zs);
        return ok({ program: view(next, null, me, ctx.nameOf) });
      } finally { busy.delete(id); }
    }

    // ---- delete it, for good (its comments and votes too, once there are any; its spin-offs
    // stay) ----
    if (c === "/delete") {
      if (over("labdel", pkey, LIMITS.deleteHour, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
      try { fs.unlinkSync(fileOf(id)); } catch (e) { if (e.code !== "ENOENT") throw e; }
      delete I.programs[id];
      usedBy.set(m.by, (usedBy.get(m.by) || 0) - m.zs);
      dirty = true;
      log("CODE LAB: deleted", id, "by", me.name);
      return ok({ ok: true, deleted: id });
    }
    return fail(404, "Not found.");
  }

  return { handle, flush, load, index: () => I, fileOf, used: (pid) => usedBy.get(pid) || 0 };
}
const sha = (files) => crypto.createHash("sha256").update(JSON.stringify(files)).digest("hex");

module.exports = { open, FORMATS, SRC_MAX, BODY_MAX, LIMITS, ACCOUNT_MAX, header, stripHeader, unpack };
