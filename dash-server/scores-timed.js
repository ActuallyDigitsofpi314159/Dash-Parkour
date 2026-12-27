"use strict";
// The timed games for the D&K leaderboards: Generic Platformer, Path of Light and
// [2026-12-19] Funny Physics 3D.
//
// The server times every level itself, from the moment the game says "go" until the
// game says it touched the goal, and stops its clock while the game is paused. While a
// level is played the game checks in its position about once a second; every position
// must be reachable from the ones before it at the game's top speed (walking plus the
// fastest moving platform, jumps, trampolines), the last one must be on the goal, a
// pause must end where it began, and no level can be faster than its minimum time.
//
// Generic Platformer: a level's time starts again when the player respawns (the same as
// the game's own timer), and each level has its own board; the total is the sum of a
// player's best level times. Path of Light: one go from level 1 to the end, deaths
// included; each level's time, and the whole go's time, have boards.
//
// The goals are worked out here from each game's own level data. If a level's goal
// moves in the game, change it here too. Two Path of Light levels are made at random:
// the server hands out a seed and the game builds them from it (polRand below), so the
// server knows where their goals are.

// a seeded random number generator (the same one Maze Man 2 uses)
function rng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// each random Path of Light level gets its own numbers (the game does the same)
const polRand = (seed, lv) => rng((seed + Math.imul(lv + 1, 0x9e3779b1)) >>> 0);

// ---- Generic Platformer: levels 1-9, y is up ----
// (worked out like the game's loadLevel: the goal sits on the platform under it)
const GP_GOALS = [null, [-78, 10.5, -18], [-98, 10, 0], [-96, 38.5, 0], [-110, 21.5, 0], [0, 38.5, 0], [0, 30.5, 84], [-66, 50.5, 0], [-144, 20.5, 0], [0, 3.5, 10]];

// ---- Path of Light: levels 0-8 in the game (1-9 on the boards), y is down ----
function polGoal(lv, seed) {
  const box = (x, y, z, s) => ({ c: [x, y, z], half: s / 2 });
  switch (lv) {
    case 0: return box(-350, 20, -480, 40);
    case 1: return box(0, 40, -1000, 40);
    case 2: return box(400, -350, 350, 40);
    case 3: return box(1200, -450, 1200, 40);
    case 4: return box(60, 0 + 15 * -60, 0, 40); // (the tower: tX, finalPY)
    case 5: { // 3,000 Feet and Climbing (random)
      const R = polRand(seed, 5);
      let last = { x: 0, y: 50, z: 0 };
      for (let i = 0; i < 20; i++) {
        const dist = 128 + R() * 50, ang = R() * 1.5 * Math.PI;
        const px = last.x + dist * Math.cos(ang), pz = last.z + dist * Math.sin(ang), py = last.y + -25;
        R(); R(); // (the platform's size and colour)
        last = { x: px, y: py, z: pz };
      }
      return box(last.x, last.y, last.z, 40);
    }
    case 6: { // The First Life (random)
      const R = polRand(seed, 6);
      let last = { x: 0, y: 100, z: 0 };
      for (let i = 0; i < 50; i++) {
        const y = last.y + -40, dist = 70 + R() * 60, ac = Math.PI / 4 + R() * (Math.PI / 2);
        last = { x: last.x + dist * Math.cos(ac * i), y, z: last.z + dist * Math.sin(ac * i) };
      }
      return box(last.x, last.y, last.z, 40);
    }
    case 7: { // A Thing Called Color: a spiral (only its sizes and colours are random)
      const i = 67, rad = 100 + i * 5, ang = i * (Math.PI / 8);
      return box(rad * Math.cos(ang), i * -25, rad * Math.sin(ang), 40);
    }
    case 8: return box(0, -150, -600, 100);
  }
  return null;
}

// ---- Funny Physics 3D (the Unity game): one level, y is up ----
// (read from the game's scene, level0: the cube starts at FPH_START, and the portal is a
// trigger ball of radius 1 at FPH_PORTAL.) The game's page hears the game through the DK
// Web Bridge (a script in the Unity project) and sends its events like the other games.
const FPH_START = [-3.22, 2.44, -0.7];
const FPH_PORTAL = [41.9, 38.6, 190.2];

