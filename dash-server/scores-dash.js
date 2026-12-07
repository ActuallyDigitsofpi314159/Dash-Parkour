"use strict";
// DASH Parkour speedruns for the D&K leaderboards.
//
// Like the other timed games (scores-timed.js) the server times every level itself: from
// the game's "go" to its "goal", with its clock stopped whenever the game's own run clock
// stops (a menu pause, dying and appearing again, a red light, the start line in
// multiplayer, a cutscene, the page out of view). The game tells it so the moment it
// happens, so the two clocks agree to within the internet's wobble.
//
// About once a second the game checks in Dash's position. Each one must be reachable from
// the ones before it (the level's top speed: running, plus its belts; jumps, trampolines
// and rising arenas upwards), and inside the level. The jumps the game makes by itself
// are checked against the level: a launcher sends you to its target (you must have been
// on it), a respawn puts you on the level's start or on a checkpoint you touched (you
// must have been there), and X-4 goes from part to part, into the vortex, and the chase.
// X-4's two cutscenes (Master X, and the one into the chase) count in its time ([v1.13]:
// the game's clock goes on in them); Dash is wherever the cutscene draws him then, so the
// game says "cut" and his place isn't checked until the next part of X-4 begins.
// The finish must be at the level's portal (bosses: on the arena; X-4: in the chase),
// and no level can be faster than its minimum time.
//
// The levels below are worked out from the game's own level data. If the levels change in
// dash-parkour.html, run   node scores-dash.js --levels ../dash-parkour.html
// and paste what it prints over LEVELS (the tests check they still match).

const LEVELS = [
  { n: "1-1", spawn: [0, 301], portal: [6200, -19], cps: [[3000, 565]], launchers: [], box: [540, 6200, -39, 640], belt: 4 },
  { n: "1-2", spawn: [240, 301], portal: [10100, 406], cps: [[6130, 415]], launchers: [], box: [340, 10400, 280, 550], belt: 4 },
  { n: "1-3", spawn: [240, 140], portal: [11750, 112], cps: [[6300, 60]], launchers: [], box: [300, 12050, -180, 530], belt: 4 },
  { n: "1-4", spawn: [1900, 200], boss: [3200, -3000, 540, 150], cps: [[2900, -3195]], launchers: [[700, -1563, 2800, -3500]], box: [250, 4250, -3235, 545], belt: 4 },
  { n: "2-1", spawn: [0, 140], portal: [12050, 451], cps: [[5070, 460]], launchers: [], box: [240, 11900, 160, 545], belt: 4 },
  { n: "2-2", spawn: [0, 140], portal: [11300, 348], cps: [[6300, 425]], launchers: [], box: [170, 11150, 302, 570], belt: 4 },
  { n: "2-3", spawn: [150, 400], portal: [14150, 533], cps: [[7000, 500]], launchers: [], box: [150, 14000, 400, 580], belt: 4 },
  { n: "2-4", spawn: [100, 400], boss: [4600, 940, 540, 150], cps: [[6400, 470]], launchers: [[2420, 458, 3000, -1100], [5420, -730, 8300, 400], [6000, 458, 5200, 600]], box: [240, 8000, -750, 1045], belt: 4 },
  { n: "3-1", spawn: [100, 400], portal: [14120, 492], cps: [[7000, 500]], launchers: [], box: [300, 14030, 216, 650], belt: 4 },
  { n: "3-2", spawn: [0, 400], portal: [10550, 491], cps: [[5500, 300]], launchers: [], box: [540, 10450, 70, 850], belt: 4 },
  { n: "3-3", spawn: [100, 450], portal: [13300, 492], cps: [[6000, 500]], launchers: [], box: [180, 12900, 370, 650], belt: 4 },
  { n: "3-4", spawn: [100, -200], boss: [5300, -2150, 540, 150], cps: [[5800, -1500]], launchers: [[5400, 589, 4300, -350], [3100, -463, 2800, -1100], [6000, -1512, 5600, -2500]], box: [-100, 6000, -2150, 750], belt: 4 },
  { n: "X-1", spawn: [100, 240], portal: [15000, 462], cps: [[7500, 470]], launchers: [[10800, -265, 12800, 0]], box: [540, 14800, -355, 580], belt: 4 },
  { n: "X-2", spawn: [0, 140], portal: [-15000, 100], cps: [[-7500, 470]], launchers: [[-14400, 458, -15000, -140]], box: [-15000, -340, 330, 645], belt: 8 },
  { n: "X-3", spawn: [0, 400], portal: [20550, 491], cps: [], launchers: [], box: [100, 19900, 150, 900], belt: 8 },
  { n: "X-4", stages: [
    { spawn: [1900, 200], boss: [3200, -3000, 540, 150], cps: [], launchers: [[700, -1563, 2800, -3500]], box: [250, 4250, -2300, 545], belt: 8 },
    { spawn: [100, 200], boss: [4600, 940, 540, 150], cps: [], launchers: [[2420, 458, 3000, -1100], [5420, -730, 8300, 400], [6000, 458, 5200, 600]], box: [450, 8000, -750, 1045], belt: 8 },
    { spawn: [100, -200], boss: [5300, -2150, 540, 150], cps: [[5800, -1500]], launchers: [[5400, 589, 4300, -350], [3100, -463, 2800, -1100], [6000, -1512, 5600, -2500]], box: [-100, 6000, -2150, 750], belt: 8 }
  ], chase: { spawn: [0, 301], box: [1050, 6200, 336, 640] } }
];

