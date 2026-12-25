"use strict";
// [2026-12-19] DK Code Lab: outside pictures, sounds, videos, scripts, styles and links in an HTML program. A program can only
// use an address from outside once Digits and Kineto or a helper has looked at it and said yes (the page the program runs in
// has a policy that lists what is allowed, and the runner puts the approved ones in). Anything a program names that isn't
// approved is written down here as waiting, for them to check; nobody's program is stopped for it, the thing just doesn't load
// (or the link doesn't open) until it's approved. Links to Code Lab, Khan Academy and GitHub need no check.
//
// Storage: DATA_DIR/lab/assets.json.gz  { u: { "https://host/path": { url, kind, state: "wait"|"ok"|"no", by, name, pid, at, decided?: { by, name, at } } } }
// (the address without ?query and #part: that's how the policy matches it)
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const KINDS = { image: "picture", media: "sound or video", script: "script", style: "stylesheet", link: "link", game: "game (a Godot or Unity web export)", build: "game build (an uploaded .zip)" };
const URL_MAX = 300, WAIT_MAX = 400, PER_PROGRAM = 30, KEPT = 3000;
// links that need no check (and what the policy already allows for scripts and styles)
const FREE_LINK = /^(?:[a-z0-9-]+\.)*(?:digitsandkineto\.com|khanacademy\.org|github\.com)$/;
const FREE_CODE = /^(?:cdn\.jsdelivr\.net|fonts\.googleapis\.com|fonts\.gstatic\.com|[a-z0-9-]+\.github\.io)$/;
// [2026-12-20] what needs no check: Google Fonts, whatever names it; scripts and styles from FREE_CODE; links to FREE_LINK or FREE_CODE
const FONTS = /^fonts\.(?:googleapis|gstatic)\.com$/;
// [2026-12-21] NASA's own sites: pictures, sounds, videos and links (the runner's policy lists them too)
const NASA = /^(?:[a-z0-9-]+\.)*nasa\.gov$/;
const isFree = (h, kind) => kind !== "game" && (FONTS.test(h) || (NASA.test(h) && kind !== "script" && kind !== "style") || (kind === "link" ? FREE_LINK.test(h) || FREE_CODE.test(h) : (kind === "script" || kind === "style") && FREE_CODE.test(h)));

// the site's own profile pictures: that address only ever serves pictures a moderator already approved
const AVATAR = "https://party.digitsandkineto.com/scores/api/lab/avatar";

