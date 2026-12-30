"use strict";
// Aero 2000, checked by the scores server.
//
// A run is one go at the story (World 1 to King Origma) or at Endless. The game tells the
// server, one event at a time, each wave it clears and the score it has then. The server
// knows every story wave's enemies (copied below from the game), so it knows the most
// points a wave can give (every enemy shot, its clear bonus and its no-damage bonus) and
// the least time it can take (the banner, then every enemy flying in on time). A wave
// that gives more, or is over sooner, doesn't count, and the run stops counting.
//
// Endless waves are made at random in the game, but always from the same recipe, so the
// server works out the most each one can give and the least time it can take from that
// recipe (endlessCap below).
//
// The waves below are copied from the game (DigitsAndKineto aero-2000/index.html, the
// WAVES list and the helpers that build it). If the game's waves change, change them here too.

// ---- copied from the game ----
function S(t, v, cy, o) { var s = { t: t, v: v, cy: cy }; if (o) { for (var k in o) { s[k] = o[k]; } } return s; }
function snake(t, v, n, cy, gap, o) { var a = []; for (var i = 0; i < n; i++) { a.push(S(t + i * gap, v, cy, o)); } return a; }
function wall(t, v, cys, o) { return cys.map(function (cy, i) { var s = S(t, v, cy, o); if (o && o.stagger) { s.t += i * o.stagger; } return s; }); }
function vee(t, v, n, cy, spread, o) {
    var a = [], mid = (n - 1) / 2;
    for (var i = 0; i < n; i++) { var s = S(t, v, cy + (i - mid) * spread, o); s.xo = Math.abs(i - mid) * 45; a.push(s); }
    return a;
}
function wave(name, list) {
    var flat = [];
    list.forEach(function (x) { if (Array.isArray(x)) { flat = flat.concat(x); } else { flat.push(x); } });
    flat.sort(function (a, b) { return a.t - b.t; });
    return { name: name, spawns: flat };
}
var SIN = function (a, f, ph) { return { m: 'sine', a: a, f: f || 0.04, ph: ph || 0 }; };
var PI = Math.PI;

