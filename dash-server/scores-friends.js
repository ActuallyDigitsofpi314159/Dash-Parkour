"use strict";
// [2026-12-20] Friends and direct messages for D&K accounts.
//
// Who: the account from the X-DK-Key header (playerFor, in scores-server.js). Only account ids are
// kept; the website sends usernames, which are looked up here. Banned accounts never get this far.
//
// Safety, all checked here:
//   - messages go only between friends (a request someone accepted), and only when both accounts
//     have an email, which is where the person said they are 13 or older
//   - message text goes through the chat filter (bad words, links and personal info become ###)
//   - block: ends the friendship, and nothing from them arrives (they aren't told)
//   - report: the last messages are kept with the report for Digits and Kineto to look at.
//     Reporting never bans or deletes by itself.
//   - the friends list is private unless its owner turns "show my friends" on
//
// Storage (DATA_DIR/social): friends.json.gz (who is friends with whom, settings, reports) and
// one file per conversation (dm-A-B.json.gz), each written temp-then-rename.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const TEXT_MAX = 500, KEPT = 200, FRIENDS_MAX = 200, OUT_MAX = 50, IN_MAX = 100, BLOCK_MAX = 500, REPORTS_MAX = 300, REPORT_MSGS = 30;
const GAMES = { dash: "DASH Parkour" };
const REASONS = { mean: "Bullying or being mean", info: "Asking for personal information", adult: "Something inappropriate", spam: "Spam", other: "Something else" };

