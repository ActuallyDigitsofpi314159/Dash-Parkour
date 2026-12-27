"use strict";
// [2026-12-18] DK Code Lab: documentation. A list of entries (a function or an idea in
// ProcessingJS, p5.js or HTML/CSS: ellipse, PVector, masking...), blank until someone writes a
// Code Lab program that explains it and a moderator approves it as that entry's docs.
//
// Who: the account from the X-DK-Key header (playerFor, in scores-server.js), as everywhere in
// Code Lab; banned accounts never get this far. Staff (role dev or helper) add and take away
// entries and decide on submissions; everything is checked here, the website only asks.
//
// It sits in its own file so scores-lab.js stays about programs. It needs a few things from it
// (the programs, who is who, notifications): scores-lab.js hands them in when it opens this.
//
// Storage (DATA_DIR/lab/docs.json.gz, small, written when something changes):
//   { entries: { "pjs/ellipse": { id, lib, cat, name, about, pid?, appr?: { by, at, sid? }, prev?: [pid] } },
//     subs: { sid: { id, entry, pid, by, name, at, state: "pending"|"approved"|"rejected"|"withdrawn",
//                    decided?: { by, name, at }, note? } } }
// A program's source is never copied here: an entry only knows the program's id (its code stays
// in its own file, as every program's does). The first time (no file yet), the entries are read
// from scores-lab-docs-seed.js: [{ lib, cat, name, about, pid? }] (made from the website's docs.txt).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const LIBS = { pjs: "ProcessingJS", p5: "p5.js", html: "HTML and CSS", py: "Python", lua: "Lua", cpp: "C++", cs: "C#" };
Object.setPrototypeOf(LIBS, null); // [2026-12-27] no built-in names: "constructor" isn't a language
const NAME_MAX = 40, CAT_MAX = 40, ABOUT_MAX = 120, NOTE_MAX = 300;
const ENTRIES_MAX = 2000, PENDING_PER_ENTRY = 25, PENDING_PER_ACCOUNT = 10, SUBS_KEPT = 3000;
const SUB_HOUR = 10, ENTRY_HOUR = 60;

