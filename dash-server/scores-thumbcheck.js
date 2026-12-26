"use strict";
// [2026-12-25] A very basic check of Code Lab thumbnails, for dumb bad actors: one that shows
// the n-word (read with tesseract) or looks like nudity (nsfwjs) is turned away. It isn't
// proof against anyone who tries: the thumbnail comes from the browser, and small or odd
// lettering gets through. [2026-12-26] If it can't be checked (the tools aren't installed, too
// slow, too many at once), check() answers null and the thumbnail is left off: the program is
// still saved, so publishing never stops working because of this.
const path = require("path");
const crypto = require("crypto");
const fs = require("fs");
const { execFile, fork } = require("child_process");

const DIR = process.env.THUMBCHECK_DIR || path.join(__dirname, "thumbcheck");
const SAYS = {
  words: "That thumbnail was turned away: it shows a slur. Change what's on the screen and try again.",
  nudity: "That thumbnail was turned away: it looks like nudity. Change what's on the screen and try again."
};

// the n-word as tesseract might read it (1 ! | for i, 9 q for g, 3 for e, 4 @ for a, and
// letters spaced or dotted apart); "Niger", "Nigeria", "snigger" and "niggle" don't match
function slur(text) {
  let s = String(text).toLowerCase().replace(/[!|]+(?![a-z0-9])/g, " ").replace(/[1!|l]/g, "i").replace(/[9q]/g, "g").replace(/3/g, "e").replace(/[4@]/g, "a");
  s = s.replace(/(?<![a-z])(?:[a-z][ .\-_*]){3,}[a-z](?![a-z])/g, (m) => m.replace(/[^a-z]/g, ""));
  return /(?<![a-z])n+i+gg+(?:e+r+|a+h*|a+z+|uh)s?(?![a-z])/.test(s);
}

// is this a picture to turn away, from the classifier's scores?
const nude = (p) => !!p && (p.Porn >= 0.7 || p.Hentai >= 0.85 || p.Porn + p.Hentai >= 0.85);

const run = (cmd, args, input) => new Promise((res, rej) => {
  const c = execFile(cmd, args, { timeout: 20000, maxBuffer: 4e6, encoding: "buffer", env: { ...process.env, OMP_THREAD_LIMIT: "1" } }, (e, out) => (e ? rej(e) : res(out)));
  c.stdin.on("error", () => {});
  c.stdin.end(input);
});

async function pixels(jpg) {
  const ppm = await run("djpeg", ["-rgb", "-pnm"], jpg);
  const h = ppm.toString("latin1", 0, 40).match(/^P6\s+(\d+)\s+(\d+)\s+255\s/);
  if (!h) throw new Error("djpeg gave no picture");
  const w = +h[1], ht = +h[2];
  return { w, h: ht, rgb: ppm.subarray(h[0].length, h[0].length + w * ht * 3) };
}

// the picture in grey, 4 times bigger (tesseract reads small letters badly), dark-on-light or flipped
function grey({ w, h, rgb }, flip) {
  const k = 4, W = w * k, H = h * k;
  const out = Buffer.alloc(W * H);
  const at = (x, y) => { const i = (y * w + x) * 3; return (rgb[i] * 3 + rgb[i + 1] * 6 + rgb[i + 2]) / 10; };
  for (let Y = 0; Y < H; Y++) {
    const fy = Math.min(h - 1, Y / k), y = Math.floor(fy), y2 = Math.min(h - 1, y + 1), dy = fy - y;
    for (let X = 0; X < W; X++) {
      const fx = Math.min(w - 1, X / k), x = Math.floor(fx), x2 = Math.min(w - 1, x + 1), dx = fx - x;
      const v = (at(x, y) * (1 - dx) + at(x2, y) * dx) * (1 - dy) + (at(x, y2) * (1 - dx) + at(x2, y2) * dx) * dy;
      out[Y * W + X] = flip ? 255 - v : v;
    }
  }
  return Buffer.concat([Buffer.from("P5\n" + W + " " + H + "\n255\n"), out]);
}

