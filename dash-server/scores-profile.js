"use strict";
// [2026-12-21] Account profiles (the Account page and Code Lab's profiles show them), online
// status, and each account's own profile settings.
//
// What anyone sees: name, join date, online or last online, most played games, best places and
// the badges the owner picked. [2026-12-28] An owner who turns off "Show when I'm online" shows
// as "Not showing" everywhere (profiles and friends lists): no online, no last online is sent. Never the email. A banned account shows only its name; a private
// one only its name, except to its friends and staff. All decided here, not in the page.
//
// Kept on the player record: on (last online), private, notify, hideOn (online status not shown),
// got (DASH badges the game says were earned), badges (the three picked to show).

const ONLINE = 100000, KEEP_ON = 10 * 60000, BADGES_SHOWN = 3, BADGES_MAX = 120;
const BADGE_KEY = /^[A-Za-z0-9]{2,40}$/;

function open(o) {
  const { DB, save, now, roleOf, lockLeft, idOfName, games, places, areFriends } = o;
  // [2026-12-27] a game not out yet (Aero 2000 until January 11): left out of every profile, so
  // the next one moves up (hiddenGame(key) says which; a board's game is the start of its name)
  const hiddenGame = o.hiddenGame || (() => false);
  const shownBoard = (x) => !hiddenGame(String(x.board || "").split("-")[0]);
  // (exact times stay in memory; the file gets them now and then, so it isn't rewritten all day)
  const live = new Map();
  function seen(p) {
    const t = now();
    live.set(p.id, t);
    if (t - (p.on || 0) > KEEP_ON) { p.on = t; save("players"); }
  }
  function lastOn(p) {
    let t = live.get(p.id) || p.on || 0;
    for (const d of Object.values(p.seen || {})) if (d.last > t) t = d.last;
    return t || p.at || 0;
  }
  const online = (id) => now() - (live.get(id) || 0) < ONLINE;
  // [2026-12-28] what others may see: nothing for an account that hides its online status
  const hidesOn = (id) => !!(DB.players.list[id] || {}).hideOn;
  const shownOnline = (id) => !hidesOn(id) && online(id);

  // why this account's page is closed to this viewer: "banned", "private" or ""
  function shut(p, viewer) {
    if (lockLeft(p)) return "banned";
    if (!p.private || (viewer && (viewer.id === p.id || roleOf(viewer) || areFriends(viewer.id, p.id)))) return "";
    return "private";
  }

  function topGames(p) {
    return Object.entries(games).filter(([g]) => !hiddenGame(g))
      .map(([g, name]) => ({ key: g, game: name, ms: (((DB.play[g] || {}).p || {})[p.id] || {}).all || 0 }))
      .filter((x) => x.ms >= 60000).sort((a, z) => z.ms - a.ms).slice(0, 3);
  }
  // [2026-12-23] the game played last (its latest check-in), or nothing
  function recentGame(p) {
    return Object.entries(games).filter(([g]) => !hiddenGame(g))
      .map(([g, name]) => { const r = ((DB.play[g] || {}).p || {})[p.id] || {}; return { key: g, game: name, at: r.all > 0 ? r.at || 0 : 0 }; })
      .filter((x) => x.at > 0).sort((a, z) => z.at - a.at)[0] || null;
  }

  // GET /api/profile?name= : returns [code, object]
  function view(name, viewer) {
    const lc = String(name || "").replace(/^@/, "").trim().toLowerCase();
    const id = lc && idOfName(lc), p = id ? DB.players.list[id] : null;
    if (!p) {
      const b = lc && DB.banned.names[lc];
      return b ? [200, { profile: { name: b.name, banned: true } }] : [404, { error: "There's no D&K account with that name." }];
    }
    const why = shut(p, viewer), mine = !!viewer && viewer.id === p.id;
    if (why && !mine) return [200, { profile: { name: p.name, [why]: true } }];
    const out = {
      name: p.name, joined: p.at, ...(p.hideOn && !mine ? { status: "hidden" } : { online: online(p.id), last: lastOn(p) }), games: topGames(p), recent: recentGame(p), ...(p.dev ? { dev: p.dev } : {}),
      places: places(p).filter(shownBoard).slice(0, 3), badges: (p.badges || []).filter((k) => (p.got || []).includes(k)),
      ...(roleOf(p) ? { role: roleOf(p) } : {})
    };
    if (mine) out.mine = { email: p.email || "", private: !!p.private, notify: p.notify !== false, showOnline: !p.hideOn, got: p.got || [] };
    return [200, { profile: out }];
  }

  // POST /api/profile/settings { private, notify, showOnline, badges }
  function settings(me, b) {
    if (b.badges !== undefined) {
      if (!Array.isArray(b.badges)) return [400, { error: "Pick up to three badges." }];
      const want = [...new Set(b.badges.map(String))];
      if (want.length > BADGES_SHOWN) return [400, { error: "Pick up to three badges." }];
      if (want.some((k) => !(me.got || []).includes(k))) return [400, { error: "You can only show badges you have earned." }];
      me.badges = want;
    }
    if (typeof b.private === "boolean") me.private = b.private;
    if (typeof b.notify === "boolean") me.notify = b.notify;
    if (typeof b.showOnline === "boolean") { if (b.showOnline) delete me.hideOn; else me.hideOn = true; }
    save("players");
    return [200, { private: !!me.private, notify: me.notify !== false, showOnline: !me.hideOn, badges: me.badges || [] }];
  }

  // POST /api/dash/badges { got: [...] } : the game's list of earned badges (added to what's kept:
  // another save file or device never takes one away)
  function badges(me, b) {
    const got = new Set(me.got || []), before = got.size;
    for (const k of Array.isArray(b.got) ? b.got : []) {
      if (got.size >= BADGES_MAX) break;
      if (typeof k === "string" && BADGE_KEY.test(k)) got.add(k);
    }
    if (got.size !== before) { me.got = [...got]; save("players"); }
    return [200, { ok: true }];
  }

  return { seen, online, shownOnline, hidesOn, lastOn, shut, view, settings, badges };
}

module.exports = { open };
