"use strict";
// [2026-12-21] DK Code Lab: a Godot or Unity game's web export, uploaded as a .zip and kept here.
//
// What this file does: read a zip (built in, no packages), check every entry, write the files into their own folder, and later hand
// them out. What it never does: run anything from the zip. The games are served as plain files, each with a policy that
//   - puts the page in a sandbox with no origin (it can't touch Digits & Kineto's pages, storage or anyone's account),
//   - lets it load only from its own folder (no other site, so no phoning home), and
//   - is only allowed inside a Digits & Kineto page.
// Only the account that owns a program can upload; a moderator has to approve a build before anyone else can play it (the owner
// and moderators get a private link while it waits). The caller (scores-lab.js) does those checks.
//
// Storage: DIR/builds/<bid>/<files as in the zip>, and DIR/builds/<bid>.json with what's in it: { bid, pid, by, at, files: { "path": { size, type, enc? } } }
// (only paths that passed the checks below are ever written or served).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const ZIP_MAX = 80 * 1024 * 1024;      // the zip as sent (also the most a request may carry)
const UNZIP_MAX = 250 * 1024 * 1024;   // everything in it, as it will be stored
const FILE_MAX = 160 * 1024 * 1024;    // any one file
const FILES_MAX = 400;
const NAME_MAX = 160, SEG_MAX = 80;
const ACCOUNT_MAX = 160 * 1024 * 1024; // one account's builds together (staff: no limit)
const ACCOUNT_BUILDS = 4;
const TOTAL_MAX = 6 * 1024 * 1024 * 1024; // all builds together

// what a file may be (by its extension), and what it is called when it's sent
const TYPES = {
  html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  wasm: "application/wasm", json: "application/json; charset=utf-8", css: "text/css; charset=utf-8", txt: "text/plain; charset=utf-8",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", ico: "image/x-icon",
  mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", mp4: "video/mp4", webm: "video/webm",
  ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2",
  data: "application/octet-stream", pck: "application/octet-stream", bin: "application/octet-stream", mem: "application/octet-stream", symbols: "application/octet-stream"
};
// Unity can compress its files: name.data.unityweb (gzip or Brotli), name.wasm.gz, name.js.br. They're stored as they are and sent with the
// Content-Encoding the browser needs; the type is the one of the name underneath.
const PACKED = { gz: "gzip", br: "br", unityweb: "?" };
const SKIP = (seg) => seg.startsWith(".") || seg === "Thumbs.db" || seg === "__MACOSX" || seg === "desktop.ini";
const SEG_OK = /^[A-Za-z0-9_][A-Za-z0-9_ .()+@=,~\-]*$/;

const crcTable = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(buf) {
  if (typeof zlib.crc32 === "function") return zlib.crc32(buf) >>> 0;
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
const inflate = (buf, max) => new Promise((ok, no) => zlib.inflateRaw(buf, { maxOutputLength: Math.max(1, max) }, (e, b) => (e ? no(e) : ok(b))));
const yieldLoop = () => new Promise((r) => setImmediate(r));

class Bad extends Error {}
const bad = (m) => { throw new Bad(m); };

// the entries of a zip: [{ name, method, csize, usize, crc, off }]. Anything odd is refused.
function entriesOf(buf) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) bad("That doesn't look like a .zip file.");
  const disk = buf.readUInt16LE(e + 4), cdDisk = buf.readUInt16LE(e + 6), total = buf.readUInt16LE(e + 10), cdSize = buf.readUInt32LE(e + 12), cdOff = buf.readUInt32LE(e + 16);
  if (disk !== 0 || cdDisk !== 0) bad("A zip in several parts can't be used. Make one .zip.");
  if (total === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) bad("That zip is too big or has too many files.");
  if (total > FILES_MAX * 3) bad("That zip has too many files (at most " + FILES_MAX + ").");
  if (cdOff + cdSize > e) bad("That .zip is damaged.");
  const out = [];
  let p = cdOff;
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) bad("That .zip is damaged.");
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nl = buf.readUInt16LE(p + 28), el = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    if (p + 46 + nl + el + cl > buf.length) bad("That .zip is damaged.");
    const name = buf.slice(p + 46, p + 46 + nl).toString("utf8");
    out.push({ name, flags, method, crc, csize, usize, off });
    p += 46 + nl + el + cl;
  }
  return out;
}