function open(o) {
  const { dir, now, log } = o;
  const FILE = path.join(dir, "assets.json.gz");
  let A = { u: {} };
  try { const j = JSON.parse(zlib.gunzipSync(fs.readFileSync(FILE))); if (j && j.u) A = j; } catch (e) { /* none yet */ }
  const save = () => { const b = zlib.gzipSync(Buffer.from(JSON.stringify(A))); fs.writeFileSync(FILE + ".tmp", b); fs.renameSync(FILE + ".tmp", FILE); };

  // an address as the policy wants it: https, no ?query or #part, nothing that could break out of a policy
  function norm(s) {
    s = String(s || "").trim();
    if (s.length > URL_MAX || /[\s"'<>`\\;,|]/.test(s) || !/^https:\/\//i.test(s)) return "";
    let u; try { u = new URL(s); } catch (e) { return ""; }
    if (u.protocol !== "https:" || u.username || u.password || u.port) return "";
    return u.origin + u.pathname;
  }
  const host = (u) => new URL(u).hostname;
  const kindOf = (u) => /\.(png|jpe?g|gif|webp|svg|avif|ico|bmp)$/i.test(u) ? "image" : /\.(mp3|wav|ogg|m4a|aac|flac|mp4|webm|mov|m4v)$/i.test(u) ? "media" : /\.m?js$/i.test(u) ? "script" : /\.css$/i.test(u) ? "style" : "link";

  // every outside address in a program's files: [{ url, kind }]
  function find(files) {
    const out = new Map();
    const add = (raw, kind) => {
      const u = norm(String(raw).replace(/&amp;/g, "&"));
      if (!u) return;
      kind = kind || kindOf(u);
      const h = host(u);
      if (isFree(h, kind) || u === AVATAR) return;
      if (!out.has(u)) out.set(u, kind);
    };
    // [2026-12-21] a Godot or Unity program is one address, checked by hand like the rest (never free, whoever hosts it)
    if (files && typeof files.web === "string" && files.web.trim()) { const g = norm(files.web); if (g) out.set(g, "game"); }
    const html = String(files && files.html || ""), css = String(files && files.css || ""), js = String(files && files.js || "");
    const tagKind = { img: "image", audio: "media", video: "media", source: "media", track: "media", script: "script", a: "link", area: "link", iframe: "link", embed: "link", object: "link", input: "image" };
    let m;
    const tags = /<([a-z][a-z0-9]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
    while ((m = tags.exec(html))) {
      const tag = m[1].toLowerCase(), at = m[2];
      let k = tagKind[tag];
      if (tag === "link") k = /rel\s*=\s*["']?stylesheet/i.test(at) ? "style" : "link";
      if (!k && tag !== "video") k = null;
      const re = /\b(src|href|poster|data|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
      let a;
      while ((a = re.exec(at))) {
        const v = a[2] != null ? a[2] : a[3] != null ? a[3] : a[4];
        const name = a[1].toLowerCase();
        if (name === "srcset") { String(v).split(",").forEach((p) => add(p.trim().split(/\s+/)[0], "image")); continue; }
        add(v, name === "poster" ? "image" : name === "href" && tag !== "link" ? "link" : k || undefined);
      }
    }
    for (const src of [html, css]) { const re = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|@import\s+(?:url\()?\s*["']([^"']+)["']/gi; while ((m = re.exec(src))) add(m[1] || m[2] || m[3] || m[4], m[4] ? "style" : kindOf(norm(m[1] || m[2] || m[3] || "") || "")); }
    const lit = /["'`](https:\/\/[^"'`\s]+)["'`]/g;
    for (const src of [js, html]) while ((m = lit.exec(src))) add(m[1]);
    return [...out].map(([url, kind]) => ({ url, kind }));
  }
  const stateOf = (u) => (A.u[u] ? A.u[u].state : "wait");

  // a program was made or saved: what it names that nobody has looked at is written down as waiting
  function scan(files, me, pid) {
    const found = find(files);
    let fresh = 0;
    const waiting = Object.values(A.u).filter((x) => x.state === "wait").length;
    for (const f of found.slice(0, PER_PROGRAM)) {
      if (A.u[f.url]) continue;
      if (waiting + fresh >= WAIT_MAX) break;
      A.u[f.url] = { url: f.url, kind: f.kind, state: "wait", by: me.id, name: me.name, pid, at: now() };
      fresh++;
    }
    if (fresh) {
      const ids = Object.keys(A.u);
      if (ids.length > KEPT) for (const k of Object.values(A.u).filter((x) => x.state !== "wait").sort((a, z) => (a.decided ? a.decided.at : a.at) - (z.decided ? z.decided.at : z.at)).slice(0, ids.length - KEPT)) delete A.u[k.url];
      save();
      log("CODE LAB: " + fresh + " outside address(es) waiting for a check, from", me.name);
    }
    return found.map((f) => ({ url: f.url, kind: f.kind, state: stateOf(f.url) })).filter((f) => f.state !== "ok");
  }
  const approved = () => Object.values(A.u).filter((x) => x.state === "ok" && x.kind !== "build").map((x) => ({ u: x.url, k: x.kind }));
  // [2026-12-21] an uploaded game build (scores-lab-builds.js) waits here like an address does, under "dk-build:<bid>". look: the
  // private path a moderator opens it by; info: what is in it. The older build of the same program is dropped from the list.
  const buildKey = (bid) => "dk-build:" + bid;
  function build(bid, look, info, me, pid, oldBid) {
    if (oldBid) delete A.u[buildKey(oldBid)];
    A.u[buildKey(bid)] = { url: buildKey(bid), kind: "build", state: "wait", look, info, by: me.id, name: me.name, pid, at: now() };
    save();
    log("CODE LAB: a game build is waiting for a check, from", me.name);
  }
  const buildState = (bid) => (A.u[buildKey(bid)] || {}).state || "wait";
  const dropBuild = (bid) => { if (A.u[buildKey(bid)]) { delete A.u[buildKey(bid)]; save(); } };
  const list = () => {
    const all = Object.values(A.u).filter((x) => x.state !== "wait" || x.kind === "build" || (x.url !== AVATAR && !isFree(host(x.url), x.kind))); // (ones written down before they were free)
    return {
      waiting: all.filter((x) => x.state === "wait").sort((a, z) => a.at - z.at).slice(0, 200),
      decided: all.filter((x) => x.state !== "wait").sort((a, z) => (z.decided ? z.decided.at : 0) - (a.decided ? a.decided.at : 0)).slice(0, 60)
    };
  };
  // staff: { url, state: "ok"|"no"|"wait" } (wait: take it back, the Undo)
  function decide(url, state, who) {
    const x = A.u[url];
    if (!x) return { error: "That address isn't on the list any more." };
    if (!["ok", "no", "wait"].includes(state)) return { error: "ok, no or wait." };
    x.state = state;
    if (state === "wait") delete x.decided; else x.decided = { by: who.id, name: who.name, at: now() };
    save();
    log("CODE LAB: outside address", url, "is", state, "(by", who.name + ")");
    return { x };
  }
  return { find, scan, approved, list, decide, norm, KINDS, build, buildState, dropBuild };
}

module.exports = { open, KINDS };
