"use strict";
// Maze Man 2, checked by the scores server. The server makes each maze (and keeps how),
// the game plays it, and at the exit the game sends every step it took. The server replays
// those steps with the game's own rules: no step faster than the player can walk, none
// into a wall, the Larrys chasing exactly as they did in the game (they use the same
// random numbers, from a seed the server hands out), and the exit really reached without
// being caught. Only then does the next level count. The board is the highest level reached.
//
// The rules below are copied from the game (DigitsAndKineto/maze-man-2/index.html). Both
// sides run them 60 times a second and keep positions on a 1/1024-tile grid, using only
// sums, products, square roots and rounding, so a browser and the server get exactly the
// same numbers. If the game's rules change, change them here too.

const CFG = {
  playerSpeed: 2.4,         // tiles per second
  playerRadius: 0.2,
  larrySpeed: 2.1,
  level1HasLarry: true,
  baseMapSize: 11,
  mapIncrement: 2,
  extraOpenings: 28
};
const TICK = 1 / 60;
const Q = 1024;                 // positions are whole numbers of 1/Q tile
const FREEZE_FIRST = 180;       // ticks the Larrys wait at the start of level 1 (3 s)
const FREEZE_NEXT = 15;         // and at the start of the later levels (0.25 s)
// a step is at most playerSpeed / 60 tiles = 40.96/Q (each side rounded to whole units)
const MAX_STEP2 = 1740;         // (41.7 * 41.7: the longest step, squared, in units)

// the random numbers both sides use (mulberry32: whole-number maths, the same everywhere)
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function World(w, h) { this.w = w; this.h = h; this.g = new Uint8Array(w * h); this.larrys = []; this.exit = null; this.spawn = null; }
World.prototype.at = function (x, y) {
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || y < 0 || x >= this.w || y >= this.h) return 1;
  return this.g[y * this.w + x];
};
World.prototype.solid = function (x, y) { return this.at(x, y) !== 0; };
World.prototype.free = function (x, y, r) {
  return !this.solid(x - r, y - r) && !this.solid(x + r, y - r) && !this.solid(x - r, y + r) && !this.solid(x + r, y + r);
};

function getMapSize(lv) { let s = CFG.baseMapSize + CFG.mapIncrement * (lv - 1); if (s % 2 === 0) s++; return s; }
function getLarryCount(lv) {
  if (lv === 1 && !CFG.level1HasLarry) return 0;
  return Math.max(1, Math.round(getMapSize(lv) / 20));
}