// a path as it will be kept, or "" for something to leave out (folders, hidden files), or an error
function cleanName(raw) {
  if (/[\u0000-\u001f\u007f]/.test(raw)) bad("A file in the zip has a strange name.");
  const name = raw.replace(/\\/g, "/");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) bad("The zip has a file with a full path (" + name.slice(0, 40) + "). Zip the files inside the folder, not with their full paths.");
  const segs = name.split("/");
  if (segs[segs.length - 1] === "") return ""; // a folder
  if (segs.some((s) => s === ".." || s === "." || s === "")) bad("The zip has a file with a path that goes up (" + name.slice(0, 40) + "), so it can't be used.");
  if (segs.some(SKIP)) return "";
  if (name.length > NAME_MAX || segs.some((s) => s.length > SEG_MAX)) bad("A file in the zip has too long a name (" + name.slice(0, 40) + "...).");
  for (const s of segs) if (!SEG_OK.test(s)) bad("A file in the zip has a name with odd characters (" + name.slice(0, 40) + "). Use letters, numbers, spaces and . _ - ( ) + only.");
  return segs.join("/");
}
// what a file is called when sent: { type, enc? } or an error
function kindOf(rel, head) {
  let base = rel.split("/").pop();
  let enc;
  let ext = (base.lastIndexOf(".") >= 0 ? base.slice(base.lastIndexOf(".") + 1) : "").toLowerCase();
  if (PACKED[ext]) {
    enc = PACKED[ext] === "?" ? (head && head[0] === 0x1f && head[1] === 0x8b ? "gzip" : "br") : PACKED[ext];
    base = base.slice(0, base.lastIndexOf("."));
    ext = (base.lastIndexOf(".") >= 0 ? base.slice(base.lastIndexOf(".") + 1) : "").toLowerCase();
  }
  const type = TYPES[ext];
  if (!type) bad("The zip has a file Code Lab doesn't take (" + rel.slice(0, 50) + "). A web game is .html, .js, .wasm, .pck, .data, pictures, sounds and fonts.");
  return enc ? { type, enc } : { type };
}

// the policy every file of a build is sent with: a box with no origin (no storage, no access to anyone's pages or accounts), loading
// only from the build's own address, inside a Digits and Kineto page only
const csp = (self) => ["sandbox allow-scripts allow-pointer-lock",
  "default-src " + self + " data: blob:",
  "script-src " + self + " 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "worker-src " + self + " blob:",
  "style-src " + self + " 'unsafe-inline'",
  "connect-src " + self + " data: blob:",
  "img-src " + self + " data: blob:",
  "media-src " + self + " data: blob:",
  "font-src " + self + " data:",
  "form-action 'none'", "base-uri " + self,
  "frame-ancestors https://digitsandkineto.com https://*.digitsandkineto.com http://127.0.0.1:* http://localhost:*"].join("; ");

