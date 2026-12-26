"use strict";
const test = require("node:test");
const assert = require("assert");
const C = require("./scores-captcha");

test("captcha: a picture with no text in it, good for one try, for ten minutes", () => {
  const a = C.make();
  assert.match(a.svg, /^<svg [^>]+>.*<path d="M/);
  assert.ok(!/<text/.test(a.svg));
  const answer = C.waiting.get(a.id).answer;
  assert.strictEqual(C.check(a.id, answer), true);
  assert.strictEqual(C.check(a.id, answer), false, "once");
  const b = C.make();
  assert.strictEqual(C.check(b.id, "x"), false);
  assert.strictEqual(C.check(b.id, "00000"), false, "used up by the wrong try");
  const c = C.make(1000);
  assert.strictEqual(C.check(c.id, C.waiting.get(c.id).answer, 1000 + 11 * 60000), false, "too old");
  assert.strictEqual(C.check("nope", "12345"), false);
  assert.strictEqual(C.check(undefined, undefined), false);
});