// The game's generateLevel, with the maze's random numbers from `seed`.
function generateLevel(lv, seed) {
  const R = rng(seed);
  const rnd = (a, b) => a + R() * (b - a);
  const mw = getMapSize(lv), mh = mw;
  let i, x, y;
  const maze = [], seen = [];
  for (y = 0; y < mh; y++) { maze.push(new Uint8Array(mw).fill(1)); seen.push(new Uint8Array(mw)); }
  const sx = Math.floor(R() * ((mw - 1) / 2)) * 2 + 1, sy = Math.floor(R() * ((mh - 1) / 2)) * 2 + 1;
  const stack = [[sx, sy]]; maze[sy][sx] = 0; seen[sy][sx] = 1;
  const dirs = [[0, 1], [0, -1], [1, 0], [-1, 0]];
  while (stack.length) {
    const top = stack[stack.length - 1], opts = [];
    for (i = 0; i < 4; i++) {
      const nx = top[0] + dirs[i][0] * 2, ny = top[1] + dirs[i][1] * 2;
      if (nx > 0 && nx < mw && ny > 0 && ny < mh && !seen[ny][nx]) opts.push(dirs[i]);
    }
    if (!opts.length) { stack.pop(); continue; }
    const d = opts[Math.floor(R() * opts.length)];
    maze[top[1] + d[1]][top[0] + d[0]] = 0;
    const cx = top[0] + d[0] * 2, cy = top[1] + d[1] * 2;
    maze[cy][cx] = 0; seen[cy][cx] = 1; stack.push([cx, cy]);
  }
  for (i = 0; i < CFG.extraOpenings; i++) maze[Math.floor(rnd(1, mh - 1))][Math.floor(rnd(1, mw - 1))] = 0;
  maze[0][1] = 0; maze[mh - 1][mw - 2] = 0;

  const w = new World(mw + 2, mh + 2);
  for (y = 0; y < w.h; y++) for (x = 0; x < w.w; x++) {
    let v = 1;
    if (!(y === 0 || x === 0 || y === w.h - 1 || x === w.w - 1)) v = maze[y - 1][x - 1] ? (R() < 0.15 ? 2 : 1) : 0;
    w.g[y * w.w + x] = v;
  }
  let ex = -1, ey = -1;
  for (y = w.h - 2; y >= 1 && ex < 0; y--) for (x = w.w - 2; x >= 1 && ex < 0; x--) {
    if (w.g[y * w.w + x] !== 0) continue;
    for (i = 0; i < 4; i++) {
      const ax = x + dirs[i][0], ay = y + dirs[i][1];
      if (ax >= 1 && ax <= w.w - 2 && ay >= 1 && ay <= w.h - 2 && w.g[ay * w.w + ax] === 0) { ex = x; ey = y; break; }
    }
  }
  w.g[ey * w.w + ex] = 3; w.exit = { x: ex, y: ey };
  outer: for (y = 0; y < w.h; y++) for (x = 0; x < w.w; x++) if (w.g[y * w.w + x] === 0) { w.spawn = { x: x + 0.5, y: y + 0.5 }; break outer; }
  w.spawn.a = Math.PI / 2;
  for (i = 0; i < 4; i++) if (!w.solid(w.spawn.x + dirs[i][0], w.spawn.y + dirs[i][1])) { w.spawn.a = Math.atan2(dirs[i][1], dirs[i][0]); if (dirs[i][1] === 1) break; }
  const count = getLarryCount(lv), tiles = [], q = [[ex, ey]], vis = new Uint8Array(w.w * w.h);
  vis[ey * w.w + ex] = 1;
  while (q.length && tiles.length < Math.max(count, 1) * 3) {
    const n = q.shift();
    for (i = 0; i < 4; i++) {
      const bx = n[0] + dirs[i][0], by = n[1] + dirs[i][1];
      if (bx < 0 || by < 0 || bx >= w.w || by >= w.h || vis[by * w.w + bx]) continue;
      vis[by * w.w + bx] = 1;
      if (w.g[by * w.w + bx] === 0) { tiles.push([bx, by]); q.push([bx, by]); }
    }
  }
  for (i = 0; i < count; i++) { const tl = tiles[i % tiles.length]; w.larrys.push(new Larry(tl[0] + 0.5, tl[1] + 0.5)); }
  w.level = lv; w.size = mw;
  return w;
}

