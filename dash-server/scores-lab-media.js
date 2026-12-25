"use strict";
// [2026-12-25] DK Code Lab: your own pictures, sounds and videos, for ProcessingJS, p5.js and HTML programs. Anyone signed in
// uploads one; nobody else gets it until Digits, Kineto or a helper has looked at it and said yes (their own need no check).
// While it waits, a moderator opens it by a private address. A program names it "media/<id>.<ext>".
// The type is read from the file itself, never from its name, and only the types below are kept (no SVG: it can hold scripts).
// Storage: DIR/media/<id>.<ext>, and DIR/media.json.gz  { m: { id: { id, pv, name, ext, type, kind, size, by, byName, at, state, decided? } } }
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const MB = 1024 * 1024;
const MAX = { image: 2 * MB, audio: 5 * MB, video: 12 * MB };
const ACCOUNT_FILES = 40, ACCOUNT_MAX = 60 * MB, TOTAL_MAX = 2048 * MB, WAIT_MAX = 300;

function sniff(b) {
  const s = (a, z) => b.toString("latin1", a, z);
  if (b.length < 16) return null;
  if (s(0, 8) === "\x89PNG\r\n\x1a\n") return ["png", "image/png", "image"];
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ["jpg", "image/jpeg", "image"];
  if (s(0, 6) === "GIF87a" || s(0, 6) === "GIF89a") return ["gif", "image/gif", "image"];
  if (s(0, 4) === "RIFF" && s(8, 12) === "WEBP") return ["webp", "image/webp", "image"];
  if (s(0, 4) === "RIFF" && s(8, 12) === "WAVE") return ["wav", "audio/wav", "audio"];
  if (s(0, 4) === "OggS") return ["ogg", "audio/ogg", "audio"];
  if (s(0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)) return ["mp3", "audio/mpeg", "audio"];
  if (s(4, 8) === "ftyp") return /^M4[AB] /.test(s(8, 12)) ? ["m4a", "audio/mp4", "audio"] : /^(heic|heix|mif1|avif)/.test(s(8, 12)) ? null : ["mp4", "video/mp4", "video"];
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return ["webm", "video/webm", "video"];
  return null;
}