var WAVES = [
  // ===== WORLD 1 : Applac Galaxy - learn to move and shoot
  [
    wave('First Contact', [S(0, 1, 200), S(110, 1, 350), S(230, 1, 270), wall(380, 1, [170, 390]), snake(540, 1, 3, 280, 45)]),
    wave('Drone Patrol', [snake(0, 6, 4, 180, 32, SIN(30, 0.06)), wall(170, 1, [310, 430]), snake(330, 6, 4, 390, 32, SIN(30, 0.06)), wall(500, 1, [150, 280, 410])]),
    wave('The Wall', [wall(0, 1, [125, 210, 295, 380, 465]), wall(110, 1, [170, 255, 340, 425]), vee(290, 6, 5, 290, 55), wall(480, 2, [180, 390], SIN(40, 0.03))]),
    wave('Red Alert', [S(0, 2, 190, SIN(50, 0.03)), S(60, 2, 390, SIN(50, 0.03, PI)), snake(200, 6, 5, 290, 30, SIN(110, 0.045)), wall(430, 1, [140, 270, 400]), wall(560, 2, [220, 360], SIN(30, 0.04))]),
    wave('Applac Finale', [vee(0, 1, 5, 290, 62), snake(210, 6, 5, 150, 30, SIN(35, 0.06)), snake(250, 6, 5, 430, 30, SIN(35, 0.06, PI)), wall(470, 2, [150, 290, 430], SIN(25, 0.04)), snake(660, 1, 4, 290, 40), wall(780, 2, [200, 380], SIN(60, 0.03))])
  ],
  // ===== WORLD 2 : Xeno Nebula - imitators and bombers
  [
    wave('Nebula Entry', [snake(0, 2, 3, 200, 50, SIN(40, 0.04)), wall(150, 1, [330, 440]), vee(300, 6, 5, 290, 50), wall(470, 2, [160, 420], SIN(30, 0.04)), S(570, 1, 290)]),
    wave('Swarm', [snake(0, 6, 6, 290, 26, SIN(130, 0.04)), S(120, 4, 0, { x: 260 }), wall(260, 1, [140, 240, 340, 440]), snake(420, 6, 6, 290, 26, SIN(130, 0.04, PI)), S(570, 2, 290, SIN(80, 0.03)), wall(700, 2, [190, 390], SIN(40, 0.04))]),
    wave('Imitators', [S(0, 3, 290, { hx: 450 }), wall(130, 2, [150, 430], SIN(30, 0.04)), snake(290, 6, 4, 290, 30, SIN(60, 0.05)), S(420, 3, 200, { hx: 500 }), wall(540, 1, [150, 290, 430]), snake(660, 6, 5, 300, 28, SIN(90, 0.05))]),
    wave('Bomber Run', [S(0, 7, 200), S(90, 7, 380), vee(230, 6, 5, 290, 50), wall(390, 7, [150, 290, 430], { stagger: 25 }), S(540, 2, 290, SIN(90, 0.03)), S(600, 4, 0, { x: 300 })]),
    wave('Mirror Strike', [S(0, 3, 170, { hx: 470 }), S(0, 3, 410, { hx: 470 }), snake(160, 7, 3, 290, 60), wall(340, 1, [130, 230, 350, 450]), S(430, 4, 0, { x: 210 }), vee(510, 6, 5, 290, 50), S(640, 2, 200, SIN(50, 0.035)), S(640, 2, 380, SIN(50, 0.035, PI)), snake(780, 7, 2, 290, 50)]),
    wave('Nebula Finale', [wall(0, 2, [140, 240, 340, 440], SIN(25, 0.05)), snake(170, 7, 3, 200, 45), S(270, 3, 290, { hx: 480 }), snake(390, 6, 6, 150, 26, SIN(40, 0.05)), snake(410, 6, 6, 430, 26, SIN(40, 0.05, PI)), S(530, 4, 0, { x: 230 }), wall(660, 7, [160, 420], { stagger: 30 }), wall(780, 2, [200, 290, 380], SIN(40, 0.03)), S(880, 3, 290, { hx: 430 })])
  ],
  // ===== WORLD 3 : Daquo Quasar - jetrons, scouts, and King Origma
  [
    wave('Quasar Gate', [wall(0, 2, [160, 290, 420], SIN(30, 0.04)), S(100, 3, 290, { hx: 470 }), snake(230, 7, 3, 250, 40), vee(390, 6, 5, 290, 55), wall(530, 1, [130, 230, 350, 450])]),
    wave('Jetron Squad', [S(0, 8, 160, { hx: 480 }), S(0, 8, 420, { hx: 480 }), snake(190, 6, 6, 290, 26, SIN(100, 0.045)), wall(390, 2, [200, 380], SIN(30, 0.04)), S(520, 8, 290, { hx: 440 })]),
    wave('Scout Sweep', [S(0, 5, 0, { x: 470, side: 'top' }), S(140, 5, 0, { x: 380, side: 'bottom' }), wall(210, 2, [150, 430], SIN(30, 0.04)), snake(340, 7, 3, 290, 50), S(460, 5, 0, { x: 430, side: 'top' }), vee(530, 6, 5, 290, 50)]),
    wave('Crossfire', [S(0, 3, 170, { hx: 470 }), S(60, 3, 410, { hx: 470 }), S(170, 8, 290, { hx: 430 }), S(270, 4, 0, { x: 260 }), snake(340, 7, 4, 290, 45), wall(510, 2, [150, 290, 430], SIN(30, 0.04))]),
    wave('Iron Storm', [S(0, 5, 0, { x: 480, side: 'top' }), S(0, 5, 0, { x: 380, side: 'bottom' }), S(130, 8, 160, { hx: 470 }), S(130, 8, 420, { hx: 470 }), snake(270, 6, 6, 290, 26, SIN(130, 0.04)), snake(430, 6, 6, 290, 26, SIN(130, 0.04, PI)), wall(570, 7, [200, 380], { stagger: 30 })]),
    wave('Last Line', [wall(0, 2, [130, 230, 350, 450], SIN(20, 0.05)), S(100, 3, 290, { hx: 480 }), S(200, 8, 160, { hx: 450 }), S(260, 4, 0, { x: 240 }), snake(300, 7, 3, 380, 40), S(390, 5, 0, { x: 420, side: 'top' }), vee(490, 6, 7, 290, 40), S(610, 2, 420, SIN(50, 0.035)), wall(710, 1, [140, 240, 340, 440]), S(790, 3, 290, { hx: 460 })]),
    { name: 'King Origma', boss: true, spawns: [] }
  ]
];

