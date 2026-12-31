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
//   t/xx/ID.jpg      a program's thumbnail (at most 250 x 250, a JPEG the editor makes on save)
//   profiles.json.gz [2026-12-17] each account's Code Lab profile: display name, bio, the two
//                    programs it pins, and its subpage (one at a time: its owner's posts, and
//                    who's subscribed), every 15 seconds when something changed
//   notes.json.gz    [2026-12-17] each account's notifications (the last 60), every 15 seconds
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
const THUMBS = require("./scores-thumbcheck"); // ([2026-12-25] no slurs or nudity in thumbnails)
const OT = require("./scores-ot"); // ([2026-12-17] live editing: merging edits made at the same time)

// the formats and their files
// ([2026-12-19] py: Python, run in the browser by Pyodide. [2026-12-21] lua, cpp and cs: Lua, C++ and C#, each run in the browser
// by an engine in WebAssembly, in a runner of their own: runner-text.html)
const FORMATS = { pjs: ["js"], p5: ["js"], html: ["html", "css", "js"], py: ["py"], lua: ["lua"], cpp: ["cpp"], cs: ["cs"], godot: ["web"], unity: ["web"] };
Object.setPrototypeOf(FORMATS, null); // [2026-12-27] no built-in names: "constructor" isn't a language
const FORMAT_NAMES = { pjs: "ProcessingJS", p5: "p5.js", html: "HTML", py: "Python", lua: "Lua", cpp: "C++", cs: "C#", godot: "Godot", unity: "Unity" };
// [2026-12-21] Godot and Unity programs are a web export hosted on the maker's own GitHub Pages: the one file, "web", is its address
const EMBED = { godot: true, unity: true };
const PAGES_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.github\.io$/;
// the address as it is kept (https, a github.io site, no port, login, ?query or #part), or "" if it isn't one
function pagesUrl(s) {
  s = String(s || "").trim();
  if (s.length > 300 || /[\s"'<>`\\;,|]/.test(s) || !/^https:\/\//i.test(s)) return "";
  let u; try { u = new URL(s); } catch (e) { return ""; }
  if (u.protocol !== "https:" || u.username || u.password || u.port || !PAGES_HOST.test(u.hostname) || u.hostname === "pages.github.io") return "";
  return u.origin + u.pathname;
}
const SRC_MAX = 1024 * 1024; // the source as typed (bytes)
// (a request carries the source as JSON, which can be up to about twice as long: quotes and
// new lines become two characters)
const BODY_MAX = 3 * 1024 * 1024;
const BODY_CUT = 16 * 1024 * 1024; // (past this an upload isn't read to the end: cut off)
const SMALL_MAX = 8192; // (every other Code Lab request)
const PIC_BODY_MAX = 128 * 1024; // ([2026-12-17] a profile picture: up to 60 KB, as base64 in JSON)
const TITLE_MAX = 80, DESC_MAX = 2000, COMMENT_MAX = 1000, NOTE_MAX = 500;
const COMMENTS_MAX = 2000; // (on one program)
const ACCOUNT_MAX = 50 * 1024 * 1024; // each account's programs together, as stored (compressed)
// per account: makes an hour and a day (the day's count is kept on disk: the other limits
// are in memory, like the rest of the server's, and start again when it restarts)
const LIMITS = {
  createHour: 10, createDay: 30, saveHour: 60, hideHour: 60, deleteHour: 30, voteHour: 120,
  comment10: 30, commentDay: 300, commentEditHour: 30, commentVoteHour: 120, pinHour: 60,
  reportHour: 5, reportHourStaff: 20, contestDay: 20, contestHour: 30,
  profileHour: 20, subPostHour: 30, subNewDay: 10, subscribeHour: 60, avatarDay: 6,
  inviteHour: 20, liveOpMinute: 1200, liveCursorMinute: 900
};
// [2026-12-17] collaborators: people a program's owner lets edit it with them, live
const COLLAB_MAX = 5, LIVE_LOG = 400, LIVE_WAIT = 25000, LIVE_AWAY = 45000, LIVE_IDLE = 10 * 60000;
// [2026-12-17] Against bots: one address can make many accounts (sign-ups are limited per
// address, 60 an hour), so the limits above (per account) are also kept per address, higher,
// as a school's or a family's people share one. Staff aren't limited by these.
const IP_LIMITS = { createHour: 40, saveHour: 600, comment10: 150, commentDay: 1500, voteHour: 600, commentVoteHour: 600, profileHour: 60, subPostHour: 60 };
// A new account (its first NEW_DAYS days) gets less: NEW_CREATE_DAY programs a day and
// NEW_ACCOUNT_MAX of space, so a pile of new accounts can't fill the disk.
const NEW_DAYS = 7, NEW_CREATE_DAY = 10, NEW_ACCOUNT_MAX = 5 * 1024 * 1024;
// [2026-12-23] And in its first 24 hours, code as typed: NEW_PROGRAM_MAX in one program,
// NEW_CODE_MAX in all of them together (junk 1 MB programs from brand-new accounts). A spin-off
// of someone else's program can be as big as that one (and NEW_SPIN_ROOM more); only what it
// adds counts towards the total.
const NEW_PROGRAM_MAX = 256 * 1024, NEW_CODE_MAX = 1024 * 1024, NEW_SPIN_ROOM = 32 * 1024;
// And nothing grows (programs, saves, thumbnails, comments, posts) while Code Lab's programs
// add up to LAB_MAX, or the disk has less than DISK_FREE_MIN free (env: LAB_MAX,
// LAB_DISK_FREE_MIN, in bytes). Phone notice when it happens.
const LAB_MAX = Number(process.env.LAB_MAX) || 8 * 1024 * 1024 * 1024;
const DISK_FREE_MIN = Number(process.env.LAB_DISK_FREE_MIN) || 1024 * 1024 * 1024;
const FULL_TEXT = "Code Lab is out of room right now. Digits and Kineto have been told: try again later.";
// [2026-12-17] profiles, subpages, notifications, canvas sizes, thumbnails
const DISPLAY_MAX = 30, BIO_MAX = 500, SUB_TITLE_MAX = 80, SUB_POST_MAX = 2000, SUB_POSTS_MAX = 300, NOTES_MAX = 300, NOTES_PAGE = 20, PINS_MAX = 2;
const CANVAS_MIN = 100, CANVAS_MAX = 1000; // (a ProcessingJS program's width and height, each: [2026-12-19] any whole number, was 400, 500 or 600)
const THUMB_MAX = 60 * 1024, THUMB_SIDE = 256;
// display names nobody can take (besides another account's username): they'd pass for staff
const RESERVED = ["digitsofpi", "digits", "kineto", "admin", "administrator", "moderator", "mod", "helper", "dev", "developer", "dk", "digitsandkineto", "staff", "owner", "system", "codelab"];
const CONTEST_TITLE_MAX = 100, CONTEST_DESC_MAX = 5000;
// [2026-12-16] What a program can be reported for. The full list waits for the project
// guidelines: change it here (the website asks for it, /api/lab/config).
// ([2026-12-17] controversial: politics, religion pushed on people, and the like, against the guidelines)
const REPORT_REASONS = { ai: "AI-generated", inappropriate: "Inappropriate", controversial: "Politics or religion", stolen: "Stolen or plagiarized" };
Object.setPrototypeOf(REPORT_REASONS, null);
const REPORT_DAYS = 30; // (reports go after 30 days, as the chat reports do)
// [2026-12-25] reports the server writes by itself (not reasons people can pick)
const AUTO_REASONS = { letters: "Unusual letters (automatic)", explicit: "Explicit words (automatic)", data: "Picture data from a new account (automatic)", picture: "Thumbnail flagged by the PC check (automatic)" };
// [2026-12-16] Hot: votes, less and less as a program gets older:
//   hot = votes / (hours since it was made + HOT_OFFSET) ^ HOT_GRAVITY
// (the usual time-decayed form). A bigger HOT_GRAVITY lets new programs take over sooner.
// [2026-12-17] Was 1.8 and 2: a couple of quick votes put a new program on top. Now a day's
// head start (24) and a gentler fall (1.5): 3 votes in its first hour (0.026) is about 10
// votes a day old (0.030) or 30 votes three days old (0.032), so a good one lasts days.
const HOT_GRAVITY = 1.5, HOT_OFFSET = 24;
const PAGE = 30;
const INDEX_EVERY = 15000;
const MIT = "Released under the MIT license: https://opensource.org/licenses/MIT";

// ids: 12 lower-case letters and numbers for programs (unguessable: a hidden program opens
// only by its link, and the same on any file system), 10 for comments and reports
const LEARN = require("./scores-lab-learn");
const PIX = require("./scores-lab-pasted");
const ID_RE = /^[a-z0-9]{12}$/, SUB_RE = /^[a-z0-9]{10}$/;
// [2026-12-17] a link to a Code Lab program (in comments, updates and bios: see cleanKeep)
// [2026-12-19] both forms: .../codelab/?p=ID and .../codelab/program/ID (what the address bar shows now; ID is m[1] or m[2])
const PROG_LINK = /(?:https?:\/\/)?(?:www\.)?digitsandkineto\.com\/(?:test\/)?codelab\/?(?:program\/([a-z0-9]{12})(?![a-z0-9])(?:[?#][^\s]*)?|(?:full\.html)?\?(?:[^\s#?]*&)?p=([a-z0-9]{12})(?![a-z0-9])(?:[&#][^\s]*)?)/gi;
const PROG_URL = "https://digitsandkineto.com/codelab/?p=", PROG_LINKS_MAX = 10;
// [2026-12-30] links to our own games and pages stay too, with a party invite on the end if there is one
// (so people can ask others to join). Only these pages: any other path could spell something.
const SITE_PAGES = "about|account|aero-2000|dash-parkour|dkconverter|fph|generic|leaderboard|livestream|maze-man-2|notifications|path-of-light|privacy|terms|updates|wumpus-hunt";
const SITE_LINK = new RegExp("(?<![\\w.@/-])(?:https?://)?(?:www\\.)?digitsandkineto\\.com(?![\\w.-]*[\\w-])(?:/((?:test/)?(?:games/)?(?:" + SITE_PAGES + "))(?![\\w-]))?/?(?:\\?party=([\\w-]{4,20}))?(?![\\w/?=&#%@-]|\\.\\w)", "gi");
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
  if (kind === "web") return ""; // (an address, not code)
  const lines = copy.map((c) => "Copyright (c) " + c.y + " " + c.n).concat(MIT);
  if (kind === "py") return lines.map((l) => "# " + l).join("\n") + "\n"; // (Python's comments)
  if (kind === "lua") return lines.map((l) => "-- " + l).join("\n") + "\n"; // (Lua's)
  return kind === "html" ? "<!--\n" + lines.map((l) => "  " + l).join("\n") + "\n-->\n" : "/*\n" + lines.map((l) => " * " + l).join("\n") + "\n */\n";
}
// a file as it comes back from the editor: the header taken off (also with Windows line ends)
function stripHeader(kind, s, copy) {
  const h = header(kind, copy);
  if (s.startsWith(h)) return s.slice(h.length);
  const hw = h.replace(/\n/g, "\r\n");
  return s.startsWith(hw) ? s.slice(hw.length) : s;
}
// [2026-12-18] any of our headers at the top of a file, whoever's name is in it and however it was
// spaced (a program pasted in from another Code Lab program, or saved twice, came back with its
// header again and got a second one on top): all taken off, the right one is put back on. Only a
// comment of nothing but "Copyright (c) YEAR NAME" lines and our MIT line counts.
const OWN_LINE = /^Copyright \(c\) \d{4} \w+$/;
function stripAnyHeaders(kind, s) {
  if (kind === "web") return s;
  for (let n = 0; n < 12; n++) {
    const m = kind === "html" ? /^\s*<!--([\s\S]*?)-->[ \t]*(?:\r?\n)?/.exec(s) : kind === "py" ? /^\s*((?:#[^\n]*(?:\n|$))+)/.exec(s) : kind === "lua" ? /^\s*((?:--[^\n]*(?:\n|$))+)/.exec(s) : /^\s*\/\*([\s\S]*?)\*\/[ \t]*(?:\r?\n)?/.exec(s);
    if (!m) return s;
    const lines = m[1].split(/\r?\n/).map((l) => (kind === "py" ? l.replace(/^\s*#\s?/, "") : kind === "lua" ? l.replace(/^\s*--\s?/, "") : l.replace(/^\s*\*?\s?/, "")).trim()).filter(Boolean);
    if (!lines.includes(MIT) || !lines.every((l) => l === MIT || OWN_LINE.test(l))) return s;
    s = s.slice(m[0].length);
  }
  return s;
}
const withHeaders = (files, copy) => { const o = {}; for (const k of Object.keys(files)) o[k] = header(k, copy) + files[k]; return o; };

// ---- text in ----
const chars = (s) => Array.from(s).length;
// [2026-12-19] no text-direction overrides or isolates in anyone's words (U+202A-202E, U+2066-2069): one could make the text after a name run backwards
const BIDI = /[\u202a-\u202e\u2066-\u2069]/g;
const oneLine = (v) => String(v == null ? "" : v).replace(BIDI, "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
const manyLines = (v) => String(v == null ? "" : v).replace(BIDI, "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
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
    v = stripAnyHeaders(k, v);
    if (EMBED[fmt]) { // (blank is fine while it is being made)
      v = String(v).trim();
      if (v && !(v = pagesUrl(v))) return { error: "The address has to be your GitHub Pages site, like https://yourname.github.io/yourgame/ (https, and no port, ? or #)." };
    }
    files[k] = v;
    size += Buffer.byteLength(v, "utf8");
  }
  return size > SRC_MAX ? { tooBig: true, size } : { files, size };
}
const sha = (files) => crypto.createHash("sha256").update(JSON.stringify(files)).digest("hex");
// a JPEG's width and height (from its first frame header), or null if it isn't a JPEG
function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) return null;
    const mk = buf[i + 1];
    if (mk === 0xff) { i++; continue; }
    if (mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7)) { i += 2; continue; }
    if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}
// a thumbnail from a request: {} (none sent), { buf } or { error }. A data: URL of a JPEG,
// at most 256 x 256 and 60 KB (the editor makes it 250 x 250, from the program's canvas)
function thumbIn(v) {
  if (v === undefined || v === null || v === "") return {};
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(v));
  if (!m) return { error: "That thumbnail isn't a JPEG." };
  const buf = Buffer.from(m[1], "base64");
  if (buf.length > THUMB_MAX) return { error: "That thumbnail is too big." };
  const sz = jpegSize(buf);
  if (!sz || !sz.w || !sz.h || sz.w > THUMB_SIDE || sz.h > THUMB_SIDE) return { error: "That thumbnail isn't a JPEG of up to 250 x 250." };
  return { buf };
}
// a ProcessingJS program's canvas: { w, h }, each CANVAS_MIN to CANVAS_MAX
function canvasIn(fmt, v, was) {
  if (fmt !== "pjs") return {};
  if (v === undefined || v === null) return { canvas: was };
  const w = Math.floor(Number(v.w)), h = Math.floor(Number(v.h));
  if (!(w >= CANVAS_MIN && w <= CANVAS_MAX && h >= CANVAS_MIN && h <= CANVAS_MAX)) return { error: "The canvas is " + CANVAS_MIN + " to " + CANVAS_MAX + " wide and high." };
  return { canvas: w === 400 && h === 400 ? undefined : { w, h } };
}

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
  const REPORTS_FILE = path.join(DIR, "reports.json.gz"), CREPORTS_FILE = path.join(DIR, "creports.json.gz"), SREPORTS_FILE = path.join(DIR, "sreports.json.gz");
  fs.mkdirSync(PDIR, { recursive: true, mode: 0o700 });
  const fileOf = (id) => path.join(PDIR, id.slice(0, 2), id + ".lab");
  const cfileOf = (id) => path.join(CDIR, id.slice(0, 2), id + ".json.gz");
  const snapOf = (rid) => path.join(RDIR, rid + ".lab");
  const TDIR = path.join(DIR, "t");
  // [2026-12-17] profile pictures: av/ID.jpg once a moderator approved it, av/new/ID.jpg until then
  const AVDIR = path.join(DIR, "av");
  // ([2026-12-19] also "rej" (a rejected one, kept so a helper can undo) and "prev" (the one an approval replaced))
  const avOf = (id, pending) => path.join(AVDIR, pending === true ? "new" : pending || "", Math.floor(Number(id)) + ".jpg");
  // [2026-12-17] room left (see LAB_MAX): the disk is looked at every 30 seconds at most
  let diskAt = 0, diskOk = true, fullTold = 0, labMax = opts.labMax || LAB_MAX;
  function roomLeft() {
    const t = now();
    if (t - diskAt > 30000) {
      diskAt = t;
      try { if (fs.statfsSync) { const st = fs.statfsSync(DIR); diskOk = st.bavail * st.bsize >= DISK_FREE_MIN; } } catch (e) { diskOk = true; }
    }
    let total = 0;
    for (const v of usedBy.values()) total += v;
    const room = diskOk && total < labMax;
    if (!room && t - fullTold > 6 * 3600000) { fullTold = t; log("CODE LAB: out of room", diskOk ? "(LAB_MAX)" : "(the disk)"); notify("Code Lab is out of room", "New programs, code saves and comments are stopped. " + (diskOk ? "Its programs reached LAB_MAX (scores-lab.js)." : "The Pi's disk is nearly full."), ADMIN_URL); }
    return room;
  }
  const thumbOf = (id) => path.join(TDIR, id.slice(0, 2), id + ".jpg");
  // ([2026-12-31] which picture it is, so one a moderator dismissed isn't flagged again)
  const thumbHash = (id) => { try { return crypto.createHash("sha256").update(fs.readFileSync(thumbOf(id))).digest("hex").slice(0, 24); } catch (e) { return ""; } };
  // (from scores-server.js: an account's role and dev name, and the account of a username)
  const infoOf = opts.infoOf || (() => null);
  const idOfName = opts.idOfName || (() => undefined);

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
  // free: { accountId: { by, at } }   [2026-12-18] accounts whose limit on new programs is lifted (staff set it, /api/admin/lab/unlimited)
  // bytes: { accountId: [day, n] }   the source bytes an unlimited account uploaded today (DAY_DATA a day)
  let I = { programs: {}, days: {}, gone: {}, free: {}, bytes: {} };
  const dayKey = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  let V = {}; // votes: { programId: { accountId: at } }
  let dirty = false, votesDirty = false, profilesDirty = false, notesDirty = false;
  // [2026-12-17] profiles: { accountId: { display, rawDisplay, bio, rawBio, pins: [programId],
  //   sub: { id, title, at, posts: [{ id, x, raw, at }], subs: { accountId: at } } } }
  const PROFILES_FILE = path.join(DIR, "profiles.json.gz"), NOTES_FILE = path.join(DIR, "notes.json.gz");
  const P = readGz(PROFILES_FILE, {});
  // notifications: { accountId: { seen: at, list: [{ id, at, k, by, pid, title, cid, sub, x }] } }
  //   k: "comment" (on your program), "reply" (to your comment), "thread" (in a thread you
  //   wrote in), "sub" (a post on a subpage you're subscribed to)
  const NT = readGz(NOTES_FILE, {});
  const usedBy = new Map(); // account id -> its programs' bytes on disk
  const kids = new Map(); // program id -> Set of its spin-offs' ids
  const busy = new Set(); // programs being written now
  const addKid = (m) => { if (m.parent) { if (!kids.has(m.parent.id)) kids.set(m.parent.id, new Set()); kids.get(m.parent.id).add(m.id); } };
  const dropKid = (m) => { const s = m.parent && kids.get(m.parent.id); if (s) { s.delete(m.id); if (!s.size) kids.delete(m.parent.id); } };
  function load() {
    const saved = readGz(INDEX_FILE, null);
    I = { programs: (saved && saved.programs) || {}, days: (saved && saved.days) || {}, gone: (saved && saved.gone) || {}, free: (saved && saved.free) || {}, bytes: (saved && saved.bytes) || {} };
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
    // ([2026-12-17] nobody votes for their own program: any from before go)
    for (const pid of Object.keys(V)) { const by = I.programs[pid].by; if (V[pid][by]) { delete V[pid][by]; if (!Object.keys(V[pid]).length) delete V[pid]; votesDirty = true; } }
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
        for (const pid of Object.keys(I.bytes || {})) if (I.bytes[pid][0] !== today) delete I.bytes[pid];
        writeGz(INDEX_FILE, { at: now(), ...I });
      } catch (e) { dirty = true; log("CODE LAB: INDEX SAVE FAILED", e.message); }
    }
    if (votesDirty) {
      votesDirty = false;
      try { writeGz(VOTES_FILE, V); } catch (e) { votesDirty = true; log("CODE LAB: VOTES SAVE FAILED", e.message); }
    }
    if (profilesDirty) {
      profilesDirty = false;
      try { writeGz(PROFILES_FILE, P); } catch (e) { profilesDirty = true; log("CODE LAB: PROFILES SAVE FAILED", e.message); }
    }
    if (notesDirty) {
      notesDirty = false;
      try { writeGz(NOTES_FILE, NT); } catch (e) { notesDirty = true; log("CODE LAB: NOTIFICATIONS SAVE FAILED", e.message); }
    }
  }
  load();
  flush();
  setInterval(flush, INDEX_EVERY).unref();

  // the reports (each file written when it changes: reports are few)
  const R = { p: readGz(REPORTS_FILE, {}), c: readGz(CREPORTS_FILE, {}), s: readGz(SREPORTS_FILE, {}) }; // (s: posts on subpages, [2026-12-19])
  const saveReports = (k) => writeGz(k === "p" ? REPORTS_FILE : k === "s" ? SREPORTS_FILE : CREPORTS_FILE, R[k]);
  function reportsPrune() {
    const old = now() - REPORT_DAYS * 86400000;
    for (const k of ["p", "c", "s"]) {
      let n = 0;
      for (const r of Object.values(R[k])) if (r.at < old) { delete R[k][r.id]; if (k === "p") try { fs.unlinkSync(snapOf(r.id)); } catch (e) {} n++; }
      if (n) saveReports(k);
    }
  }
  reportsPrune();
  setInterval(reportsPrune, 3600000).unref();

  // [2026-12-19] "@name" in a comment, bio or update stays when that's a real account (set from the server, see handle)
  let mentionOk = null;
  // ---- contests: { id: { id, title, desc, by, name, at, ends, closed, entries: [{ pid, by,
  // at }], winners: [pid] } }: ends 0 for no end; one entry per account (entering again swaps it)
  const CONTESTS_FILE = path.join(DIR, "contests.json.gz");
  const K = Object.setPrototypeOf(readGz(CONTESTS_FILE, {}), null); // ([2026-12-27] no built-in names: "constructor" isn't a contest)
  const saveK = () => writeGz(CONTESTS_FILE, K);
  const contestOpen = (k) => !k.closed && !k.done && (!k.ends || now() < k.ends);
  // [2026-12-19] public contests: anyone can post one, it waits for a moderator (st: "pending", then "ok" or "rejected";
  // the ones staff post, and every older one, are "ok"). phase: "signup" (open), "active" (sign-up closed, running), "finished" (done).
  const ckOk = (k) => !k.st || k.st === "ok";
  const contestPhase = (k) => (k.done ? "finished" : contestOpen(k) ? "signup" : "active");
  const CONTEST_TEAMS_MAX = 20, CONTEST_TEAM_SIZE_MAX = 20, CONTEST_MAX_GOING = 3, CONTEST_UPDATES_MAX = 50, CONTEST_BRACKET_MAX = 3000, CONTEST_REWARD_MAX = 500;
  // who hears a contest's updates: the people who entered and the ones who follow it, except the ones who stopped
  const followers = (k) => [...new Set([...k.entries.map((e) => e.by), ...(k.signups || []), ...(k.subs || [])])].filter((x) => !(k.muted || []).includes(x));
  const following = (k, id) => followers(k).includes(id);
  const teamOf = (k, id) => (k.teams || []).find((t) => t.members.includes(id));
  function contestView(k, me, nameOf, full) {
    const live = k.entries.filter((e) => { const m = I.programs[e.pid]; return m && listed(m, nameOf); });
    const mine = me && k.entries.find((e) => e.by === me.id);
    const out = { id: k.id, title: k.title, description: k.desc, by: who(k.by, nameOf, k.name), at: k.at, ends: k.ends || 0, open: contestOpen(k), ...(k.closed ? { closed: true } : {}), entries: live.length, ...(mine ? { mine: mine.pid, ...(mine.team ? { myTeam: mine.team } : {}) } : {}), ...(k.mode === "set" && me && teamOf(k, me.id) ? { myTeam: teamOf(k, me.id).name, assigned: true } : {}),
      phase: contestPhase(k), mode: k.mode || "solo", scoring: k.fmt || "score", ...(k.reward ? { reward: k.reward } : {}), ...(ckOk(k) ? {} : { status: k.st }),
      ...(me && k.by === me.id ? { own: true } : {}) };
    // [2026-12-21] set teams: people sign up first (by name), and are put on teams afterwards
    if (k.mode === "set") {
      const up = (k.signups || []).filter((x) => nameOf(x));
      out.signups = up.length;
      if (me && up.includes(me.id)) out.signedUp = true;
      if (full) out.people = up.map((x) => ({ id: x, name: nameOf(x) }));
    }
    if (!full && k.done) out.podium = (k.winners || []).filter((pid) => live.some((e) => e.pid === pid)).slice(0, 3).map((pid) => ({ title: I.programs[pid].title, author: who(I.programs[pid].by, nameOf, I.programs[pid].name) }));
    // [2026-12-26] the Contests page's cards: the attached program's picture, how many follow it,
    // and (once it's over) the winner and when it ended, so the list needs no call per contest
    if (!full) {
      const ap = k.program && I.programs[k.program];
      if (ap && listed(ap, nameOf)) out.program = card(ap, nameOf);
      out.followers = followers(k).length;
      if (k.done) {
        const w = (k.winners || []).find((pid) => live.some((e) => e.pid === pid));
        if (w) out.winner = card(I.programs[w], nameOf);
        out.ended = k.doneAt || k.ends || k.at;
      }
    }
    if (full) {
      out.updates = (k.updates || []).slice().reverse().map((u) => ({ id: u.id, text: u.x, at: u.at }));
      out.followers = followers(k).length;
      if (k.mode === "set") out.teams = (k.teams || []).map((t) => ({ name: t.name, members: t.members.filter((x) => nameOf(x)).map((x) => ({ id: x, name: nameOf(x) })) }));
      if (me) out.subscribed = following(k, me.id);
      if (k.bracket) out.bracket = k.bracket;
      if (me && k.by === me.id) out.removed = (k.removed || []).filter((x) => nameOf(x)).map((x) => ({ id: x, name: nameOf(x) }));
      const scored = live.filter((e) => typeof e.score === "number");
      out.stats = { players: live.length, scored: scored.length, ...(scored.length ? { top: Math.max(...scored.map((e) => e.score)) } : {}), updates: (k.updates || []).length };
      // the attached program (a starter or example), as a card, only while it's still listed
      const ap = k.program && I.programs[k.program];
      if (ap && listed(ap, nameOf)) out.program = card(ap, nameOf);
      const win = (k.winners || []).filter((pid) => live.some((e) => e.pid === pid));
      const place = (pid) => (win.indexOf(pid) < 0 ? 1e9 : win.indexOf(pid));
      out.winners = win;
      const byScore = k.fmt !== "bracket" && scored.length;
      out.programs = live.slice().sort((a, z) => place(a.pid) - place(z.pid) || (byScore ? (typeof z.score === "number" ? z.score : -Infinity) - (typeof a.score === "number" ? a.score : -Infinity) : 0) || a.at - z.at).map((e) => ({ ...card(I.programs[e.pid], nameOf), entered: e.at, ...(e.team ? { team: e.team } : {}), ...(typeof e.score === "number" ? { score: e.score } : {}), ...(win.indexOf(e.pid) >= 0 ? { winner: win.indexOf(e.pid) + 1 } : {}) }));
    }
    return out;
  }
  // a contest's title, rules and end from a request (Digits and Kineto and the helpers only:
  // not filtered, links and all)
  function contestIn(b, k, nameOf, user) {
    // user: the person posting when they aren't staff: their words are filtered and the starter program must be theirs
    const flt = (s) => (user ? F.clean(s, mentionOk) : s);
    const title = b.title === undefined && k ? k.title : flt(oneLine(b.title));
    const desc = b.description === undefined && k ? k.desc : flt(manyLines(b.description));
    const reward = b.reward === undefined && k ? k.reward || "" : flt(manyLines(b.reward));
    if (chars(reward) > CONTEST_REWARD_MAX) return { error: "The rewards are up to " + CONTEST_REWARD_MAX + " characters." };
    const mode = b.mode === undefined ? (k && k.mode) || "solo" : String(b.mode), fmt = b.scoring === undefined ? (k && k.fmt) || "score" : String(b.scoring);
    if (!["solo", "team", "set"].includes(mode)) return { error: "A contest is solo or team-based." };
    if (!["score", "bracket"].includes(fmt)) return { error: "A contest is score-based or a bracket." };
    if (!title) return { error: "Give the contest a title." };
    if (chars(title) > CONTEST_TITLE_MAX) return { error: "A contest's title is up to " + CONTEST_TITLE_MAX + " characters." };
    if (chars(desc) > CONTEST_DESC_MAX) return { error: "A contest's rules are up to " + CONTEST_DESC_MAX + " characters." };
    const ends = b.ends === undefined && k ? k.ends : b.ends ? (typeof b.ends === "number" ? b.ends : Date.parse(String(b.ends))) : 0;
    if (ends && !(ends > 0)) return { error: "That end date couldn't be read." };
    // an optional program to start from: it must exist and be in the lists (not hidden by its
    // owner or a moderator); "" or null takes it off; left out keeps what was there
    let program = k ? k.program || "" : "";
    if (b.program !== undefined && b.program !== null && b.program !== "") {
      const pid = String(b.program);
      const m = ID_RE.test(pid) && I.programs[pid];
      if (!m || !listed(m, nameOf)) return { error: "That program isn't there, or it's hidden: pick one that's in the lists." };
      if (user && m.by !== user.id) return { error: "Pick one of your own programs." };
      program = pid;
    } else if (b.program === null || b.program === "") program = "";
    if (user && !program) return { error: "Attach your program for the contest: what people start from or what the contest is about." };
    // [2026-12-19] mode "set": the person running it sets the teams: [{ name, members: [D&K usernames] }], up to 20 teams of 20 people, each person on one team
    let teams = k && k.teams ? k.teams : [];
    if (mode !== "set") teams = [];
    else if (b.teams !== undefined) {
      if (!Array.isArray(b.teams) || b.teams.length > CONTEST_TEAMS_MAX) return { error: "A contest can have up to " + CONTEST_TEAMS_MAX + " teams." };
      const seenName = new Set(), seenUser = new Set();
      teams = [];
      for (const raw of b.teams) {
        const tname = flt(oneLine(raw && raw.name)).slice(0, 40).trim();
        if (!tname) return { error: "Give every team a name." };
        if (seenName.has(tname.toLowerCase())) return { error: "Two teams are called " + tname + ": give each its own name." };
        seenName.add(tname.toLowerCase());
        const names = Array.isArray(raw.members) ? raw.members : [];
        if (names.length > CONTEST_TEAM_SIZE_MAX) return { error: "A team can have up to " + CONTEST_TEAM_SIZE_MAX + " people." };
        const members = [];
        for (const nm of names) {
          const clean = oneLine(nm).replace(/^@/, "").trim();
          if (!clean) continue;
          const uid = idOfName(clean.toLowerCase());
          if (!uid || !nameOf(uid)) return { error: "There's no D&K account called " + clean.slice(0, 30) + " (check the spelling)." };
          if (seenUser.has(uid)) return { error: nameOf(uid) + " is on two teams: a person can be on one." };
          seenUser.add(uid);
          members.push(uid);
        }
        teams.push({ name: tname, members });
      }
    }
    return { title, desc, ends: Math.floor(ends || 0), program, mode, fmt, reward, teams };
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
  // [2026-12-25] an account that's banned or deleted takes its votes (on programs and comments) and
  // its subscriptions (to subpages and contests) with it. What was taken comes back, so a deleted
  // account that's put back gets them again. Returns { accountId: { votes, cvotes, subs, follows } }
  function takeAccounts(ids) {
    const gone = new Set(ids.map(Number)), out = {};
    if (!gone.size) return out;
    const of = (id) => out[id] || (out[id] = { votes: {}, cvotes: [], subs: {}, follows: [] });
    for (const pid of Object.keys(V)) {
      let hit = false;
      for (const a of Object.keys(V[pid])) if (gone.has(Number(a))) { of(Number(a)).votes[pid] = V[pid][a]; delete V[pid][a]; hit = true; }
      if (!hit) continue;
      if (I.programs[pid]) { I.programs[pid].votes = Object.keys(V[pid]).length; dirty = true; }
      if (!Object.keys(V[pid]).length) delete V[pid];
      votesDirty = true;
      lists.at = 0;
    }
    for (const pid of Object.keys(I.programs)) {
      if (!fs.existsSync(cfileOf(pid))) continue;
      const C = cfOf(pid);
      let hit = false;
      const list = C.list.map((c) => {
        const mine = Object.keys(c.v || {}).filter((a) => gone.has(Number(a)));
        if (!mine.length) return c;
        hit = true;
        const v = { ...c.v };
        for (const a of mine) { of(Number(a)).cvotes.push([pid, c.id, v[a]]); delete v[a]; }
        return { ...c, v, s: Object.values(v).reduce((t, n) => t + n, 0) };
      });
      if (hit) saveC(pid, { ...C, list });
    }
    for (const [owner, pr] of Object.entries(P)) for (const a of Object.keys((pr.sub && pr.sub.subs) || {})) {
      if (!gone.has(Number(a))) continue;
      of(Number(a)).subs[owner] = pr.sub.subs[a];
      delete pr.sub.subs[a];
      profilesDirty = true;
    }
    let contests = false;
    for (const k of Object.values(K)) {
      const mine = (k.subs || []).filter((a) => gone.has(Number(a)));
      if (!mine.length) continue;
      for (const a of mine) of(Number(a)).follows.push(k.id);
      K[k.id] = { ...k, subs: k.subs.filter((a) => !gone.has(Number(a))) };
      contests = true;
    }
    if (contests) saveK();
    flush();
    return out;
  }
  function giveBack(id, was) {
    if (!was) return;
    for (const [pid, at] of Object.entries(was.votes || {})) {
      if (!I.programs[pid]) continue;
      (V[pid] = V[pid] || {})[id] = at;
      I.programs[pid].votes = Object.keys(V[pid]).length;
      votesDirty = dirty = true;
      lists.at = 0;
    }
    for (const [pid, cid, v] of was.cvotes || []) {
      if (!I.programs[pid]) continue;
      const C = cfOf(pid);
      if (C.list.some((c) => c.id === cid)) saveC(pid, { ...C, list: C.list.map((c) => { if (c.id !== cid) return c; const nv = { ...(c.v || {}), [id]: v }; return { ...c, v: nv, s: Object.values(nv).reduce((t, n) => t + n, 0) }; }) });
    }
    for (const [owner, at] of Object.entries(was.subs || {})) if (P[owner] && P[owner].sub) { (P[owner].sub.subs = P[owner].sub.subs || {})[id] = at; profilesDirty = true; }
    let contests = false;
    for (const cid of was.follows || []) if (K[cid] && !(K[cid].subs || []).includes(id)) { K[cid] = { ...K[cid], subs: (K[cid].subs || []).concat(id) }; contests = true; }
    if (contests) saveK();
    flush();
  }
  // every account that has a vote or a subscription anywhere
  function voterIds() {
    const out = new Set();
    for (const v of Object.values(V)) for (const a of Object.keys(v)) out.add(Number(a));
    for (const pid of Object.keys(I.programs)) if (fs.existsSync(cfileOf(pid))) for (const c of cfOf(pid).list) for (const a of Object.keys(c.v || {})) out.add(Number(a));
    for (const pr of Object.values(P)) for (const a of Object.keys((pr.sub && pr.sub.subs) || {})) out.add(Number(a));
    for (const k of Object.values(K)) for (const a of k.subs || []) out.add(Number(a));
    return [...out];
  }

  // a program goes for good, with its comments and votes (its spin-offs stay: they keep its
  // title and author)
  function removeProgram(m, by) {
    endRoom(m.id);
    try { fs.unlinkSync(fileOf(m.id)); } catch (e) { if (e.code !== "ENOENT") throw e; }
    try { fs.unlinkSync(cfileOf(m.id)); } catch (e) {}
    try { fs.unlinkSync(thumbOf(m.id)); } catch (e) {}
    ccache.delete(m.id);
    if (m.build) { BUILDS.remove(m.build.bid); ASSETS.dropBuild(m.build.bid); }
    for (const pr of Object.values(P)) if (pr.pins && pr.pins.includes(m.id)) { pr.pins = pr.pins.filter((x) => x !== m.id); profilesDirty = true; }
    if (kids.has(m.id)) I.gone[m.id] = { title: m.title, name: m.name, by: m.by, at: now() };
    delete I.programs[m.id];
    dropKid(m);
    if (V[m.id]) { delete V[m.id]; votesDirty = true; }
    usedBy.set(m.by, (usedBy.get(m.by) || 0) - m.zs);
    dirty = true;
    lists.at = 0;
    log("CODE LAB: deleted", m.id, "(" + m.title + ") by", by);
  }
  // [2026-12-18] staff lifted the limit (I.free), but only while the account doesn't look like a script
  // (scores-guard.js: bursts, machine-regular spacing, the same thing again and again): then the
  // normal limits are back for a while (15 minutes, then 2 hours, then 24)
  const BOT = require("./scores-guard").bots(now, log);
  const listedFree = (id) => !!(I.free && I.free[id]);
  const lifted = (id) => listedFree(id) && !BOT.flagged(id);
  const watch = (id, kind, fp) => (listedFree(id) ? BOT.note(id, kind, typeof fp === "function" ? fp() : fp) : null);
  const scriptText = (id) => { const f = BOT.flagged(id); return f ? "This account's limits are back for " + Math.max(1, Math.ceil((f.until - now()) / 60000)) + " minutes: what it was doing looked like a script (" + f.why + ")." : ""; };
  // [2026-12-18] an unlimited account: no count limits (makes, saves, docs sends) and no total-space cap,
  // but at most DAY_DATA bytes of code and pictures uploaded a day (kept on disk with the index)
  const DAY_DATA = 50 * 1024 * 1024;
  const dayBytes = (id) => { const d = I.bytes && I.bytes[id]; return d && d[0] === dayKey(now()) ? d[1] : 0; };
  const addBytes = (id, n) => { if (!I.bytes) I.bytes = {}; I.bytes[id] = [dayKey(now()), dayBytes(id) + n]; dirty = true; };
  const dataFull = (id, n) => lifted(id) && dayBytes(id) + n > DAY_DATA;
  const DATA_TEXT = "That's the 50 MB of uploads a day this account gets. Try again tomorrow.";
  const madeToday = (pid) => { const d = I.days[pid]; return d && d[0] === dayKey(now()) ? d[1] : 0; };
  // [2026-12-25] a report the server writes by itself (AUTO_REASONS): one open at a time for a program
  // [2026-12-30] the check on Digits' PC (dk-pc-check.py) flags a thumbnail: a report like any other automatic one
  // It is hidden until a moderator decides: Dismiss shows it again, and then this version is left alone.
  async function pcFlag(id, note) {
    const m = I.programs[String(id)];
    if (!m || !m.th) return false;
    // (once dismissed: not again until the thumbnail changes)
    if (m.thOk ? m.thOk === thumbHash(m.id) : m.cleared === m.v) return true;
    autoReport(m, "picture", String(note || "").replace(/[\x00-\x1f<>]/g, " ").slice(0, 200));
    if (m.mod) return true;
    if (busy.has(m.id) || !(await setMeta(m, { mod: { by: "Code Lab", at: now(), auto: true } }))) return false; // (the PC tries again)
    lists.at = 0;
    modTold(m.by, "Your program \"" + m.title + "\" was hidden: an automatic check flagged its picture. A moderator will check it.", "An automatic check.", m.id, m.title);
    return true;
  }
  function autoReport(m, reason, note) {
    if (Object.values(R.p).some((r) => r.pid === m.id && r.auto && r.reason === reason && r.state === "open")) return;
    const r = { id: newId((k) => !!R.p[k], 10), at: now(), by: "Code Lab", byId: 0, byRole: "auto", auto: true, pid: m.id, title: m.title, author: { id: m.by, name: m.name }, v: m.v, th: thumbHash(m.id), reason, note, state: "open" };
    try { fs.mkdirSync(RDIR, { recursive: true, mode: 0o700 }); fs.copyFileSync(fileOf(m.id), snapOf(r.id)); } catch (e) {}
    R.p[r.id] = r;
    saveReports("p");
    log("CODE LAB: automatic report", r.id, "on", m.id, "(" + reason + ")");
    notify("Code Lab: " + AUTO_REASONS[reason], "\"" + m.title + "\" by " + m.name + ": " + note, ADMIN_URL + "?labreport=" + r.id, "warning");
  }
  // [2026-12-26] enough reputable people reporting a program hides it until a moderator looks.
  // A reporter counts if the account is REPUTE_DAYS old, has two different programs of its own
  // in the lists, and says why in words no other counted reporter used. Accounts sharing a
  // device count once (and the author's never count). [2026-12-26] One that doesn't say why
  // counts half (the same account and device rules).
  const REPUTE_REPORTS = 4, REPUTE_DAYS = 3, REPUTE_PROGRAMS = 2;
  const why = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  function reputable(aid, ctx) {
    const born = ctx.born ? ctx.born(aid) : 0;
    if (!ctx.nameOf(aid) || !born || now() - born < REPUTE_DAYS * 86400000) return false;
    const mine = new Set();
    for (const x of Object.values(I.programs)) {
      // (a spin-off nobody changed isn't a program of one's own)
      if (x.by !== aid || !listed(x, ctx.nameOf) || (x.parent && I.programs[x.parent.id] && I.programs[x.parent.id].h === x.h)) continue;
      mine.add(x.h);
      if (mine.size >= REPUTE_PROGRAMS) return true;
    }
    return false;
  }
  async function autoHide(m, ctx) {
    if (!m || m.mod || m.cleared === m.v || busy.has(m.id)) return;
    const said = new Set(), devices = new Set((ctx.devices ? ctx.devices(m.by) : []));
    let n = 0, people = 0;
    for (const r of Object.values(R.p).filter((x) => x.pid === m.id && !x.auto && x.state === "open").sort((a, b) => a.at - b.at)) {
      const words = why(r.note), ds = ctx.devices ? ctx.devices(r.byId) : [];
      if ((words && said.has(words)) || ds.some((d) => devices.has(d)) || !reputable(r.byId, ctx)) continue;
      if (words) said.add(words);
      for (const d of ds) devices.add(d);
      n += words ? 1 : 0.5;
      people++;
    }
    if (n < REPUTE_REPORTS || !(await setMeta(m, { mod: { by: "Code Lab", at: now(), auto: true } }))) return;
    lists.at = 0;
    log("CODE LAB: hidden automatically:", m.id, "(" + people + " reports, worth " + n + ")");
    modTold(m.by, "Your program \"" + m.title + "\" was hidden: several people reported it. A moderator will check it.", "Reports from other people.", m.id, m.title);
    notify("Code Lab: hidden automatically", "\"" + m.title + "\" by " + m.name + " was reported by " + people + " people and is hidden. Check it: Dismiss shows it again, Hide keeps it hidden.", ADMIN_URL + "?labreport=" + Object.values(R.p).find((x) => x.pid === m.id && x.state === "open").id, "warning");
  }
  // [2026-12-26] a new account's program with a lot of data in its code (PIX.data: a picture written as
  // text, whatever its names) waits for a moderator: out of the lists, and only its owner, its
  // collaborators and the staff can open it (prog). Dismiss shows it, and the same data isn't held
  // again (dataOk). Saved again while it waits: the open report gets the new version to look at.
  const DATA_NOTE = "A new account's program has a lot of data written in its code (it could be a picture). Only its owner can see it until you look: Dismiss shows it, Hide keeps it hidden.";
  function heldTold(m, d, first) {
    autoReport(m, "data", DATA_NOTE + " (" + Math.max(1, Math.round(d.size / 1024)) + " KB of data)");
    const r = Object.values(R.p).find((x) => x.pid === m.id && x.auto && x.reason === "data" && x.state === "open");
    if (r && r.v !== m.v) { try { fs.copyFileSync(fileOf(m.id), snapOf(r.id)); r.v = m.v; saveReports("p"); } catch (e) {} }
    lists.at = 0;
    log("CODE LAB: held for a moderator:", m.id, "(" + d.size + " characters of data)");
    if (first) modTold(m.by, "Your program \"" + m.title + "\" is waiting for a moderator to check it, because it has a lot of data written in its code (like a picture) and the account is new. Until then, only you can see it.", "New accounts' programs with pictures written as code are checked first.", m.id, m.title);
  }
  const EXPLICIT_NOTE = "Its title or description has explicit words. Check the program and its picture.";
  const LETTERS_NOTE = "Its title or description uses letters the word filter can't read (look-alikes from other alphabets, or English mixed with Russian or Greek letters). Check what it says.";
  const oddText = (t) => !!t && (F.oddLetters(t.title) || F.oddLetters(t.desc));

  // ---- what a browser sees ----
  // an account: its username, Code Lab display name, and DEV or HELPER (and which dev: their
  // names have their own looks). fb: the name kept with a program or comment, for a gone account
  function who(id, nameOf, fb) {
    const i = infoOf(id) || {}, pr = P[id];
    return { id, name: nameOf(id) || fb || "", ...(pr && pr.display ? { display: String(pr.display).replace(BIDI, "") } : {}), ...(pr && pr.av ? { av: pr.av } : {}), ...(i.role ? { role: i.role } : {}), ...(i.dev ? { dev: i.dev } : {}) };
  }
  // ---- notifications ----
  function noteTo(to, n) {
    if (!to || to === n.by) return;
    const box = NT[to] || (NT[to] = { seen: 0, list: [] });
    box.list.unshift({ id: newId((k) => box.list.some((y) => y.id === k), 10), at: now(), ...n });
    if (box.list.length > NOTES_MAX) box.list.length = NOTES_MAX;
    notesDirty = true;
  }
  // [2026-12-25] no news of comments that aren't there: by a banned or deleted account, deleted, or on a
  // program that's deleted (its owner's account gone too). Checked when read, so an undeleted account's come back
  function noteShown(n, nameOf) {
    if (!["comment", "reply", "thread", "sub"].includes(n.k)) return true;
    if (!nameOf(n.by)) return false;
    const m = n.pid ? I.programs[n.pid] : null;
    if (n.pid && (!m || !nameOf(m.by))) return false;
    if (n.k === "sub") return true;
    return !!m && cfOf(n.pid).list.some((c) => !c.del && c.by === n.by && (c.id === n.cid || c.re === n.cid) && Math.abs(c.at - n.at) < 5000);
  }
  const notesOf = (id, nameOf) => (NT[id] ? NT[id].list.filter((n) => noteShown(n, nameOf)) : []);
  const unseen = (id, nameOf) => { const box = NT[id]; return box ? box.list.filter((n) => n.at > box.seen && noteShown(n, nameOf)).length : 0; };
  // [2026-12-23] something of yours was hidden, taken down or turned down: you're told, with what the helper or dev typed
  // (from "D&K team", not from them by name), in Code Lab's notifications and in the site's notice
  function modTold(to, what, why, pid, title) {
    if (!to) return;
    const reason = String(why == null ? "" : why).replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, 300) || "It broke the rules.";
    noteTo(to, { k: "mod", by: 0, name: "D&K team", ...(pid ? { pid, title } : {}), x: what + " Why: " + reason });
    if (opts.tell) opts.tell(to, { text: what, why: reason });
  }
  // [2026-12-28] a temp ban is in your notifications too (the ban box says it while it lasts; this stays after)
  function banTold(to, secs, why) {
    const n = secs >= 86400 ? [Math.round(secs / 86400), "day"] : secs >= 3600 ? [Math.round(secs / 3600), "hour"] : secs >= 60 ? [Math.round(secs / 60), "minute"] : [secs, "second"];
    noteTo(to, { k: "mod", by: 0, name: "D&K team", x: "Your account was banned for " + n[0] + " " + n[1] + (n[0] === 1 ? "" : "s") + "." + (why ? " Why: " + why : "") });
  }
  // ---- subpages ----
  // [2026-12-17] a subpage is one of its owner's programs (pid), with a little more: people
  // subscribe to it, and its owner posts updates on it that reach them as notifications. (One
  // from before, with no program: its posts only, until its owner picks one.)
  function subView(owner, sub, me, nameOf, role) {
    // [2026-12-19] a post a moderator hid shows only to its owner and the staff (marked hidden); the staff can show it again
    const isStaff = role === "dev" || role === "helper";
    const m = sub.pid ? I.programs[sub.pid] : null;
    const prog = m && m.by === owner && (!m.mod || (me && me.id === owner)) ? m : null;
    return { id: sub.id, title: prog ? prog.title : sub.title, ...(sub.pid ? { pid: sub.pid, program: prog ? card(prog, nameOf) : null } : {}), at: sub.at, owner: who(owner, nameOf), posts: sub.posts.filter((x) => !x.mod || isStaff || (me && me.id === owner)).slice(-100).reverse().map((x) => ({ id: x.id, text: x.x, at: x.at, ...(x.up ? { edited: x.up } : {}), ...(x.mod ? { hidden: true, ...(isStaff ? { hiddenBy: x.mod.by } : {}) } : {}) })), ...(isStaff ? { staff: true } : {}), subs: Object.keys(sub.subs || {}).length, ...(me && sub.subs && sub.subs[me.id] ? { subscribed: true } : {}), ...(me && me.id === owner ? { mine: true } : {}) };
  }
  // a spin-off's parent, as it is now (or as it was, once it's deleted)
  function parentView(m, nameOf) {
    if (!m.parent) return null;
    const p = I.programs[m.parent.id];
    if (p) return { id: p.id, title: p.title, name: nameOf(p.by) || p.name, ...(nameOf(p.by) ? {} : { gone: true }) };
    const g = I.gone[m.parent.id] || m.parent;
    return { id: m.parent.id, title: g.title, name: nameOf(g.by) || g.name, gone: true };
  }
  // the original program at the top of a spin-off chain (as far as the chain still goes)
  function originView(m, nameOf) {
    let p = m, n = 0;
    while (p.parent && n++ < 200) { const up = I.programs[p.parent.id]; if (!up) break; p = up; }
    if (p === m || (m.parent && p.id === m.parent.id)) return null;
    return { id: p.id, title: p.title, name: nameOf(p.by) || p.name, ...(p.parent || !nameOf(p.by) ? { gone: true } : {}) };
  }
  const visibleKids = (id, nameOf) => [...(kids.get(id) || [])].map((k) => I.programs[k]).filter((k) => k && listed(k, nameOf));
  // ---- [2026-12-17] live editing. While a program with collaborators is open, its editors
  // share a room here (in memory only): the files as they are now, the latest edits, and who's
  // there with their cursor. Each edit says which version of the text it was made on, and is
  // merged with the ones made since (scores-ot.js). Saving is as always (anyone in the room);
  // a room nobody's in for 10 minutes goes, with any changes nobody saved. ----
  const rooms = new Map(), roomMaking = new Map();
  // [2026-12-19] Digits and Kineto (dev) can edit every documentation program (an entry's docs) without being added
  const roles = new Map();
  const devDoc = (m, me) => !!me && roles.get(me.id) === "dev" && DOCS.isDoc(m.id);
  const canEdit = (m, me) => !!me && (m.by === me.id || !!(m.collab && m.collab[me.id]) || devDoc(m, me));
  // [2026-12-24] a collab or invites map without one person (undefined: nobody left)
  const without = (map, uid) => { const rest = { ...map }; delete rest[uid]; return Object.keys(rest).length ? rest : undefined; };
  // [2026-12-24] once: Digitsofpi was added to programs without being asked. Each becomes a request they can accept
  let unaskedRun = null;
  function unasked(idOfName, nameOf) {
    const marker = path.join(DIR, "invites-1.done");
    if (unaskedRun || fs.existsSync(marker)) return unaskedRun;
    const uid = idOfName("digitsofpi");
    if (!uid) return null;
    unaskedRun = (async () => {
      let n = 0, left = 0;
      for (const id of Object.keys(I.programs)) {
        const m = I.programs[id];
        if (!m || !m.collab || !m.collab[uid] || m.by === uid) continue;
        if (await setMeta(m, { collab: without(m.collab, uid), invites: { ...(m.invites || {}), [uid]: now() } })) {
          n++;
          noteTo(uid, { k: "collab", by: m.by, name: nameOf(m.by), pid: id, title: m.title });
        } else left++;
      }
      if (!left) fs.writeFileSync(marker, String(n));
      lists.at = 0;
      log("CODE LAB: " + n + " programs Digitsofpi was added to are requests now");
    })().catch((e) => log("CODE LAB: invites move failed", e.message)).finally(() => { unaskedRun = null; });
    return unaskedRun;
  }
  // [2026-12-25] once: documentation descriptions left as the blank template get written (scores-lab-docs-fill.js)
  let filledRun = null;
  function fillDocs() {
    const marker = path.join(DIR, "docfill-3.done"); // (3: two more Lua ones, 2026-12-27)
    if (filledRun || fs.existsSync(marker)) return filledRun;
    const { BLANK, DESCS } = require("./scores-lab-docs-fill");
    filledRun = (async () => {
      let n = 0, left = 0;
      for (const [entry, desc] of Object.entries(DESCS)) {
        const pid = DOCS.pidOf(entry), m = pid && I.programs[pid];
        if (!m || !BLANK.test(String(m.desc || ""))) continue;
        if (await setMeta(m, { desc })) n++; else left++;
      }
      if (!left) fs.writeFileSync(marker, String(n));
      if (n) log("CODE LAB: " + n + " documentation descriptions written");
    })().catch((e) => log("CODE LAB: docs fill failed", e.message)).finally(() => { filledRun = null; });
    return filledRun;
  }
  // [2026-12-25] once: lazerman1's p5 fill, turned down for its blank description, is finished for them and approved
  let fillFixRun = null;
  function fillFix() {
    const marker = path.join(DIR, "docfill-2.done"), pid = "mqigudkk71d7";
    if (fillFixRun || fs.existsSync(marker)) return fillFixRun;
    fillFixRun = (async () => {
      const m = I.programs[pid];
      if (!m || DOCS.pidOf("p5/fill")) return fs.writeFileSync(marker, "skipped");
      if (busy.has(pid)) return;
      busy.add(pid);
      try {
        const { files } = await readFiles(pid);
        const js = String(files.js || "").replace("drawn after if before the next fill command", "drawn after it, until the next fill command").replace(/perameter/g, "parameter");
        const out = { ...files, js };
        const zfiles = await squeeze(Buffer.from(JSON.stringify(out)));
        if (I.programs[pid] !== m) return;
        const desc = "fill: The inside color\n\nParameters:\n- red, green, blue: numbers from 0 to 255 (how much of each color)\n- or one number from 0 (black) to 255 (white), or a color name or hex like \"#ff0000\"\n- alpha (optional, with numbers): 0 is see-through, 255 is solid\n\nReturns: nothing you need (it sets the color for the shapes drawn after it)\n\nExample: fill(255, 0, 0); rect(20, 20, 200, 200);";
        const next = { ...m, desc, title: "Documentation: fill", size: m.size + Buffer.byteLength(js) - Buffer.byteLength(String(files.js || "")), h: sha(out), zs: zfiles.length, v: m.v + 1, up: now() };
        delete next.raw;
        delete next.votes;
        writeFile(next, zfiles);
        keep(next, m.zs);
      } finally { busy.delete(pid); }
      DOCS.revive("p5/fill", pid, { id: 1, name: "Digitsofpi" });
      lists.at = 0;
      fs.writeFileSync(marker, "done");
      log("CODE LAB: p5 fill documentation finished and approved");
    })().catch((e) => log("CODE LAB: fill fix failed", e.message)).finally(() => { fillFixRun = null; });
    return fillFixRun;
  }
  async function roomOf(m) {
    let r = rooms.get(m.id);
    if (r) return r;
    if (!roomMaking.has(m.id)) roomMaking.set(m.id, readFiles(m.id).then(({ files }) => {
      const room = { id: m.id, rev: 0, files: withHeaders(files, m.copy), log: [], people: new Map(), pv: 0, waiters: new Set(), idle: now(), chat: [], cseq: 0 };
      rooms.set(m.id, room);
      return room;
    }).finally(() => roomMaking.delete(m.id)));
    return roomMaking.get(m.id);
  }
  function wake(room) { const w = [...room.waiters]; room.waiters.clear(); for (const f of w) f(); }
  function endRoom(id) { const r = rooms.get(id); if (r) { rooms.delete(id); r.gone = true; wake(r); } }
  function here(room, me, cur) {
    const was = room.people.get(me.id);
    const p = was || { id: me.id, color: (() => { const used = new Set([...room.people.values()].map((x) => x.color)); let c = 0; while (used.has(c)) c++; return c; })() };
    p.at = now();
    if (cur !== undefined) p.cur = cur;
    room.people.set(me.id, p);
    room.idle = now();
    if (!was || cur !== undefined) { room.pv++; wake(room); }
  }
  function curIn(v, m) {
    if (!v || typeof v !== "object" || !FORMATS[m.format].includes(v.f)) return null;
    const r = Math.floor(Number(v.r)), c = Math.floor(Number(v.c));
    return r >= 0 && c >= 0 && r < 1e6 && c < 1e6 ? { f: v.f, r, c } : null;
  }
  // [2026-12-19] the chat of a room: the last CHAT_KEPT messages while the room is there (cs: the last one the page has)
  const CHAT_KEPT = 100;
  function roomView(room, m, rev, nameOf, cs) {
    const people = [...room.people.values()].map((p) => ({ ...who(p.id, nameOf), color: p.color, ...(p.cur ? { cur: p.cur } : {}) }));
    const out = { rev: room.rev, pv: room.pv, people, v: (I.programs[m.id] || m).v, ...(room.saved ? { saved: room.saved } : {}), cs: room.cseq };
    const fresh = room.chat.filter((x) => x.seq > (cs === undefined ? room.cseq - 30 : cs));
    if (fresh.length) out.chat = fresh.map((x) => ({ seq: x.seq, at: x.at, text: x.x, by: who(x.by, nameOf) }));
    if (rev !== undefined && rev < room.rev) out.ops = room.log.filter((e) => e.rev > rev).map((e) => ({ rev: e.rev, by: e.by, cid: e.cid, seq: e.seq, ops: e.ops }));
    return out;
  }
  // (away: gone from the room; nobody for a while: the room goes)
  setInterval(() => {
    for (const room of rooms.values()) {
      let left = false;
      for (const [k, p] of room.people) if (now() - p.at > LIVE_AWAY) { room.people.delete(k); left = true; }
      if (left) { room.pv++; wake(room); }
      if (!room.people.size && now() - room.idle > LIVE_IDLE && !room.waiters.size) rooms.delete(room.id);
    }
  }, 15000).unref();
  // an edit's steps, as sent: checked
  function stepsIn(v, m) {
    if (!Array.isArray(v) || !v.length || v.length > 500) return null;
    const out = [];
    for (const x of v) {
      if (!x || typeof x !== "object" || !FORMATS[m.format].includes(x.f) || !Number.isInteger(x.p) || x.p < 0) return null;
      if (typeof x.i === "string" && x.d === undefined && x.i.length) out.push({ f: x.f, p: x.p, i: x.i });
      else if (x.i === undefined && Number.isInteger(x.d) && x.d > 0) out.push({ f: x.f, p: x.p, d: x.d });
      else return null;
    }
    return out;
  }

  // [2026-12-24] the folded parts a save keeps: the first line of each, per file. Left out: what was there stays.
  function foldsIn(fmt, sent, was) {
    if (!sent || typeof sent !== "object") return was;
    const out = {};
    for (const k of FORMATS[fmt]) {
      const rows = [...new Set((Array.isArray(sent[k]) ? sent[k] : []).filter((n) => Number.isInteger(n) && n >= 0 && n < 1e6))].sort((a, b) => a - b).slice(0, 500);
      if (rows.length) out[k] = rows;
    }
    return Object.keys(out).length ? out : undefined;
  }

  function view(m, files, me, nameOf) {
    const C = cfOf(m.id);
    return {
      id: m.id, format: m.format, title: m.title, description: m.desc, ...(tagsOf(m.desc).length ? { tags: tagsOf(m.desc) } : {}),
      author: who(m.by, nameOf, m.name),
      at: m.at, up: m.up, v: m.v, hidden: !!(m.hidden || m.mod), ...(m.mod ? { modHidden: true } : {}), ...(m.mod && m.mod.auto ? { waiting: true } : {}),
      ...(m.canvas ? { canvas: m.canvas } : {}), ...(m.th ? { thumb: m.th } : {}), ...(m.folds ? { folds: m.folds } : {}),
      size: m.size, max: SRC_MAX, copy: m.copy.map((c) => "Copyright (c) " + c.y + " " + c.n),
      votes: m.votes || 0, ...(me && V[m.id] && V[m.id][me.id] ? { voted: true } : {}),
      parent: parentView(m, nameOf), origin: originView(m, nameOf), spinoffs: visibleKids(m.id, nameOf).length,
      comments: C.list.filter((c) => !c.del && nameOf(c.by)).length, ...(C.lock ? { locked: true } : {}),
      ...(me && me.id === m.by ? { mine: true } : {}),
      // ([2026-12-17] the people who edit it with its owner; collab: you're one of them)
      ...(m.collab ? { editors: Object.keys(m.collab).map(Number).filter((x) => nameOf(x)).map((x) => who(x, nameOf)) } : {}),
      ...(me && m.by !== me.id && ((m.collab && m.collab[me.id]) || devDoc(m, me)) ? { collab: true } : {}),
      // [2026-12-24] requests nobody has answered yet: the owner sees who, the person asked sees that they were
      ...(me && me.id === m.by && m.invites ? { invites: Object.keys(m.invites).map(Number).filter((x) => nameOf(x)).map((x) => who(x, nameOf)) } : {}),
      ...(me && m.invites && m.invites[me.id] ? { invited: true } : {}),
      ...(m.build ? { build: buildView(m, me) } : {}),
      ...(files ? { files: withHeaders(files, m.copy) } : {})
    };
  }
  // [2026-12-21] tags: the #words in a program's description (up to 8). A colour like #ff8800 isn't one.
  function tagsOf(desc) {
    const out = [], re = /(?:^|[\s(\[,.!?:;])#([a-z0-9][a-z0-9_-]{1,23})(?![a-z0-9_-])/gi;
    let m;
    while (out.length < 8 && (m = re.exec(String(desc || "")))) {
      const t = m[1].toLowerCase();
      if (!/[a-z]/.test(t) || (/^(?:[0-9a-f]{6}|[0-9a-f]{8})$/.test(t) && /[0-9]/.test(t)) || out.includes(t)) continue;
      out.push(t);
    }
    return out;
  }
  // [2026-12-21] a list narrowed: ?tag=games (every program in it has that tag), ?f=p5,py (only those languages)
  function narrowed(arr, url) {
    const tag = String(url.searchParams.get("tag") || "").replace(/^#/, "").toLowerCase().slice(0, 24);
    const langs = String(url.searchParams.get("f") || "").split(",").filter((f) => FORMATS[f]);
    if (tag) arr = arr.filter((m) => tagsOf(m.desc).includes(tag));
    if (langs.length) arr = arr.filter((m) => langs.includes(m.format));
    return arr;
  }
  // a program in a list
  // (made by someone: its owner, or a person who edits it with them)
  const madeBy = (m, aid) => m.by === aid || !!(m.collab && m.collab[aid]);
  const others = (m, nameOf) => Object.keys(m.collab || {}).map(Number).filter((x) => x !== m.by && nameOf(x));
  const card = (m, nameOf) => ({ ...(others(m, nameOf).length ? { with: others(m, nameOf).map((x) => who(x, nameOf)) } : {}), id: m.id, format: m.format, title: m.title, author: who(m.by, nameOf, m.name), at: m.at, up: m.up, votes: m.votes || 0, ...(tagsOf(m.desc).length ? { tags: tagsOf(m.desc) } : {}), ...(m.th ? { thumb: m.th } : {}), ...(m.parent ? { spinoff: true } : {}), ...(m.hidden || m.mod ? { hidden: true } : {}) });
  // in the lists: not hidden (by its owner or a moderator), and its account is still there
  const listed = (m, nameOf) => !m.hidden && !m.mod && !!nameOf(m.by);
  // on a creator's profile ([2026-12-27] and counted there): their own, hidden ones too (a moderator's hide only for
  // the creator, mine), and ones made with others that are in the lists
  const onProfile = (m, aid, mine, nameOf) => (m.by === aid ? !m.mod || !!mine : madeBy(m, aid) && listed(m, nameOf));
  // [2026-12-18] documentation: the entries, and the programs people send for them (scores-lab-docs.js)
  // [2026-12-19] outside pictures, sounds, videos, scripts, styles and links in HTML programs: checked by hand (scores-lab-assets.js)
  const ASSETS = require("./scores-lab-assets").open({ dir: DIR, now, log });
  // [2026-12-21] a Godot or Unity game uploaded as a .zip (scores-lab-builds.js): kept in files, played only once a moderator said yes
  const BUILDS = require("./scores-lab-builds").open({ dir: DIR, now, log });
  // [2026-12-25] people's own pictures, sounds and videos, checked by a moderator (scores-lab-media.js)
  const MEDIA = require("./scores-lab-media").open({ dir: DIR, now, log });
  // [2026-12-21] a linked GitHub account: a Godot or Unity program is shown from its maker's own github.io site (nothing stored here)
  const GH = require("./scores-lab-github").open({ dir: DIR, now, log });
  // [2026-12-24] game uploads kept on this server are on; DK_LAB_UPLOADS=0 switches them off
  const UPLOADS = () => process.env.DK_LAB_UPLOADS !== "0";
  // the address of a Godot or Unity program has to be on its maker's own linked GitHub Pages: "" if so, else what to tell them
  const pagesOwner = (ownerId, files) => {
    const web = files && files.web;
    if (!web) return "";
    const host = new URL(web).hostname;
    if (!GH.login(ownerId)) return "Link your GitHub account first (the Link GitHub button), so Code Lab knows the site is yours.";
    return GH.owns(ownerId, host) ? "" : "That site isn’t " + GH.login(ownerId) + "’s. The address has to start with https://" + GH.login(ownerId).toLowerCase() + ".github.io/";
  };
  BUILDS.tidy(new Set(Object.values(I.programs).filter((x) => x.build).map((x) => x.build.bid)));
  // what a program shows of its build: the public link once it is approved; the private one only to the owner and their editors
  function buildView(m, me) {
    const b = m.build;
    const yes = ASSETS.buildState(b.bid) === "ok";
    const mine = !!me && (me.id === m.by || !!(m.collab && m.collab[me.id]));
    return { at: b.at, size: b.size, n: b.n, approved: yes, ...(yes ? { url: "/lab/play/" + b.bid + "/index.html" } : {}), ...(mine ? { preview: "/lab/play/" + b.bid + "." + b.pv + "/index.html" } : {}) };
  }
  // (a documentation program is named "Documentation: <thing>": retitle, when an entry takes it)
  const retitle = (pid, title) => { const m = I.programs[pid]; if (m && m.title !== title && !busy.has(pid)) setMeta(m, { title, raw: undefined }).then((n) => { if (n) lists.at = 0; }, () => {}); };
  const DOCS = require("./scores-lab-docs").open({ dir: DIR, now, log, I: () => I, listed, card, who, noteTo, lifted, watch, scriptText, retitle });
  // [2026-12-19] once: a program whose file starts with its own copyright header again (the one shown above its code is added by the
  // server) or with the same header twice is tidied to one; and every documentation program is named "Documentation: <thing>"
  async function tidy() {
    const marker = path.join(DIR, "tidy-1.done");
    if (fs.existsSync(marker)) return;
    let hdr = 0, ttl = 0;
    const lead = (kind, s) => { let n = 0; for (; n < 12; n++) { const r = stripAnyHeaders(kind, s); if (r === s) break; s = r; } return n; };
    for (const id of Object.keys(I.programs)) {
      const m = I.programs[id];
      if (!m || busy.has(id)) continue;
      try {
        const { files } = await readFiles(id);
        if (I.programs[id] !== m) continue;
        const out = {};
        let changed = false;
        for (const k of Object.keys(files)) {
          const v = files[k], own = stripHeader(k, v, m.copy) !== v;
          out[k] = own || lead(k, v) >= 2 ? stripAnyHeaders(k, v) : v;
          if (out[k] !== v) changed = true;
        }
        if (!changed) continue;
        const zfiles = await squeeze(Buffer.from(JSON.stringify(out)));
        if (I.programs[id] !== m) continue;
        let size = 0;
        for (const k of Object.keys(out)) size += Buffer.byteLength(out[k], "utf8");
        const next = { ...m, size, h: sha(out), zs: zfiles.length };
        delete next.votes;
        writeFile(next, zfiles);
        keep(next, m.zs);
        hdr++;
      } catch (e) { log("CODE LAB: tidy skipped", id, e.message); }
    }
    for (const e of Object.values(DOCS.entries())) {
      const m = e.pid && I.programs[e.pid];
      const want = Array.from("Documentation: " + e.name).slice(0, TITLE_MAX).join("");
      if (!m || m.title === want || busy.has(m.id)) continue;
      try { if (await setMeta(m, { title: want, raw: undefined })) ttl++; } catch (er) { /* next time */ }
    }
    lists.at = 0;
    fs.writeFileSync(marker, new Date().toISOString());
    log("CODE LAB: tidy: " + hdr + " programs had a repeated copyright header taken off, " + ttl + " documentation programs renamed");
  }
  setTimeout(() => { tidy().catch((e) => log("CODE LAB: tidy failed", e.message)); }, 20000).unref();
  // [2026-12-26] once: take the thumbnails off programs with pasted-in pictures (the files stay),
  // and tell the moderators about listed programs with explicit titles
  async function sweepPictures() {
    const marker = path.join(DIR, "pasted-1.done");
    if (fs.existsSync(marker)) return;
    let off = 0;
    for (const id of Object.keys(I.programs)) {
      const m = I.programs[id];
      if (!m || busy.has(id)) continue;
      if (!m.mod && !m.hidden && PIX.explicit(m.title, m.desc)) autoReport(m, "explicit", EXPLICIT_NOTE);
      if (!m.th) continue;
      try {
        const { files } = await readFiles(id);
        if (I.programs[id] === m && PIX.pasted(files) && (await setMeta(m, { th: undefined }))) off++;
      } catch (e) { log("CODE LAB: couldn't check", id, e.message); }
    }
    lists.at = 0;
    fs.writeFileSync(marker, new Date(now()).toISOString() + "\n", { mode: 0o600 });
    log("CODE LAB: pasted pictures: took the thumbnail off " + off + " programs");
  }
  setTimeout(() => { sweepPictures().catch((e) => log("CODE LAB: picture sweep failed", e.message)); }, 30000).unref();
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
  // word starting with it, then anywhere in it), then creators whose name matches; each by votes.
  // [2026-12-17] by: only creators (their username or display name), the closest first
  function search(q, nameOf, by) {
    const qq = q.toLowerCase();
    const tiers = [[], [], [], [], []];
    for (const m of Object.values(I.programs)) {
      if (!listed(m, nameOf)) continue;
      if (by) {
        const n = (nameOf(m.by) || "").toLowerCase(), d = String((P[m.by] && P[m.by].display) || "").toLowerCase();
        const k2 = n === qq || d === qq ? 0 : n.startsWith(qq) || d.startsWith(qq) ? 1 : n.includes(qq) || d.includes(qq) ? 2 : -1;
        if (k2 >= 0) tiers[k2].push(m);
        continue;
      }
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
    if (title !== null) { out.title = F.clean(title || "Untitled", mentionOk); if (out.title !== (title || "Untitled")) raw.title = title; else delete raw.title; }
    if (desc !== null) { out.desc = F.clean(desc, mentionOk); if (out.desc !== desc) raw.desc = desc; else delete raw.desc; }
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
  const saveC = (id, C) => { writeGz(cfileOf(id), C); ccache.set(id, C); if (said) said.set(id, saidIn(C)); };
  // [2026-12-23] your commenting history: who said what on which program. Read from every comments file the first time
  // anyone asks, then kept up to date as comments are saved
  let said = null;
  // ([2026-12-27] with its kind: a question (q), or for a reply whether it answers one (a))
  const saidIn = (C) => {
    const qs = new Set(C.list.filter((c) => c.k === "q" && !c.re).map((c) => c.id));
    return C.list.filter((c) => !c.del).map((c) => ({ by: c.by, cid: c.id, x: c.x, at: c.at, s: c.s || 0, ...(c.re ? { re: c.re, ...(qs.has(c.re) ? { a: 1 } : {}) } : c.k === "q" ? { q: 1 } : {}) }));
  };
  function saidBy(id, nameOf) {
    if (!said) {
      said = new Map();
      for (const pid of Object.keys(I.programs)) { const C = ccache.get(pid) || readGz(cfileOf(pid), null); if (C) said.set(pid, saidIn(C)); }
    }
    const out = [];
    for (const [pid, list] of said) {
      const m = I.programs[pid];
      if (!m || !listed(m, nameOf)) continue;
      for (const c of list) if (c.by === id) out.push({ pid, title: m.title, cid: c.cid, text: c.x, at: c.at, score: c.s, kind: c.re ? "reply" : c.q ? "question" : "comment", ...(c.re ? { reply: true } : {}), ...(c.a ? { answer: true } : {}) });
    }
    return out.sort((a, b) => b.at - a.at);
  }
  function cview(c, me, owner, nameOf, co) {
    return {
      id: c.id, kind: c.k || "tip", ...(c.re ? { re: c.re } : {}), author: who(c.by, nameOf, c.name), text: c.x, at: c.at,
      ...(c.up ? { edited: c.up } : {}), ...(c.pin ? { pin: true } : {}), score: c.s || 0,
      ...(me && c.v && c.v[me.id] ? { myVote: c.v[me.id] } : {}), ...(me && me.id === c.by ? { mine: true } : {}), ...(c.by === owner || (co && co[c.by]) ? { owner: true } : {})
    };
  }
  // shown: not deleted, and its account is still there; pinned first, then by votes, then newest
  const shownComments = (C, nameOf) => C.list.filter((c) => !c.del && nameOf(c.by)).sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || (b.s || 0) - (a.s || 0) || b.at - a.at);
  // (the same comment, whatever its capitals, spacing or closing marks)
  const sameText = (t) => { const x = String(t).toLowerCase().replace(/\s+/g, " ").trim(); return x.replace(/[ .!?]+$/, "") || x; };
  function commentIn(v) {
    const raw = manyLines(v);
    if (!raw) return { error: "Write something first." };
    if (chars(raw) > COMMENT_MAX) return { error: "A comment is up to " + COMMENT_MAX + " characters." };
    const x = cleanKeep(raw);
    return { x, raw: x !== raw ? raw : undefined };
  }
  // [2026-12-17] F.clean, except that links to Code Lab programs stay (as the one address
  // https://digitsandkineto.com/codelab/?p=ID, which the website shows as the program's card).
  // Every other link is ### as before. The text between them is cleaned piece by piece.
  function cleanKeep(raw) {
    let out = "", last = 0, n = 0;
    const found = [];
    for (const m of raw.matchAll(PROG_LINK)) found.push({ at: m.index, text: m[0], url: PROG_URL + (m[1] || m[2]).toLowerCase() });
    for (const m of raw.matchAll(SITE_LINK)) {
      const page = (m[1] || "").toLowerCase(), party = m[2] || "";
      if (party && F.clean(party) !== party) continue; // (a bad word as a party code: ### like any link)
      found.push({ at: m.index, text: m[0], url: "https://digitsandkineto.com/" + (page ? page + "/" : "") + (party ? "?party=" + party : "") });
    }
    for (const l of found.sort((a, z) => a.at - z.at)) {
      if (n >= PROG_LINKS_MAX || l.at < last) continue;
      out += F.clean(raw.slice(last, l.at), mentionOk) + l.url;
      // (a full stop or a bracket right after the link is the sentence's, not the link's)
      const tail = /[.,!?;:)\]'"]+$/.exec(l.text);
      last = l.at + l.text.length - (tail ? tail[0].length : 0);
      n++;
    }
    return out + F.clean(raw.slice(last), mentionOk);
  }

  // ---- the routes: /api/lab/... (scores-server.js sends them here) ----
  // ctx: { me, role, ip, ok, fail, over, nameOf }, from scores-server.js
  async function handle(req, res, url, p0, ctx) {
    if (ctx.hasName) mentionOk = ctx.hasName;
    if (ctx.me) roles.set(ctx.me.id, ctx.role);
    const { me, ok, fail, over, nameOf } = ctx;
    await unasked(idOfName, nameOf);
    await fillDocs();
    await fillFix();
    const c = p0.slice(8); // "/program", "/create"...
    const TOO_BIG = "That program is too big: a program's code can be up to 1 MB.";
    const GONE = "There's no program at that link (it may have been deleted).";
    // [2026-12-23] a deleted or banned account's programs can't be opened, by anyone (they stay
    // on disk: undeleting the account brings them back)
    // [2026-12-26] and one waiting for a moderator (hidden by reports, or held: a new account's data)
    // opens only for its owner, its collaborators and the staff
    const waitOk = (m) => !(m.mod && m.mod.auto) || ctx.role === "dev" || ctx.role === "helper" || (!!me && madeBy(m, me.id));
    const prog = (pid) => { const m = I.programs[pid]; return m && nameOf(m.by) && waitOk(m) ? m : undefined; };
    if (req.method === "GET" && c.startsWith("/media/")) {
      if (over("labmedia", ctx.ip, 3000, 60000)) return fail(429, "Too many requests. Slow down a little.");
      if (!MEDIA.send(req, res, c.slice(7), (aid) => !!nameOf(aid))) return fail(404, "Not found.");
      return;
    }
    if (req.method === "GET" && c.startsWith("/play/")) {
      // [2026-12-21] a game build's files: /play/<build>/<path>, or /play/<build>.<private code>/<path> while it waits for a moderator
      if (over("labplay", ctx.ip, 4000, 60000)) return fail(429, "Too many requests. Slow down a little.");
      const parts = c.slice(6).split("/");
      const seg = parts.shift() || "";
      const [bid, pv] = seg.split(".");
      let rel = "";
      try { rel = parts.map(decodeURIComponent).join("/"); } catch (e) { return fail(404, "Not found."); }
      if (!rel || rel.endsWith("/")) rel += "index.html";
      const man = BUILDS.manifest(bid || "");
      const m = man && prog(man.pid);
      if (!m || !m.build || m.build.bid !== bid) return fail(404, "Not found.");
      const may = (pv && pv === m.build.pv) || (ASSETS.buildState(bid) === "ok" && listed(m, nameOf));
      if (!may || !BUILDS.send(req, res, bid, rel)) return fail(404, "Not found.");
      return;
    }
    if (req.method === "GET") {
      // ([2026-12-17] live editing has its own limit, per account: a class at one address edits together)
      if (c !== "/live" && over("labget", ctx.ip, 600, 60000) && ctx.role !== "dev" && ctx.role !== "helper") return fail(429, "Too many requests. Slow down a little.");
      const id = String(url.searchParams.get("id") || "");
      // ---- what the website needs to know: the formats, the limits, the report reasons ----
      if (c === "/config") return ok({ formats: FORMAT_NAMES, max: SRC_MAX, titleMax: TITLE_MAX, descMax: DESC_MAX, commentMax: COMMENT_MAX, reasons: REPORT_REASONS, media: true, ...(me ? { me: { id: me.id, name: me.name, ...(P[me.id] && P[me.id].display ? { display: String(P[me.id].display).replace(BIDI, "") } : {}), ...(P[me.id] && P[me.id].av ? { av: P[me.id].av } : {}) } } : {}) });
      // ---- [2026-12-26] the moderators: everyone with the helper role now, for the Contributors page ----
      if (c === "/team") return ok({ helpers: (ctx.helpers ? ctx.helpers() : []).filter((aid) => nameOf(aid)).sort((a, b) => a - b).map((aid) => who(aid, nameOf)) });
      // ---- a program, with its code (anyone with its link) ----
      if (c === "/program") {
        const m = ID_RE.test(id) && prog(id);
        if (!m) return fail(404, GONE, { gone: true });
        const { files } = await readFiles(id);
        const docFor = !m.hidden && !m.mod && DOCS.entryFor(m.id);
        return ok({ program: { ...view(m, files, me, nameOf), ...(docFor ? { docFor } : {}) } });
      }
      // ---- [2026-12-17] live editing: ?id=&join=1 to come in (the files as they are now), then
      // ?id=&rev=&pv= again and again: it answers when there are new edits (since rev), or
      // someone came, left or moved their cursor (pv), or after 25 seconds anyway ----
      if (c === "/live") {
        const m = ID_RE.test(id) && prog(id);
        if (!m) return fail(404, GONE, { gone: true });
        if (!me) return fail(401, "Sign in to your D&K account to edit with others.");
        if (!canEdit(m, me)) return fail(403, "You can't edit this program (anymore).", { noAccess: true });
        if (over("lablive", "p" + me.id, 1500, 60000)) return fail(429, "Too many requests. Slow down a little.");
        const room = await roomOf(m);
        here(room, me);
        // (fresh: nobody has changed it since the room was made: someone who was editing before a
        // restart puts back what they had, see /live/op restore)
        const cs0 = url.searchParams.get("cs") === null ? undefined : Math.floor(Number(url.searchParams.get("cs")));
        if (url.searchParams.get("join")) return ok({ ...roomView(room, m, undefined, nameOf), files: room.files, ...(room.rev === 0 ? { fresh: true } : {}) });
        const rev = Math.floor(Number(url.searchParams.get("rev"))), pv = Math.floor(Number(url.searchParams.get("pv")));
        const behind = () => rev < room.rev && (room.log.length ? room.log[0].rev <= rev + 1 : false);
        if (!(rev >= 0) || rev > room.rev || (rev < room.rev && !behind())) return ok({ reset: true, ...roomView(room, m, undefined, nameOf, cs0), files: room.files });
        if (rev === room.rev && !(pv < room.pv)) {
          await new Promise((done) => {
            const t = setTimeout(fin, LIVE_WAIT);
            function fin() { clearTimeout(t); room.waiters.delete(fin); done(); }
            room.waiters.add(fin);
            res.on("close", fin);
          });
          if (res.destroyed || res.writableEnded) return;
          if (room.gone || !I.programs[id] || !canEdit(I.programs[id], me)) return fail(403, "You can't edit this program (anymore).", { noAccess: true });
          here(room, me);
        }
        return ok(roomView(room, m, rev, nameOf, cs0));
      }
      // ---- [2026-12-17] programs' cards by id (?ids=a,b: up to 20), for program links in text.
      // A moderator-hidden or deleted program is left out ----
      if (c === "/cards") {
        const ids = String(url.searchParams.get("ids") || "").split(",").filter((k) => ID_RE.test(k)).slice(0, 20);
        const cards = {};
        for (const k of ids) { const m = prog(k); if (m && !m.mod) cards[k] = card(m, nameOf); }
        return ok({ cards });
      }
      // ---- the lists: Recent, Votes, Hot (?page=) ----
      if (c === "/list") {
        const sort = String(url.searchParams.get("sort") || "hot");
        if (!["recent", "votes", "hot"].includes(sort)) return fail(400, "Recent, Votes or Hot.");
        return ok({ sort, ...page(narrowed(sorted(sort, nameOf), url), url, nameOf) });
      }
      // ---- search: ?q= ----
      if (c === "/search") {
        if (over("labfind", ctx.ip, 40, 10000)) return fail(429, "Too many searches. Slow down a little.");
        const q = oneLine(url.searchParams.get("q")).slice(0, 60);
        if (!q) return ok({ q, programs: [], page: 0, more: false });
        return ok({ q, ...page(narrowed(search(q, nameOf, url.searchParams.get("in") === "author"), url), url, nameOf) });
      }
      // ---- a creator's programs, hidden ones too (?id= their account number). A moderator's
      // hide: only the creator sees those. An account that's gone: nothing. ----
      if (c === "/by") {
        const aid = Math.floor(Number(id));
        const name = nameOf(aid);
        if (!name) return fail(404, "There's no D&K account like that (or it's gone).", { gone: true });
        const mine = !!me && me.id === aid;
        // (ones made together are on everyone's profile; hidden ones too (they open with their link, and say hidden),
        // ones a moderator hid only on the owner's)
        const arr = Object.values(I.programs).filter((m) => onProfile(m, aid, mine, nameOf)).sort(url.searchParams.get("sort") === "votes" ? (a, b) => (b.votes || 0) - (a.votes || 0) || b.at - a.at : (a, b) => b.at - a.at); // [2026-12-19] ?sort=votes: most votes first (otherwise newest first)
        return ok({ author: who(aid, nameOf), ...page(arr, url, nameOf) });
      }
      // ---- a program's spin-offs (direct ones, not hidden): most votes first ----
      if (c === "/spinoffs") {
        if (!ID_RE.test(id)) return fail(404, GONE, { gone: true });
        const arr = visibleKids(id, nameOf).sort((a, b) => (b.votes || 0) - (a.votes || 0) || b.at - a.at);
        return ok(page(arr, url, nameOf));
      }
      // ---- contests: all of them (open ones first, newest first); one with its entries ----
      const isStaff = ctx.role === "dev" || ctx.role === "helper";
      const seeK = (k) => ckOk(k) || isStaff || (me && k.by === me.id);
      if (c === "/contests") return ok({ contests: Object.values(K).filter(seeK).sort((a, z) => (contestOpen(z) ? 1 : 0) - (contestOpen(a) ? 1 : 0) || z.at - a.at).slice(0, 200).map((k) => contestView(k, me, nameOf, false)), ...(isStaff ? { staff: true } : {}) });
      if (c === "/contest") {
        const k = K[id];
        if (!k || !seeK(k)) return fail(404, "There's no contest at that link (it may have been deleted).", { gone: true });
        return ok({ contest: contestView(k, me, nameOf, true), ...(isStaff ? { staff: true } : {}) });
      }
      // ---- [2026-12-17] a program's thumbnail: ?id= (&v= its version, for caching) ----
      if (c === "/thumb") {
        const m = ID_RE.test(id) && prog(id);
        let buf = null;
        if (m && m.th && !m.mod) try { buf = await fs.promises.readFile(thumbOf(id)); } catch (e) {}
        if (!buf) return fail(404, "No thumbnail.");
        res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": buf.length, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" });
        return res.end(buf);
      }
      // ---- [2026-12-17] a profile picture (approved by a moderator): ?id= (&v= its version) ----
      // [2026-12-26] or ?name= (a username), for programs; not for a banned or private account
      if (c === "/avatar") {
        const nm = String(url.searchParams.get("name") || "").toLowerCase();
        const aid = nm ? idOfName(nm) : Math.floor(Number(id));
        let buf = null;
        if (aid && P[aid] && P[aid].av && nameOf(aid) && !(nm && ctx.shut && ctx.shut(aid))) try { buf = await fs.promises.readFile(avOf(aid)); } catch (e) {}
        if (!buf) return fail(404, "No picture.");
        res.writeHead(200, { "Content-Type": "image/jpeg", "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin", "Content-Length": buf.length, "Cache-Control": nm ? "public, max-age=300" : "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" });
        return res.end(buf);
      }
      // ---- [2026-12-17] a profile: ?name= (a username) or ?id= (an account number) ----
      if (c === "/profile") {
        const nm = String(url.searchParams.get("name") || "").toLowerCase();
        const aid = nm ? idOfName(nm) : Math.floor(Number(id));
        if (!aid || !nameOf(aid)) return fail(404, "There's no D&K account with that name.", { gone: true });
        // [2026-12-21] a banned account shows only its name; a private one too (except to friends and staff)
        const why = ctx.shut && !(me && me.id === aid) ? ctx.shut(aid) : "";
        if (why) return ok({ profile: { id: aid, name: nameOf(aid), [why]: true, bio: "", pins: [], programs: 0 } });
        const pr = P[aid] || {};
        const pins = (pr.pins || []).map((x) => I.programs[x]).filter((x) => x && madeBy(x, aid) && listed(x, nameOf));
        // [2026-12-27] the number of programs: the ones anyone sees on the profile (hidden ones count; ones a moderator hid don't)
        const shown = Object.values(I.programs).filter((x) => onProfile(x, aid, false, nameOf));
        const count = shown.length;
        // Profile History, for everyone: comments, replies and questions on programs in the lists, and the votes on the
        // programs that count
        const stats = { comments: 0, replies: 0, questions: 0, votes: shown.reduce((t, x) => t + (x.votes || 0), 0) };
        for (const x of saidBy(aid, nameOf)) stats[x.kind === "reply" ? "replies" : x.kind === "question" ? "questions" : "comments"]++;
        return ok({ profile: { ...who(aid, nameOf), bio: pr.bio || "", pins: pins.map((x) => card(x, nameOf)), programs: count, stats, ...(pr.sub ? { sub: subView(aid, pr.sub, me, nameOf, ctx.role) } : {}), ...(me && me.id === aid && pr.avNew ? { avPending: true } : {}), ...(me && me.id === aid ? { mine: true, pinIds: pr.pins || [] } : {}) } });
      }
      // ---- [2026-12-17] your notifications (and how many are new) ----
      if (c === "/notes/count") return ok({ unseen: me ? unseen(me.id, nameOf) : 0 });
      // [2026-12-19] find a person: ?q= some letters of a username or a display name; up to 8 accounts to pick from
      if (c === "/people") {
        if (!me) return fail(401, "Sign in to look people up.");
        if (over("labpeople", "p" + me.id, 150, 60000)) return fail(429, "Too fast. Wait a moment.");
        const q = String(url.searchParams.get("q") || "").trim().toLowerCase().replace(/^@/, "").slice(0, 30);
        if (!q) return ok({ people: [] });
        const ids = ctx.people ? ctx.people(q, 8) : [];
        if (ids.length < 8) for (const k of Object.keys(P)) { const aid = Number(k); if (ids.length >= 8) break; if (!ids.includes(aid) && nameOf(aid) && P[k].display && String(P[k].display).toLowerCase().includes(q)) ids.push(aid); }
        return ok({ people: ids.filter((x) => nameOf(x)).map((x) => who(x, nameOf)) });
      }
      if (c === "/docs" || c.startsWith("/docs/")) return DOCS.get(c, url, ctx);
      // the outside addresses a moderator said yes to (the runner lets an HTML program use the ones it names)
      if (c === "/assets") return ok({ ok: ASSETS.approved() });
      if (c === "/media") {
        if (!me) return fail(401, "Sign in to your D&K account to see your files.");
        return ok({ files: MEDIA.mine(me.id), max: MEDIA.MAX });
      }
      if (c === "/notes") {
        if (!me) return fail(401, "Sign in to your D&K account to see your notifications.");
        // ([2026-12-17] 20 at a time, newest first: ?before=ID gives the ones after it. unread:
        // not clicked yet. fresh: newer than when the list was last opened, for the count)
        const box = { seen: (NT[me.id] || {}).seen || 0, list: notesOf(me.id, nameOf) };
        const before = String(url.searchParams.get("before") || "");
        const from = before ? box.list.findIndex((n) => n.id === before) + 1 : 0;
        const list = from > 0 || !before ? box.list.slice(from, from + NOTES_PAGE) : [];
        return ok({ unseen: unseen(me.id, nameOf), unread: box.list.filter((n) => !n.r).length, more: from + NOTES_PAGE < box.list.length && list.length > 0, notes: list.map((n) => ({ id: n.id, at: n.at, kind: n.k, ...(n.q ? { q: true } : {}), from: who(n.by, nameOf, n.name), ...(n.pid ? { pid: n.pid, title: (I.programs[n.pid] || {}).title || n.title } : {}), ...(n.cid ? { cid: n.cid } : {}), ...(n.con ? { con: n.con, ctitle: n.ct } : {}), ...(n.sub ? { sub: n.sub, owner: nameOf(n.owner) || "" } : {}), text: n.x, ...(n.at > box.seen ? { fresh: true } : {}), ...(n.r ? {} : { unread: true }) })) });
      }
      // ---- your own comments, newest first, 20 at a time ([2026-12-23]). [2026-12-27] Your profile's chat
      // page: ?kind=comments|replies|questions for one kind, ?sort=votes for the most votes first.
      // [2026-12-29] Devs and helpers can ask for somebody else's with ?id=ACCOUNT ----
      if (c === "/mycomments") {
        if (!me) return fail(401, "Sign in to your D&K account to see your comments.");
        const kind = { comments: "comment", replies: "reply", questions: "question" }[url.searchParams.get("kind")];
        const aid = id ? Math.floor(Number(id)) : me.id;
        if (aid !== me.id) {
          if (ctx.role !== "dev" && ctx.role !== "helper") return fail(403, "Only they can see their chat activity.");
          if (!nameOf(aid)) return fail(404, "There's no D&K account like that (or it's gone).", { gone: true });
        }
        let all = saidBy(aid, nameOf);
        if (kind) all = all.filter((x) => x.kind === kind);
        if (url.searchParams.get("sort") === "votes") all = all.slice().sort((a, b) => (b.score || 0) - (a.score || 0) || b.at - a.at);
        const from = Math.max(0, Math.floor(Number(url.searchParams.get("page")) || 0)) * 20;
        return ok({ comments: all.slice(from, from + 20), total: all.length, more: from + 20 < all.length });
      }
      // ---- a program's comments ----
      if (c === "/comments") {
        const m = (ID_RE.test(id) && prog(id)) || LEARN.lesson(id);
        if (!m) return fail(404, GONE, { gone: true });
        const C = cfOf(id);
        // (Tips & Thanks and Questions, each comment with its replies, oldest first)
        const shown = shownComments(C, nameOf);
        const top = shown.filter((x) => !x.re).slice(0, 500);
        const tops = new Set(top.map((x) => x.id));
        const replies = shown.filter((x) => x.re && tops.has(x.re)).sort((a, z) => a.at - z.at);
        const comments = top.map((x) => ({ ...cview(x, me, m.by, nameOf, m.collab), replies: replies.filter((r) => r.re === x.id).map((r) => cview(r, me, m.by, nameOf, m.collab)) }));
        return ok({ comments, ...(C.lock ? { locked: true } : {}), ...(me && me.id === m.by ? { mine: true } : {}), ...(me && ctx.role === "dev" ? { multiVote: true } : {}) });
      }
      return fail(404, "Not found.");
    }
    if (req.method !== "POST") return fail(404, "Not found.");
    // (signed in first: a big upload from nobody isn't read at all)
    if (!me) { res.setHeader("Connection", "close"); return fail(401, "Sign in to your D&K account to use Code Lab."); }
    // [2026-12-25] a picture, sound or video: the file itself is the body (not JSON)
    if (c === "/media") {
      const closeIt = () => res.setHeader("Connection", "close");
      const staffM = ctx.role === "dev" || ctx.role === "helper";
      if (!staffM && over("labmediaup", "p" + me.id, 20, 86400000)) { closeIt(); return fail(429, "That's a lot of uploads for one day. Try again tomorrow."); }
      const len = Number(req.headers["content-length"]) || 0, most = MEDIA.MAX.video;
      if (!len) { closeIt(); return fail(411, "The upload has to say how big it is."); }
      if (len > most) { closeIt(); return fail(413, "That file is too big: pictures up to 2 MB, sounds up to 5 MB, videos up to 12 MB."); }
      if (!roomLeft()) { closeIt(); return fail(507, FULL_TEXT, { noRoom: true }); }
      const parts = []; let got = 0;
      const buf = await new Promise((done) => {
        req.on("data", (d) => { got += d.length; if (got > most) { parts.length = 0; req.destroy(); return done(null); } parts.push(d); });
        req.on("end", () => done(Buffer.concat(parts)));
        req.on("error", () => done(null));
        req.on("close", () => done(got === len ? Buffer.concat(parts) : null));
      });
      if (!buf) return;
      const r = MEDIA.put(buf, url.searchParams.get("name"), me, staffM);
      if (r.error) return fail(400, r.error);
      if (r.item.state === "wait") notify("Code Lab: a file to check", me.name + " uploaded a " + r.item.kind + ".", ADMIN_URL, "frame_with_picture");
      return ok({ file: r.item });
    }
    // [2026-12-21] a game build: the zip itself is the body (not JSON), up to BUILDS.ZIP_MAX
    if (c === "/build") {
      if (!UPLOADS()) { res.setHeader("Connection", "close"); return fail(403, "Games are shown from your GitHub Pages site: link your GitHub account and put the site’s address in the program."); }
      const id = String(url.searchParams.get("id") || "");
      const m = ID_RE.test(id) && prog(id);
      const closeIt = () => res.setHeader("Connection", "close");
      if (!m) { closeIt(); return fail(404, GONE, { gone: true }); }
      if (m.by !== me.id) { closeIt(); return fail(403, "Only the person who made a program can upload its game.", { noAccess: true }); }
      if (!EMBED[m.format]) { closeIt(); return fail(400, "Only Godot and Unity programs take a game build."); }
      const staffU = ctx.role === "dev" || ctx.role === "helper";
      if (!staffU && over("labbuild", "p" + me.id, 30, 3600000)) { closeIt(); return fail(429, "That's a lot of uploads. Try again in a while."); }
      const len = Number(req.headers["content-length"]) || 0;
      if (!len) { closeIt(); return fail(411, "The upload has to say how big it is."); }
      if (len > BUILDS.ZIP_MAX) { closeIt(); return fail(413, "That zip is too big: a game can be up to " + Math.round(BUILDS.ZIP_MAX / 1048576) + " MB zipped.", { tooBig: true }); }
      const chunks = []; let n = 0, over80 = false;
      const zip = await new Promise((done) => {
        req.on("data", (d) => { n += d.length; if (n > BUILDS.ZIP_MAX) { over80 = true; chunks.length = 0; req.destroy(); done(null); return; } chunks.push(d); });
        req.on("end", () => done(Buffer.concat(chunks)));
        req.on("error", () => done(null));
        req.on("close", () => done(n === len ? Buffer.concat(chunks) : null));
      });
      if (!zip) { if (over80) return; return; }
      if (busy.has(id)) return fail(409, "That program is being saved. Try again in a moment.");
      busy.add(id);
      try {
        const cur = I.programs[id];
        if (!cur) return fail(404, GONE, { gone: true });
        let r;
        try { r = await BUILDS.put(zip, me.id, id, staffU, cur.build && cur.build.bid); }
        catch (e) { if (e instanceof BUILDS.Bad) return fail(400, e.message); log("CODE LAB: game build failed:", e && e.message); return fail(500, "The game couldn't be unpacked. Try again."); }
        const old = cur.build;
        busy.delete(id);
        const next = await setMeta(cur, { build: { bid: r.bid, pv: r.pv, at: now(), size: r.size, n: r.n } });
        busy.add(id);
        if (!next) { BUILDS.remove(r.bid); return fail(409, "That program changed while it uploaded. Try again."); }
        if (old) BUILDS.remove(old.bid);
        ASSETS.build(r.bid, "/lab/play/" + r.bid + "." + r.pv + "/index.html", r.n + " files, " + (r.size / 1048576).toFixed(1) + " MB (" + next.format + ")", me, id, old && old.bid);
        if (ctx.role === "dev") ASSETS.decide("dk-build:" + r.bid, "ok", me); // (Digits and Kineto's own)
        log("CODE LAB: game build for", id, "from", me.name);
        return ok({ program: view(next, null, me, nameOf) });
      } finally { busy.delete(id); }
    }
    const big = c === "/create" || c === "/save" || c === "/spinoff" || c === "/live/op";
    const got = await readBody(req, big ? BODY_MAX : c === "/avatar" ? PIC_BODY_MAX : SMALL_MAX);
    if (got.tooBig) {
      if (got.cut) res.setHeader("Connection", "close");
      return fail(413, big ? TOO_BIG : c === "/avatar" ? "That picture is too big." : "That request is too big.", { tooBig: true, max: SRC_MAX });
    }
    if (got.gone) return;
    if (got.bad) return fail(400, "That request couldn't be read.");
    const b = got.body;
    const pkey = "p" + me.id;
    const staff = ctx.role === "dev" || ctx.role === "helper";
    // [2026-12-17] per address too (IP_LIMITS), and less for a new account (NEW_DAYS)
    const ipKey = "ip" + (ctx.ip || "?");
    const ipOver = (kind, max, ms) => !staff && over(kind, ipKey, max, ms);
    const fresh = !staff && !!me.at && now() - me.at < NEW_DAYS * 86400000;
    // [2026-12-26] an account under REPUTE_DAYS old: its programs' data waits for a moderator (heldTold)
    const young = (aid) => { const b0 = ctx.born ? ctx.born(aid) : 0; return !!b0 && now() - b0 < REPUTE_DAYS * 86400000; };
    const spaceMax = lifted(me.id) ? Infinity : fresh ? NEW_ACCOUNT_MAX : ACCOUNT_MAX;
    // [2026-12-23] the first day's limits on code (NEW_PROGRAM_MAX, NEW_CODE_MAX)
    const dayOne = !staff && !!me.at && now() - me.at < 86400000 && !lifted(me.id);
    // (what a program adds of its own: not what it copied from someone else's)
    const othersPart = (m) => { const p = m.parent && I.programs[m.parent.id]; return p && p.by !== m.by ? p.size : 0; };
    const dayOneProblem = (size, from, skip) => {
      if (!dayOne) return "";
      if (size > Math.max(NEW_PROGRAM_MAX, from ? from + NEW_SPIN_ROOM : 0)) return "For an account's first day, a program's code can be up to " + (NEW_PROGRAM_MAX >> 10) + " KB. Try again tomorrow.";
      let all = Math.max(0, size - from);
      for (const m of Object.values(I.programs)) if (m.by === me.id && m.id !== skip) all += Math.max(0, m.size - othersPart(m));
      return all > NEW_CODE_MAX ? "For an account's first day, its programs' code can add up to " + (NEW_CODE_MAX >> 20) + " MB. Try again tomorrow." : "";
    };
    const SPACE_TEXT = fresh ? "New accounts get " + (NEW_ACCOUNT_MAX >> 20) + " MB of Code Lab space for their first " + NEW_DAYS + " days. Delete a program to make room, or wait a few days." : "Your programs have used all of your Code Lab space. Delete some to make more.";

    // ---- [2026-12-21] linking a GitHub account: /github (what is linked), /github/start { login }, /github/check, /github/unlink ----
    if (c === "/github" || c === "/github/start" || c === "/github/check" || c === "/github/unlink") {
      const staffG = ctx.role === "dev" || ctx.role === "helper";
      if (c === "/github/start") {
        if (!staffG && over("labghstart", "p" + me.id, 20, 3600000)) return fail(429, "That's a lot of tries. Wait a while.");
        const r = GH.start(me.id, b.login);
        return r.error ? fail(400, r.error) : ok({ github: GH.status(me.id) });
      }
      if (c === "/github/check") {
        if (!staffG && over("labghcheck", "p" + me.id, 30, 3600000)) return fail(429, "That's a lot of checks. Wait a while.");
        const r = await GH.check(me.id);
        return r.error ? fail(r.retry ? 503 : 400, r.error, { notYet: !!r.notYet }) : ok({ github: GH.status(me.id) });
      }
      if (c === "/github/unlink") GH.unlink(me.id);
      return ok({ github: GH.status(me.id) });
    }
    // ---- a new program: { format, title, description, files, hidden }, or a spin-off of a
    // program: { id, title, description, files, hidden } (files: the code as it is in the
    // editor now; left out: the program's saved code) ----
    if (c === "/create" || c === "/spinoff") {
      let parent = null;
      if (c === "/spinoff") {
        parent = ID_RE.test(String(b.id || "")) && prog(String(b.id));
        if (!parent) return fail(404, GONE, { gone: true });
      }
      watch(me.id, "make", () => crypto.createHash("sha1").update(JSON.stringify(b.files || b.title || "")).digest("hex"));
      const free = lifted(me.id); // [2026-12-18] no limit on how many programs this account makes (not on space)
      const dayMax = fresh ? NEW_CREATE_DAY : LIMITS.createDay;
      if (!free && madeToday(me.id) >= dayMax) return fail(429, scriptText(me.id) || "That's " + dayMax + " new programs today, the most for a day" + (fresh ? " for a new account" : "") + ". Try again tomorrow.");
      if (!free && (over("labmake", pkey, LIMITS.createHour, 3600000) || ipOver("labmakeip", IP_LIMITS.createHour, 3600000))) return fail(429, scriptText(me.id) || "That's a lot of new programs. Wait a while.");
      if (!roomLeft()) return fail(507, FULL_TEXT, { noRoom: true });
      const fmt = parent ? parent.format : String(b.format || "");
      if (!FORMATS[fmt]) return fail(400, "Pick a language: " + Object.values(FORMAT_NAMES).join(", ") + ".");
      const t = textsIn(parent && b.title === undefined ? { ...b, title: parent.title } : b, null);
      if (t.error) return fail(400, t.error);
      const cv = canvasIn(fmt, b.canvas, parent ? parent.canvas : undefined);
      if (cv.error) return fail(400, cv.error);
      let th = thumbIn(b.thumb);
      if (th.error) return fail(400, th.error);
      const turned = th.buf ? await THUMBS.check(th.buf, log) : "";
      if (turned) { log("CODE LAB: thumbnail turned away, from", me.name, "-", turned); return fail(400, turned); }
      if (turned === null) th = {}; // ([2026-12-26] not checked: no thumbnail)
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
        if (EMBED[fmt]) { const why = pagesOwner(me.id, files); if (why) return fail(400, why, { needGithub: true }); }
      }
      const early = dayOneProblem(size, parent && parent.by !== me.id ? parent.size : 0);
      if (early) return fail(403, early, { newAccount: true });
      const zfiles = await squeeze(Buffer.from(JSON.stringify(files)));
      if ((usedBy.get(me.id) || 0) + zfiles.length > spaceMax) return fail(403, SPACE_TEXT, { full: true });
      if (dataFull(me.id, size + (th.buf ? th.buf.length : 0))) return fail(429, DATA_TEXT, { dayData: true });
      const id = newId((x) => !!I.programs[x] || fs.existsSync(fileOf(x)));
      const folds = foldsIn(fmt, b.folds, parent && b.files === undefined ? parent.folds : undefined);
      // [2026-12-26] a program with a pasted-in picture gets no thumbnail (it doesn't run)
      if (th.buf && PIX.pasted(files)) th = {};
      if (th.buf) writeWhole(thumbOf(id), th.buf);
      // [2026-12-26] a new account's data waits for a moderator (heldTold), unless it's a listed program's, as it was
      let held = !staff && young(me.id) ? PIX.data(files) : null, dataOk = "";
      if (held && parent && listed(parent, nameOf)) {
        const pd = b.files === undefined ? held : PIX.data((await readFiles(parent.id)).files);
        if (pd && pd.key === held.key) { dataOk = held.key; held = null; }
      }
      const meta = { id, by: me.id, name: me.name, ...(folds ? { folds } : {}), format: fmt, title: t.title, desc: t.desc, ...(t.raw ? { raw: t.raw } : {}), ...(cv.canvas ? { canvas: cv.canvas } : {}), ...(th.buf ? { th: at } : {}), copy, ...(parent ? { parent: { id: parent.id, title: parent.title, name: nameOf(parent.by) || parent.name, by: parent.by } } : {}), at, up: at, v: 1, hidden: !!b.hidden, size, zs: zfiles.length, h: sha(files) };
      if (held) meta.mod = { by: "Code Lab", at, auto: true, data: held.key };
      if (dataOk) meta.dataOk = dataOk;
      writeFile(meta, zfiles);
      keep(meta, 0);
      addKid(meta);
      lists.at = 0;
      if (held) heldTold(meta, held, true);
      if (oddText(t)) autoReport(meta, "letters", LETTERS_NOTE);
      if (PIX.explicit(t.title, t.desc)) autoReport(meta, "explicit", EXPLICIT_NOTE);
      I.days[me.id] = [dayKey(at), madeToday(me.id) + 1];
      if (free) addBytes(me.id, size + (th.buf ? th.buf.length : 0));
      log("CODE LAB: made", id, FORMAT_NAMES[fmt], parent ? "(a spin-off of " + parent.id + ")" : "", "by", me.name, size + " bytes");
      const waitA = fmt === "html" || EMBED[fmt] ? ASSETS.scan(files, me, id) : [];
      return ok({ program: view(meta, files, me, nameOf), ...(waitA.length ? { assets: waitA } : {}) });
    }

    // ---- contests ----
    if (c.startsWith("/contest/")) {
      const k = K[String(b.id || "")];
      // enter one of your programs: { id, pid }, or take your entry out: { id, out: true }
      if (c === "/contest/enter") {
        if (!k || !(ckOk(k) || staff || k.by === me.id)) return fail(404, "That contest is gone.", { gone: true });
        if (!ckOk(k) && !b.out) return fail(403, "This contest isn't public yet: a moderator checks it first.");
        // (set teams: someone on a team can still enter after sign-up closes, until it's finished)
        const onTeam = k.mode === "set" && teamOf(k, me.id);
        if (!contestOpen(k) && !(onTeam && !k.done)) return fail(403, "This contest is closed.", { closed: true });
        if ((k.removed || []).includes(me.id) && !b.out) return fail(403, "The person running this contest took you out of it.");
        if (over("labcontest", pkey, LIMITS.contestHour, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
        const before = k.entries.find((e) => e.by === me.id);
        const entries = k.entries.filter((e) => e.by !== me.id);
        if (!b.out) {
          const m = ID_RE.test(String(b.pid || "")) && I.programs[String(b.pid)];
          if (!m) return fail(404, GONE, { gone: true });
          if (m.by !== me.id) return fail(403, "You can only enter your own programs.");
          if (m.hidden || m.mod) return fail(400, "That program is hidden: show it in the lists first, so everyone can see your entry.");
          let team = "";
          if (k.mode === "set") {
            const mine = teamOf(k, me.id);
            if (!mine) return fail(403, "Sign up first. Once the person running this contest puts you on a team, you can enter a program.");
            team = mine.name;
          } else if (k.mode === "team") {
            team = F.clean(oneLine(b.team !== undefined ? b.team : before && before.team), mentionOk).slice(0, 40);
            if (!team) return fail(400, "This is a team contest: give your team's name.");
          }
          entries.push({ pid: m.id, by: me.id, at: before ? before.at : now(), ...(team ? { team } : {}), ...(before && typeof before.score === "number" ? { score: before.score } : {}) });
          if (!before) noteTo(k.by, { k: "contest", by: me.id, name: me.name, con: k.id, ct: k.title, x: "signed up" + (team ? " (team " + team + ")" : "") + " for" });
        }
        K[k.id] = { ...k, entries };
        saveK();
        return ok({ contest: contestView(K[k.id], me, nameOf, true) });
      }
      // [2026-12-21] set teams: put your name down (or take it off): { id, on }
      if (c === "/contest/signup") {
        if (!k || !(ckOk(k) || staff || k.by === me.id)) return fail(404, "That contest is gone.", { gone: true });
        if (k.mode !== "set") return fail(400, "This contest has no sign-up list: enter a program instead.");
        const was = (k.signups || []).includes(me.id);
        const next = { ...k, signups: (k.signups || []).filter((x) => x !== me.id) };
        if (b.on) {
          if (!ckOk(k)) return fail(403, "This contest isn't public yet: a moderator checks it first.");
          if (!contestOpen(k)) return fail(403, "Sign-up is closed.", { closed: true });
          if ((k.removed || []).includes(me.id)) return fail(403, "The person running this contest took you out of it.");
          if (next.signups.length >= CONTEST_TEAMS_MAX * CONTEST_TEAM_SIZE_MAX) return fail(400, "That contest is full.");
          next.signups.push(me.id);
        } else {
          // (leaving also takes you off your team and takes your entry out)
          if (k.done) return fail(403, "This contest is over.", { closed: true });
          if (k.teams) next.teams = k.teams.map((t) => ({ ...t, members: t.members.filter((x) => x !== me.id) }));
          const gone = k.entries.filter((e) => e.by === me.id).map((e) => e.pid);
          next.entries = k.entries.filter((e) => e.by !== me.id);
          next.winners = (k.winners || []).filter((pid) => !gone.includes(pid));
        }
        if (over("labcsign", pkey, 30, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
        K[k.id] = next;
        saveK();
        if (b.on && !was && me.id !== k.by) noteTo(k.by, { k: "contest", by: me.id, name: me.name, con: k.id, ct: k.title, x: "signed up for" });
        return ok({ contest: contestView(K[k.id], me, nameOf, true) });
      }
      // [2026-12-19] anyone can post one; a moderator checks it before it's public (staff's go straight up)
      if (c === "/contest/new") {
        const t = contestIn(b, null, nameOf, staff ? null : me);
        if (t.error) return fail(400, t.error);
        if (!staff && Object.values(K).filter((x) => x.by === me.id && x.st !== "rejected" && !x.done).length >= CONTEST_MAX_GOING) return fail(400, "You have " + CONTEST_MAX_GOING + " contests going: finish or delete one first.");
        if (over("labcnew", pkey, staff ? LIMITS.contestDay : 3, 86400000)) return fail(429, "That's a lot of contests for one day.");
        const cid = newId((x) => !!K[x], 10);
        K[cid] = { id: cid, title: t.title, desc: t.desc, by: me.id, name: me.name, at: now(), ends: t.ends, closed: false, entries: [], winners: [], mode: t.mode, fmt: t.fmt, ...(t.teams.length ? { teams: t.teams } : {}), ...(t.reward ? { reward: t.reward } : {}), ...(staff ? {} : { st: "pending" }), ...(t.program ? { program: t.program } : {}) };
        saveK();
        log("CODE LAB: contest", cid, "(" + t.title + ") by", me.name, staff ? "" : "(waits for a moderator)");
        if (!staff) notify("Contest to check: " + t.title, me.name + " posted a contest:\n" + String(t.desc).slice(0, 200), ADMIN_URL + "?labcontest=" + cid, "default");
        return ok({ contest: contestView(K[cid], me, nameOf, true) });
      }
      // follow a contest's updates without entering, or stop (an entrant can stop too): { id, on }
      if (c === "/contest/subscribe") {
        if (!k || !ckOk(k) && !staff && k.by !== me.id) return fail(404, "That contest is gone.", { gone: true });
        if (over("labcsub", pkey, 60, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
        const entered = k.entries.some((e) => e.by === me.id) || (k.signups || []).includes(me.id);
        let subs = (k.subs || []).filter((x) => x !== me.id), muted = (k.muted || []).filter((x) => x !== me.id);
        if (b.on) { if (!entered) subs.push(me.id); } else if (entered) muted.push(me.id);
        if (subs.length > 5000) return fail(400, "That contest has all the followers it can have.");
        K[k.id] = { ...k, subs, muted };
        saveK();
        return ok({ subscribed: following(K[k.id], me.id), followers: followers(K[k.id]).length });
      }
      if (!k) return fail(404, "That contest is gone.", { gone: true });
      // the rest: the person running it, Digits and Kineto and the helpers
      if (!(staff || k.by === me.id)) return fail(403, "Only the person running this contest can do that.");
      const mgrStaff = staff;
      if (!ckOk(k) && !["/contest/edit", "/contest/delete"].includes(c) && !mgrStaff) return fail(403, "A moderator has to check the contest first.");
      // change it: { id, title, description, ends, closed, program }
      if (c === "/contest/edit") {
        const t = contestIn(b, k, nameOf, staff ? null : me);
        if (t.error) return fail(400, t.error);
        const next = { ...k, title: t.title, desc: t.desc, ends: t.ends, mode: t.mode, fmt: t.fmt, closed: b.closed === undefined ? k.closed : !!b.closed };
        if (t.reward) next.reward = t.reward; else delete next.reward;
        if (t.teams.length) next.teams = t.teams; else delete next.teams;
        // (set teams: every entry carries the team its owner is on now)
        if (t.mode === "set") next.entries = k.entries.map((e) => { const tm = teamOf(next, e.by); const { team, ...rest } = e; return tm ? { ...rest, team: tm.name } : rest; });
        if (t.program) next.program = t.program; else delete next.program;
        // the person running it changing the words of a public contest sends it back to a moderator
        if (!staff && ckOk(k) && (t.title !== k.title || t.desc !== k.desc || (t.reward || "") !== (k.reward || "") || (t.program || "") !== (k.program || ""))) next.st = "pending";
        if (!staff && k.st === "rejected") next.st = "pending";
        K[k.id] = next;
        saveK();
        // (tell the people who were just put on a team)
        if (ckOk(next)) for (const t2 of next.teams || []) for (const uid of t2.members) {
          const before = teamOf(k, uid);
          if (uid !== me.id && nameOf(uid) && (!before || before.name !== t2.name)) noteTo(uid, { k: "contest", by: me.id, name: me.name, con: k.id, ct: k.title, x: "put you on team " + t2.name + " in" });
        }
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
      // post an update (the people in it are told): { id, text }
      if (c === "/contest/update") {
        const text = (staff ? (x) => x : (x) => F.clean(x, mentionOk))(manyLines(b.text));
        if (!text) return fail(400, "Write the update first.");
        if (chars(text) > 1000) return fail(400, "An update is up to 1000 characters.");
        if (over("labcupd", pkey, 30, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
        const updates = [...(k.updates || []), { id: newId((x) => (k.updates || []).some((u) => u.id === x), 8), x: text, at: now() }].slice(-CONTEST_UPDATES_MAX);
        K[k.id] = { ...k, updates };
        saveK();
        // (the ones who entered, and the ones who follow its updates: [2026-12-19] /contest/subscribe)
        for (const uid of followers(k).slice(0, 1000)) if (nameOf(uid)) noteTo(uid, { k: "contest", by: me.id, name: me.name, con: k.id, ct: k.title, x: "posted an update on" });
        return ok({ contest: contestView(K[k.id], me, nameOf, true) });
      }
      // take someone's entry out (and keep them out), or let them back in: { id, pid } / { id, user, undo: true }
      if (c === "/contest/remove") {
        if (b.undo) {
          const uid = Math.floor(Number(b.user));
          K[k.id] = { ...k, removed: (k.removed || []).filter((x) => x !== uid) };
          saveK();
          return ok({ contest: contestView(K[k.id], me, nameOf, true) });
        }
        const e = k.entries.find((x) => x.pid === String(b.pid || ""));
        if (!e) return fail(404, "That entry is gone.");
        K[k.id] = { ...k, entries: k.entries.filter((x) => x !== e), winners: (k.winners || []).filter((x) => x !== e.pid), removed: [...new Set([...(k.removed || []), e.by])].slice(-500),
          ...(k.signups ? { signups: k.signups.filter((x) => x !== e.by) } : {}), ...(k.teams ? { teams: k.teams.map((t) => ({ ...t, members: t.members.filter((x) => x !== e.by) })) } : {}) };
        saveK();
        noteTo(e.by, { k: "contest", by: me.id, name: me.name, con: k.id, ct: k.title, x: "took you out of" });
        log("CODE LAB: contest", k.id, "entry", e.pid, "removed by", me.name);
        return ok({ contest: contestView(K[k.id], me, nameOf, true) });
      }
      // a score for an entry: { id, pid, score } (score null: none)
      if (c === "/contest/score") {
        const e = k.entries.find((x) => x.pid === String(b.pid || ""));
        if (!e) return fail(404, "That entry is gone.");
        const s = b.score === null || b.score === "" ? null : Number(b.score);
        if (s !== null && !(Math.abs(s) <= 1e9)) return fail(400, "That isn't a score.");
        const entries = k.entries.map((x) => { if (x !== e) return x; const { score, ...rest } = x; return s === null ? rest : { ...rest, score: s }; });
        K[k.id] = { ...k, entries };
        saveK();
        return ok({ contest: contestView(K[k.id], me, nameOf, true) });
      }
      // the bracket, as the person running it writes it (rounds and who plays whom): { id, text }
      if (c === "/contest/bracket") {
        const text = (staff ? (x) => x : (x) => F.clean(x, mentionOk))(manyLines(b.text));
        if (chars(text) > CONTEST_BRACKET_MAX) return fail(400, "A bracket is up to " + CONTEST_BRACKET_MAX + " characters.");
        const next = { ...k };
        if (text) next.bracket = text; else delete next.bracket;
        K[k.id] = next;
        saveK();
        return ok({ contest: contestView(K[k.id], me, nameOf, true) });
      }
      // it's over (or not): { id, on }. The top three scores win if nobody was picked.
      if (c === "/contest/finish") {
        const next = { ...k, done: b.on === undefined ? true : !!b.on };
        // when it ended, for the Contests page's Past list (newest first); kept if it's finished again
        if (next.done && !k.done) next.doneAt = now(); else if (!next.done) delete next.doneAt;
        if (next.done && !(k.winners || []).length && k.fmt !== "bracket") next.winners = k.entries.filter((e) => typeof e.score === "number" && I.programs[e.pid]).sort((a, z) => z.score - a.score).slice(0, 3).map((e) => e.pid);
        K[k.id] = next;
        saveK();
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

    // ---- [2026-12-17] your profile picture: { image } a JPEG data: URL, up to 256 x 256 and
    // 60 KB (the page crops and shrinks it). It waits for a moderator (the admin page's Code Lab
    // tab) before anyone sees it; until then the old one (or none) shows. { remove: true } ----
    // ---- delete one of your uploaded files: { mid } ----
    if (c === "/media/delete") return MEDIA.remove(String(b.mid || ""), me, false) ? ok({ ok: true }) : fail(404, "That file isn't there any more.");

    if (c === "/avatar") {
      const pr = P[me.id] || (P[me.id] = {});
      if (b.remove) {
        for (const pend of [false, true]) try { fs.unlinkSync(avOf(me.id, pend)); } catch (e) {}
        delete pr.av; delete pr.avNew;
        profilesDirty = true;
        return ok({ ok: true });
      }
      if (over("labav", pkey, LIMITS.avatarDay, 86400000)) return fail(429, "That's a lot of pictures for one day. Try again tomorrow.");
      if (!b.image) return fail(400, "Pick a picture.");
      const im = thumbIn(b.image);
      if (im.error) return fail(400, im.error.replace("thumbnail", "picture").replace("250 x 250", "256 x 256"));
      if (!roomLeft()) return fail(507, FULL_TEXT, { noRoom: true });
      // ([2026-12-17] staff's own: shown at once, no check)
      if (staff) {
        writeWhole(avOf(me.id), im.buf);
        try { fs.unlinkSync(avOf(me.id, true)); } catch (e) {}
        pr.av = now();
        delete pr.avNew;
        profilesDirty = true;
        return ok({ av: pr.av, text: "Your new picture shows now." });
      }
      writeWhole(avOf(me.id, true), im.buf);
      pr.avNew = now();
      profilesDirty = true;
      log("CODE LAB:", me.name, "sent a profile picture to check");
      notify("Code Lab: a profile picture to check", me.name + " sent a new profile picture.", ADMIN_URL + "?labavatars=1", "frame_with_picture");
      return ok({ pending: true, text: "Sent! Your picture is waiting for a moderator to check it: it shows once it's approved, and you'll get a notification." });
    }
    // ---- [2026-12-17] your profile: { display, bio } (each left out stays as it is) ----
    if (c === "/profile") {
      if (over("labprof", pkey, LIMITS.profileHour, 3600000) || ipOver("labprofip", IP_LIMITS.profileHour, 3600000)) return fail(429, "That's a lot of changes. Wait a while.");
      const pr = { ...(P[me.id] || {}) };
      if (b.display !== undefined) {
        const d = oneLine(b.display);
        if (chars(d) > DISPLAY_MAX) return fail(400, "A display name is up to " + DISPLAY_MAX + " characters.");
        if (d && F.clean(d) !== d) return fail(400, "That display name isn't allowed. Pick another one.");
        const flat = d.toLowerCase().replace(/[^a-z0-9_-]/g, "");
        const other = flat && idOfName(flat);
        if (d && ctx.role !== "dev" && (RESERVED.includes(flat.replace(/[_-]/g, "")) || (other && other !== me.id))) return fail(400, "That display name belongs to someone else. Pick another one.");
        if (d) pr.display = d; else delete pr.display;
      }
      if (b.bio !== undefined) {
        const raw = manyLines(b.bio);
        if (chars(raw) > BIO_MAX) return fail(400, "A bio is up to " + BIO_MAX + " characters.");
        const x = cleanKeep(raw);
        if (x) pr.bio = x; else delete pr.bio;
        if (x !== raw) pr.rawBio = raw; else delete pr.rawBio;
      }
      P[me.id] = pr;
      profilesDirty = true;
      return ok({ profile: { ...who(me.id, nameOf), bio: pr.bio || "" } });
    }
    // ---- pin up to two of your programs on your profile: { pins: [programId] } ----
    if (c === "/pins") {
      if (over("labprof", pkey, LIMITS.profileHour, 3600000)) return fail(429, "That's a lot of changes. Wait a while.");
      const want = (Array.isArray(b.pins) ? b.pins : []).map(String).filter((x, i, a) => a.indexOf(x) === i);
      if (want.length > PINS_MAX) return fail(400, "Pin up to " + PINS_MAX + " programs.");
      for (const x of want) {
        const m = I.programs[x];
        if (!m || !madeBy(m, me.id)) return fail(403, "You can only pin your own programs and ones you're a collaborator on.");
        if (m.hidden || m.mod) return fail(400, "That program is hidden: show it in the lists first.");
      }
      P[me.id] = { ...(P[me.id] || {}), pins: want };
      profilesDirty = true;
      return ok({ pins: want });
    }
    // ---- your subpage: one at a time. Make one { title } (it replaces the one before), post
    // on it { text }, delete a post { pid }, end it {}; or subscribe to someone's { id, on } ----
    if (c.startsWith("/sub/")) {
      const pr = P[me.id] || {};
      if (c === "/sub/subscribe") {
        const aid = Math.floor(Number(b.id));
        const sub = P[aid] && P[aid].sub;
        if (!sub || !nameOf(aid)) return fail(404, "That subpage is gone.", { gone: true });
        if (aid === me.id) return fail(400, "That's your own subpage.");
        if (over("labsubs", pkey, LIMITS.subscribeHour, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
        sub.subs = sub.subs || {};
        if (b.on) sub.subs[me.id] = now(); else delete sub.subs[me.id];
        profilesDirty = true;
        return ok({ subscribed: !!b.on, subs: Object.keys(sub.subs).length });
      }
      // [2026-12-19] a post on a subpage: anyone signed in can report it ({ owner, post }); Digits, Kineto and the helpers can
      // hide it (and show it again): a hide is also written on the admin page as a report already decided, with Undo.
      // Nothing here bans or deletes.
      if (c === "/sub/report" || c === "/sub/hide" || c === "/sub/unhide") {
        const oid = Math.floor(Number(b.owner)), op = P[oid], post = op && op.sub && op.sub.posts.find((x) => x.id === String(b.post || ""));
        if (!post || !nameOf(oid)) return fail(404, "That post is gone.", { gone: true });
        const mine = (r) => r.owner.id === oid && r.post === post.id;
        if (c === "/sub/report") {
          if (oid === me.id) return fail(400, "That's your own post.");
          if (Object.values(R.s).some((r) => mine(r) && r.byId === me.id && r.state === "open")) return ok({ ok: true, text: "You reported this post already. Digits and Kineto will take a look." });
          if (over("labrep", pkey, staff ? LIMITS.reportHourStaff : LIMITS.reportHour, 3600000)) return fail(429, "That's a lot of reports. Wait a while.");
          const r = { id: newId((k) => !!R.s[k], 10), at: now(), by: me.name, byId: me.id, byRole: ctx.role || "player", owner: { id: oid, name: nameOf(oid) }, sub: op.sub.title, post: post.id, text: post.raw || post.x, state: "open" };
          R.s[r.id] = r;
          saveReports("s");
          log("CODE LAB: subpage post report", r.id, me.name, "reported", r.owner.name);
          notify("Subpage post report: " + r.owner.name, me.name + " reported a post on " + r.owner.name + "'s subpage \"" + r.sub + "\":\n" + String(r.text).slice(0, 200), ADMIN_URL + "?labsreport=" + r.id, "warning");
          return ok({ ok: true, text: "Reported. Digits and Kineto will take a look." });
        }
        if (!staff) return fail(403, "Only Digits, Kineto and the helpers can do that.");
        if (over("labmodhide", pkey, 120, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
        if (c === "/sub/hide") {
          if (!post.mod) { post.mod = { by: me.name, at: now() }; if (oid !== me.id) modTold(oid, "A post on your subpage was hidden by a moderator.", b.why); }
          let found = false;
          for (const r of Object.values(R.s)) if (mine(r) && r.state === "open") { Object.assign(r, { state: "hidden", decidedBy: me.name, decidedAt: now() }); found = true; }
          if (!found && !Object.values(R.s).some((r) => mine(r) && r.state === "hidden")) {
            const r = { id: newId((k) => !!R.s[k], 10), at: now(), by: me.name, byId: me.id, byRole: ctx.role || "player", owner: { id: oid, name: nameOf(oid) }, sub: op.sub.title, post: post.id, text: post.raw || post.x, state: "hidden", auto: true, decidedBy: me.name, decidedAt: now() };
            R.s[r.id] = r;
          }
          saveReports("s");
        } else {
          delete post.mod;
          for (const r of Object.values(R.s)) if (mine(r) && r.state === "hidden") Object.assign(r, { state: r.auto ? "restored" : "open", decidedBy: me.name, decidedAt: now() });
          saveReports("s");
        }
        profilesDirty = true;
        log("CODE LAB:", me.name, c === "/sub/hide" ? "hid" : "showed again", "a post on the subpage of", nameOf(oid));
        return ok({ ok: true, sub: subView(oid, op.sub, me, nameOf, ctx.role), text: c === "/sub/hide" ? "Hidden, and it's on the admin page (with Undo)." : "Shown again." });
      }
      // [2026-12-17] { pid }: that program of yours becomes your subpage (an older subpage moves
      // onto it, keeping its subscribers and updates)
      if (c === "/sub/new" && b.pid !== undefined) {
        const m = I.programs[String(b.pid || "")];
        if (!m || m.by !== me.id) return fail(404, "Pick one of your own programs.");
        if (m.mod) return fail(400, "A moderator hid that program: pick another one.");
        if (!pr.sub && over("labsubnew", pkey, LIMITS.subNewDay, 86400000)) return fail(429, "That's a lot of subpages for one day.");
        pr.sub = pr.sub ? { ...pr.sub, pid: m.id, title: m.title } : { id: newId(() => false, 10), pid: m.id, title: m.title, at: now(), posts: [], subs: {} };
        P[me.id] = pr;
        profilesDirty = true;
        return ok({ sub: subView(me.id, pr.sub, me, nameOf, ctx.role) });
      }
      if (c === "/sub/new") {
        const title = oneLine(b.title);
        if (!title) return fail(400, "Give your subpage a title.");
        if (chars(title) > SUB_TITLE_MAX) return fail(400, "A subpage's title is up to " + SUB_TITLE_MAX + " characters.");
        if (over("labsubnew", pkey, LIMITS.subNewDay, 86400000)) return fail(429, "That's a lot of subpages for one day.");
        pr.sub = { id: newId(() => false, 10), title: F.clean(title, mentionOk), at: now(), posts: [], subs: {} };
        P[me.id] = pr;
        profilesDirty = true;
        return ok({ sub: subView(me.id, pr.sub, me, nameOf, ctx.role) });
      }
      if (!pr.sub) return fail(404, "You don't have a subpage.", { gone: true });
      if (c === "/sub/post") {
        const ci = commentIn(b.text);
        if (ci.error) return fail(400, ci.error.replace("A comment", "A post"));
        if (chars(manyLines(b.text)) > SUB_POST_MAX) return fail(400, "A post is up to " + SUB_POST_MAX + " characters.");
        if (over("labsubpost", pkey, LIMITS.subPostHour, 3600000) || ipOver("labsubpostip", IP_LIMITS.subPostHour, 3600000)) return fail(429, "That's a lot of posts. Wait a while.");
        if (!roomLeft()) return fail(507, FULL_TEXT, { noRoom: true });
        const x = { id: newId((k) => pr.sub.posts.some((y) => y.id === k), 10), x: ci.x, ...(ci.raw ? { raw: ci.raw } : {}), at: now() };
        pr.sub.posts = pr.sub.posts.concat(x).slice(-SUB_POSTS_MAX);
        for (const to of Object.keys(pr.sub.subs || {})) if (nameOf(Number(to))) noteTo(Number(to), { k: "sub", by: me.id, name: me.name, owner: me.id, sub: pr.sub.title, ...(pr.sub.pid ? { pid: pr.sub.pid, title: pr.sub.title } : {}), x: ci.x.slice(0, 140) });
        profilesDirty = true;
        return ok({ sub: subView(me.id, pr.sub, me, nameOf, ctx.role) });
      }
      // [2026-12-19] edit one of your updates: { pid, text } (the same checks as a new post; the old text is kept
      // for moderators like a comment's, and the time it was posted stays)
      if (c === "/sub/edit") {
        const x = pr.sub.posts.find((y) => y.id === String(b.pid || ""));
        if (!x) return fail(404, "That update is gone.", { gone: true });
        if (over("labcedit", pkey, LIMITS.commentEditHour, 3600000)) return fail(429, "That's a lot of edits. Wait a while.");
        const ci = commentIn(b.text);
        if (ci.error) return fail(400, ci.error.replace("A comment", "An update"));
        if (chars(manyLines(b.text)) > SUB_POST_MAX) return fail(400, "A post is up to " + SUB_POST_MAX + " characters.");
        const y = { ...x, x: ci.x, up: now(), hist: (x.hist || []).concat(x.raw || x.x).slice(-5) };
        if (ci.raw) y.raw = ci.raw; else delete y.raw;
        pr.sub.posts = pr.sub.posts.map((z) => (z === x ? y : z));
        profilesDirty = true;
        return ok({ sub: subView(me.id, pr.sub, me, nameOf, ctx.role) });
      }
      if (c === "/sub/delete") {
        pr.sub.posts = pr.sub.posts.filter((x) => x.id !== String(b.pid || ""));
        profilesDirty = true;
        return ok({ sub: subView(me.id, pr.sub, me, nameOf, ctx.role) });
      }
      if (c === "/sub/end") {
        delete pr.sub;
        profilesDirty = true;
        return ok({ ok: true });
      }
      return fail(404, "Not found.");
    }
    // ---- your notifications: all seen now ----
    // ---- [2026-12-17] a notification clicked: { id }, or all of them: { all: true } ----
    if (c.startsWith("/docs/")) return DOCS.post(c, b, ctx);
    if (c === "/notes/read") {
      const box = NT[me.id];
      if (box) for (const n of box.list) if (b.all || n.id === String(b.id || "")) { if (!n.r) { n.r = 1; notesDirty = true; } }
      return ok({ unread: notesOf(me.id, nameOf).filter((n) => !n.r).length });
    }
    if (c === "/notes/seen") {
      if (NT[me.id]) { NT[me.id].seen = now(); notesDirty = true; }
      return ok({ unseen: 0 });
    }

    // the rest: a program
    const id = String(b.id || "");
    // ([2026-12-26] comments also go on Learn's lessons, which aren't programs: only the comment routes)
    const m = (ID_RE.test(id) && prog(id)) || (c.startsWith("/comment") && LEARN.lesson(id));
    if (!m) return fail(404, GONE, { gone: true });

    // ---- vote for it, or take the vote back: { id, on } (one vote per account) ----
    if (c === "/vote") {
      if (over("labvote", pkey, LIMITS.voteHour, 3600000) || ipOver("labvoteip", IP_LIMITS.voteHour, 3600000)) return fail(429, "That's a lot of votes. Wait a few minutes.");
      const on = !!b.on, had = !!(V[id] && V[id][me.id]);
      if (on && madeBy(m, me.id)) return fail(403, "You can't vote for your own program.", { own: true });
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
      if (ctx.role !== "dev" && ctx.role !== "helper" && (over("labc10", pkey, LIMITS.comment10, 600000) || over("labcday", pkey, LIMITS.commentDay, 86400000) || ipOver("labc10ip", IP_LIMITS.comment10, 600000) || ipOver("labcdayip", IP_LIMITS.commentDay, 86400000))) return fail(429, "That's a lot of comments. Wait a while.");
      if (!roomLeft()) return fail(507, FULL_TEXT, { noRoom: true });
      const ci = commentIn(b.text);
      if (ci.error) return fail(400, ci.error);
      if (C.list.length >= COMMENTS_MAX) return fail(403, "This program has all the comments it can hold.");
      // [2026-12-25] no saying the same thing over and over: not twice in a day in the same place
      // (the program, or one comment's replies; deleted ones count), and on 3 programs an hour
      const said = sameText(ci.raw || ci.x), place = String(b.re || "");
      if (C.list.some((y) => y.by === me.id && String(y.re || "") === place && now() - y.at < 86400000 && sameText(y.raw || y.x) === said)) return fail(429, "You already said that here.", { repeat: true });
      // kinds: q question, c comment, u update (makers only), tip = tips and thanks
      let kind = ["q", "c", "u"].includes(b.kind) ? b.kind : "tip", re = null;
      if (kind === "u" && !b.re && !madeBy(m, me.id)) return fail(403, "Only the people who made it post updates.");
      if (b.re !== undefined && b.re !== null && b.re !== "") {
        const to = C.list.find((y) => y.id === String(b.re) && !y.del);
        if (!to) return fail(404, "The comment you're replying to is gone.", { gone: true });
        if (to.re) return fail(400, "Reply to the comment itself, not to a reply.");
        re = to.id;
        kind = to.k || "tip";
      }
      // (counted last, so a comment turned down for something else doesn't count)
      if (!staff && over("labsame", pkey + " " + said, 3, 3600000)) return fail(429, "You've posted that same comment in several places. Say something different, or wait a while.", { repeat: true });
      const x = { id: newId((k) => C.list.some((y) => y.id === k), 10), by: me.id, name: me.name, k: kind, ...(re ? { re } : {}), x: ci.x, ...(ci.raw ? { raw: ci.raw } : {}), at: now(), s: 0 };
      saveC(id, { ...C, list: C.list.concat(x) });
      // (who hears about it: the program's owner of a new comment; of a reply, the comment's
      // writer and everyone else who replied to it)
      const n = { by: me.id, name: me.name, pid: id, title: m.title, cid: re || x.id, x: ci.x.slice(0, 140) };
      if (!m.by) { /* a Learn lesson */ }
      else if (!re) noteTo(m.by, { ...n, k: "comment", ...(kind === "q" ? { q: true } : {}) });
      else {
        const top = C.list.find((y) => y.id === re);
        noteTo(top.by, { ...n, k: "reply", ...(kind === "q" ? { q: true } : {}) });
        const told = new Set([top.by, me.id]);
        for (const y of C.list) if (y.re === re && !y.del && !told.has(y.by)) { told.add(y.by); noteTo(y.by, { ...n, k: "thread" }); }
      }
      return ok({ comment: cview(x, me, m.by, nameOf, m.collab) });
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
      return ok({ comment: cview(y, me, m.by, nameOf, m.collab) });
    }
    // ---- delete your comment (kept for moderation, never shown again): { id, cid } ----
    if (c === "/comment/delete") {
      const C = cfOf(id), x = commentOf(C);
      if (!x) return fail(404, NO_COMMENT, { gone: true });
      if (x.by !== me.id) return fail(403, "That's someone else's comment.");
      saveC(id, { ...C, list: C.list.map((z) => (z === x ? { ...x, del: { at: now(), by: me.name } } : z)) });
      return ok({ ok: true });
    }
    // ---- vote on a comment: { id, cid, v } (1 up, -1 down, 0 take it back; one per account).
    // [2026-12-20] Digits and Kineto (devs) can vote on a comment as many times as they like: each 1 or -1 adds to their vote
    // (up to 1000 either way), 0 takes all of theirs back. Programs' votes stay one each. ----
    if (c === "/comment/vote") {
      const C = cfOf(id), x = commentOf(C);
      if (!x) return fail(404, NO_COMMENT, { gone: true });
      const v = Number(b.v) > 0 ? 1 : Number(b.v) < 0 ? -1 : 0;
      if (v && x.by === me.id) return fail(403, "You can't vote on your own comment.", { own: true });
      const dev = ctx.role === "dev", had = (x.v && x.v[me.id]) || 0;
      if (!dev && had === v) return ok({ score: x.s || 0, myVote: v });
      if (!dev && (over("labcvote", pkey, LIMITS.commentVoteHour, 3600000) || ipOver("labcvoteip", IP_LIMITS.commentVoteHour, 3600000))) return fail(429, "That's a lot of votes. Wait a few minutes.");
      const votes = { ...(x.v || {}) };
      const now1 = dev ? Math.max(-1000, Math.min(1000, v ? had + v : 0)) : v;
      if (now1) votes[me.id] = now1; else delete votes[me.id];
      const y = { ...x, v: votes, s: Object.values(votes).reduce((a, n) => a + n, 0) };
      saveC(id, { ...C, list: C.list.map((z) => (z === x ? y : z)) });
      return ok({ score: y.s, myVote: now1 });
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
      await autoHide(I.programs[id], ctx);
      return ok({ ok: true, text: "Reported. Digits and Kineto will take a look." });
    }

    // ---- [2026-12-17] collaborators. Leave (yourself) or take someone off (the owner): { id, uid } ----
    if (c === "/collab/remove") {
      const uid = Math.floor(Number(b.uid)) || me.id;
      if (uid !== me.id && m.by !== me.id) return fail(403, "Only the program's owner can do that.");
      if (!(m.collab && m.collab[uid]) && !(m.invites && m.invites[uid])) return ok({ program: view(m, null, me, nameOf) });
      const next = await setMeta(m, { collab: without(m.collab, uid), invites: without(m.invites, uid) });
      if (!next) return fail(409, "This program changed meanwhile. Open it again.", { stale: true });
      const room = rooms.get(id);
      if (room) { room.people.delete(uid); room.pv++; wake(room); }
      log("CODE LAB:", me.name, uid === me.id ? "left" : "took " + (nameOf(uid) || uid) + " off", id);
      return ok({ program: view(next, null, me, nameOf) });
    }
    // ---- [2026-12-24] the person asked to edit it says yes or no: { id, yes }. Nothing is theirs until yes. ----
    if (c === "/collab/answer") {
      if (!m.invites || !m.invites[me.id]) return fail(404, "That request isn't there anymore.");
      const yes = b.yes === true;
      const next = await setMeta(m, { invites: without(m.invites, me.id), ...(yes ? { collab: { ...(m.collab || {}), [me.id]: now() } } : {}) });
      if (!next) return fail(409, "This program changed meanwhile. Open it again.", { stale: true });
      if (yes) noteTo(m.by, { k: "collabok", by: me.id, name: me.name, pid: id, title: m.title });
      log("CODE LAB:", me.name, yes ? "accepted" : "turned down", "editing", id);
      return ok({ program: view(next, null, me, nameOf) });
    }
    // ---- [2026-12-17] live editing: an edit { id, rev, cid, seq, ops, cur } made on version rev
    // of the room's text (cid: that page, seq: its count of edits), or where your cursor is now
    // { id, cur } ----
    // [2026-12-19] a chat message to the others editing it: { id, text } (kept while the room is there, in memory)
    if (c === "/live/chat") {
      if (!canEdit(m, me)) return fail(403, "You can't edit this program (anymore).", { noAccess: true });
      const room = rooms.get(id);
      if (!room) return fail(409, "The live session ended. Opening it again…", { reset: true });
      if (over("labchat", pkey, 40, 60000)) return fail(429, "Too fast. Wait a moment.");
      const text = (staff ? (x) => x : (x) => F.clean(x, mentionOk))(oneLine(b.text));
      if (!text) return fail(400, "Write something first.");
      if (chars(text) > 300) return fail(400, "A message is up to 300 characters.");
      room.chat.push({ seq: ++room.cseq, by: me.id, at: now(), x: text });
      if (room.chat.length > CHAT_KEPT) room.chat.splice(0, room.chat.length - CHAT_KEPT);
      here(room, me);
      room.pv++; wake(room);
      return ok({ cs: room.cseq });
    }
    if (c === "/live/op" || c === "/live/cursor") {
      if (!canEdit(m, me)) return fail(403, "You can't edit this program (anymore).", { noAccess: true });
      const room = rooms.get(id);
      if (!room) return fail(409, "The live session ended. Opening it again…", { reset: true });
      const cur = curIn(b.cur, m);
      if (c === "/live/cursor") {
        if (over("labcur", pkey, LIMITS.liveCursorMinute, 60000)) return ok({ ok: true }); // (too fast: skipped)
        here(room, me, cur);
        return ok({ ok: true });
      }
      if (over("labop", pkey, LIMITS.liveOpMinute, 60000)) return fail(429, "That's a lot of changes at once. Wait a moment.");
      const cid = String(b.cid || "").slice(0, 40), seq = Math.floor(Number(b.seq));
      if (room.log.some((e) => e.cid === cid && e.seq === seq)) return ok({ rev: room.rev, again: true }); // (sent twice)
      // ([2026-12-17] restore: the code someone had when the room went (a restart), only into a
      // room nobody has changed yet: the first one back wins, the others take theirs)
      if (b.restore && room.rev !== 0) return fail(409, "Someone else put the code back first.", { reset: true });
      let steps = stepsIn(b.ops, m);
      const base = Math.floor(Number(b.rev));
      if (!steps || !(base >= 0) || base > room.rev) return fail(400, "That change couldn't be read.", { reset: true });
      if (base < room.rev && !(room.log.length && room.log[0].rev <= base + 1)) return fail(409, "Out of step with the others. Opening it again…", { reset: true });
      for (const e of room.log) if (e.rev > base) steps = OT.xf(steps, e.ops, false)[0];
      const files = steps.length ? OT.apply(room.files, steps) : room.files;
      if (!files) return fail(409, "Out of step with the others. Opening it again…", { reset: true });
      let size = 0;
      for (const k of Object.keys(files)) size += Buffer.byteLength(files[k], "utf8");
      if (size > SRC_MAX + 4096) return fail(413, TOO_BIG, { tooBig: true, max: SRC_MAX });
      room.files = files;
      room.rev++;
      room.log.push({ rev: room.rev, by: me.id, cid, seq, ops: steps });
      if (room.log.length > LIVE_LOG) room.log.splice(0, room.log.length - LIVE_LOG);
      here(room, me, cur || undefined);
      wake(room);
      return ok({ rev: room.rev });
    }

    // the rest: one of your own programs ([2026-12-17] or one you edit with its owner: saving)
    if (m.by !== me.id && !(c === "/save" && canEdit(m, me))) return fail(403, "That's someone else's program. Make a spin-off to change it.", { mine: false });

    // ---- [2026-12-17] let someone edit it with you: { id, name } (their username). [2026-12-24] a request they answer ----
    if (c === "/collab/invite") {
      if (over("labinvite", pkey, LIMITS.inviteHour, 3600000)) return fail(429, "That's a lot of invites. Wait a while.");
      const uid = idOfName(oneLine(b.name).toLowerCase());
      if (!uid || !nameOf(uid)) return fail(404, "There's no D&K account with that name.");
      if (uid === me.id) return fail(400, "It's your program already.");
      if (m.collab && m.collab[uid]) return ok({ program: view(m, null, me, nameOf), already: true });
      if (m.invites && m.invites[uid]) return ok({ program: view(m, null, me, nameOf), asked: true });
      if (Object.keys({ ...m.collab, ...m.invites }).length >= COLLAB_MAX) return fail(400, "That's " + COLLAB_MAX + " people already, the most for a program.");
      const next = await setMeta(m, { invites: { ...(m.invites || {}), [uid]: now() } });
      if (!next) return fail(409, "This program changed meanwhile. Open it again.", { stale: true });
      noteTo(uid, { k: "collab", by: me.id, name: me.name, pid: id, title: m.title });
      log("CODE LAB:", me.name, "asked", nameOf(uid), "to edit", id);
      return ok({ program: view(next, null, me, nameOf) });
    }
    if (busy.has(id)) return fail(409, "Still saving the last change. Try again in a moment.", { busy: true });

    // ---- save: { id, v, files, title, description } (each left out stays as it is). v: the
    // version this editor has (another tab or device saved meanwhile: 409 with the version
    // now, nothing written) ----
    if (c === "/save") {
      watch(me.id, "save", "");
      if (!lifted(me.id) && (over("labsave", pkey, LIMITS.saveHour, 3600000) || ipOver("labsaveip", IP_LIMITS.saveHour, 3600000))) return fail(429, scriptText(me.id) || "That's a lot of saves. Wait a few minutes.");
      if (Number(b.v) !== m.v) return fail(409, "This program was saved from somewhere else meanwhile. Open it again to get that version.", { stale: true, v: m.v });
      const t = textsIn(b, m);
      if (t.error) return fail(400, t.error);
      let fi = null;
      if (b.files !== undefined) {
        fi = filesIn(m.format, b.files, m.copy);
        if (fi.error) return fail(400, fi.error);
        if (fi.tooBig) return fail(413, TOO_BIG, { tooBig: true, max: SRC_MAX, size: fi.size });
        if (EMBED[m.format] && sha(fi.files) !== m.h) { const why = pagesOwner(m.by, fi.files); if (why) return fail(400, why, { needGithub: true }); }
      }
      const cv = canvasIn(m.format, b.canvas, m.canvas);
      if (cv.error) return fail(400, cv.error);
      let th = thumbIn(b.thumb);
      if (th.error) return fail(400, th.error);
      const turned = th.buf ? await THUMBS.check(th.buf, log) : "";
      if (turned) { log("CODE LAB: thumbnail turned away, from", me.name, "-", turned); return fail(400, turned); }
      if (turned === null) th = {}; // ([2026-12-26] not checked: the old thumbnail stays)
      if (fi && fi.size > m.size) {
        const early = dayOneProblem(fi.size, othersPart(m), id);
        if (early) return fail(403, early, { newAccount: true });
      }
      // ([2026-12-17] a collaborator saves the code (and canvas, thumbnail) only: the title,
      // description and author stay the owner's)
      const owner = m.by === me.id;
      if (!owner) { delete t.title; delete t.desc; delete t.raw; }
      const next = { ...m, ...(t.title !== undefined ? { title: t.title } : {}), ...(t.desc !== undefined ? { desc: t.desc } : {}), name: owner ? me.name : m.name };
      delete next.votes;
      if (owner) { if (t.raw) next.raw = t.raw; else delete next.raw; }
      if (cv.canvas) next.canvas = cv.canvas; else delete next.canvas;
      const folds = foldsIn(m.format, b.folds, m.folds);
      if (folds) next.folds = folds; else delete next.folds;
      const foldsChange = JSON.stringify(folds) !== JSON.stringify(m.folds);
      const filesChange = fi && sha(fi.files) !== m.h;
      if (!filesChange && !foldsChange && !th.buf && next.title === m.title && next.desc === m.desc && JSON.stringify(next.raw) === JSON.stringify(m.raw) && next.name === m.name && JSON.stringify(next.canvas) === JSON.stringify(m.canvas)) {
        return ok({ program: view(m, fi ? fi.files : null, me, nameOf), same: true }); // (nothing changed: nothing written)
      }
      if ((filesChange || th.buf) && !roomLeft()) return fail(507, FULL_TEXT, { noRoom: true });
      const upBytes = (filesChange ? fi.size : 0) + (th.buf ? th.buf.length : 0);
      if (upBytes && dataFull(me.id, upBytes)) return fail(429, DATA_TEXT, { dayData: true });
      let held = null;
      busy.add(id);
      try {
        let zfiles;
        if (filesChange) {
          zfiles = await squeeze(Buffer.from(JSON.stringify(fi.files)));
          if (zfiles.length > m.zs && (usedBy.get(m.by) || 0) - m.zs + zfiles.length > (owner ? spaceMax : lifted(m.by) ? Infinity : ACCOUNT_MAX)) return fail(403, owner ? SPACE_TEXT : "The program's owner has used all of their Code Lab space.", { full: true });
          next.size = fi.size;
          next.h = sha(fi.files);
        } else zfiles = (await readFiles(id)).zfiles;
        const banned = (filesChange || th.buf) && PIX.pasted(filesChange ? fi.files : JSON.parse((await unsqueeze(zfiles)).toString("utf8")));
        // [2026-12-26] new data from a new account (saving, or owning it) waits for a moderator (heldTold);
        // one a moderator hid stays as it was
        if (filesChange && !staff && (young(me.id) || young(m.by)) && (!m.mod || m.mod.auto)) {
          const d = PIX.data(fi.files);
          if (d && d.key !== m.dataOk) { held = d; next.mod = { ...(m.mod || { by: "Code Lab", at: now(), auto: true }), data: d.key }; }
        }
        if (I.programs[id] !== m) return fail(409, "This program changed meanwhile. Open it again.", { stale: true }); // (deleted or saved while this one compressed)
        next.v = m.v + 1;
        next.up = now();
        next.zs = zfiles.length;
        if (banned) delete next.th;
        else if (th.buf) { writeWhole(thumbOf(id), th.buf); next.th = next.up; }
        writeFile(next, zfiles);
        keep(next, m.zs);
        if (next.title !== m.title) lists.at = 0;
        if (lifted(me.id) && upBytes) addBytes(me.id, upBytes);
      } finally { busy.delete(id); }
      // ([2026-12-17] the others editing it live hear it was saved, and get the new version)
      const room = rooms.get(id);
      if (room) { room.saved = { v: I.programs[id].v, by: me.name, at: now() }; room.pv++; wake(room); }
      if (held) heldTold(I.programs[id], held, !m.mod);
      if ((I.programs[id].title !== m.title || I.programs[id].desc !== m.desc) && oddText({ title: I.programs[id].title !== m.title ? I.programs[id].title : "", desc: I.programs[id].desc !== m.desc ? I.programs[id].desc : "" })) autoReport(I.programs[id], "letters", LETTERS_NOTE);
      if ((I.programs[id].title !== m.title || I.programs[id].desc !== m.desc) && PIX.explicit(I.programs[id].title, I.programs[id].desc)) autoReport(I.programs[id], "explicit", EXPLICIT_NOTE);
      const waitS = (m.format === "html" || EMBED[m.format]) && filesChange ? ASSETS.scan(fi.files, me, id) : [];
      return ok({ program: view(I.programs[id], null, me, nameOf), ...(waitS.length ? { assets: waitS } : {}) });
    }

    // ---- hide or show it in the lists: { id, hidden } (a program a moderator hid stays
    // hidden) ----
    if (c === "/build/remove") {
      const m = ID_RE.test(String(b.id || "")) && I.programs[b.id];
      if (!m) return fail(404, GONE, { gone: true });
      if (m.by !== me.id) return fail(403, "Only the person who made a program can take its game away.");
      if (!m.build) return ok({ program: view(m, null, me, nameOf) });
      const old = m.build;
      const next = await setMeta(m, { build: undefined });
      if (!next) return fail(409, "That program changed. Try again.");
      BUILDS.remove(old.bid); ASSETS.dropBuild(old.bid);
      return ok({ program: view(next, null, me, nameOf) });
    }
    if (c === "/hide") {
      if (over("labhide", pkey, LIMITS.hideHour, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
      const hidden = !!b.hidden;
      if (!hidden && m.mod) return fail(403, m.mod.auto ? "It's waiting for a moderator to check it, so it stays hidden for now." : "A moderator hid this program, so it stays hidden.", { modHidden: true });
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
  // [2026-12-26] what's waiting in Code Lab, for the admin page's Tasks (and staff's notifications)
  async function tasks(me, nameOf, role) {
    const read = async (c) => (await admin(c, {}, me, nameOf, () => 0, role))[1];
    const out = [], add = (kind, id, at, title, data) => out.push({ kind, id: String(id), at, title, data });
    const rep = await read("/reports"), dev = role === "dev";
    for (const r of rep.programs) if (r.state === "open") add("program", r.id, r.at, "Program report: " + r.title, r);
    for (const r of rep.comments) if (r.state === "open" && (dev || !r.esc)) add("comment", r.id, r.esc ? r.esc.at : r.at, (r.esc ? "Hidden comment by " : "Comment report: ") + r.author.name, r);
    for (const r of rep.subs) if (r.state === "open") add("subpost", r.id, r.at, "Update report: " + r.owner.name, r);
    for (const v of (await read("/avatars")).avatars) add("avatar", v.id, v.at, "Profile picture: " + v.name, v);
    const as = await read("/assets");
    for (const v of as.waiting) add("asset", v.url, v.at, "File to check from " + v.name, { ...v, kindName: as.kinds[v.kind] || v.kind });
    for (const v of (await read("/contests")).contests) if (v.status === "pending") add("contest", v.id, v.at, "Contest: " + v.title, v);
    DOCS.get("/docs/pending", null, { role, nameOf, fail: () => {}, ok: (j) => { for (const v of j.pending) add("doc", v.id, v.at, "Documentation: " + v.entryName, v); } });
    return out;
  }
  // a decision undone: the report is open again (a quick hide never had one: it's dismissed)
  function reopen(x, by) {
    if (x.quick) Object.assign(x, { state: "dismissed", decidedBy: by, decidedAt: now() });
    else { x.state = "open"; delete x.decidedBy; delete x.decidedAt; }
  }
  // [2026-12-28] a message back to whoever reported (optional: b.reply, typed by the moderator who decides it). Only
  // they get it, in their notifications, from the D&K team. Everyone whose report this decision closed gets it
  async function admin(c, b, me, nameOf, idOf, role) {
    const box = { "/report": R.p, "/creport": R.c, "/sreport": R.s }[c];
    const reply = String((b && b.reply) || "").replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, 300);
    const target = box && reply && b.action !== "undo" ? box[String(b.id || "")] : null;
    const open = target ? Object.values(box).filter((x) => x.state === "open") : [];
    const res = await decide(c, b, me, nameOf, idOf, role);
    if (!target || res[0] !== 200) return res;
    const closed = open.filter((x) => x === target || x.state !== "open"), told = new Set();
    for (const x of closed) {
      if (!x.byId || told.has(x.byId)) continue;
      told.add(x.byId);
      const what = c === "/report" ? "the program \"" + x.title + "\"" : c === "/creport" ? "a comment on \"" + x.title + "\"" : "a post on the subpage \"" + x.sub + "\"";
      noteTo(x.byId, { k: "mod", by: 0, name: "D&K team", x: "About your report of " + what + ": " + reply });
    }
    return told.size ? [200, { ...res[1], text: (res[1].text || "Done.") + " Your message was sent." }] : res;
  }
  async function decide(c, b, me, nameOf, idOf, role) {
    const by = me.name;
    // [2026-12-19] Digits and Kineto ("dev") can do all of it. The helpers can read the reports and the pictures and decide them,
    // but only in ways that can be undone: dismiss, hide (a post, a program, a comment) and approve or reject a picture all have
    // an Undo. Deleting a program, the no-limit list and everything else here stays with Digits and Kineto.
    const dev = role === "dev";
    if (!dev && !["/reports", "/avatars", "/avatar", "/snapshot", "/report", "/unhide", "/qhide", "/creport", "/sreport", "/contests", "/contest", "/assets", "/asset"].includes(c)) return [403, { error: "Only Digits and Kineto can do that." }];
    // [2026-12-18] accounts with no limit on new programs: { name } to look, { name, on: true|false } to change
    if (c === "/unlimited") {
      if (b.name !== undefined) {
        const aid = idOf ? idOf(String(b.name)) : 0;
        if (!aid) return [404, { error: "No account with that username." }];
        if (b.clear) BOT.clear(aid); // (staff say it wasn't a script: the limit is off again)
        else if (b.on === false) { delete I.free[aid]; BOT.clear(aid); } else I.free[aid] = { by: me.id, at: now() };
        dirty = true;
        log("CODE LAB: no program limit for", nameOf(aid), "is", b.on === false ? "off" : "on", "(by", by + ")");
      }
      return [200, {
        accounts: Object.keys(I.free).map((k) => { const f = BOT.flagged(Number(k)); return { id: Number(k), name: nameOf(Number(k)) || "(gone)", at: I.free[k].at, ...(f ? { script: { until: f.until, why: f.why } } : {}) }; }),
        flags: BOT.list().map((x) => ({ ...x, name: nameOf(x.id) || "(gone)" }))
      }];
    }
    const sortR = (list) => list.sort((x, y) => (x.state === "open" ? 0 : 1) - (y.state === "open" ? 0 : 1) || y.at - x.at).slice(0, 100);
    // the reports: on programs, and on comments (open ones first, newest first, 100 of each)
    if (c === "/reports") {
      return [200, {
        programs: sortR(Object.values(R.p)).map((r) => { const m = I.programs[r.pid]; return { ...r, reasonText: REPORT_REASONS[r.reason] || AUTO_REASONS[r.reason] || r.reason, now: m ? { title: m.title, raw: m.raw || null, hidden: !!m.hidden, mod: !!m.mod, auto: !!(m.mod && m.mod.auto), v: m.v } : null }; }),
        comments: sortR(Object.values(R.c)).map((r) => { const C = I.programs[r.pid] ? cfOf(r.pid) : null; const x = C && C.list.find((y) => y.id === r.cid); return { ...r, now: x ? { text: x.raw || x.x, deleted: !!x.del } : null }; }),
        subs: sortR(Object.values(R.s)).map((r) => { const op = P[r.owner.id], x = op && op.sub && op.sub.posts.find((y) => y.id === r.post); return { ...r, now: x ? { text: x.raw || x.x, hidden: !!x.mod } : null }; }),
        reasons: REPORT_REASONS
      }];
    }
    // [2026-12-17] profile pictures waiting for a check (as data: URLs: the admin page sends its
    // key in a header, which an <img> can't), and the decision: approve or reject
    if (c === "/avatars") {
      const list = [];
      for (const [aid, pr] of Object.entries(P)) {
        if (!pr.avNew) continue;
        let buf = null;
        try { buf = fs.readFileSync(avOf(aid, true)); } catch (e) { continue; }
        list.push({ id: Number(aid), name: nameOf(Number(aid)) || "(gone)", at: pr.avNew, had: !!pr.av, image: "data:image/jpeg;base64," + buf.toString("base64") });
      }
      // the last week's decisions, each with its Undo
      const recent = [];
      for (const [aid, pr] of Object.entries(P)) {
        const l = pr.avLast;
        if (!l || now() - l.at > 7 * 86400000 || pr.avNew) continue;
        let buf = null;
        try { buf = fs.readFileSync(avOf(aid, l.action === "reject" ? "rej" : false)); } catch (e) { continue; }
        recent.push({ id: Number(aid), name: nameOf(Number(aid)) || "(gone)", action: l.action, by: l.by, at: l.at, image: "data:image/jpeg;base64," + buf.toString("base64") });
      }
      return [200, { avatars: list.sort((x, y) => x.at - y.at).slice(0, 60), recent: recent.sort((x, y) => y.at - x.at).slice(0, 20) }];
    }
    if (c === "/avatar") {
      const aid = Math.floor(Number(b.id)), pr = P[aid];
      if (!pr) return [404, { error: "That account is gone." }];
      const action = String(b.action || "");
      if (!["approve", "reject", "undo"].includes(action)) return [400, { error: "approve, reject or undo" }];
      if (action !== "undo" && !pr.avNew) return [404, { error: "That picture is gone (decided already, or replaced)." }];
      if (!dev && aid === me.id) return [403, { error: "That's your own picture: another helper, Digits or Kineto decides it." }];
      fs.mkdirSync(path.join(AVDIR, "rej"), { recursive: true }); fs.mkdirSync(path.join(AVDIR, "prev"), { recursive: true });
      if (action === "approve") {
        const prevAv = pr.av || 0;
        try { if (prevAv) fs.copyFileSync(avOf(aid), avOf(aid, "prev")); else fs.unlinkSync(avOf(aid, "prev")); } catch (e) {}
        try { fs.renameSync(avOf(aid, true), avOf(aid)); } catch (e) { return [409, { error: "That picture's file is gone." }]; }
        pr.av = now();
        pr.avLast = { action: "approve", by, at: now(), prevAv };
      } else if (action === "reject") {
        try { fs.renameSync(avOf(aid, true), avOf(aid, "rej")); } catch (e) { try { fs.unlinkSync(avOf(aid, true)); } catch (e2) {} }
        pr.avLast = { action: "reject", by, at: now() };
      } else { // undo the last decision: it goes back to waiting for a check
        const l = pr.avLast;
        if (!l || pr.avNew) return [409, { error: "Nothing to undo here (decided again, or replaced by a new picture)." }];
        try {
          if (l.action === "reject") fs.renameSync(avOf(aid, "rej"), avOf(aid, true));
          else {
            fs.renameSync(avOf(aid), avOf(aid, true));
            if (l.prevAv) { fs.renameSync(avOf(aid, "prev"), avOf(aid)); pr.av = l.prevAv; } else delete pr.av;
          }
        } catch (e) { return [409, { error: "That picture's file is gone, so it can't be undone." }]; }
        pr.avNew = now();
        delete pr.avLast;
        profilesDirty = true;
        log("ADMIN", by, "undid the decision on the profile picture of", nameOf(aid) || aid);
        return [200, { ok: true, text: "Undone: it's waiting for a check again." }];
      }
      delete pr.avNew;
      profilesDirty = true;
      if (action === "approve") noteTo(aid, { k: "av", by: me.id, name: me.name, x: "Your new profile picture was approved." });
      else modTold(aid, "Your new profile picture wasn't approved. Pick another one that follows the guidelines.", b.why);
      log("ADMIN", by, action === "approve" ? "approved" : "rejected", "the profile picture of", nameOf(aid) || aid);
      return [200, { ok: true, text: action === "approve" ? "Approved: it shows now (Undo is under Recent decisions)." : "Rejected: they got a notification (Undo is under Recent decisions)." }];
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
      const action = String(b.action || "");
      if (!["dismiss", "hide", "delete", "undo"].includes(action)) return [400, { error: "dismiss, hide, delete or undo" }];
      if (action === "delete" && !dev) return [403, { error: "Only Digits and Kineto can delete a program (it can't be undone). Hide it instead: that has an Undo." }];
      // [2026-12-19] undo a decision: a hide is shown again, a dismissed report is open again. A delete can't come back.
      if (action === "undo") {
        if (r.state === "open") return [409, { error: "That one is open already." }];
        if (r.state === "deleted") return [409, { error: "A deleted program can't come back." }];
        const m0 = I.programs[r.pid];
        if (r.state === "hidden" && m0 && m0.mod && !(await setMeta(m0, { mod: undefined, cleared: m0.v }))) return [409, { error: "The program changed meanwhile. Try again." }];
        lists.at = 0;
        const was = r.state, when = r.decidedAt;
        for (const x of Object.values(R.p)) if (x === r || (x.pid === r.pid && x.state === was && x.decidedAt === when)) reopen(x, by);
        saveReports("p");
        log("ADMIN", by, "undid the decision on Code Lab report", r.id);
        return [200, { ok: true, text: "Undone: the report is open again" + (m0 && !m0.hidden ? " and the program is back in the lists." : ".") }];
      }
      if (r.state !== "open") return [409, { error: "Already " + r.state + (r.decidedBy ? " by " + r.decidedBy : "") + "." }];
      const m = I.programs[r.pid];
      if (action !== "dismiss" && !m) return [409, { error: "That program is gone already (its owner deleted it): dismiss the report." }];
      if (action !== "dismiss" && busy.has(m.id)) return [409, { error: "The program is being saved right now. Try again." }];
      let text = "Dismissed.";
      // [2026-12-26] dismissing a program that reports hid shows it again, and reports can't hide that version again
      const shown = action === "dismiss" && m && m.mod && m.mod.auto;
      // (the picture the report was about, or the one there now)
      const seen = action === "dismiss" && m ? r.th || thumbHash(m.id) : "";
      if (seen && !shown && !busy.has(m.id)) await setMeta(m, { thOk: seen });
      if (shown) {
        if (!(await setMeta(m, { mod: undefined, ...(seen ? { thOk: seen } : {}), cleared: m.v, ...(m.mod.data ? { dataOk: m.mod.data } : {}) }))) return [409, { error: "The program changed meanwhile. Try again." }];
        lists.at = 0;
        text = "Dismissed: it's back in the lists.";
      }
      if (action === "hide") {
        if ((!m.mod || m.mod.auto) && !(await setMeta(m, { mod: { by, at: now() } }))) return [409, { error: "The program changed meanwhile. Try again." }];
        lists.at = 0;
        text = "Hidden: it's out of the lists, and only a moderator can show it again.";
      } else if (action === "delete") {
        removeProgram(m, by + " (a report)");
        text = "Deleted, with its comments and votes.";
      }
      if (action !== "dismiss") modTold(m.by, "Your program \"" + m.title + "\" was " + (action === "hide" ? "hidden" : "deleted") + " by a moderator.", b.why, action === "hide" ? m.id : null, m.title);
      const state = { dismiss: "dismissed", hide: "hidden", delete: "deleted" }[action];
      // (the program's other open reports are decided with it, unless it was only dismissed)
      for (const x of Object.values(R.p)) if (x === r || ((action !== "dismiss" || shown) && x.pid === r.pid && x.state === "open")) Object.assign(x, { state, decidedBy: by, decidedAt: now() });
      saveReports("p");
      log("ADMIN", by, state, "Code Lab report", r.id, "on", r.pid);
      return [200, { ok: true, text }];
    }
    // [2026-12-28] quick hide, from the three dots on a program or a comment: { id, cid? }. No report
    // needed first; it goes in with the reports as already decided, so the admin page can Undo it.
    if (c === "/qhide") {
      const m = I.programs[String(b.id || "")];
      if (!m) return [404, { error: "That program is gone." }];
      const cid = String(b.cid || ""), C = cid ? cfOf(m.id) : null;
      const x = cid ? C.list.find((y) => String(y.id) === cid && !y.del) : null;
      if (cid && !x) return [409, { error: "That comment is gone already." }];
      if (!dev && (infoOf(cid ? x.by : m.by) || {}).role === "dev") return [403, { error: "Only Digits and Kineto can hide that." }];
      const box = cid ? R.c : R.p, rec = { id: newId((k) => !!box[k], 10), at: now(), by, byId: me.id, byRole: role, pid: m.id, title: m.title, note: "", quick: true };
      const decided = { state: cid ? "deleted" : "hidden", decidedBy: by, decidedAt: now() };
      if (cid) {
        saveC(m.id, { ...C, list: C.list.map((z) => (z === x ? { ...z, del: { at: now(), by, mod: true } } : z)) });
        Object.assign(rec, { cid: x.id, author: { id: x.by, name: nameOf(x.by) || x.name }, text: x.raw || x.x, shown: x.x, hist: x.hist || [] });
      } else {
        if (m.mod && !m.mod.auto) return [409, { error: "A moderator has it hidden already." }];
        if (busy.has(m.id)) return [409, { error: "The program is being saved right now. Try again." }];
        Object.assign(rec, { author: { id: m.by, name: nameOf(m.by) || m.name }, v: m.v, reason: "Quick hide" });
        fs.mkdirSync(RDIR, { recursive: true, mode: 0o700 });
        fs.copyFileSync(fileOf(m.id), snapOf(rec.id));
        if (!(await setMeta(m, { mod: { by, at: now() } }))) return [409, { error: "The program changed meanwhile. Try again." }];
        lists.at = 0;
      }
      box[rec.id] = rec;
      // (the open reports on it are decided with it)
      for (const o of Object.values(box)) if (o === rec || (o.state === "open" && (cid ? o.cid === x.id : o.pid === m.id))) Object.assign(o, decided);
      saveReports(cid ? "c" : "p");
      if (cid) modTold(x.by, "Your comment \"" + String(x.x).slice(0, 60) + "\" on \"" + m.title + "\" was taken down by a moderator.", b.why, m.id, m.title);
      else modTold(m.by, "Your program \"" + m.title + "\" was hidden by a moderator.", b.why, m.id, m.title);
      log("ADMIN", by, "quick-hid", cid ? "a comment on" : "Code Lab program", m.id);
      return [200, { ok: true, text: "Hidden. To undo it: the admin page, History, Code Lab." }];
    }
    // a moderator's hide undone (the owner's own hide stays as it was)
    if (c === "/unhide") {
      const m = I.programs[String(b.id || "")];
      if (!m) return [404, { error: "That program is gone." }];
      if (m.mod && !(await setMeta(m, { mod: undefined, cleared: m.v, ...(m.mod.data ? { dataOk: m.mod.data } : {}) }))) return [409, { error: "The program changed meanwhile. Try again." }];
      lists.at = 0;
      log("ADMIN", by, "showed Code Lab program", m.id, "again");
      return [200, { ok: true, text: m.hidden ? "The moderator's hide is off (its owner has it hidden too)." : "It's back in the lists." }];
    }
    // decide a comment report: dismiss, or delete the comment (kept for moderation)
    if (c === "/creport") {
      const r = R.c[String(b.id || "")];
      if (!r) return [404, { error: "That report is gone." }];
      const action = String(b.action || "");
      if (!["dismiss", "delete", "hide", "undo"].includes(action)) return [400, { error: "dismiss, hide, delete or undo" }];
      // [2026-12-26] "hide" (the admin page's Tasks, for helpers): the comment comes down and the report goes up to
      // Digits and Kineto, who delete it, delete it and ban, or put it back. Only they act on one that was sent up.
      if (r.esc && !dev) return [403, { error: "That one was sent to Digits and Kineto." }];
      if (action === "hide") {
        if (r.state !== "open") return [409, { error: "Already " + r.state + (r.decidedBy ? " by " + r.decidedBy : "") + "." }];
        const C = I.programs[r.pid] ? cfOf(r.pid) : null;
        if (!C || !C.list.some((x) => x.id === r.cid && !x.del)) return [409, { error: "That comment is gone already: dismiss the report." }];
        saveC(r.pid, { ...C, list: C.list.map((x) => (x.id === r.cid ? { ...x, del: { at: now(), by, mod: true, esc: true } } : x)) });
        for (const x of Object.values(R.c)) if (x === r || (x.cid === r.cid && x.state === "open")) x.esc = { by, at: now() };
        saveReports("c");
        log("ADMIN", by, "hid a comment and sent Code Lab comment report", r.id, "up");
        return [200, { ok: true, text: "Hidden, and sent to Digits and Kineto." }];
      }
      // [2026-12-19] a comment taken down is only marked (it stays in the file), so it can be put back
      if (action === "undo") {
        if (r.state === "open") return [409, { error: "That one is open already." }];
        if (r.state === "deleted" && I.programs[r.pid]) {
          const C = cfOf(r.pid);
          if (C.list.some((x) => x.id === r.cid && x.del && x.del.mod)) saveC(r.pid, { ...C, list: C.list.map((x) => (x.id === r.cid && x.del && x.del.mod ? (({ del, ...rest }) => rest)(x) : x)) });
        }
        const was = r.state, when = r.decidedAt;
        for (const x of Object.values(R.c)) if (x === r || (x.cid === r.cid && x.state === was && x.decidedAt === when)) reopen(x, by);
        saveReports("c");
        log("ADMIN", by, "undid the decision on Code Lab comment report", r.id);
        return [200, { ok: true, text: "Undone: the comment is back and the report is open again." }];
      }
      if (r.state !== "open") return [409, { error: "Already " + r.state + (r.decidedBy ? " by " + r.decidedBy : "") + "." }];
      if (action === "delete" && I.programs[r.pid]) {
        const C = cfOf(r.pid);
        const gone = C.list.find((x) => x.id === r.cid && (!x.del || x.del.esc));
        if (gone) {
          saveC(r.pid, { ...C, list: C.list.map((x) => (x.id === r.cid ? { ...x, del: { at: now(), by, mod: true } } : x)) });
          modTold(gone.by, "Your comment \"" + String(gone.x).slice(0, 60) + "\" on \"" + I.programs[r.pid].title + "\" was taken down by a moderator.", b.why, r.pid, I.programs[r.pid].title);
        }
      }
      // (sent up, then dismissed: the comment goes back)
      if (action === "dismiss" && r.esc && I.programs[r.pid]) {
        const C = cfOf(r.pid);
        saveC(r.pid, { ...C, list: C.list.map((x) => (x.id === r.cid && x.del && x.del.esc ? (({ del, ...rest }) => rest)(x) : x)) });
        for (const x of Object.values(R.c)) if (x.cid === r.cid && x.state === "open") Object.assign(x, { state: "dismissed", decidedBy: by, decidedAt: now() });
      }
      const state = action === "delete" ? "deleted" : "dismissed";
      for (const x of Object.values(R.c)) if (x === r || (action === "delete" && x.cid === r.cid && x.state === "open")) Object.assign(x, { state, decidedBy: by, decidedAt: now() });
      saveReports("c");
      log("ADMIN", by, state, "Code Lab comment report", r.id);
      return [200, { ok: true, text: action === "delete" ? "The comment is taken down (Undo puts it back)." : "Dismissed." }];
    }
    // [2026-12-19] outside addresses (scores-lab-assets.js): the waiting ones and the last decided; { url, state: "ok"|"no"|"wait" } to decide (or undo)
    if (c === "/assets") {
      // ([2026-12-25] with the uploaded pictures, sounds and videos)
      const a = ASSETS.list(), u = MEDIA.list();
      return [200, { waiting: a.waiting.concat(u.waiting), decided: a.decided.concat(u.decided).sort((x, y) => (y.decided ? y.decided.at : 0) - (x.decided ? x.decided.at : 0)).slice(0, 60), kinds: { ...require("./scores-lab-assets").KINDS, upload: "uploaded file" } }];
    }
    if (c === "/asset") {
      const r = String(b.url || "").startsWith("dk-media:") ? MEDIA.decide(String(b.url), String(b.state || ""), me) : ASSETS.decide(String(b.url || ""), String(b.state || ""), me);
      return r.error ? [400, { error: r.error }] : [200, { ok: true, x: r.x }];
    }
    // [2026-12-19] contests people post wait here: Approve (public), Reject (the person is told, can edit and send it again),
    // and Undo (back to waiting)
    if (c === "/contests") {
      const week = now() - 14 * 86400000;
      const rows = Object.values(K).filter((k) => k.st && (k.st === "pending" || (k.stAt || k.at) > week)).sort((a, z) => (a.st === "pending" ? 0 : 1) - (z.st === "pending" ? 0 : 1) || z.at - a.at).slice(0, 60);
      return [200, { contests: rows.map((k) => ({ id: k.id, title: k.title, description: k.desc, reward: k.reward || "", mode: k.mode || "solo", scoring: k.fmt || "score", ends: k.ends || 0, status: k.st, by: nameOf(k.by) || k.name, at: k.at, ...(k.stBy ? { decidedBy: k.stBy, decidedAt: k.stAt } : {}), ...(k.program && I.programs[k.program] ? { program: { id: k.program, title: I.programs[k.program].title } } : {}) })) }];
    }
    if (c === "/contest") {
      const k = K[String(b.id || "")];
      if (!k) return [404, { error: "That contest is gone." }];
      const action = String(b.action || "");
      if (!["approve", "reject", "undo"].includes(action)) return [400, { error: "approve, reject or undo" }];
      const next = { ...k, st: action === "approve" ? "ok" : action === "reject" ? "rejected" : "pending", stBy: by, stAt: now() };
      K[k.id] = next;
      saveK();
      if (action !== "undo") noteTo(k.by, { k: "contest", by: me.id, name: me.name, con: k.id, ct: k.title, x: action === "approve" ? "approved your contest:" : "didn't approve your contest (you can change it and send it again):" });
      if (action === "reject") modTold(k.by, "Your contest \"" + k.title + "\" wasn't approved. You can change it and send it again.", b.why);
      log("ADMIN", by, action, "Code Lab contest", k.id, k.title);
      return [200, { ok: true, text: action === "approve" ? "Approved: it's public now (Undo puts it back to waiting)." : action === "reject" ? "Rejected: they were told (Undo puts it back to waiting)." : "Back to waiting." }];
    }
    // [2026-12-19] a report on a post on a subpage: dismiss, hide the post, or undo what was decided
    if (c === "/sreport") {
      const r = R.s[String(b.id || "")];
      if (!r) return [404, { error: "That report is gone." }];
      const action = String(b.action || "");
      if (!["dismiss", "hide", "undo"].includes(action)) return [400, { error: "dismiss, hide or undo" }];
      const op = P[r.owner.id], post = op && op.sub && op.sub.posts.find((x) => x.id === r.post);
      const sameDecision = (x) => x === r || (x.owner.id === r.owner.id && x.post === r.post && x.state === r.state && x.decidedAt === r.decidedAt);
      if (action === "undo") {
        if (r.state === "open") return [409, { error: "That one is open already." }];
        if (r.state === "hidden" && post) { delete post.mod; profilesDirty = true; }
        for (const x of Object.values(R.s)) if (sameDecision(x)) { x.state = x.auto ? "restored" : "open"; x.decidedBy = by; x.decidedAt = now(); }
        saveReports("s");
        log("ADMIN", by, "undid the decision on Code Lab subpage post report", r.id);
        return [200, { ok: true, text: "Undone: the post is back and " + (r.auto ? "the hide is taken off." : "the report is open again.") }];
      }
      if (r.state !== "open") return [409, { error: "Already " + r.state + (r.decidedBy ? " by " + r.decidedBy : "") + "." }];
      if (action === "hide") {
        if (!post) return [409, { error: "That post is gone already: dismiss the report." }];
        if (!post.mod) { post.mod = { by, at: now() }; modTold(r.owner.id, "A post on your subpage was hidden by a moderator.", b.why); }
        profilesDirty = true;
      }
      const state = action === "hide" ? "hidden" : "dismissed";
      for (const x of Object.values(R.s)) if (x === r || (action === "hide" && x.owner.id === r.owner.id && x.post === r.post && x.state === "open")) Object.assign(x, { state, decidedBy: by, decidedAt: now() });
      saveReports("s");
      log("ADMIN", by, state, "Code Lab subpage post report", r.id);
      return [200, { ok: true, text: action === "hide" ? "Hidden: only its owner and the staff see it (Undo is on the report)." : "Dismissed." }];
    }
    return [404, { error: "Not found." }];
  }

  // (for the tests: put files into a program as they are, headers and all, and run the tidy again)
  const testPut = async (id, files) => { const m = I.programs[id]; writeFile({ ...m }, await squeeze(Buffer.from(JSON.stringify(files)))); };
  const testTidy = async () => { try { fs.unlinkSync(path.join(DIR, "tidy-1.done")); } catch (e) { /* none */ } await tidy(); };
  // [2026-12-26] the last week's comments (for scores-watch.js: only files written in that week are read)
  function recentComments(since) {
    const out = [];
    for (const id of Object.keys(I.programs)) {
      for (const x of cfOf(id).list) if (x.at >= since) out.push({ by: x.by, x: x.x, at: x.at });
    }
    return out;
  }
  return { trusted: (aid, said, nameOf, born) => reputable(aid, { nameOf, born }) && saidBy(aid, nameOf).length >= said, banTold, pcFlag, recentComments, handle, admin, tasks, flush, load, takeAccounts, giveBack, voterIds, tidy: testTidy, put: testPut, relist: () => { lists.at = 0; }, contests: () => K, index: () => I, votes: () => V, reports: () => R, fileOf, thumbOf, used: (pid) => usedBy.get(pid) || 0, profiles: () => P, notes: () => NT, bots: BOT, setLabMax: (n) => { labMax = n || LAB_MAX; } };
}

module.exports = { open, pagesUrl, FORMATS, SRC_MAX, BODY_MAX, LIMITS, IP_LIMITS, NEW_DAYS, NEW_CREATE_DAY, NEW_ACCOUNT_MAX, NEW_PROGRAM_MAX, NEW_CODE_MAX, ACCOUNT_MAX, REPORT_REASONS, HOT_GRAVITY, HOT_OFFSET, header, stripHeader, unpack, jpegSize, thumbIn, canvasIn };
