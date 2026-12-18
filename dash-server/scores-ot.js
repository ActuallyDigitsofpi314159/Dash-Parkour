// [2026-12-17] LIVE EDITING: merging edits that people made at the same time (operational
// transformation). An edit is a list of steps, each one of:
//   { f: "js", p: 10, i: "text" }   insert "text" at character p of file f
//   { f: "js", p: 10, d: 4 }        delete 4 characters from character p of file f
// xf(A, B, aWins): A and B were both made on the same text. Gives [A2, B2]: A2 does what A did,
// on the text after B; B2 does what B did, on the text after A. Either order ends with the same
// text. aWins: when both insert at the same place, A's text goes first.
// The website has the same code (codelab/codelab.js, "live editing"): change both together.
"use strict";

// one step a, made at the same time as step b: a, to do after b ([] if there's nothing left)
function after(a, b, aWins) {
  if (a.f !== b.f) return [a];
  if (b.i !== undefined) {
    const n = b.i.length;
    if (a.i !== undefined) return [a.p < b.p || (a.p === b.p && aWins) ? a : { f: a.f, p: a.p + n, i: a.i }];
    // a deletes: b's text went in before, after or inside the part a deletes
    if (b.p <= a.p) return [{ f: a.f, p: a.p + n, d: a.d }];
    if (b.p >= a.p + a.d) return [a];
    // (inside: delete around b's text, which stays)
    const first = b.p - a.p;
    return [{ f: a.f, p: a.p, d: first }, { f: a.f, p: a.p + n, d: a.d - first }];
  }
  // b deletes [b.p, b.p + b.d)
  const at = (x) => (x <= b.p ? x : x >= b.p + b.d ? x - b.d : b.p);
  if (a.i !== undefined) return [{ f: a.f, p: at(a.p), i: a.i }];
  const s = at(a.p), e = at(a.p + a.d);
  return e > s ? [{ f: a.f, p: s, d: e - s }] : [];
}

function xf(A, B, aWins) {
  if (!A.length || !B.length) return [A, B];
  if (A.length > 1) {
    const [a1, B1] = xf([A[0]], B, aWins);
    const [aR, B2] = xf(A.slice(1), B1, aWins);
    return [a1.concat(aR), B2];
  }
  if (B.length > 1) {
    const [A1, b1] = xf(A, [B[0]], aWins);
    const [A2, bR] = xf(A1, B.slice(1), aWins);
    return [A2, b1.concat(bR)];
  }
  return [after(A[0], B[0], aWins), after(B[0], A[0], !aWins)];
}

// the steps, done on files ({ js: "..." }): the files after, or null if a step doesn't fit
function apply(files, steps) {
  const out = { ...files };
  for (const s of steps) {
    const t = out[s.f];
    if (typeof t !== "string" || !Number.isInteger(s.p) || s.p < 0 || s.p > t.length) return null;
    if (s.i !== undefined) out[s.f] = t.slice(0, s.p) + s.i + t.slice(s.p);
    else {
      if (!Number.isInteger(s.d) || s.d < 1 || s.p + s.d > t.length) return null;
      out[s.f] = t.slice(0, s.p) + t.slice(s.p + s.d);
    }
  }
  return out;
}

module.exports = { xf, apply };
