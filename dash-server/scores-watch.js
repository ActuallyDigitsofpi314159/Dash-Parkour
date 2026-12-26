"use strict";
// [2026-12-26] accounts that share an internet address and start acting suspicious. It only
// warns Digits and Kineto (a card in Tasks, and a phone notice): it bans nothing, since a school
// or a home shares one address too.
const crypto = require("crypto");
const DAY = 86400000, WEEK = 7 * DAY;

// d = { now, netKey, accounts: [{ id, name, at, ips, from }], banned: [{ name, ips }],
//       votes: { pid: { uid: at } }, programs: [{ id, by, at }], comments: [{ by, x, at }],
//       hits: [{ net, kind: "trap" | "cap", at }] }
function find(d) {
  const groups = new Map();
  const group = (net) => { let g = groups.get(net); if (!g) groups.set(net, (g = new Map())); return g; };
  for (const p of d.accounts) for (const ip of [p.from, ...(p.ips || []).map((x) => x.ip)]) if (ip) group(d.netKey(ip)).set(p.id, p);
  for (const h of d.hits) if (d.now - h.at < DAY) group(h.net);
  const evicted = new Map();
  for (const b of d.banned) for (const x of b.ips || []) { const k = d.netKey(x.ip); (evicted.get(k) || evicted.set(k, new Set()).get(k)).add(b.name); }
  const owner = new Map(d.programs.map((m) => [m.id, m.by]));
  const out = [];
  for (const [net, g] of groups) {
    const why = [], types = [], add = (type, text) => { types.push(type); why.push(text); };
    // friends at one school vote for each other and say the same short things: only a lot of it counts
    let most = 0;
    const got = new Map(); // owner -> the votes from others on this address, and who gave them
    for (const [pid, by] of Object.entries(d.votes)) {
      const to = owner.get(pid);
      if (!g.has(to)) continue;
      for (const [uid, at] of Object.entries(by)) {
        if (Number(uid) === to || !g.has(Number(uid)) || d.now - at >= WEEK) continue;
        const e = got.get(to) || got.set(to, { n: 0, who: new Set() }).get(to);
        e.n++; e.who.add(uid);
        if (e.who.size >= 3 && e.n > most) most = e.n;
      }
    }
    if (most >= 6) add("votes", "One of them got " + most + " votes from the others in the last week");
    const said = new Map();
    for (const c of d.comments) {
      if (!g.has(c.by) || d.now - c.at >= WEEK) continue;
      const t = String(c.x).toLowerCase().replace(/\s+/g, " ").trim();
      if (t.length >= 20) (said.get(t) || said.set(t, new Set()).get(t)).add(c.by);
    }
    if ([...said.values()].some((s) => s.size >= 3)) add("same", "The same long comment posted by 3 or more of them");
    const fresh = [...g.values()].filter((p) => d.now - p.at < 2 * DAY);
    if (evicted.has(net) && fresh.length) add("evade", "New account on an address a banned account used (" + [...evicted.get(net)].slice(0, 5).join(", ") + ")");
    for (const p of fresh) {
      if (d.now - p.at >= DAY) continue;
      const progs = d.programs.filter((m) => m.by === p.id).length, coms = d.comments.filter((c) => c.by === p.id).length;
      if (progs >= 15 || coms >= 25) add("burst:" + p.id, p.name + " is under a day old with " + progs + " programs and " + coms + " comments");
    }
    const hits = d.hits.filter((h) => h.net === net && d.now - h.at < DAY);
    if (hits.some((h) => h.kind === "trap")) add("trap", "A bot filled in the hidden sign-up box");
    const capped = hits.filter((h) => h.kind === "cap").length;
    if (capped >= 3) add("cap", capped + " sign-ups turned away today (over the limit)");
    if (!why.length) continue;
    const members = [...g.values()].sort((a, b) => b.at - a.at);
    out.push({
      id: crypto.createHash("sha256").update(net).digest("hex").slice(0, 12), ip: net, why,
      accounts: members.map((p) => ({ id: p.id, name: p.name, at: p.at })),
      // (what was seen: dismissed, it stays away until a new kind of thing or a new account turns up)
      marks: types.concat(members.map((p) => "a:" + p.id)),
      at: Math.max(0, ...members.map((p) => p.at), ...hits.map((h) => h.at))
    });
  }
  return out;
}
const isNew = (marks, seen) => !seen || marks.some((m) => !seen.includes(m));

module.exports = { find, isNew };
