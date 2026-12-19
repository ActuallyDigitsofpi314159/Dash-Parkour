"use strict";
// [2026-12-18] Adaptive limits and bot detection (no dependencies; kept in memory, a restart clears
// it, which is fine: it's about what is happening now).
//
// limits(now): the fixed limits (over() in scores-server.js) stay, and this moves them with how an
//   address or account behaves:
//   - heat: each time an address (or an account) hits a limit it earns a strike; strikes cool by
//     half every 5 minutes. Past 3 strikes, the more heat, the lower its limits (down to a quarter), and at 20 the
//     address or account is held off for a while (a minute, doubling each time, 10 minutes at most
//     for an address, 30 for an account). Names are never held off or tightened: that would let
//     someone lock another person out of signing in.
//   - pressure: when many different addresses or accounts are hitting limits at once (an attack),
//     the limits on making accounts, trying passwords, reports and the like are cut for everybody
//     (to 3/4, then 1/2) until it calms down.
//   Staff are never held off (scores-server.js checks).
//
// bots(now, log): for the accounts staff lifted the limit on (Code Lab's "No program limit"). They
//   have no limit unless what they do looks like a script; then the limits are back for a while
//   (15 minutes, then 2 hours, then 24 hours if it keeps happening within a day), and the admin
//   page shows why. What looks like a script: 20 writes in 10 seconds, 300 in 10 minutes, a
//   dozen in a row at machine-regular spacing (under 3 s apart, within 6% of each other), or the
//   same thing sent 8 times in 10 minutes.

const HALF = 5 * 60000; // heat halves every five minutes
const BLOCK_AT = 20;
const IP_RE = /^(ip)?([0-9]{1,3}(\.[0-9]{1,3}){3}|[0-9a-f:]*:[0-9a-f:.]*)$/i;
const ACCT_RE = /^p[0-9]+$/;
const LOOP_RE = /^(ip)?(127\.|::1$|::ffff:127\.)/; // (this computer: the party server and the like are never held off)
// the limits that guard accounts and sign-ins: these tighten when the whole site is under attack
const SENSITIVE = new Set(["newname", "pass", "forgot", "email", "rename", "report", "bug", "bugday", "labmake", "labmakeip", "labcnew", "labsubnew", "labc10ip", "labcdayip", "labprofip", "labsubpostip", "labsaveip", "labvoteip", "labcvoteip"]);

function limits(now) {
  const heat = new Map(); // key -> { h, t, n, lastBlock, until }
  let recent = []; // [time, key] of the last minute's strikes, all keys

  const canon = (who) => String(who).replace(/^ip/, "");
  const tracked = (who) => !LOOP_RE.test(String(who)) && (IP_RE.test(String(who)) || ACCT_RE.test(String(who)));
  const isIp = (who) => IP_RE.test(String(who));
  const cool = (e, t) => e.h * Math.pow(0.5, (t - e.t) / HALF);

  function pressure() {
    const t = now();
    recent = recent.filter((x) => t - x[0] <= 60000);
    if (recent.length > 4000) recent = recent.slice(-2000);
    const keys = new Set(recent.map((x) => x[1])).size;
    return keys >= 15 ? 0.5 : keys >= 6 ? 0.75 : 1;
  }
  function factorOf(who) {
    if (!tracked(who)) return 1;
    const e = heat.get(canon(who));
    return e ? Math.max(0.25, 1 - Math.max(0, cool(e, now()) - 3) * 0.06) : 1; // (the first 3 strikes cost nothing)
  }
  // the limit to use now for `kind` on `who`, given the one in the code
  function adjust(kind, who, max) {
    const f = factorOf(who) * (SENSITIVE.has(kind) ? pressure() : 1);
    return f >= 1 ? max : Math.max(1, Math.floor(max * f));
  }
  // `who` just went over `kind`'s limit
  function strike(kind, who) {
    const t = now();
    recent.push([t, canon(who)]);
    if (!tracked(who)) return;
    const k = canon(who);
    let e = heat.get(k);
    if (!e) { e = { h: 0, t, n: 0, lastBlock: 0, until: 0 }; heat.set(k, e); }
    e.h = cool(e, t) + 1; e.t = t;
    if (e.h >= BLOCK_AT && e.until <= t) {
      if (t - e.lastBlock > 3600000) e.n = 0;
      e.n++; e.lastBlock = t;
      const cap = isIp(who) ? 600 : 1800;
      e.until = t + Math.min(cap, 60 * Math.pow(2, e.n - 1)) * 1000;
      e.h = BLOCK_AT / 2; // (still warm when it ends)
    }
  }
  // seconds `who` is held off for (0: not)
  function wait(who) {
    const e = heat.get(canon(who));
    const left = e ? e.until - now() : 0;
    return left > 0 ? Math.ceil(left / 1000) : 0;
  }
  function unblock(who) {
    const e = heat.get(canon(who));
    if (!e) return false;
    heat.delete(canon(who));
    return true;
  }
  function state() {
    const t = now();
    const held = [], warm = [];
    for (const [k, e] of heat) {
      if (e.until > t) held.push({ who: k, secs: Math.ceil((e.until - t) / 1000) });
      else if (cool(e, t) >= 3) warm.push({ who: k, heat: Math.round(cool(e, t)) });
    }
    return { pressure: pressure(), held, warm: warm.sort((a, b) => b.heat - a.heat).slice(0, 20) };
  }
  const timer = setInterval(() => { const t = now(); for (const [k, e] of heat) if (e.until <= t && cool(e, t) < 0.5) heat.delete(k); }, 600000);
  if (timer.unref) timer.unref();
  return { adjust, strike, wait, unblock, state, pressure, factorOf };
}

