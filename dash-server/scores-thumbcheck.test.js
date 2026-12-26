"use strict";
const test = require("node:test");
const assert = require("assert");
const T = require("./scores-thumbcheck");
const rot = (s) => s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 84) % 26) + 97));

test("the slur is found however tesseract reads it; near words aren't", () => {
  const w = rot("avttre"), a = rot("avttn");
  for (const s of [w, a + "s", "hi " + w.toUpperCase() + "!", w.replace("i", "1"), w.split("").join(" "), w.split("").join(".")]) assert.ok(T.slur(s), "missed one");
  for (const s of ["Niger", "Nigeria", "snigger", "niggle", "niggardly", "night", "begin game", ""]) assert.ok(!T.slur(s), s);
});

test("only confident nudity scores are turned away", () => {
  const p = (Porn, Hentai) => ({ Porn, Hentai, Sexy: 0, Drawing: 0, Neutral: 1 - Porn - Hentai });
  assert.ok(T.nude(p(0.9, 0)));
  assert.ok(T.nude(p(0, 0.9)));
  assert.ok(T.nude(p(0.45, 0.45)));
  assert.ok(!T.nude(p(0.3, 0.3)));
  assert.ok(!T.nude(p(0, 0.6)));
});

test("a picture that can't be checked answers null (left off), and is logged", async () => {
  const said = [];
  assert.strictEqual(await T.check(Buffer.from("not a jpeg"), (...a) => said.push(a.join(" "))), null);
  assert.ok(said.length);
});