// ---- the game's A* and line of sight (unchanged) ----
let astarBuf = { n: 0 };
function astar(w, sx, sy, tx, ty) {
  const N = w.w * w.h;
  if (astarBuf.n !== N) {
    astarBuf = { n: N, g: new Float32Array(N), from: new Int32Array(N), closed: new Uint8Array(N), heap: new Int32Array(N * 4 + 8), f: new Float32Array(N * 4 + 8) };
  }
  const B = astarBuf, g = B.g, from = B.from, closed = B.closed, heap = B.heap, hf = B.f;
  let hn = 0;
  const s = Math.floor(sy) * w.w + Math.floor(sx), e = Math.floor(ty) * w.w + Math.floor(tx);
  if (s < 0 || e < 0 || s >= N || e >= N || w.g[e] !== 0) return [];
  g.fill(1e9); from.fill(-1); closed.fill(0);
  const ex = e % w.w, ey = (e / w.w) | 0;
  function push(node, f) {
    let i = hn++; heap[i] = node; hf[i] = f;
    while (i > 0) { const p = (i - 1) >> 1; if (hf[p] <= hf[i]) break; const tn = heap[p], tf = hf[p]; heap[p] = heap[i]; hf[p] = hf[i]; heap[i] = tn; hf[i] = tf; i = p; }
  }
  function pop() {
    const top = heap[0]; hn--; heap[0] = heap[hn]; hf[0] = hf[hn];
    let i = 0;
    for (;;) {
      const l = i * 2 + 1, r = l + 1;
      let m = i;
      if (l < hn && hf[l] < hf[m]) m = l; if (r < hn && hf[r] < hf[m]) m = r;
      if (m === i) break;
      const tn = heap[m], tf = hf[m]; heap[m] = heap[i]; hf[m] = hf[i]; heap[i] = tn; hf[i] = tf; i = m;
    }
    return top;
  }
  g[s] = 0; push(s, 0);
  const nb = [1, -1, w.w, -w.w];
  while (hn > 0 && hn < heap.length - 4) {
    const cur = pop();
    if (closed[cur]) continue;
    if (cur === e) break;
    closed[cur] = 1;
    const cx = cur % w.w;
    for (let k = 0; k < 4; k++) {
      const nn = cur + nb[k];
      if (nn < 0 || nn >= N || closed[nn] || w.g[nn] !== 0) continue;
      if ((k === 0 && cx === w.w - 1) || (k === 1 && cx === 0)) continue;
      const ng = g[cur] + 1;
      if (ng < g[nn]) { g[nn] = ng; from[nn] = cur; push(nn, ng + Math.abs(nn % w.w - ex) + Math.abs(((nn / w.w) | 0) - ey)); }
    }
  }
  if (e !== s && from[e] < 0) return [];
  const path = [];
  let c = e;
  while (c >= 0) { path.push({ x: c % w.w, y: (c / w.w) | 0 }); if (c === s) break; c = from[c]; }
  return path.reverse();
}
function lineOfSight(w, x0, y0, x1, y1) {
  let mx = Math.floor(x0), my = Math.floor(y0);
  const tx = Math.floor(x1), ty = Math.floor(y1);
  const dx = x1 - x0, dy = y1 - y0, sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1;
  const ddx = dx === 0 ? 1e30 : Math.abs(1 / dx), ddy = dy === 0 ? 1e30 : Math.abs(1 / dy);
  let tmx = dx === 0 ? 1e30 : (sx > 0 ? mx + 1 - x0 : x0 - mx) * ddx;
  let tmy = dy === 0 ? 1e30 : (sy > 0 ? my + 1 - y0 : y0 - my) * ddy;
  for (let i = 0; i < 1024; i++) {
    if (mx === tx && my === ty) return true;
    if (tmx < tmy) { tmx += ddx; mx += sx; } else { tmy += ddy; my += sy; }
    if (w.solid(mx, my)) return false;
  }
  return false;
}
function dist(x0, y0, x1, y1) { const dx = x1 - x0, dy = y1 - y0; return Math.sqrt(dx * dx + dy * dy); }

// ---- the game's Larry brain: its random numbers come from `rnd` ----
function Larry(x, y) { this.x = x; this.y = y; this.speed = CFG.larrySpeed; this.state = "patrol"; this.path = []; this.target = null; this.last = null; }
function randomWalkable(w, rnd) {
  for (let i = 0; i < 500; i++) {
    const x = Math.floor(rnd() * w.w), y = Math.floor(rnd() * w.h);
    if (w.g[y * w.w + x] === 0) return { x: x + 0.5, y: y + 0.5 };
  }
  return { x: w.spawn.x, y: w.spawn.y };
}
Larry.prototype.update = function (dt, w, P, rnd) {
  const visible = lineOfSight(w, this.x, this.y, P.x, P.y);
  if (visible) { this.state = "chase"; this.last = { x: P.x, y: P.y }; this.path = []; }
  if (this.state === "chase" && !visible && this.last) { this.state = "search"; this.path = astar(w, this.x, this.y, this.last.x, this.last.y); }
  if (this.state === "search" && this.path.length === 0) { this.state = "patrol"; this.last = null; }
  if (this.state === "patrol" && this.path.length === 0) { this.target = randomWalkable(w, rnd); this.path = astar(w, this.x, this.y, this.target.x, this.target.y); }

  let tx = null, ty = null;
  if (this.state === "chase" && visible) { tx = P.x; ty = P.y; }
  if (this.path.length > 0) {
    const np = this.path[0]; tx = np.x + 0.5; ty = np.y + 0.5;
    if (dist(this.x, this.y, tx, ty) < 0.5) this.path.shift();
  }
  if (this.last && tx === null) { tx = this.last.x; ty = this.last.y; }
  if (this.target && tx === null) { tx = this.target.x; ty = this.target.y; }

  let mx = 0, my = 0;
  if (tx !== null) {
    const ddx = tx - this.x, ddy = ty - this.y, dd = Math.sqrt(ddx * ddx + ddy * ddy);
    if (dd > 0.001) { const st = Math.min(this.speed * dt, dd); mx = ddx / dd * st; my = ddy / dd * st; }
  }
  const nx = this.x + mx, ny = this.y + my;
  const canX = !w.solid(nx, this.y), canY = !w.solid(this.x, ny);
  if (w.solid(nx, ny) && canX && canY) {
    if (Math.abs(mx) > Math.abs(my)) this.x = nx; else this.y = ny;
  } else { if (canX) this.x = nx; if (canY) this.y = ny; }
  if (!canX && !canY) { this.x += (rnd() - 0.5) * 1.2 * dt; this.y += (rnd() - 0.5) * 1.2 * dt; }
  return dist(this.x, this.y, P.x, P.y) < 0.5;
};