// From the game's level data (node scores-dash.js --levels dash-parkour.html): the levels
// as LEVELS has them. (Run in a sandbox: it's only the game's level list.)
function levelsFrom(html) {
  const a = html.indexOf("  var levels = [");
  const b = html.indexOf("  var enemies = [];", a);
  if (a < 0 || b < 0) throw new Error("can't find the levels in that file");
  const vm = require("vm");
  const ctx = {};
  vm.runInNewContext(html.slice(a, b) + "\nthis.levels = levels; this.bossArena = bossArena;", ctx, { timeout: 2000 });
  const one = (L, arena) => {
    const o = L.objects || [];
    const xs = o.map((q) => q.x), ys = o.map((q) => q.y);
    const out = { spawn: [L.spawn.x, L.spawn.y] };
    if (L.portal) out.portal = [L.portal.x, L.portal.y];
    if (arena) out.boss = [arena.x, arena.y, arena.w, arena.h];
    out.cps = o.filter((q) => q.type === "checkpoint").map((q) => [q.x, q.y + q.h / 2]);
    out.launchers = o.filter((q) => q.type === "launcher").map((q) => [q.x, q.y, q.targetX, q.targetY]);
    out.box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    out.belt = o.some((q) => q.type === "hyperbelt") ? 8 : 4;
    return out;
  };
  const names = ["1-1", "1-2", "1-3", "1-4", "2-1", "2-2", "2-3", "2-4", "3-1", "3-2", "3-3", "3-4", "X-1", "X-2", "X-3", "X-4"];
  return names.map((n, i) => {
    const L = ctx.levels[i];
    if (i === 15) {
      const stages = L.levels.map((S, s) => one(S, ctx.bossArena[3].levels[s].objects[0]));
      const c = one(ctx.levels[16]);
      return { n, stages, chase: { spawn: c.spawn, box: c.box } };
    }
    return { n, ...one(L, i % 4 === 3 ? ctx.bossArena[(i - 3) / 4].objects[0] : null) };
  });
}

