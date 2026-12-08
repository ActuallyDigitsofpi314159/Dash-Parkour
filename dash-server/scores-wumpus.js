"use strict";
// Wumpus Hunt, judged by the scores server. The same rules as the game
// (DigitsAndKineto/wumpus-hunt/index.html): the server makes each cave and keeps it,
// and the game only ever learns what a player would see on screen. So a score can't be
// made up, and the cave can't be read out of the browser.
//
// Rules (as in the game):
// - 6x6 rooms (Mega Mode 9x9), numbered from 1. Normal, Blindfolded and Predator: one
//   Wumpus, one pitfall, 1 or 2 bats. Mega Mode: 2 Wumpi, 3 pitfalls, 4 bats.
// - Pitfalls never wall any room off. The player never starts on a Wumpus, pitfall or bat;
//   in Predator at least 3 steps from the Wumpus.
// - Walking into a Wumpus or a pitfall ends the game. A bat carries you to a random room
//   (any room: it can drop you on a hazard) when you step into its room a second time or more.
// - Predator: every step you take, the Wumpus takes one too (75% toward you, never into a
//   pitfall); if it steps into your room, it catches you.
// - Shooting hits the next room in a direction. A Wumpus there dies; a miss ends the game.
//   The round is won when every Wumpus is dead.
// - What a room shows: "red" = a living Wumpus within 2 steps (Predator: his own room too),
//   "green" = next to a pitfall, "combo" = both, "basic" = neither.
// - Blindfolded and Predator only show the room you're in (Predator: and the rooms next to
//   it, without bats); the other modes show every room you've been in, with its bats.

const MODES = ["normal", "blind", "mega", "predator"];
const MODE_POINTS = { normal: 1, blind: 2, mega: 3, predator: 2 };
const PREDATOR_CHASE = 0.75;
const DIRS = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] };

function newCave(mode, rnd) {
  if (!MODES.includes(mode)) throw new Error("bad mode");
  const N = mode === "mega" ? 9 : 6;
  const rr = () => Math.round(1 + rnd() * (N - 1)); // (round(random(1, N)), as in the game)
  const c = { mode, N, w: [], p: [], b: [], px: 0, py: 0, steps: {}, shown: {}, killed: 0, over: "", won: false };
  const nW = mode === "mega" ? 2 : 1, nP = mode === "mega" ? 3 : 1;
  let tries = 0;
  do {
    c.w = []; c.p = [];
    for (let k = 0; k < nW; k++) {
      let x, y;
      do { x = rr(); y = rr(); } while (wumpusAt(c, x, y) >= 0);
      c.w.push({ x, y, alive: true });
    }
    for (let k = 0; k < nP; k++) {
      let x, y;
      do { x = rr(); y = rr(); } while (wumpusAt(c, x, y) >= 0 || isPit(c, x, y));
      c.p.push({ x, y });
    }
    tries++;
  } while (!pitsLeaveMapConnected(c) && tries < 500);
  const nB = mode === "mega" ? 4 : Math.floor(1 + rnd() * 2);
  for (let k = 0; k < nB; k++) {
    let x, y;
    do { x = rr(); y = rr(); } while (isPit(c, x, y) || batAt(c, x, y) >= 0);
    c.b.push({ x, y });
  }
  tries = 0;
  do { c.px = rr(); c.py = rr(); tries++; }
  while (onHazard(c, c.px, c.py) || (mode === "predator" && tries < 300 && Math.abs(c.px - c.w[0].x) + Math.abs(c.py - c.w[0].y) < 3));
  c.shown[key(c.px, c.py)] = true;
  c.rs = Math.floor(rnd() * 4294967296) | 0; // (the moves' dice: see caveRnd)
  return c;
}

