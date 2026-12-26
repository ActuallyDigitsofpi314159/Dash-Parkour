"use strict";
// [2026-12-26] the picture code asked for when an account is made. Made here (no outside
// service): five digits drawn as wobbly strokes among stray lines, all in one shuffled path,
// so the picture holds no text to read off. It stops simple scripts, not a determined one.
const crypto = require("crypto");

const LIFE = 10 * 60000, MOST = 5000;
const waiting = new Map(); // id -> { answer, until }; each is good for one try

// each digit's strokes on a 4 x 6 grid
const G = {
  0: [[[1,0],[3,0],[4,1],[4,5],[3,6],[1,6],[0,5],[0,1],[1,0]]],
  1: [[[1,1],[2,0],[2,6]], [[1,6],[3,6]]],
  2: [[[0,1],[1,0],[3,0],[4,1],[4,2],[0,6],[4,6]]],
  3: [[[0,0],[4,0],[2,2.5],[4,4],[4,5],[3,6],[1,6],[0,5]]],
  4: [[[3,6],[3,0],[0,4],[4,4]]],
  5: [[[4,0],[0,0],[0,3],[3,2.5],[4,3.5],[4,5],[3,6],[0,6]]],
  6: [[[3,0],[1,1.5],[0,3.5],[0,5],[1,6],[3,6],[4,5],[4,4],[3,3],[0,3.5]]],
  7: [[[0,0],[4,0],[1.5,6]]],
  8: [[[1,0],[3,0],[4,1],[3,3],[1,3],[0,1],[1,0]], [[1,3],[0,4],[0,5],[1,6],[3,6],[4,5],[4,4],[3,3]]],
  9: [[[4,2.5],[1,3],[0,2],[0,1],[1,0],[3,0],[4,1],[4,2.5],[3,5],[1,6]]]
};
const rand = (a, b) => a + (crypto.randomInt(0, 10001) / 10000) * (b - a);
const f = (n) => n.toFixed(1);

function draw(answer) {
  const strokes = [];
  [...answer].forEach((d, i) => {
    const turn = rand(-0.28, 0.28), lean = rand(-0.2, 0.2), k = rand(5.2, 6.6), cx = 26 + i * 37 + rand(-4, 4), cy = 35 + rand(-6, 6);
    for (const line of G[d]) {
      const pts = line.map(([x, y]) => {
        const px = (x - 2 + lean * (3 - y)) * k + rand(-1.3, 1.3), py = (y - 3) * k + rand(-1.3, 1.3);
        return [cx + px * Math.cos(turn) - py * Math.sin(turn), cy + px * Math.sin(turn) + py * Math.cos(turn)];
      });
      for (let j = 1; j < pts.length; j++) {
        const [a, b] = [pts[j - 1], pts[j]];
        strokes.push("M" + f(a[0]) + " " + f(a[1]) + "Q" + f((a[0] + b[0]) / 2 + rand(-2, 2)) + " " + f((a[1] + b[1]) / 2 + rand(-2, 2)) + " " + f(b[0]) + " " + f(b[1]));
      }
    }
  });
  for (let i = 0; i < 7; i++) {
    const x = rand(0, 190), y = rand(4, 66);
    strokes.push("M" + f(x) + " " + f(y) + "Q" + f(x + rand(-20, 20)) + " " + f(y + rand(-20, 20)) + " " + f(x + rand(-28, 28)) + " " + f(y + rand(-16, 16)));
  }
  for (let i = strokes.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [strokes[i], strokes[j]] = [strokes[j], strokes[i]]; }
  return '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="70" viewBox="0 0 200 70"><rect width="200" height="70" rx="8" fill="#f4f6fb"/><path d="' +
    strokes.join("") + '" fill="none" stroke="#1d2233" stroke-width="2.3" stroke-linecap="round"/></svg>';
}

function make(now = Date.now()) {
  for (const [k, v] of waiting) { if (v.until > now && waiting.size < MOST) break; waiting.delete(k); }
  const id = crypto.randomBytes(12).toString("base64url");
  const answer = String(crypto.randomInt(0, 100000)).padStart(5, "0");
  waiting.set(id, { answer, until: now + LIFE });
  return { id, svg: draw(answer) };
}

function check(id, text, now = Date.now()) {
  const e = waiting.get(String(id || ""));
  if (!e) return false;
  waiting.delete(String(id));
  return e.until > now && String(text || "").replace(/\s/g, "") === e.answer;
}

module.exports = { make, check, waiting, draw };