// ---- end of the copy ----

// each enemy's points (the game's ETYPES): green, red, imitator, pod, scout, drone, bomber, jetron
const PTS = { 1: 100, 2: 200, 3: 250, 4: 500, 5: 300, 6: 125, 7: 150, 8: 275 };
const BANNER = 100; // frames the wave's banner shows before its first enemy
const FPS = 60;
// a wave's clear bonus and no-damage bonus (the game's finishWave)
const clearBonus = (world, i) => 100 * world * (i + 1) + 500 * world;

// a story wave: { kills (its enemies' points), most (with both bonuses), ms (least time) }
function storyWave(world, i) {
  const w = WAVES[world - 1] && WAVES[world - 1][i];
  if (!w || w.boss) return null;
  let kills = 0, last = 0;
  for (const s of w.spawns) { kills += PTS[s.v] || 0; last = Math.max(last, s.t); }
  return { kills, most: kills + clearBonus(world, i), ms: ((last + BANNER) / FPS) * 1000 };
}
const waveCount = (world) => (WAVES[world - 1] ? WAVES[world - 1].length : 0);
const bossIndex = () => WAVES[2].length - 1;

// The final boss: King Origma gives 25000 when he falls, and his storms and Chrono
// Dilation send enemies the whole time: at most one every 24 frames, 200 points at most.
const BOSS_POINTS = 25000, BOSS_RATE = 200 * (FPS / 24), BOSS_MS = 20000;
const bossMost = (ms) => BOSS_POINTS + Math.ceil((BOSS_RATE * ms) / 1000) + 2000;

// an Endless wave (n = 1, 2, 3...), from the game's endlessWave recipe: its number of
// groups and the gap between them are fixed; the biggest group is 7 ships worth 200
// (125 before wave 3); a single scout is 300; every third wave has a repair pod (500).
function endlessCap(n) {
  const groups = Math.min(3 + Math.floor(n < 9 ? n * 0.6 : 5.4 + (n - 9) * 0.35), 12);
  const gap = Math.max(75, 175 - Math.min(n, 9) * 8 - Math.max(0, n - 9) * 3);
  const biggest = Math.max(5, 3 + Math.min(4, Math.floor(n / 3)), 3 + Math.min(3, Math.floor(n / 4)));
  const group = Math.max(300, biggest * (n >= 3 ? 200 : 125));
  const kills = groups * group + (n % 3 === 0 ? 500 : 0);
  return { kills, most: kills + clearBonus(3, n - 1), ms: ((((groups - 1) * gap) + BANNER) / FPS) * 1000 };
}

// time can look short when the event before arrived late (the internet): this much is let go
const SLACK_MS = 2500, SLACK = 0.85;
const tooFast = (ms, least) => ms < least * SLACK - SLACK_MS;
// ([2026-12-30] and it is let go once a run, not once a wave: how far ahead of the least time the run
// is so far. An event that came late makes up for the next one coming early.)
const CREDIT_MS = 60000;
const ahead = (run, ms, least) => Math.max(-CREDIT_MS, (run || 0) + least * SLACK - ms);

// An Endless board's score: the wave reached first, the score breaks ties
const WAVE_UNIT = 1e9;
const endlessScore = (wave, score) => wave * WAVE_UNIT + Math.max(0, Math.min(WAVE_UNIT - 1, Math.floor(score)));

module.exports = { WAVES, PTS, storyWave, waveCount, bossIndex, bossMost, BOSS_MS, endlessCap, tooFast, ahead, SLACK_MS, endlessScore, WAVE_UNIT, clearBonus };