// how each game is checked. Speeds are units a second; "slack" covers the internet's
// delays (a position can arrive up to slackS seconds late) and the game's own pushes.
const GAMES = {
  gp: {
    name: "Generic Platformer",
    levels: [1, 2, 3, 4, 5, 6, 7, 8, 9], // (the game's level numbers)
    board: (lv) => "gp-" + lv,
    spawn: () => [0, 5, 0],
    up: 1,
    vH: 10, // walking 6, plus the fastest moving platform 4
    vUp: 24, // a trampoline 20, plus a rising platform 4
    riseD: 8, // (one trampoline bounce is about 6.7 high)
    slackS: 1, slackD: 1.5,
    stillD: 0.05, // (nothing moves while the game is paused)
    restartOnSpawn: true, // a respawn starts the level's time again
    // the game sends its own level clock, so a slow connection can't change the time
    // (or look like a speed hack). It may be at most ownLagMs (and 3%) under the server's.
    ownClock: true,
    ownLagMs: 3000,
    oneGo: false,
    // touching the goal: the player (half 0.5) within the goal's ball (0.8)
    atGoal(lv, seed, p) {
      const g = GP_GOALS[lv];
      return Math.hypot(p[0] - g[0], p[1] - g[1], p[2] - g[2]) <= 1.3 + 0.7;
    },
    goalOf: (lv) => GP_GOALS[lv]
  },
  pol: {
    name: "Path of Light",
    levels: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    board: (lv) => "pol-" + (lv + 1),
    spawn: () => [0, -100, 0],
    up: -1,
    vH: 170, // the top speed is 2.75 a frame at 60 frames a second (165)
    vUp: 480, // a jump starts at 8 a frame
    riseD: 100, // (a jump rises 80)
    slackS: 1, slackD: 40,
    stillD: 1,
    restartOnSpawn: false, // dying keeps the clock going
    oneGo: true,
    // the game's goal test: the player's box (30) overlaps the goal's box
    atGoal(lv, seed, p) {
      const g = polGoal(lv, seed);
      const d = g.half + 15 + 10;
      return Math.abs(p[0] - g.c[0]) <= d && Math.abs(p[1] - g.c[1]) <= d && Math.abs(p[2] - g.c[2]) <= d;
    },
    goalOf: (lv, seed) => polGoal(lv, seed).c
  },
  fph: {
    name: "Funny Physics 3D",
    levels: [1],
    board: () => "fph",
    spawn: () => FPH_START,
    up: 1,
    // the cube is pushed by a force (10, its mass 1, nothing slowing it in the air) and
    // tumbles; its ramps throw it too. [2026-12-19] Tightened step by step (was 45 and 30):
    // fast real runs must still pass, but a teleport or a speed hack mustn't.
    vH: 32,
    vUp: 22, // a jump starts at 5 up; the ramps carry it higher
    riseD: 12,
    slackS: 1, slackD: 6,
    stillD: 0.75, // (a paused game can still settle a little)
    restartOnSpawn: false, // (a fall puts the cube back; the game's timer keeps going)
    oneGo: false,
    // the time on the board is the game's own timer (what the player saw), when it agrees
    // with the server's clock: within a second (and 3% for a long run, for the internet)
    gameClock: true,
    // the cube (half 0.5: 0.87 to a corner) touching the portal's ball (1), and the
    // portal's position arriving up to a frame late
    atGoal(lv, seed, p) {
      return Math.hypot(p[0] - FPH_PORTAL[0], p[1] - FPH_PORTAL[1], p[2] - FPH_PORTAL[2]) <= 1 + 0.87 + 1.5;
    },
    goalOf: () => FPH_PORTAL
  }
};

// the shortest time a level may take: 1 second, every level (a faster time is refused)
const MIN_MS = 1000;
function minMs() {
  return MIN_MS;
}

// can the player get from q to p ([activeMs, x, y, z]) in the time between them?
function reachable(G, q, p) {
  const dt = Math.max(0, p[0] - q[0]) / 1000 + G.slackS;
  if (Math.hypot(p[1] - q[1], p[3] - q[3]) > G.vH * dt + G.slackD) return "moved too fast";
  if (G.up * (p[2] - q[2]) > G.vUp * dt + G.riseD) return "went up too fast";
  return "";
}

// a position from the game: three finite numbers, not absurdly far out
function posOf(b) {
  const p = [Number(b.x), Number(b.y), Number(b.z)];
  return p.every((v) => Number.isFinite(v) && Math.abs(v) < 1e6) ? p : null;
}

// [2026-12-19] the game's own time, when it's close enough to the server's
function gameClockMs(serverMs, gameMs) {
  const g = Math.round(Number(gameMs));
  if (!Number.isFinite(g) || g <= 0) return serverMs;
  return Math.abs(g - serverMs) <= 1000 + serverMs * 0.03 ? g : serverMs;
}

// the game's own level clock (Generic Platformer): taken when it's no further under the
// server's than lost time on the internet explains, never longer than the run has existed,
// and never going backwards within a level
function ownClockMs(G, serverMs, gameMs, sinceTicket, last) {
  const g = Math.round(Number(gameMs));
  if (!Number.isFinite(g) || g < 0 || g > sinceTicket + 250 || g < last) return null;
  return g >= serverMs - G.ownLagMs - serverMs * 0.03 ? g : null;
}

// [2026-12-27] no built-in names: "constructor" isn't a game
Object.setPrototypeOf(GAMES, null);
module.exports = { ownClockMs, GAMES, MIN_MS, rng, polRand, polGoal, GP_GOALS, FPH_START, FPH_PORTAL, minMs, reachable, posOf, gameClockMs };