function open(o) {
  const { dir, now, log, I, listed, card, who, noteTo, lifted, watch, scriptText, retitle } = o;
  const FILE = path.join(dir, "docs.json.gz");
  const save = () => {
    const buf = zlib.gzipSync(Buffer.from(JSON.stringify(D)));
    fs.writeFileSync(FILE + ".tmp", buf);
    fs.renameSync(FILE + ".tmp", FILE);
  };
  const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const newId = (taken) => { for (;;) { const s = crypto.randomBytes(5).toString("hex"); if (!taken(s)) return s; } };
  const cut = (s, n) => Array.from(s).slice(0, n).join("");

  let D = null;
  try { D = JSON.parse(zlib.gunzipSync(fs.readFileSync(FILE))); } catch (e) { D = null; }
  if (!D || !D.entries) {
    D = { entries: {}, subs: {} };
    try {
      const seed = require("./scores-lab-docs-seed");
      for (const s of seed) {
        if (!LIBS[s.lib]) continue;
        const id = s.lib + "/" + slug(s.name);
        if (!slug(s.name) || D.entries[id]) continue;
        D.entries[id] = { id, lib: s.lib, cat: cut(String(s.cat || ""), CAT_MAX), name: cut(String(s.name), NAME_MAX), about: cut(String(s.about || ""), ABOUT_MAX), ...(/^[a-z0-9]{12}$/.test(s.pid || "") ? { pid: s.pid, appr: { by: 0, at: now() } } : {}) };
      }
      save();
      log("CODE LAB: documentation: " + Object.keys(D.entries).length + " entries made from the seed");
    } catch (e) { log("CODE LAB: documentation: no seed (" + e.message + ")"); }
  }

  // [2026-12-20] Entries for things Code Lab doesn't have, taken out once (only while they are blank).
  D.added = D.added || [];
  if (!D.added.includes("remove-git-1")) {
    for (const id of ["html/commits", "html/branches", "html/pull-requests", "html/readme-files"]) if (D.entries[id] && !D.entries[id].pid) delete D.entries[id];
    D.added.push("remove-git-1");
    save();
  }

  // [2026-12-18] Programs to add as docs (scores-lab-docs-add.js), applied once each: an entry that
  // isn't there is made, a blank one gets the program, one that has documentation keeps it. The
  // key is kept, so a moderator who later clears or deletes an entry isn't overruled at restart.
  for (const file of ["./scores-lab-docs-add", "./scores-lab-docs-add2", "./scores-lab-docs-add3", "./scores-lab-docs-add4", "./scores-lab-docs-add5", "./scores-lab-docs-add6", "./scores-lab-docs-add7", "./scores-lab-docs-add8", "./scores-lab-docs-add9"]) try {
    const add = require(file);
    D.added = D.added || [];
    if (!D.added.includes(add.key)) {
      let made = 0, filled = 0;
      for (const s of add.entries) {
        const hasPid = /^[a-z0-9]{12}$/.test(s.pid || "");
        if (!LIBS[s.lib] || (s.pid && !hasPid) || !slug(s.name)) continue;
        const id = s.lib + "/" + slug(s.name);
        let e = D.entries[id];
        if (!hasPid) { // (a blank placeholder, to be written later: made only if it isn't there)
          if (e || Object.keys(D.entries).length >= ENTRIES_MAX) continue;
          D.entries[id] = { id, lib: s.lib, cat: cut(String(s.cat || ""), CAT_MAX), name: cut(String(s.name), NAME_MAX), about: cut(String(s.about || ""), ABOUT_MAX) };
          made++;
          continue;
        }
        if (!e) {
          if (Object.keys(D.entries).length >= ENTRIES_MAX) continue;
          e = D.entries[id] = { id, lib: s.lib, cat: cut(String(s.cat || ""), CAT_MAX), name: cut(String(s.name), NAME_MAX), about: cut(String(s.about || ""), ABOUT_MAX) };
          made++;
        } else if (e.pid) continue;
        else filled++;
        e.pid = s.pid;
        e.appr = { by: 0, at: now() };
      }
      D.added.push(add.key);
      save();
      log("CODE LAB: documentation: " + made + " entries made and " + filled + " blank ones filled from " + add.key);
    }
  } catch (e) { log("CODE LAB: documentation: nothing added (" + e.message + ")"); }

  // the program an entry shows: its approved one, while that one is still in the lists
  const docOf = (e, nameOf) => {
    const m = e.pid && I().programs[e.pid];
    return m && listed(m, nameOf) ? { ...card(m, nameOf), approved: e.appr ? e.appr.at : 0 } : null;
  };
  const subsOf = (eid) => Object.values(D.subs).filter((s) => s.entry === eid);
  const pendingOf = (eid) => subsOf(eid).filter((s) => s.state === "pending");
  function subView(s, nameOf) {
    const m = I().programs[s.pid];
    return { id: s.id, entry: s.entry, state: s.state, at: s.at, author: who(s.by, nameOf, s.name), program: m && listed(m, nameOf) ? card(m, nameOf) : null, ...(s.note ? { note: s.note } : {}), ...(s.decided ? { decidedBy: s.decided.name, decidedAt: s.decided.at } : {}) };
  }
  function entryView(e, ctx, full) {
    const { me, nameOf, staff } = ctx;
    const doc = docOf(e, nameOf);
    const out = { id: e.id, lib: e.lib, cat: e.cat, name: e.name, about: e.about, ...(doc ? { doc } : {}) };
    if (staff) out.pending = pendingOf(e.id).length;
    if (me) {
      const mine = subsOf(e.id).filter((s) => s.by === me.id).sort((a, z) => z.at - a.at);
      if (mine.length) out.mine = full ? mine.slice(0, 10).map((s) => subView(s, nameOf)) : mine[0].state;
    }
    if (full && staff) out.queue = pendingOf(e.id).sort((a, z) => a.at - z.at).map((s) => subView(s, nameOf));
    return out;
  }
  function prune() {
    const ids = Object.keys(D.subs);
    if (ids.length <= SUBS_KEPT) return;
    // (decided ones go first, oldest first; a pending one stays, and so does the one an entry shows)
    const shown = new Set(Object.values(D.entries).map((e) => e.appr && e.appr.sid));
    const old = Object.values(D.subs).filter((s) => s.state !== "pending" && !shown.has(s.id)).sort((a, z) => a.at - z.at);
    for (const s of old.slice(0, ids.length - SUBS_KEPT)) delete D.subs[s.id];
  }
  // an approval: this program is the entry's docs now (the one it had goes into prev)
  function approve(e, s, by) {
    const prev = (e.prev || []).filter((x) => x !== s.pid);
    if (e.pid && e.pid !== s.pid) prev.unshift(e.pid);
    e.pid = s.pid;
    e.appr = { by: by.id, at: now(), sid: s.id };
    if (retitle) retitle(s.pid, Array.from("Documentation: " + e.name).slice(0, 80).join("")); // ([2026-12-19] every documentation program is named so)
    if (prev.length) e.prev = prev.slice(0, 5); else delete e.prev;
    s.state = "approved";
    s.decided = { by: by.id, name: by.name, at: now() };
    // (any other waiting submission of the same program is done too)
    for (const x of pendingOf(e.id)) if (x.pid === s.pid && x !== s) { x.state = "withdrawn"; }
  }

  const entryIn = (b, e) => {
    const name = b.name === undefined && e ? e.name : String(b.name == null ? "" : b.name).replace(/\s+/g, " ").trim();
    const cat = b.cat === undefined && e ? e.cat : String(b.cat == null ? "" : b.cat).replace(/\s+/g, " ").trim();
    const about = b.about === undefined && e ? e.about : String(b.about == null ? "" : b.about).replace(/\s+/g, " ").trim();
    if (!name || !slug(name)) return { error: "Give the entry a name (a function or an idea)." };
    if (Array.from(name).length > NAME_MAX) return { error: "A name is up to " + NAME_MAX + " characters." };
    if (!cat) return { error: "Pick a category for it." };
    if (Array.from(cat).length > CAT_MAX) return { error: "A category is up to " + CAT_MAX + " characters." };
    if (Array.from(about).length > ABOUT_MAX) return { error: "The short line is up to " + ABOUT_MAX + " characters." };
    return { name, cat, about };
  };

  // GET /api/lab/docs (every entry), /docs/entry?id=, /docs/pending (staff)
  function get(c, url, ctx) {
    const { ok, fail, nameOf } = ctx;
    const staff = ctx.role === "dev" || ctx.role === "helper";
    const c2 = { ...ctx, staff };
    if (c === "/docs") {
      const lib = String(url.searchParams.get("lib") || "");
      const list = Object.values(D.entries).filter((e) => !lib || e.lib === lib);
      return ok({ libs: LIBS, entries: list.map((e) => entryView(e, c2, false)), ...(staff ? { staff: true, pending: Object.values(D.subs).filter((s) => s.state === "pending").length } : {}) });
    }
    if (c === "/docs/unfilled") {
      // [2026-12-25] docs whose description still has the editor's blank template lines (public: so is every description)
      const BLANK = /\(name\): what it is|^- \(name\): \.\.\.\s*$|Returns: \(what it gives back/m;
      const rows = [];
      for (const e of Object.values(D.entries)) {
        const m = e.pid && I().programs[e.pid];
        if (m && BLANK.test(String(m.desc || ""))) rows.push({ entry: e.id, pid: e.pid, desc: String(m.desc) });
      }
      return ok({ count: rows.length, unfilled: rows });
    }
    if (c === "/docs/entry") {
      const e = D.entries[String(url.searchParams.get("id") || "")];
      if (!e) return fail(404, "There's no documentation entry like that.", { gone: true });
      return ok({ entry: entryView(e, c2, true), ...(staff ? { staff: true } : {}) });
    }
    if (c === "/docs/pending") {
      if (!staff) return fail(403, "Only Digits and Kineto and the helpers can see what's waiting.");
      const list = Object.values(D.subs).filter((s) => s.state === "pending").sort((a, z) => a.at - z.at).slice(0, 200);
      return ok({ pending: list.map((s) => ({ ...subView(s, nameOf), entryName: (D.entries[s.entry] || {}).name || s.entry, lib: (D.entries[s.entry] || {}).lib, ...((D.entries[s.entry] || {}).pid ? { current: D.entries[s.entry].pid } : {}) })), staff: true });
    }
    return fail(404, "Not found.");
  }

  // POST /api/lab/docs/...: me is signed in (checked before), and not banned
  function post(c, b, ctx) {
    const { me, ok, fail, over, nameOf } = ctx;
    const staff = ctx.role === "dev" || ctx.role === "helper";
    const c2 = { ...ctx, staff };
    const pkey = "p" + me.id;
    const E = D.entries[String(b.entry || b.id || "")];

    // send a program of yours as an entry's docs: { entry, pid }
    if (c === "/docs/submit") {
      if (!E) return fail(404, "There's no documentation entry like that.", { gone: true });
      watch(me.id, "docs", String(E.id || b.entry) + ":" + String(b.pid || ""));
      const free = lifted(me.id); // [2026-12-18] an account with no limits unless it looks like a script (its 50 MB a day of uploads is kept in scores-lab.js)
      if (!free && over("labdocsub", pkey, SUB_HOUR, 3600000)) return fail(429, scriptText(me.id) || "That's a lot of submissions. Wait a while.");
      const m = /^[a-z0-9]{12}$/.test(String(b.pid || "")) && I().programs[String(b.pid)];
      if (!m) return fail(404, "There's no program at that link (it may have been deleted).", { gone: true });
      if (m.by !== me.id) return fail(403, "You can only send your own programs.");
      if (m.hidden || m.mod) return fail(400, "That program is hidden: show it in the lists first, so everyone can read it.");
      if (m.format !== E.lib) return fail(400, "That's a " + LIBS[m.format] + " program, and this entry is for " + LIBS[E.lib] + ".");
      if (E.pid === m.id) return fail(400, "That program is already this entry's documentation.");
      const mine = Object.values(D.subs).filter((s) => s.by === me.id && s.state === "pending");
      // (sending again swaps your waiting one for this entry)
      if (!free && mine.filter((s) => s.entry !== E.id).length >= PENDING_PER_ACCOUNT) return fail(429, "You already have " + PENDING_PER_ACCOUNT + " waiting for a check. Wait for those first.");
      if (pendingOf(E.id).length >= PENDING_PER_ENTRY) return fail(429, "This entry has a lot waiting for a check already. Try again later.");
      for (const s of mine) if (s.entry === E.id) s.state = "withdrawn";
      const sid = newId((x) => !!D.subs[x]);
      const s = { id: sid, entry: E.id, pid: m.id, by: me.id, name: me.name, at: now(), state: "pending" };
      D.subs[sid] = s;
      // (a moderator's own, for a blank entry, is the check: it shows at once)
      if (staff && !E.pid) approve(E, s, me);
      prune();
      save();
      log("CODE LAB: documentation:", E.id, "<-", m.id, "by", me.name, s.state);
      return ok({ entry: entryView(E, c2, true), state: s.state });
    }
    // take your waiting submission back: { sid }
    if (c === "/docs/withdraw") {
      const s = D.subs[String(b.sid || "")];
      if (!s || s.by !== me.id || s.state !== "pending") return fail(404, "That submission isn't waiting any more.", { gone: true });
      s.state = "withdrawn";
      save();
      return ok({ entry: entryView(D.entries[s.entry], c2, true) });
    }

    // the rest: Digits and Kineto and the helpers
    if (!staff) return fail(403, "Only Digits and Kineto and the helpers can do that.");
    // approve or turn down a submission: { sid, approve, note }
    if (c === "/docs/decide") {
      const s = D.subs[String(b.sid || "")];
      if (!s || s.state !== "pending") return fail(404, "That submission isn't waiting any more.", { gone: true });
      const e = D.entries[s.entry];
      if (!e) return fail(404, "That entry is gone.", { gone: true });
      // (a helper's own can't be approved by that helper; a dev may)
      if (s.by === me.id && ctx.role !== "dev") return fail(403, "Someone else has to check your own submission.");
      const note = String(b.note == null ? "" : b.note).replace(/\s+/g, " ").trim();
      if (Array.from(note).length > NOTE_MAX) return fail(400, "A note is up to " + NOTE_MAX + " characters.");
      const m = I().programs[s.pid];
      if (b.approve) {
        if (!m || !listed(m, nameOf)) return fail(400, "That program isn't in the lists any more (hidden or deleted), so it can't be the docs.");
        approve(e, s, me);
        if (note) s.note = note;
        noteTo(s.by, { k: "docs", by: me.id, name: me.name, pid: s.pid, title: m.title, x: "Your program is now the documentation for " + e.name + "." + (note ? " " + note : "") });
      } else {
        s.state = "rejected";
        s.decided = { by: me.id, name: me.name, at: now() };
        if (note) s.note = note;
        noteTo(s.by, { k: "docs", by: me.id, name: me.name, ...(m ? { pid: s.pid, title: m.title } : {}), x: "Your documentation for " + e.name + " wasn't used this time." + (note ? " " + note : "") + " You can send another." });
      }
      save();
      log("CODE LAB: documentation:", e.id, b.approve ? "approved" : "turned down", s.pid, "by", me.name);
      return ok({ entry: entryView(e, c2, true) });
    }
    // empty an entry (back to blank): { entry }
    if (c === "/docs/clear") {
      if (!E) return fail(404, "There's no documentation entry like that.", { gone: true });
      delete E.pid; delete E.appr;
      save();
      log("CODE LAB: documentation:", E.id, "cleared by", me.name);
      return ok({ entry: entryView(E, c2, true) });
    }
    if (c.startsWith("/docs/entry/")) {
      if (over("labdocentry", pkey, ENTRY_HOUR, 3600000)) return fail(429, "Too fast. Wait a few minutes.");
      // { lib, cat, name, about }
      if (c === "/docs/entry/new") {
        const lib = String(b.lib || "");
        if (!LIBS[lib]) return fail(400, "Pick one of: " + Object.values(LIBS).join(", ") + ".");
        const t = entryIn(b, null);
        if (t.error) return fail(400, t.error);
        const id = lib + "/" + slug(t.name);
        if (D.entries[id]) return fail(400, "There's already an entry with that name.");
        if (Object.keys(D.entries).length >= ENTRIES_MAX) return fail(400, "That's the most entries there can be.");
        D.entries[id] = { id, lib, ...t };
        save();
        log("CODE LAB: documentation: new entry", id, "by", me.name);
        return ok({ entry: entryView(D.entries[id], c2, true) });
      }
      if (!E) return fail(404, "There's no documentation entry like that.", { gone: true });
      // { id, cat, name, about } (the id stays, whatever the name becomes)
      if (c === "/docs/entry/edit") {
        const t = entryIn(b, E);
        if (t.error) return fail(400, t.error);
        Object.assign(E, t);
        save();
        return ok({ entry: entryView(E, c2, true) });
      }
      if (c === "/docs/entry/delete") {
        delete D.entries[E.id];
        for (const s of subsOf(E.id)) delete D.subs[s.id];
        save();
        log("CODE LAB: documentation: entry", E.id, "deleted by", me.name);
        return ok({ ok: true });
      }
    }
    return fail(404, "Not found.");
  }

  // [2026-12-19] Once: no repeats waiting. An entry that already has documentation doesn't need the same thing sent again, so what's
  // waiting for it is turned down, unless a waiting program has more hearts than the one it has (then the better one is the docs,
  // and the old one goes into prev). A blank entry with several waiting keeps the one with the most hearts (newest on a tie) for a
  // moderator to check, and the rest are turned down. Everyone whose program wasn't used is told.
  if (!(D.added || []).includes("dedup-1") && I() && I().programs) {
    const P = I().programs, gone = (m) => !m || m.hidden || m.mod;
    const rank = (s) => { const m = P[s.pid]; return [m ? m.votes || 0 : -1, m ? m.up || m.at || 0 : 0, s.at]; };
    const better = (a, z) => { const x = rank(a), y = rank(z); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
    let turned = 0, swapped = 0;
    const turnDown = (s, e, why) => {
      s.state = "rejected";
      s.decided = { by: 0, name: "Code Lab", at: now() };
      s.note = why;
      turned++;
      const m = P[s.pid];
      try { noteTo(s.by, { k: "docs", by: 0, name: "Code Lab", ...(m ? { pid: s.pid, title: m.title } : {}), x: "Your documentation for " + e.name + " wasn't used: " + why }); } catch (er) {}
    };
    for (const e of Object.values(D.entries)) {
      let wait = Object.values(D.subs).filter((s) => s.entry === e.id && s.state === "pending");
      for (const s of wait.filter((x) => gone(P[x.pid]))) { s.state = "withdrawn"; }
      wait = wait.filter((s) => s.state === "pending");
      if (!wait.length) continue;
      const have = e.pid && !gone(P[e.pid]) ? P[e.pid] : null;
      let keep = null;
      if (have) {
        const top = wait.slice().sort((a, z) => (better(a, z) ? -1 : better(z, a) ? 1 : 0))[0];
        if (top && (top.pid !== e.pid) && (P[top.pid].votes || 0) > (have.votes || 0)) { approve(e, top, { id: 0, name: "Code Lab" }); swapped++; }
      } else keep = wait.slice().sort((a, z) => (better(a, z) ? -1 : better(z, a) ? 1 : 0))[0];
      for (const s of wait) if (s.state === "pending" && s !== keep) turnDown(s, e, have ? "this entry already has good documentation." : "another program was picked for it.");
    }
    D.added = D.added || [];
    D.added.push("dedup-1");
    save();
    log("CODE LAB: documentation: " + turned + " repeat submissions turned down, " + swapped + " entries took a better program");
  }

  // [2026-12-21] the entry a program is the documentation of, so its page can offer to send a better one
  const entryFor = (pid) => { const e = Object.values(D.entries).find((x) => x.pid === pid); return e ? { id: e.id, name: e.name } : null; };

  // [2026-12-25] a turned-down (or waiting) submission approved after all, for an entry with no docs yet
  function revive(eid, pid, by) {
    const e = D.entries[eid];
    const s = e && !e.pid && Object.values(D.subs).filter((x) => x.entry === eid && x.pid === pid && (x.state === "rejected" || x.state === "pending")).sort((a, z) => z.at - a.at)[0];
    const m = s && I().programs[pid];
    if (!m) return false;
    delete s.note;
    approve(e, s, by);
    noteTo(s.by, { k: "docs", by: by.id, name: by.name, pid, title: m.title, x: "Your program is now the documentation for " + e.name + "." });
    save();
    return true;
  }

  Object.setPrototypeOf(D.entries, null); // [2026-12-27] no built-in names: "constructor" isn't a docs entry
  Object.setPrototypeOf(D.subs, null);
  return { get, post, entryFor, revive, pidOf: (id) => (D.entries[id] || {}).pid, entries: () => D.entries, subs: () => D.subs, isDoc: (pid) => Object.values(D.entries).some((e) => e.pid === pid) };
}

module.exports = { open, LIBS };
