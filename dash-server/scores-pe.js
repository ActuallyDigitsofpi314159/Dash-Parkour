"use strict";
// The Platformer Engine's shared games (/api/pe/...): a signed-in player shares one of
// theirs, everyone can play it. Kept in pe.json. Nothing a player sends is stored as sent:
// a game is rebuilt from the few things a game has, within size limits.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const F = require("./scores-filter");

const MAX = { body: 70000, game: 64000, mine: 12, all: 2000, levels: 30, rows: 200, cols: 300, total: 40000, signs: 60, signText: 160, reports: 3 };
const text = (t, n) => String(t == null ? "" : t).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e]/g, "").slice(0, n);
const num = (v, hi) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.max(0, Math.min(hi, v)) : 0; };

// A word can't be spelled out over several signs: a level's signs are also read together,
// across then down. (The same check as checkSigns in the website's platformer/site.js.)
function checkTogether(signs) {
  const words = signs.map((s) => s.sText.trim());
  const at = signs.map((s) => ({ c: Math.round(s.sx / 35), r: Math.round(s.sy / 35) }));
  const hidden = new Set();
  function together(list, gap) {
    const joined = list.map((i) => words[i]).join(gap), clean = F.clean(joined);
    if (clean === joined) return;
    let from = 0;
    for (const i of list) {
      // (if the length changed there's no telling which sign it was: hide them all)
      if (clean.length !== joined.length || clean.slice(from, from + words[i].length) !== words[i]) hidden.add(i);
      from += words[i].length + gap.length;
    }
  }
  for (const level of new Set(signs.map((s) => s.level))) {
    for (const [a, b] of [["r", "c"], ["c", "r"]]) {
      const order = signs.map((_, i) => i).filter((i) => signs[i].level === level && words[i]).sort((i, j) => at[i][a] - at[j][a] || at[i][b] - at[j][b]);
      if (order.length < 2) continue;
      together(order, " ");
      // signs holding a few letters each are read as one word
      let run = [];
      for (const i of order.concat(-1)) {
        if (i >= 0 && words[i].length <= 3) { run.push(i); continue; }
        if (run.length > 1) together(run, "");
        run = [];
      }
    }
  }
  for (const i of hidden) signs[i].sText = "###";
}

function rebuild(g) {
  if (!g || !Array.isArray(g.map) || !g.map.length || g.map.length > MAX.levels) return null;
  const map = [];
  let total = 0;
  for (const rows of g.map) {
    if (!Array.isArray(rows) || !rows.length || rows.length > MAX.rows) return null;
    let wide = 1;
    for (const r of rows) {
      // (a level is letters, digits and punctuation: one block each)
      if (typeof r !== "string" || r.length > MAX.cols || /[^\x21-\x7e]/.test(r)) return null;
      wide = Math.max(wide, r.length);
    }
    if ((total += wide * rows.length) > MAX.total) return null;
    map.push(rows.slice());
  }
  const signs = (Array.isArray(g.signs) ? g.signs.slice(0, MAX.signs) : []).filter((s) => s && typeof s === "object").map((s) => (
    { level: num(s.level, map.length - 1), sx: num(s.sx, 20000), sy: num(s.sy, 20000), sText: text(s.sText, MAX.signText) }));
  checkTogether(signs);
  for (const s of signs) s.sText = F.clean(s.sText);
  const bgs = map.map((_, i) => { const b = Array.isArray(g.bgs) ? g.bgs[i] : ""; return typeof b === "string" && /^[a-z]{1,16}$/.test(b) ? b : "classic"; });
  const out = { map, signs, bgs };
  return JSON.stringify(out).length > MAX.game ? null : out;
}

// The picture of a game in the lists: the blocks around where its first level starts
const THUMB = { cols: 24, rows: 12 };
function thumb(game) {
  const rows = game.map[0], wide = Math.max(...rows.map((r) => r.length));
  let at = rows.findIndex((r) => r.includes("@"));
  const col = at < 0 ? 0 : rows[at].indexOf("@");
  at = at < 0 ? rows.length - 1 : at;
  const top = Math.max(0, Math.min(rows.length - THUMB.rows, at - 8)), left = Math.max(0, Math.min(wide - THUMB.cols, col - 5));
  return { rows: rows.slice(top, top + THUMB.rows).map((r) => r.slice(left, left + THUMB.cols)), bg: game.bgs[0] };
}