// ---- how a DASH level is checked ----
// Speeds are pixels a second (the game runs at 60 frames a second): running is 6 a frame
// (360), a conveyor belt adds 4 (240) and a hyperbelt 8 (480); a boss can knock you back
// at 10 a frame. Upwards: a trampoline's bounce starts at 25 a frame (about 520 high),
// and a boss arena rises at 8 a frame. Slack covers the internet's delays (a check-in can
// arrive up to a second late) and the team standing side by side in multiplayer.
const V_UP = 1000, RISE_D = 650, SLACK_S = 1, SLACK_D = 200, STILL_D = 6, NEAR = 150;
const vH = (L, lv) => 360 + L.belt * 60 + (lv % 4 === 3 ? 300 : 0) + 60;
// the part of a level being played: a level, or X-4's part (0-2, 3 = the chase)
function partOf(lv, stage) {
  const L = LEVELS[lv];
  if (!L.stages) return L;
  return stage >= 3 ? L.chase : L.stages[Math.max(0, stage)];
}
const isBoss = (lv) => lv % 4 === 3;
// inside the level (with room to jump above it and fall below it)
function inside(P, x, y) {
  return x >= P.box[0] - 1500 && x <= P.box[1] + 1500 && y >= P.box[2] - 3000 && y <= P.box[3] + 2500;
}
// can Dash get from q to p ([ms, x, y]) in the time between them?
function reachable(lv, P, q, p) {
  const dt = Math.max(0, p[0] - q[0]) / 1000 + SLACK_S;
  if (Math.abs(p[1] - q[1]) > vH(P, lv) * dt + SLACK_D) return "moved too fast";
  if (q[2] - p[2] > V_UP * dt + RISE_D) return "went up too fast"; // (y is down in DASH)
  return "";
}
// the shortest time a level can take: from the start to the finish at top speed. Set a
// level's own minimum in MIN_MS (milliseconds, by board: "dash-1" is 1-1) to make it stricter.
const MIN_MS = {};
function minMs(lv) {
  const board = "dash-" + (lv + 1);
  if (MIN_MS[board]) return MIN_MS[board];
  const P = partOf(lv, 0);
  const end = P.portal || P.boss;
  if (!end) return 0;
  return Math.max(0, Math.floor((Math.abs(end[0] - P.spawn[0]) / vH(P, lv)) * 1000));
}
const near = (a, x, y, d) => Math.abs(a[0] - x) <= (d || NEAR) && Math.abs(a[1] - y) <= (d || NEAR);
// at the finish? Normal levels: on the portal; 1-4, 2-4, 3-4: on the boss arena (it rises
// 1000); X-4: in the chase
function atGoal(lv, stage, x, y) {
  const P = partOf(lv, stage);
  if (LEVELS[lv].stages) return stage === 3;
  if (P.portal) return Math.abs(x - P.portal[0]) <= 400 && Math.abs(y - P.portal[1]) <= 300;
  const a = P.boss;
  return Math.abs(x - a[0]) <= a[2] / 2 + 300 && y >= a[1] - 1000 - 600 && y <= a[1] + 300;
}