// [2026-12-08] The game gets the whole cave (packed, so it can't be read at a glance) and
// plays it at once, with no grey rooms waiting for the server: the server still judges every
// move behind it. So that the game knows where a Predator steps and where a bat drops you,
// those dice come from the cave's own numbers (rs), the same here and in the game.
function caveRnd(c) {
  let t = (c.rs = (c.rs + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
// the cave as the game gets it: its Wumpi, pitfalls, bats and dice, mixed with the run's id
function pack(c, runId) {
  const txt = JSON.stringify([c.w.map((q) => [q.x, q.y]), c.p.map((q) => [q.x, q.y]), c.b.map((q) => [q.x, q.y]), c.rs]);
  const k = Buffer.from(String(runId) || "x");
  const out = Buffer.from(txt);
  for (let i = 0; i < out.length; i++) out[i] ^= k[i % k.length] ^ ((i * 151) & 255);
  return out.toString("base64");
}

const key = (x, y) => x + "," + y;
function isPit(c, x, y) { return c.p.some((q) => q.x === x && q.y === y); }
function wumpusAt(c, x, y) { return c.w.findIndex((q) => q.alive && q.x === x && q.y === y); }
function batAt(c, x, y) { return c.b.findIndex((q) => q.x === x && q.y === y); }
function onHazard(c, x, y) { return wumpusAt(c, x, y) >= 0 || isPit(c, x, y) || batAt(c, x, y) >= 0; }
function inside(c, x, y) { return x >= 1 && x <= c.N && y >= 1 && y <= c.N; }

function pitsLeaveMapConnected(c) {
  const total = c.N * c.N - c.p.length;
  let sx = 0, sy = 0;
  for (let x = 1; x <= c.N && !sx; x++) for (let y = 1; y <= c.N; y++) if (!isPit(c, x, y)) { sx = x; sy = y; break; }
  const seen = { [key(sx, sy)]: true }, stack = [[sx, sy]];
  let count = 0;
  while (stack.length) {
    const [x, y] = stack.pop();
    count++;
    for (const [dx, dy] of Object.values(DIRS)) {
      const nx = x + dx, ny = y + dy;
      if (!inside(c, nx, ny) || seen[key(nx, ny)] || isPit(c, nx, ny)) continue;
      seen[key(nx, ny)] = true;
      stack.push([nx, ny]);
    }
  }
  return count === total;
}

function roomType(c, i, j) {
  let nearW = false, nearP = false;
  for (const w of c.w) {
    if (!w.alive) continue;
    const d = Math.abs(i - w.x) + Math.abs(j - w.y);
    if (c.mode === "predator" ? d <= 2 : d >= 1 && d <= 2) nearW = true;
  }
  for (const q of c.p) if (Math.abs(i - q.x) + Math.abs(j - q.y) === 1) nearP = true;
  return nearW ? (nearP ? "combo" : "red") : nearP ? "green" : "basic";
}

function movePredator(c, rnd) {
  const w = c.w[0];
  const opts = Object.values(DIRS).map(([dx, dy]) => [w.x + dx, w.y + dy]).filter(([x, y]) => inside(c, x, y) && !isPit(c, x, y));
  if (!opts.length) return;
  let pick;
  if (rnd() < PREDATOR_CHASE) {
    const dist = ([x, y]) => Math.abs(x - c.px) + Math.abs(y - c.py);
    const best = Math.min(...opts.map(dist));
    const bestOpts = opts.filter((o) => dist(o) === best);
    pick = bestOpts[Math.floor(rnd() * bestOpts.length)];
  } else {
    pick = opts[Math.floor(rnd() * opts.length)];
  }
  w.x = pick[0]; w.y = pick[1];
  if (w.x === c.px && w.y === c.py) c.over = "caught";
}

// One move ("m") or shot ("s") in a direction (u, d, l, r). Returns what happened:
// { moved, carried: [[x, y]...], bat: [x, y, type] (carried off from), hit, over, won }
function act(c, a, d) {
  if (c.over || c.won) throw new Error("the round is over");
  const rnd = () => caveRnd(c);
  const dir = DIRS[d];
  if (!dir || (a !== "m" && a !== "s")) throw new Error("bad action");
  const out = { moved: false, carried: [], hit: false, over: "", won: false };
  if (a === "s") {
    const k = wumpusAt(c, c.px + dir[0], c.py + dir[1]);
    if (k < 0) c.over = "miss";
    else {
      c.w[k].alive = false;
      c.killed++;
      out.hit = true;
      if (c.killed >= c.w.length) c.won = true;
    }
  } else {
    const nx = c.px + dir[0], ny = c.py + dir[1];
    if (inside(c, nx, ny)) {
      c.px = nx; c.py = ny; out.moved = true;
      const k = key(nx, ny);
      c.shown[k] = true;
      c.steps[k] = (c.steps[k] || 0) + 1;
      if (wumpusAt(c, nx, ny) >= 0) c.over = "wumpus";
      else if (isPit(c, nx, ny)) c.over = "pit";
      else if (c.mode === "predator") movePredator(c, rnd);
      // a bat in a room you've stepped into before carries you off (again, if it drops
      // you on another such room). bat: the room it takes you from, and its colour (what
      // the game shows while the bat flies)
      if (!c.over && batAt(c, c.px, c.py) >= 0 && (c.steps[key(c.px, c.py)] || 0) > 1) out.bat = [c.px, c.py, roomType(c, c.px, c.py)];
      for (let n = 0; n < 20 && !c.over && batAt(c, c.px, c.py) >= 0 && (c.steps[key(c.px, c.py)] || 0) > 1; n++) {
        c.px = Math.round(1 + rnd() * (c.N - 1));
        c.py = Math.round(1 + rnd() * (c.N - 1));
        c.shown[key(c.px, c.py)] = true;
        out.carried.push([c.px, c.py]);
        if (wumpusAt(c, c.px, c.py) >= 0) c.over = "wumpus";
        else if (isPit(c, c.px, c.py)) c.over = "pit";
      }
    }
  }
  out.over = c.over;
  out.won = c.won;
  return out;
}

// What the player sees: [x, y, type, bat] per room on screen, and dead Wumpi (Mega Mode).
function view(c) {
  const blind = c.mode === "blind" || c.mode === "predator";
  const rooms = [];
  const add = (x, y, withBat) => rooms.push([x, y, roomType(c, x, y), withBat && batAt(c, x, y) >= 0 ? 1 : 0]);
  if (blind) {
    add(c.px, c.py, true);
    if (c.mode === "predator") {
      for (const [dx, dy] of Object.values(DIRS)) if (inside(c, c.px + dx, c.py + dy)) add(c.px + dx, c.py + dy, false);
    }
  } else {
    for (const k of Object.keys(c.shown)) {
      const [x, y] = k.split(",").map(Number);
      add(x, y, true);
    }
  }
  return {
    n: c.N,
    pos: [c.px, c.py],
    rooms,
    dead: c.w.filter((w) => !w.alive).map((w) => [w.x, w.y]),
    killed: c.killed,
    total: c.w.length
  };
}

module.exports = { MODES, MODE_POINTS, newCave, act, view, roomType, pack, caveRnd };