function open(o) {
  const { dir, now, log, notify, adminUrl, clean, nameOf, idOfName, hasEmail, places, roleOf, online = () => false } = o;
  fs.mkdirSync(dir, { recursive: true });
  const FILE = path.join(dir, "friends.json.gz");
  const readGz = (f) => { try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(f))); } catch (e) { return null; } };
  const writeGz = (f, data) => { fs.writeFileSync(f + ".tmp", zlib.gzipSync(Buffer.from(JSON.stringify(data)))); fs.renameSync(f + ".tmp", f); };
  let D = readGz(FILE);
  if (!D || !D.u) D = { u: {}, reports: {} };
  const save = () => writeGz(FILE, D);
  // [2026-12-21] game invites to friends: in memory only, gone after INVITE_FOR
  const invites = new Map(); // to -> Map(from -> { game, code, at })
  const INVITE_FOR = 2 * 60000;

  const blank = () => ({ f: [], in: [], out: [], block: [], unread: {}, show: false, requests: true });
  const peek = (id) => D.u[id] || blank();
  const user = (id) => D.u[id] || (D.u[id] = blank());
  const has = (list, id) => list.includes(id);
  const drop = (list, id) => { const i = list.indexOf(id); if (i >= 0) list.splice(i, 1); };
  const pair = (a, b) => [String(a), String(b)].sort().join("-");
  const dmFile = (a, b) => path.join(dir, "dm-" + pair(a, b).replace(/[^A-Za-z0-9_-]/g, "_") + ".json.gz");
  const msgs = (a, b) => readGz(dmFile(a, b)) || [];
  // (accounts that are gone, or waiting out their 30 days, aren't shown)
  const names = (ids) => ids.map((id) => nameOf(id)).filter(Boolean).sort((a, z) => a.toLowerCase().localeCompare(z.toLowerCase()));
  const person = (id) => ({ name: nameOf(id), ...(roleOf(id) ? { role: roleOf(id) } : {}) });

  const unreadCount = (u) => Object.entries(u.unread).reduce((n, [id, k]) => n + (nameOf(id) ? k : 0), 0);
  function mine(me) {
    const u = peek(me.id);
    return {
      friends: u.f.filter((id) => nameOf(id)).map((id) => ({ ...person(id), unread: u.unread[id] || 0, dm: hasEmail(id), ...(online(id) ? { online: true } : {}) })).sort((a, z) => z.unread - a.unread || a.name.toLowerCase().localeCompare(z.name.toLowerCase())),
      incoming: names(u.in), outgoing: names(u.out), blocked: names(u.block),
      settings: { showFriends: !!u.show, requests: u.requests !== false },
      unread: unreadCount(u), waiting: u.in.filter((id) => nameOf(id)).length,
      dmOk: hasEmail(me.id), places: places(me), reasons: REASONS
    };
  }

  const areFriends = (a, b) => has(peek(a).f, b);
  function invitesFor(id) {
    const box = invites.get(id);
    if (!box) return [];
    for (const [from, v] of box) if (now() - v.at > INVITE_FOR || !nameOf(from) || !areFriends(id, from)) box.delete(from);
    if (!box.size) { invites.delete(id); return []; }
    return [...box].map(([from, v]) => ({ name: nameOf(from), game: v.game, code: v.code, at: v.at }));
  }
  // what to tell someone about right now: requests, unread messages (the newest of each) and invites
  function news(me) {
    const u = peek(me.id), dms = [];
    // (notifications turned off: the counts only)
    if (me.notify === false) return { requests: [], dms: [], invites: [], off: true, unread: unreadCount(u), waiting: u.in.filter((id) => nameOf(id)).length };
    for (const [k, n] of Object.entries(u.unread)) {
      const from = u.f.find((x) => String(x) === k);
      if (from === undefined || !nameOf(from)) continue;
      const last = msgs(me.id, from).filter((m) => m.by === from).pop();
      if (last) dms.push({ name: nameOf(from), n, id: last.id, x: last.x.slice(0, 140), at: last.at });
    }
    return { requests: names(u.in), dms, invites: invitesFor(me.id), unread: unreadCount(u), waiting: u.in.filter((id) => nameOf(id)).length };
  }

  function befriend(a, b) {
    const A = user(a), B = user(b);
    drop(A.in, b); drop(A.out, b); drop(B.in, a); drop(B.out, a);
    if (!has(A.f, b)) A.f.push(b);
    if (!has(B.f, a)) B.f.push(a);
  }
  function apart(a, b) {
    const A = user(a), B = user(b);
    for (const k of ["f", "in", "out"]) { drop(A[k], b); drop(B[k], a); }
    delete A.unread[b]; delete B.unread[a];
  }

  // one request: c is what comes after /api/social, b the body of a POST, get(name) a GET's ?name=
  // returns [code, object]
  function handle(method, c, b, get, me, over) {
    const R = (code, obj) => [code, obj];
    const fail = (code, error) => R(code, { error });
    const who = "p" + me.id;
    const find = (name) => {
      const lc = String(name || "").replace(/^@/, "").trim().toLowerCase();
      const id = lc && idOfName(lc);
      return id && nameOf(id) ? id : null;
    };
    const NOBODY = "There's no account with that username.";

    if (method === "GET") {
      if (over("socialget", who, 240, 60000)) return fail(429, "Too many requests. Slow down a little.");
      if (c === "/me") return R(200, mine(me));
      if (c === "/poll") return R(200, news(me));
      if (c === "/unread") return R(200, { unread: unreadCount(peek(me.id)), waiting: peek(me.id).in.filter((id) => nameOf(id)).length });
      // someone's friends, when they show them
      if (c === "/friends") {
        const id = find(get("name"));
        if (!id) return fail(404, NOBODY);
        const u = peek(id), self = id === me.id, my = peek(me.id);
        const blockedEither = has(u.block, me.id) || has(my.block, id);
        const shown = self || (u.show && !blockedEither);
        return R(200, {
          name: nameOf(id), shown, friends: shown ? names(u.f) : [],
          me: self ? "self" : has(my.f, id) ? "friend" : has(my.out, id) ? "sent" : has(my.in, id) ? "asked" : has(my.block, id) ? "blocked" : "none"
        });
      }
      if (c === "/dm") {
        const id = find(get("name"));
        if (!id || !has(peek(me.id).f, id)) return fail(403, "You can only message your friends.");
        const u = peek(me.id);
        if (u.unread[id]) { delete u.unread[id]; save(); }
        return R(200, { name: nameOf(id), can: hasEmail(me.id) && hasEmail(id), msgs: msgs(me.id, id).map((m) => ({ id: m.id, mine: m.by === me.id, x: m.x, at: m.at })) });
      }
      return fail(404, "Not found.");
    }

    if (c === "/settings") {
      if (over("socialset", who, 30, 60000)) return fail(429, "Too fast. Wait a moment.");
      const u = user(me.id);
      if (typeof b.showFriends === "boolean") u.show = b.showFriends;
      if (typeof b.requests === "boolean") u.requests = b.requests;
      save();
      return R(200, mine(me));
    }
    if (over("socialpost", who, 90, 60000)) return fail(429, "Too fast. Wait a moment.");
    const id = find(b.name);
    if (!id) return fail(404, NOBODY);
    if (id === me.id) return fail(400, "That's your own account.");
    const A = user(me.id);

    if (c === "/request") {
      if (has(A.block, id)) return fail(400, "You blocked this account. Unblock it first.");
      if (has(A.f, id)) return fail(400, "You're already friends.");
      if (has(A.in, id)) { befriend(me.id, id); save(); return R(200, mine(me)); }
      if (over("friendreq", who, 15, 3600000)) return fail(429, "That's a lot of friend requests. Try again later.");
      const B = user(id);
      if (B.requests === false) return fail(403, "That account isn't taking friend requests.");
      if (A.f.length >= FRIENDS_MAX) return fail(400, "Your friends list is full.");
      if (A.out.length >= OUT_MAX) return fail(400, "You have a lot of requests waiting. Take some back first.");
      if (!has(A.out, id)) A.out.push(id);
      // (blocked: it looks sent, and they never see it)
      if (!has(B.block, me.id) && !has(B.in, me.id) && B.in.length < IN_MAX) B.in.push(me.id);
      save();
      return R(200, mine(me));
    }
    if (c === "/accept") {
      if (!has(A.in, id)) return fail(404, "That request is gone.");
      if (A.f.length >= FRIENDS_MAX || user(id).f.length >= FRIENDS_MAX) return fail(400, "A friends list is full.");
      befriend(me.id, id); save();
      return R(200, mine(me));
    }
    if (c === "/decline") { drop(A.in, id); save(); return R(200, mine(me)); } // (they aren't told)
    if (c === "/cancel") { drop(A.out, id); drop(user(id).in, me.id); save(); return R(200, mine(me)); }
    if (c === "/remove") { apart(me.id, id); save(); return R(200, mine(me)); }
    if (c === "/block") {
      if (A.block.length >= BLOCK_MAX) return fail(400, "Your block list is full.");
      apart(me.id, id);
      if (!has(A.block, id)) A.block.push(id);
      save();
      return R(200, mine(me));
    }
    if (c === "/unblock") { drop(A.block, id); save(); return R(200, mine(me)); }

    // [2026-12-21] invite a friend to the game you're in: { name, game, code }
    if (c === "/invite") {
      if (!has(A.f, id)) return fail(403, "You can only invite your friends.");
      const game = String(b.game || ""), code = String(b.code || "");
      if (!GAMES[game] || !/^[A-Za-z0-9_-]{2,30}(\.[A-Za-z0-9_-]{2,30})?$/.test(code)) return fail(400, "That game can't be shared.");
      if (over("invite", who, 20, 60000)) return fail(429, "Slow down a little.");
      if (!invites.has(id)) invites.set(id, new Map());
      invites.get(id).set(me.id, { game, code, at: now() });
      return R(200, { ok: true });
    }
    if (c === "/invite/done") { const box = invites.get(me.id); if (box) box.delete(id); return R(200, { ok: true }); }

    if (c === "/dm") {
      if (!has(A.f, id)) return fail(403, "You can only message your friends.");
      if (!hasEmail(me.id)) return fail(403, "Add an email to your account to send messages (13 or older).");
      if (!hasEmail(id)) return fail(403, "This friend can't get messages yet.");
      const raw = String(b.text == null ? "" : b.text).replace(/\r/g, "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").replace(/\n{3,}/g, "\n\n").trim();
      if (!raw) return fail(400, "Write something first.");
      if (Array.from(raw).length > TEXT_MAX) return fail(400, "A message is up to " + TEXT_MAX + " characters.");
      if (over("dm", who, 20, 60000) || over("dmday", who, 600, 86400000)) return fail(429, "Slow down a little.");
      const list = msgs(me.id, id);
      list.push({ id: crypto.randomBytes(8).toString("hex"), by: me.id, x: clean(raw), at: now() });
      writeGz(dmFile(me.id, id), list.slice(-KEPT));
      const B = user(id);
      B.unread[me.id] = Math.min(99, (B.unread[me.id] || 0) + 1);
      save();
      return R(200, { ok: true });
    }
    if (c === "/report") {
      const reason = REASONS[b.reason] ? b.reason : "other";
      // (someone who was a friend can still be reported after removing or blocking them)
      const list = msgs(me.id, id);
      if (!list.some((m) => m.by === id) && !has(A.in, id) && !has(A.f, id)) return fail(400, "There's nothing from this account to report.");
      if (over("socialreport", who, 10, 86400000)) return fail(429, "That's a lot of reports today. Write to hello@digitsandkineto.com if something is wrong.");
      const at = list.findIndex((m) => m.id === String(b.id || ""));
      const slice = at >= 0 ? list.slice(Math.max(0, at - 15), at + 15) : list.slice(-REPORT_MSGS);
      const open = Object.values(D.reports).find((r) => r.by === me.id && r.of === id && !r.done);
      const rid = open ? open.id : crypto.randomBytes(6).toString("hex");
      D.reports[rid] = { id: rid, by: me.id, of: id, reason, msg: at >= 0 ? list[at].id : "", at: now(), msgs: slice.map((m) => ({ id: m.id, by: m.by, x: m.x, at: m.at })) };
      const all = Object.values(D.reports).sort((a, z) => a.at - z.at);
      for (const r of all.slice(0, Math.max(0, all.length - REPORTS_MAX))) delete D.reports[r.id];
      save();
      log("SOCIAL: message report from", me.name, "about", nameOf(id));
      if (!open) notify("D&K: a message was reported", me.name + " reported " + nameOf(id) + ": " + REASONS[reason], adminUrl, "warning");
      return R(200, { ok: true });
    }
    return fail(404, "Not found.");
  }

  // Digits and Kineto only (checked by the caller): the reports, and what to do with one
  function admin(c, b, by) {
    if (c === "/reports") {
      const all = Object.values(D.reports).sort((a, z) => z.at - a.at);
      const view = (r) => ({ id: r.id, at: r.at, by: nameOf(r.by) || "(gone)", of: nameOf(r.of) || "(gone)", reason: REASONS[r.reason], msg: r.msg, done: r.done || undefined,
        msgs: r.msgs.map((m) => ({ id: m.id, from: nameOf(m.by) || "(gone)", x: m.x, at: m.at })) });
      return [200, { open: all.filter((r) => !r.done).map(view), done: all.filter((r) => r.done).slice(0, 30).map(view) }];
    }
    if (c === "/report") {
      const r = D.reports[String(b.id || "")];
      if (!r) return [404, { error: "That report is gone." }];
      if (b.action === "dismiss") r.done = { by: by.name, at: now(), action: "dismissed" };
      else if (b.action === "delete") {
        // their messages in this report come out of the conversation (the report keeps a copy)
        const gone = new Set(r.msgs.filter((m) => m.by === r.of && (!r.msg || m.id === r.msg)).map((m) => m.id));
        writeGz(dmFile(r.by, r.of), msgs(r.by, r.of).filter((m) => !gone.has(m.id)));
        r.done = { by: by.name, at: now(), action: "deleted" };
      } else if (b.action === "reopen") delete r.done;
      else return [400, { error: "dismiss, delete or reopen." }];
      save();
      log("SOCIAL: report", r.id, b.action, "by", by.name);
      return [200, { ok: true }];
    }
    return [404, { error: "Not found." }];
  }

  // an account that is gone for good: out of every list, its conversations and reports deleted
  function forget(id) {
    const u = D.u[id];
    delete D.u[id];
    for (const [k, v] of Object.entries(D.u)) {
      for (const n of ["f", "in", "out", "block"]) drop(v[n], id);
      delete v.unread[id];
      try { fs.unlinkSync(dmFile(k, id)); } catch (e) { /* none */ }
    }
    for (const r of Object.values(D.reports)) if (r.by === id || r.of === id) delete D.reports[r.id];
    if (u || Object.keys(D.u).length) save();
  }

  return { handle, admin, forget, areFriends, news };
}

module.exports = { open, REASONS };