function open(o) {
  const { dir, now, log } = o;
  const BDIR = path.join(dir, "builds");
  fs.mkdirSync(BDIR, { recursive: true });
  const BID = /^[a-f0-9]{16}$/;
  const cache = new Map(); // bid -> manifest
  const manifestFile = (bid) => path.join(BDIR, bid + ".json");
  function manifest(bid) {
    if (!BID.test(bid)) return null;
    if (cache.has(bid)) return cache.get(bid);
    let m = null;
    try { m = JSON.parse(fs.readFileSync(manifestFile(bid), "utf8")); } catch (e) { m = null; }
    cache.set(bid, m);
    return m;
  }
  function dirSize() { let t = 0; for (const f of fs.readdirSync(BDIR)) if (f.endsWith(".json")) { const m = manifest(f.slice(0, -5)); if (m) t += m.size || 0; } return t; }
  const usage = (who) => { let t = 0, n = 0; for (const f of fs.readdirSync(BDIR)) if (f.endsWith(".json")) { const m = manifest(f.slice(0, -5)); if (m && m.by === who) { t += m.size || 0; n++; } } return { bytes: t, n }; };

  // is there room for another? (an error text, or "")
  function room(who, staff, replacing) {
    const u = usage(who), old = replacing ? (manifest(replacing) || {}).size || 0 : 0, oldN = replacing && manifest(replacing) ? 1 : 0;
    if (!staff && u.n - oldN >= ACCOUNT_BUILDS) return "You have " + ACCOUNT_BUILDS + " game builds already. Delete one first.";
    return { left: staff ? Infinity : ACCOUNT_MAX - (u.bytes - old) };
  }
  const freeDisk = () => { try { const s = fs.statfsSync(BDIR); return Number(s.bavail) * Number(s.bsize); } catch (e) { return Infinity; } };

  // a zip (a Buffer) for a program: writes it out, returns { bid, pv, size, n } or throws Bad
  async function put(zip, who, pid, staff, replacing) {
    const r = room(who, staff, replacing);
    if (typeof r === "string") bad(r);
    const ents = entriesOf(zip);
    const plan = [];
    const seen = new Set();
    let sum = 0;
    for (const en of ents) {
      const rel = cleanName(en.name);
      if (!rel) continue;
      if (en.flags & 1) bad("That zip has a password on it. Make one without.");
      if (en.method !== 0 && en.method !== 8) bad("That zip uses a way of packing Code Lab can't read. Make a normal .zip.");
      const low = rel.toLowerCase();
      if (seen.has(low)) bad("The zip has two files with the same name (" + rel.slice(0, 40) + ").");
      seen.add(low);
      if (en.usize > FILE_MAX) bad("A file in the zip is too big (" + rel.slice(0, 40) + ").");
      sum += en.usize;
      if (sum > UNZIP_MAX) bad("The game is too big once it is unpacked (at most " + Math.round(UNZIP_MAX / 1048576) + " MB).");
      plan.push({ ...en, rel });
    }
    if (!plan.length) bad("That zip has no files in it.");
    if (plan.length > FILES_MAX) bad("That zip has too many files (at most " + FILES_MAX + ").");
    // one folder around everything (the way zip tools like to do it): taken off
    if (!plan.some((x) => x.rel === "index.html")) {
      const tops = new Set(plan.map((x) => x.rel.split("/")[0]));
      if (tops.size === 1 && plan.every((x) => x.rel.includes("/"))) for (const x of plan) x.rel = x.rel.slice(x.rel.indexOf("/") + 1);
    }
    if (!plan.some((x) => x.rel === "index.html")) bad("The zip needs an index.html at its top (it is what a Godot or Unity web export starts with).");
    if (sum > r.left) bad("That would take you over the " + Math.round(ACCOUNT_MAX / 1048576) + " MB of game builds each account may keep.");
    if (dirSize() + sum > TOTAL_MAX || freeDisk() < sum + 2 * 1024 * 1024 * 1024) bad("Code Lab has no room for another game build right now.");

    const bid = crypto.randomBytes(8).toString("hex"), pv = crypto.randomBytes(8).toString("hex");
    const root = path.join(BDIR, bid + ".tmp");
    const files = {};
    let size = 0;
    try {
      for (const x of plan) {
        await yieldLoop();
        if (x.off + 30 > zip.length || zip.readUInt32LE(x.off) !== 0x04034b50) bad("That .zip is damaged.");
        const start = x.off + 30 + zip.readUInt16LE(x.off + 26) + zip.readUInt16LE(x.off + 28);
        if (start + x.csize > zip.length) bad("That .zip is damaged.");
        const raw = zip.slice(start, start + x.csize);
        let data;
        if (x.method === 0) data = raw;
        else { try { data = await inflate(raw, x.usize + 1); } catch (e) { bad("That .zip is damaged (" + x.rel.slice(0, 40) + ")."); } }
        if (data.length !== x.usize || crc32(data) !== x.crc) bad("That .zip is damaged (" + x.rel.slice(0, 40) + ").");
        const k = kindOf(x.rel, data);
        const dest = path.join(root, ...x.rel.split("/"));
        if (!dest.startsWith(root + path.sep)) bad("The zip has a file with a path that goes up, so it can't be used.");
        await fs.promises.mkdir(path.dirname(dest), { recursive: true });
        await fs.promises.writeFile(dest, data);
        files[x.rel] = { size: data.length, ...k };
        size += data.length;
      }
      // (a few tries: on Windows a virus scanner holds just-written files for a moment, and the folder can't be renamed till it lets go)
      for (let t = 0; ; t++) {
        try { await fs.promises.rename(root, path.join(BDIR, bid)); break; }
        catch (e) { if (t >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; await new Promise((r) => setTimeout(r, 100)); }
      }
    } catch (e) {
      await fs.promises.rm(root, { recursive: true, force: true }).catch(() => {});
      throw e;
    }
    const man = { bid, pid, by: who, at: now(), size, n: Object.keys(files).length, files };
    fs.writeFileSync(manifestFile(bid) + ".tmp", JSON.stringify(man));
    fs.renameSync(manifestFile(bid) + ".tmp", manifestFile(bid));
    cache.set(bid, man);
    log("CODE LAB: game build", bid, "for", pid, "(" + man.n + " files, " + Math.round(size / 1024) + " KB)");
    return { bid, pv, size, n: man.n };
  }
  function remove(bid) {
    if (!BID.test(bid)) return;
    cache.delete(bid);
    try { fs.rmSync(path.join(BDIR, bid), { recursive: true, force: true }); } catch (e) {}
    try { fs.unlinkSync(manifestFile(bid)); } catch (e) {}
  }
  // at start: folders left half-written, and builds no program wants (live: the program ids that name a build)
  function tidy(wanted) {
    for (const f of fs.readdirSync(BDIR)) {
      if (f.endsWith(".tmp")) { try { fs.rmSync(path.join(BDIR, f), { recursive: true, force: true }); } catch (e) {} continue; }
      if (f.endsWith(".json")) { const bid = f.slice(0, -5); if (BID.test(bid) && !wanted.has(bid)) remove(bid); }
    }
  }
  // [2026-12-24] with no origin, reading window.caches throws, and Unity's loader reads it before
  // anything else: it stopped at its loading bar. Put first in each page, this makes it "not there".
  // [2026-12-24] It also answers Code Lab's "take a thumbnail": the biggest canvas as a JPEG of up to 250 x 250.
  // (WebGL keeps its picture only if asked when the context is made, so it is asked for here.)
  const SHIM = "<script>try{window.caches}catch(e){Object.defineProperty(window,'caches',{value:void 0})}" +
    "(function(){var P=HTMLCanvasElement.prototype,g=P.getContext;P.getContext=function(t,a){if(/webgl/i.test(t))a=Object.assign({},a,{preserveDrawingBuffer:true});return g.call(this,t,a)};" +
    "addEventListener('message',function(e){if(e.source!==parent||!e.data||e.data.type!=='dk-shot')return;var u='';try{" +
    "var c=Array.prototype.slice.call(document.querySelectorAll('canvas')).sort(function(x,y){return y.width*y.height-x.width*x.height})[0];" +
    "var k=Math.min(1,250/Math.max(c.width,c.height)),o=document.createElement('canvas');o.width=Math.max(1,Math.floor(c.width*k));o.height=Math.max(1,Math.floor(c.height*k));" +
    "o.getContext('2d').drawImage(c,0,0,o.width,o.height);u=o.toDataURL('image/jpeg',0.82)}catch(x){}parent.postMessage({type:'dk-shot',url:u},'*')})})()</script>";
  const shimmed = (buf) => {
    const head = buf.toString("latin1").search(/<head[\s>]/i); // (latin1: one character a byte, so the place is the byte)
    const at = head < 0 ? 0 : buf.indexOf(">", head) + 1;
    return Buffer.concat([buf.subarray(0, at), Buffer.from(SHIM), buf.subarray(at)]);
  };
  // the file a request names, sent: false if there is none. (Who may see it has been decided already.)
  function send(req, res, bid, rel) {
    // (this server's own address, written out: in a sandbox with no origin, 'self' matches nothing)
    const proto = /https/i.test(String(req.headers["x-forwarded-proto"] || "") + String(req.headers["cf-visitor"] || "")) ? "https" : "http";
    const self = /^[A-Za-z0-9.\-]+(:\d+)?$/.test(String(req.headers.host || "")) ? proto + "://" + req.headers.host : "";
    const man = manifest(bid);
    const f = man && Object.prototype.hasOwnProperty.call(man.files, rel) ? man.files[rel] : null;
    if (!f) return false;
    const file = path.join(BDIR, bid, ...rel.split("/"));
    let st;
    try { st = fs.statSync(file); } catch (e) { return false; }
    let page = null;
    if (/\.html?$/i.test(rel) && !f.enc) { try { page = shimmed(fs.readFileSync(file)); } catch (e) { return false; } }
    const h = {
      "Content-Type": f.type, "Content-Length": page ? page.length : st.size, ...(f.enc ? { "Content-Encoding": f.enc } : {}),
      "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin", "Cache-Control": "private, max-age=600",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": csp(self)
    };
    res.writeHead(200, h);
    if (req.method === "HEAD") { res.end(); return true; }
    if (page) { res.end(page); return true; }
    const s = fs.createReadStream(file);
    s.on("error", () => res.destroy());
    s.pipe(res);
    return true;
  }
  return { put, remove, tidy, send, manifest, ZIP_MAX, Bad };
}

module.exports = { open, ZIP_MAX, UNZIP_MAX, ACCOUNT_MAX, ACCOUNT_BUILDS, Bad, entriesOf, cleanName };