function bots(now, log) {
  const S = new Map(); // account id -> { ev: [times], fp: [[time, fingerprint]], lvl, lvlAt, until, why }
  const hist = []; // the last flags, newest first
  const WINDOW = 10 * 60000;
  const DURATIONS = [15 * 60000, 2 * 3600000, 24 * 3600000];

  const flagged = (id) => {
    const s = S.get(id);
    return s && s.until > now() ? { until: s.until, why: s.why } : null;
  };
  // an account with no limit just did something that's written (a program made or saved, docs sent).
  // fp: what it was (for the same thing sent again and again), "" when that doesn't matter.
  // Returns the flag if the account is flagged now.
  function note(id, kind, fp) {
    const t = now();
    let s = S.get(id);
    if (!s) { s = { ev: [], fp: [], lvl: 0, lvlAt: 0, until: 0, why: "" }; S.set(id, s); }
    if (s.until > t) return { until: s.until, why: s.why };
    if (s.until) { s.until = 0; s.ev = []; s.fp = []; } // (a flag just ended: start fresh)
    s.ev.push(t);
    s.ev = s.ev.filter((x) => t - x <= WINDOW).slice(-400);
    if (fp) { s.fp.push([t, String(fp)]); s.fp = s.fp.filter((x) => t - x[0] <= WINDOW).slice(-100); }
    let why = "";
    if (s.ev.filter((x) => t - x <= 10000).length >= 20) why = "20 changes in 10 seconds";
    else if (s.ev.length >= 300) why = "300 changes in 10 minutes";
    else if (fp && s.fp.filter((x) => x[1] === String(fp)).length >= 8) why = "the same thing sent 8 times";
    else if (s.ev.length >= 12) {
      const last = s.ev.slice(-12), gaps = [];
      for (let i = 1; i < last.length; i++) gaps.push(last[i] - last[i - 1]);
      const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
      const sd = Math.sqrt(gaps.reduce((a, g) => a + (g - mean) * (g - mean), 0) / gaps.length);
      if (mean > 0 && mean < 3000 && sd / mean < 0.06) why = "changes at machine-regular spacing";
    }
    if (!why) return null;
    const lvl = (t - s.lvlAt < 86400000 ? s.lvl : 0) + 1;
    s.lvl = lvl; s.lvlAt = t;
    s.until = t + DURATIONS[Math.min(lvl - 1, DURATIONS.length - 1)];
    s.why = why;
    hist.unshift({ id, at: t, until: s.until, why, level: lvl, kind });
    if (hist.length > 30) hist.length = 30;
    if (log) log("CODE LAB: bot-like activity on account", id, "(" + why + "): its limits are back until", new Date(s.until).toISOString());
    return { until: s.until, why };
  }
  function clear(id) {
    const s = S.get(id);
    if (!s) return false;
    S.delete(id);
    for (let i = hist.length - 1; i >= 0; i--) if (hist[i].id === id) hist.splice(i, 1);
    return true;
  }
  const list = () => hist.slice();
  const timer = setInterval(() => { const t = now(); for (const [k, s] of S) if (s.until <= t && !s.ev.some((x) => t - x <= WINDOW)) S.delete(k); }, 600000);
  if (timer.unref) timer.unref();
  return { note, flagged, clear, list };
}

module.exports = { limits, bots };