// why a game was reported: one of these, never text of the reporter's own
const REASONS = ["words", "picture", "stolen", "broken", "other"];

// Trending is the same as Code Lab's Hot: likes, counting less as a game gets older
const HOT_GRAVITY = 1.5, HOT_OFFSET = 24;

// voice(id): who a report counts as ("" if it doesn't count yet); told(id, game): one was just hidden by reports
function open({ dir, now, body, over, nameOf, shut, voice = (id) => "p" + id, told = () => {} }) {
  const file = path.join(dir, "pe.json");
  let db = {};
  try { db = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch (e) {}
  const games = db.games || {};
  // hidden until a moderator looks. Kept apart from the game, so unsharing and sharing again doesn't undo it.
  // id -> { at, by, done }: whose it is, and done once staff removed it
  const held = db.held || {};
  for (const id of Object.keys(held)) if (typeof held[id] === "number") held[id] = { at: held[id], by: (games[id] || {}).by || 0 };
  // reports on games that aren't shared right now, for when they are shared again
  const left = db.left || {};
  const LEFT_MAX = 500, HELD_WAIT = 7 * 86400000, META_MAX = 6000;
  // likes and the day a game was first published, kept apart from it: unsharing and sharing
  // again keeps its likes, and doesn't make it new again. id -> { first, likes: [player ids] }
  const meta = db.meta || {};
  const metaOf = (id) => meta[id] || (meta[id] = { first: (games[id] || {}).at || now(), likes: [] });
  const why = db.why || {};       // id -> { player id: reason }
  const reasons = (id) => Object.values(why[id] || {}).reduce((all, r) => ((all[r] = (all[r] || 0) + 1), all), {});
  const likers = (id) => ((meta[id] || {}).likes || []).filter((p) => nameOf(p) && !shut(p));
  // (for ranking, only likes from accounts that count, so a pile of new ones can't push a game up)
  const weight = (id) => new Set(likers(id).map(voice).filter(Boolean)).size;
  const enough = (list) => new Set((list || []).map(voice).filter(Boolean)).size >= MAX.reports;
  // (games hidden by reports before they were kept in held)
  if (db.v !== 2) for (const [id, g] of Object.entries(games)) if ((g.reports || []).length >= MAX.reports && !held[id]) held[id] = { at: now(), by: g.by };
  const save = () => {
    fs.writeFileSync(file + ".tmp", JSON.stringify({ v: 2, games, held, left, meta, why }));
    fs.renameSync(file + ".tmp", file);
  };
  // one id per player and game, so sharing again updates it (and nobody can pick another's)
  const idOf = (owner, local) => crypto.createHash("sha256").update(owner + "|" + local).digest("hex").slice(0, 16);
  // (a deleted or banned player's games aren't shown)
  const shown = (g, staff, id) => !!nameOf(g.by) && !shut(g.by) && (staff || !held[id]);
  const hold = (id) => { held[id] = { at: now(), by: (games[id] || {}).by || 0 }; save(); };
  // a hidden game of theirs still waits for staff (one that is no longer shared: for a week)
  const waiting = (owner, but) => Object.entries(held).some(([id, h]) => id !== but && h.by === owner && !h.done && (games[id] || now() - h.at < HELD_WAIT));

  async function handle(req, res, url, p0, { me, role, ip, ok, fail }) {
    const a = p0.slice("/api/pe/".length);
    if (req.method === "GET") {
      if (over("peget", me ? "p" + me.id : ip, 120, 60000)) return fail(429, "Too fast.");
      if (a === "list") {
        const sort = url.searchParams.get("sort"), t = now();
        const born = (id, g) => (meta[id] ? meta[id].first : g.at);
        const score = sort === "top" ? (id) => weight(id)
          : sort === "trending" ? (id, g) => weight(id) / Math.pow(Math.max(0, t - born(id, g)) / 3600000 + HOT_OFFSET, HOT_GRAVITY)
          : () => 0;
        const list = Object.entries(games).filter(([id, g]) => shown(g, !!role, id)).map(([id, g]) => [id, g, score(id, g)])
          .sort((x, y) => y[2] - x[2] || y[1].at - x[1].at).slice(0, 200);
        return ok({ games: list.map(([id, g]) => {
          const who = likers(id);
          return { id, name: g.name, by: nameOf(g.by), mine: !!me && g.by === me.id, likes: who.length, liked: !!me && who.includes(me.id),
            thumb: thumb(g.game), ...(role && held[id] ? { held: true } : {}),
            ...(role && (g.reports || []).length ? { reports: g.reports.length, why: reasons(id) } : {}) };
        }) });
      }
      if (a === "game") {
        const g = games[String(url.searchParams.get("id") || "")];
        if (!g || !Object.prototype.hasOwnProperty.call(games, url.searchParams.get("id")) || !shown(g, !!role, url.searchParams.get("id"))) return fail(404, "That game isn't shared any more.");
        return ok({ game: g.game });
      }
      return fail(404, "Not found.");
    }
    if (req.method !== "POST") return fail(404, "Not found.");
    if (!me) return fail(401, "Log in first.");
    // (liking has its own, looser limit)
    if (a === "like" ? over("pelike", "p" + me.id, 30, 60000) : over("pepost", "p" + me.id, 20, 600000)) return fail(429, "Too many changes. Wait a few minutes.");
    const b = await body(req, MAX.body);
    if (a === "publish" || a === "unpublish") {
      const local = String(b.local || "");
      if (!/^[a-z0-9]{6,24}$/.test(local)) return fail(400, "That didn't work.");
      const id = idOf(me.id, local);
      if (a === "unpublish") {
        if (games[id] && (games[id].reports || []).length) {
          left[id] = games[id].reports;
          for (const old of Object.keys(left).slice(0, -LEFT_MAX)) delete left[old];
        }
        delete games[id];
        save();
        return ok({ ok: true });
      }
      // (or a hidden game could simply be shared again as a new one)
      if (waiting(me.id, id)) return fail(403, "A moderator is checking one of your games. You can share others after that.");
      const game = rebuild(b.game);
      if (!game) return fail(400, "That game is too big or can't be shared.");
      if (!games[id]) {
        if (Object.values(games).filter((g) => g.by === me.id).length >= MAX.mine) return fail(400, "You're sharing " + MAX.mine + " games. Stop sharing one first.");
        if (Object.keys(games).length >= MAX.all) return fail(400, "No room for more shared games right now.");
      }
      // (reports stay with the game: sharing it again doesn't clear them)
      games[id] = { by: me.id, name: F.clean(text(b.name, 40)).trim() || "My game", at: now(), game, reports: (games[id] ? games[id].reports : left[id]) || [] };
      delete left[id];
      metaOf(id);
      // (games that are gone don't keep their likes forever)
      for (const old of Object.keys(meta).filter((k) => !games[k]).slice(0, Math.max(0, Object.keys(meta).length - META_MAX))) delete meta[old];
      save();
      return ok({ id });
    }
    const id = String(b.id || "");
    if (!Object.prototype.hasOwnProperty.call(games, id)) return fail(404, "That game isn't shared any more.");
    if (a === "like") {
      if (!shown(games[id], !!role, id)) return fail(404, "That game isn't shared any more.");
      if (games[id].by === me.id) return fail(400, "You can't like your own game.");
      const m = metaOf(id), had = m.likes.includes(me.id);
      if (b.on === true && !had && m.likes.length < 10000) m.likes.push(me.id);
      if (b.on !== true && had) m.likes.splice(m.likes.indexOf(me.id), 1);
      save();
      return ok({ likes: likers(id).length, liked: m.likes.includes(me.id) });
    }
    if (a === "report") {
      const list = (games[id].reports = games[id].reports || []);
      if (list.includes(me.id) || list.length < 50) {
        (why[id] || (why[id] = {}))[me.id] = REASONS.includes(b.why) ? b.why : "other";
        if (!list.includes(me.id)) list.push(me.id);
        if (!held[id] && enough(list)) { hold(id); told(id, games[id]); }
        else save();
      }
      return ok({ ok: true });
    }
    if (a === "show") {
      if (!role) return fail(403, "Only staff can do that.");
      delete held[id];
      delete why[id];
      games[id].reports = [];
      save();
      return ok({ ok: true });
    }
    if (a === "remove") {
      if (!role) return fail(403, "Only staff can do that.");
      if (held[id]) held[id].done = true;
      delete games[id];
      delete meta[id];
      delete why[id];
      save();
      return ok({ ok: true });
    }
    return fail(404, "Not found.");
  }
  return { handle, games, hold };
}
module.exports = { open, rebuild };