// ---- one level being played: the state the server keeps (r.d) ----
// t: the server's clock now (ms). Returns "" or why it doesn't check out (the first thing
// that doesn't marks the level; it's denied at the finish).
function start(lv, t) {
  const P = partOf(lv, 0);
  return { lv, stage: 0, pts: [[t, P.spawn[0], P.spawn[1]]], reached: [], pauseWhy: "", pausePos: null, vortex: false, bad: "" };
}
function step(d, t, x, y) {
  if (d.bad || d.cut) return;
  const P = partOf(d.lv, d.stage);
  if (!inside(P, x, y) && !(LEVELS[d.lv].stages && d.vortex && d.stage < 3)) { d.bad = "outside the level"; return; }
  if (d.vortex && d.stage < 3) { d.pts = [[t, x, y]]; return; } // (the vortex has its own space)
  const p = [t, x, y];
  for (const q of d.pts) {
    const why = reachable(d.lv, P, q, p);
    if (why) { d.bad = why; return; }
  }
  d.pts.push(p);
  if (d.pts.length > 61) d.pts.splice(1, 1);
}
// e: the event (pause, resume, cp, touch, launch, spawn, stage); b: what the game sent
function event(d, e, b, t, x, y) {
  if (d.bad && e !== "pause" && e !== "resume") return;
  const P = partOf(d.lv, d.stage);
  if (e === "cp") return step(d, t, x, y);
  if (e === "cut") { // X-4: one of its cutscenes (Dash's place means nothing until the next part)
    if (!LEVELS[d.lv].stages || d.stage < 2) { d.bad = "no cutscene here"; return; }
    d.cut = true;
    return;
  }
  if (d.cut && (e === "touch" || e === "launch" || e === "spawn")) return; // (in a cutscene)
  if (e === "pause") {
    step(d, t, x, y);
    d.pauseWhy = String(b.why || "");
    d.pausePos = [x, y];
    return;
  }
  if (e === "resume") {
    // (a menu pause must end where it began: nothing moves while the game is paused)
    if (d.pauseWhy === "menu" && d.pausePos && !d.cut && Math.hypot(x - d.pausePos[0], y - d.pausePos[1]) > STILL_D && !d.bad) d.bad = "moved while paused";
    d.pauseWhy = ""; d.pausePos = null;
    return step(d, t, x, y);
  }
  if (e === "touch") { // a checkpoint touched: you must be on it, and able to get there
    const i = Number(b.i), c = P.cps && P.cps[i];
    if (!c || !near(c, x, y)) { d.bad = "not at that checkpoint"; return; }
    step(d, t, c[0], c[1]);
    if (!d.bad && !d.reached.includes(d.stage + ":" + i)) d.reached.push(d.stage + ":" + i);
    return;
  }
  if (e === "launch") { // on a launcher: off to its target
    const i = Number(b.i), l = P.launchers && P.launchers[i];
    if (!l || !near(l, x, y, 250)) { d.bad = "not on that launcher"; return; }
    step(d, t, x, y);
    if (!d.bad) d.pts = [[t, l[2], l[3] - 135]];
    return;
  }
  if (e === "spawn") { // back at the start, or at a checkpoint touched before
    const ok = near(P.spawn, x, y, 40) || (P.cps || []).some((c, i) => d.reached.includes(d.stage + ":" + i) && near(c, x, y, 40));
    if (!ok) { d.bad = "came back somewhere else"; return; }
    d.pts = [[t, x, y]];
    return;
  }
  if (e === "stage") { // X-4: the next part, the vortex, the chase
    const L = LEVELS[d.lv];
    if (!L.stages) { d.bad = "no parts here"; return; }
    d.cut = false;
    const s = b.s;
    if (s === "v") { // (into the vortex, or back to it after a death in the chase)
      if (d.stage < 2) { d.bad = "into the vortex too soon"; return; }
      d.vortex = true; d.stage = 2;
      d.pts = [[t, x, y]];
      return;
    }
    const n = Number(s);
    if (n === 3 ? !d.vortex : n !== d.stage + 1 || n > 2) { d.bad = "skipped part of X-4"; return; }
    d.stage = n;
    d.vortex = false;
    const Q = partOf(d.lv, n);
    // (a part starts at its start; the chase where the vortex leaves you, inside it)
    if (n < 3 ? !near(Q.spawn, x, y, 60) : !inside(Q, x, y)) { d.bad = "not at the start of that part"; return; }
    d.pts = [[t, x, y]];
    return;
  }
  d.bad = "unknown event";
}

if (require.main === module && process.argv[2] === "--levels") {
  const html = require("fs").readFileSync(process.argv[3] || require("path").join(__dirname, "..", "dash-parkour.html"), "utf8");
  console.log(JSON.stringify(levelsFrom(html), null, 1));
}

module.exports = { LEVELS, MIN_MS, levelsFrom, partOf, isBoss, inside, reachable, minMs, atGoal, start, step, event, vH };