async function reads(px) {
  for (const flip of [false, true]) {
    const text = await run("tesseract", ["stdin", "stdout", "--psm", "11"], grey(px, flip));
    if (slur(text.toString("utf8"))) return true;
  }
  return false;
}

// ---- the classifier's process: started once and kept (loading it takes a few seconds) ----
let kid = null, seq = 0;
const waiting = new Map();
function worker() {
  if (kid) return kid;
  if (!fs.existsSync(path.join(DIR, "node_modules", "nsfwjs"))) throw new Error("the picture checker isn't installed (dash-party update)");
  const c = fork(path.join(__dirname, "scores-thumbcheck-worker.js"), [], { env: { ...process.env, THUMBCHECK_DIR: DIR }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const gone = () => { if (kid !== c) return; kid = null; for (const f of waiting.values()) f(new Error("the picture checker stopped")); waiting.clear(); };
  c.on("exit", gone);
  c.on("error", gone);
  c.on("message", (m) => { const f = m && waiting.get(m.id); if (f) { waiting.delete(m.id); f(m.error ? new Error(m.error) : null, m.p); } });
  c.unref();
  if (c.channel) c.channel.unref();
  kid = c;
  return c;
}
function scores(px, ms) {
  return new Promise((res, rej) => {
    const c = worker(), id = ++seq;
    const t = setTimeout(() => { waiting.delete(id); rej(new Error("the picture checker took too long")); }, ms);
    waiting.set(id, (e, p) => { clearTimeout(t); e ? rej(e) : res(p); });
    c.send({ id, w: px.w, h: px.h, rgb: px.rgb.toString("base64") });
  });
}

// one thumbnail at a time (a small Pi); the same picture saved again is remembered
const seen = new Map();
let line = Promise.resolve(), queued = 0;
function check(jpg, log) {
  const key = crypto.createHash("sha1").update(jpg).digest("hex");
  if (seen.has(key)) return Promise.resolve(seen.get(key));
  if (queued >= 8) { log("CODE LAB: thumbnail left off, not checked (too many at once)"); return Promise.resolve(null); }
  queued++;
  const job = line.then(async () => {
    let why = "", whole = true;
    let px = null;
    try { px = await pixels(jpg); } catch (e) { log("CODE LAB: thumbnail left off, not checked:", e.message); return null; }
    try { if (await reads(px)) why = SAYS.words; } catch (e) { whole = false; log("CODE LAB: thumbnail words not checked:", e.message); }
    if (!why) try { if (nude(await scores(px, 30000))) why = SAYS.nudity; } catch (e) { whole = false; log("CODE LAB: thumbnail picture not checked:", e.message); }
    if (why || whole) { seen.set(key, why); if (seen.size > 500) seen.delete(seen.keys().next().value); }
    return why || (whole ? "" : null);
  }).finally(() => { queued--; });
  line = job.catch(() => {});
  return job.catch(() => null);
}
// load the model before the first thumbnail needs it
const warm = () => { try { worker(); } catch (e) {} };

module.exports = { check, warm, slur, nude, SAYS };

// `node scores-thumbcheck.js --selftest` (the server update runs it)
if (require.main === module) {
  (async () => {
    const px = { w: 64, h: 64, rgb: Buffer.alloc(64 * 64 * 3, 128) };
    const bad = [];
    try { await run("djpeg", ["-version"]); } catch (e) { bad.push("djpeg (reading pictures)"); }
    try { await run("tesseract", ["--version"]); } catch (e) { bad.push("tesseract (reading words)"); }
    const t = Date.now();
    try { await scores(px, 180000); } catch (e) { bad.push("picture checker: " + e.message); }
    console.log(bad.length ? "NOT working: " + bad.join("; ") : "working (picture checker ready in " + Math.round((Date.now() - t) / 1000) + " s)");
    if (kid) kid.kill();
    process.exit(bad.length ? 1 : 0);
  })();
}