function open(o) {
  const { dir, now, log } = o;
  const FILE = path.join(dir, "media.json.gz"), FILES = path.join(dir, "media");
  let D = { m: {} };
  try { const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(FILE))); if (j && j.m) D = j; } catch (e) { /* none yet */ }
  const save = () => { const b = zlib.gzipSync(Buffer.from(JSON.stringify(D))); fs.writeFileSync(FILE + ".tmp", b); fs.renameSync(FILE + ".tmp", FILE); };
  const fileOf = (x) => path.join(FILES, x.id + "." + x.ext);
  const all = () => Object.values(D.m);
  const view = (x) => ({ mid: x.id, name: x.name, kind: x.kind, size: x.size, at: x.at, state: x.state, file: x.id + "." + x.ext });

  // { item } or { error }
  function put(buf, name, me, staff) {
    const t = sniff(buf);
    if (!t) return { error: "That file type isn't taken. Pictures: PNG, JPEG, GIF, WebP. Sounds: MP3, WAV, OGG, M4A. Videos: MP4, WebM." };
    const [ext, type, kind] = t;
    if (buf.length > MAX[kind]) return { error: "That " + (kind === "image" ? "picture" : kind === "audio" ? "sound" : "video") + " is too big: up to " + MAX[kind] / MB + " MB." };
    const mine = all().filter((x) => x.by === me.id);
    const h = crypto.createHash("sha256").update(buf).digest("hex");
    const same = mine.find((x) => x.h === h);
    if (same) return { item: view(same) };
    if (!staff && (mine.length >= ACCOUNT_FILES || mine.reduce((a, x) => a + x.size, 0) + buf.length > ACCOUNT_MAX)) return { error: "Your media space is full (" + ACCOUNT_FILES + " files, " + ACCOUNT_MAX / MB + " MB). Delete one you don't use." };
    if (all().reduce((a, x) => a + x.size, 0) + buf.length > TOTAL_MAX) return { error: "Code Lab has no room for more media right now." };
    if (!staff && all().filter((x) => x.state === "wait").length >= WAIT_MAX) return { error: "Too many files are waiting for a check. Try again later." };
    let id;
    do id = crypto.randomBytes(9).toString("base64").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12); while (id.length < 12 || D.m[id]);
    const clean = String(name || "").replace(/[^\w .()-]/g, "").trim().slice(0, 60) || kind;
    const x = { id, pv: crypto.randomBytes(12).toString("hex"), name: clean, ext, type, kind, size: buf.length, h, by: me.id, byName: me.name, at: now(), state: staff ? "ok" : "wait" };
    fs.mkdirSync(FILES, { recursive: true, mode: 0o700 });
    fs.writeFileSync(fileOf(x), buf, { mode: 0o600 });
    D.m[id] = x;
    save();
    log("CODE LAB:", me.name, staff ? "added" : "sent for a check", "a " + kind + " (" + Math.round(buf.length / 1024) + " KB)");
    return { item: view(x) };
  }
  const mine = (aid) => all().filter((x) => x.by === aid).sort((a, z) => z.at - a.at).map(view);
  function remove(mid, me, staff) {
    const x = Object.prototype.hasOwnProperty.call(D.m, mid) && D.m[mid];
    if (!x || (x.by !== me.id && !staff)) return false;
    try { fs.unlinkSync(fileOf(x)); } catch (e) {}
    delete D.m[mid];
    save();
    return true;
  }
  // /media/<id>.<ext> (approved) or /media/<id>.<private code>.<ext> (a moderator's look). alive: the uploader's account is still there
  function send(req, res, seg, alive) {
    const m = /^([a-z0-9]{12})(?:\.([0-9a-f]{24}))?\.([a-z0-9]{3,4})$/.exec(seg);
    const x = m && Object.prototype.hasOwnProperty.call(D.m, m[1]) && D.m[m[1]];
    if (!x || x.ext !== m[3] || (m[2] ? m[2] !== x.pv : x.state !== "ok" || !alive(x.by))) return false;
    let size; try { size = fs.statSync(fileOf(x)).size; } catch (e) { return false; }
    const h = { "Content-Type": x.type, "Accept-Ranges": "bytes", "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox", "Cache-Control": m[2] ? "no-store" : "public, max-age=300" };
    // (a part of it: how browsers play and seek sound and video)
    const r = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ""));
    let a = 0, z = size - 1, code = 200;
    if (r && (r[1] || r[2])) {
      if (r[1]) { a = Number(r[1]); if (r[2]) z = Math.min(z, Number(r[2])); } else a = Math.max(0, size - Number(r[2]));
      if (a > z || a >= size) { res.writeHead(416, { "Content-Range": "bytes */" + size, "Access-Control-Allow-Origin": "*" }); res.end(); return true; }
      code = 206; h["Content-Range"] = "bytes " + a + "-" + z + "/" + size;
    }
    h["Content-Length"] = z - a + 1;
    res.writeHead(code, h);
    fs.createReadStream(fileOf(x), { start: a, end: z }).on("error", () => res.destroy()).pipe(res);
    return true;
  }
  // for the admin page's "Outside addresses" list, as entries of the same shape (url "dk-media:<id>")
  const entry = (x) => ({ url: "dk-media:" + x.id, kind: "upload", media: x.kind, state: x.state, name: x.byName, by: x.by, at: x.at, info: x.name + " (" + x.kind + ", " + (x.size < MB ? Math.round(x.size / 1024) + " KB" : (x.size / MB).toFixed(1) + " MB") + ")", look: "/lab/media/" + x.id + "." + x.pv + "." + x.ext, ...(x.decided ? { decided: x.decided } : {}) });
  const list = () => ({
    waiting: all().filter((x) => x.state === "wait").sort((a, z) => a.at - z.at).slice(0, 100).map(entry),
    decided: all().filter((x) => x.decided).sort((a, z) => z.decided.at - a.decided.at).slice(0, 30).map(entry)
  });
  function decide(url, state, who) {
    const mid = String(url).slice(9);
    const x = Object.prototype.hasOwnProperty.call(D.m, mid) && D.m[mid];
    if (!x) return { error: "That file isn't there any more." };
    if (!["ok", "no", "wait"].includes(state)) return { error: "ok, no or wait." };
    x.state = state;
    if (state === "wait") delete x.decided; else x.decided = { by: who.id, name: who.name, at: now() };
    save();
    log("CODE LAB: media", x.id, "from", x.byName, "is", state, "(by", who.name + ")");
    return { x: entry(x) };
  }
  return { put, mine, remove, send, list, decide, MAX };
}

module.exports = { open, sniff, MAX };