// What the game needs to play a level: the map (one byte a tile: 0 open, 1 wall, 2 the
// other wall picture, 3 the exit), where you start, where the Larrys start, and their seed.
function levelFor(lv, seed, larrySeed) {
  const w = generateLevel(lv, seed);
  return {
    level: lv, w: w.w, h: w.h, g: Buffer.from(w.g).toString("base64"),
    spawn: w.spawn, exit: w.exit, larrys: w.larrys.map((L) => [L.x, L.y]),
    seed: larrySeed, freeze: lv === 1 ? FREEZE_FIRST : FREEZE_NEXT
  };
}

// Replays a level: `steps` holds two signed bytes a tick (the x and y move, in 1/Q tile).
// Returns { ok: true, ticks, larrys } when the exit is reached, else { ok: false, why, tick }.
function replay(lv, seed, larrySeed, steps, freezeTicks) {
  const w = generateLevel(lv, seed);
  const rnd = rng(larrySeed);
  const r = CFG.playerRadius;
  let px = Math.round(w.spawn.x * Q), py = Math.round(w.spawn.y * Q);
  const P = { x: px / Q, y: py / Q };
  let freeze = freezeTicks === undefined ? (lv === 1 ? FREEZE_FIRST : FREEZE_NEXT) : freezeTicks;
  const n = steps.length >> 1;
  for (let i = 0; i < n; i++) {
    const dx = steps[2 * i], dy = steps[2 * i + 1];
    if (dx * dx + dy * dy > MAX_STEP2) return { ok: false, why: "too fast", tick: i };
    const nx = (px + dx) / Q, ny = (py + dy) / Q;
    if (dx !== 0 && !w.free(nx, P.y, r)) return { ok: false, why: "into a wall", tick: i };
    if (dy !== 0 && !w.free(nx, ny, r)) return { ok: false, why: "into a wall", tick: i };
    px += dx; py += dy; P.x = nx; P.y = ny;
    freeze -= 1;
    let caught = false;
    if (freeze <= 0) for (const L of w.larrys) if (L.update(TICK, w, P, rnd)) caught = true;
    if (caught) return { ok: false, why: "caught", tick: i };
    const er = 0.32;
    for (let yy = Math.floor(P.y - er); yy <= Math.floor(P.y + er); yy++)
      for (let xx = Math.floor(P.x - er); xx <= Math.floor(P.x + er); xx++)
        if (w.at(xx, yy) === 3) return { ok: true, ticks: i + 1, larrys: w.larrys.map((L) => [L.x, L.y]) };
  }
  return { ok: false, why: "never reached the exit", tick: n };
}

module.exports = { CFG, TICK, Q, FREEZE_FIRST, FREEZE_NEXT, MAX_STEP2, rng, World, generateLevel, levelFor, replay, astar, lineOfSight, Larry, getMapSize, getLarryCount };
