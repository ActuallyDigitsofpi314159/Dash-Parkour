"use strict";
// Tests for the adaptive limits and the bot check (scores-guard.js): node --test scores-guard.test.js
const test = require("node:test");
const assert = require("node:assert");
const G = require("./scores-guard");

const clock = () => { let t = 1e12; const f = () => t; f.add = (ms) => { t += ms; }; return f; };

test("limits: a few strikes cost nothing, more lower the limit, it cools, and 20 hold an address off", () => {
  const now = clock(), g = G.limits(now), ip = "9.9.9.9";
  assert.strictEqual(g.adjust("find", ip, 40), 40);
  for (let i = 0; i < 3; i++) g.strike("find", ip);
  assert.strictEqual(g.adjust("find", ip, 40), 40, "3 strikes: nothing yet");
  for (let i = 0; i < 7; i++) g.strike("find", ip);
  const low = g.adjust("find", ip, 40);
  assert.ok(low < 40 && low >= 10, "10 strikes: lower (" + low + ")");
  assert.strictEqual(g.wait(ip), 0);
  now.add(10 * 60000); // two half-lives
  assert.ok(g.adjust("find", ip, 40) > low, "it cools down");
  for (let i = 0; i < 25; i++) g.strike("find", ip);
  assert.ok(g.wait(ip) > 0 && g.wait(ip) <= 60, "held off for about a minute: " + g.wait(ip));
  now.add(61000);
  assert.strictEqual(g.wait(ip), 0, "and it ends");
  // the second time is longer; never past 10 minutes for an address
  for (let i = 0; i < 25; i++) g.strike("find", ip);
  const second = g.wait(ip);
  assert.ok(second > 60 && second <= 120, "doubled: " + second);
  assert.strictEqual(g.unblock(ip), true);
  assert.strictEqual(g.wait(ip), 0, "staff can let it through");
  assert.strictEqual(g.adjust("find", ip, 40), 40, "with a clean slate");
});

test("limits: ip-prefixed keys are the same address; accounts are tracked; names and this computer are not", () => {
  const g = G.limits(clock());
  for (let i = 0; i < 30; i++) g.strike("labsaveip", "ip8.8.4.4");
  assert.ok(g.wait("8.8.4.4") > 0, "ip8.8.4.4 and 8.8.4.4 are one");
  for (let i = 0; i < 30; i++) g.strike("labsave", "p42");
  assert.ok(g.wait("p42") > 0);
  for (let i = 0; i < 30; i++) g.strike("passname", "alice");
  assert.strictEqual(g.wait("alice"), 0, "a name is never held off (that would lock its owner out)");
  assert.strictEqual(g.adjust("passname", "alice", 10), 10, "nor tightened");
  for (let i = 0; i < 30; i++) { g.strike("req", "127.0.0.1"); g.strike("req", "ip::1"); g.strike("req", "::ffff:127.0.0.1"); }
  assert.strictEqual(g.wait("127.0.0.1") + g.wait("::1") + g.wait("::ffff:127.0.0.1"), 0, "this computer is never held off");
  assert.strictEqual(g.adjust("req", "127.0.0.1", 1000), 1000);
});

test("limits: when many addresses hit limits at once, the sign-in and new-account limits drop for everyone", () => {
  const now = clock(), g = G.limits(now);
  assert.strictEqual(g.adjust("newname", "1.1.1.1", 60), 60);
  for (let i = 1; i <= 7; i++) g.strike("newname", "10.0.0." + i);
  assert.strictEqual(g.pressure(), 0.75);
  assert.strictEqual(g.adjust("newname", "5.5.5.5", 60), 45, "a quiet address pays too");
  assert.strictEqual(g.adjust("find", "5.5.5.5", 40), 40, "reading isn't touched");
  for (let i = 1; i <= 16; i++) g.strike("newname", "10.0.1." + i);
  assert.strictEqual(g.pressure(), 0.5);
  assert.strictEqual(g.adjust("pass", "5.5.5.5", 5), 2);
  assert.strictEqual(g.adjust("pass", "5.5.5.5", 1), 1, "never below 1");
  now.add(61000);
  assert.strictEqual(g.pressure(), 1, "and it calms down");
});

test("bots: a lifted account that bursts, repeats, or ticks like a clock is flagged; a person isn't", () => {
  const now = clock(), logs = [], b = G.bots(now, (...a) => logs.push(a.join(" ")));
  // a person: now and then, at uneven spacing
  for (let i = 0; i < 40; i++) { now.add(4000 + ((i * 7919) % 9000)); assert.strictEqual(b.note(1, "make", "doc" + i), null, "person " + i); }
  assert.strictEqual(b.flagged(1), null);
  // a burst
  let f = null;
  for (let i = 0; i < 25 && !f; i++) { now.add(100 + ((i * 37) % 200)); f = b.note(2, "make", "x" + i); }
  assert.ok(f && /20 changes in 10 seconds/.test(f.why), "burst: " + (f && f.why));
  assert.ok(b.flagged(2));
  assert.ok(logs.some((l) => /bot-like/.test(l)));
  // the same thing again and again, slowly
  f = null;
  for (let i = 0; i < 8; i++) { now.add(20000); f = b.note(3, "docs", "entry:pid"); }
  assert.ok(f && /same thing/.test(f.why), "repeat");
  // a metronome: one every 2 seconds, exactly
  f = null;
  for (let i = 0; i < 12; i++) { now.add(2000); f = b.note(4, "save", ""); }
  assert.ok(f && /machine-regular/.test(f.why), "metronome");
  // the same save over and over isn't a "repeat" (no fingerprint), and slow regular saves are fine
  for (let i = 0; i < 30; i++) { now.add(5000 + (i % 3) * 700); assert.strictEqual(b.note(5, "save", ""), null); }
});

test("bots: the flag lasts 15 minutes, then 2 hours, then a day; staff can clear it", () => {
  const now = clock(), b = G.bots(now);
  const burst = (id) => { let f = null; for (let i = 0; i < 25 && !f; i++) { now.add(100); f = b.note(id, "make", "n" + i + now()); } return f; };
  let f = burst(7);
  assert.ok(f);
  assert.strictEqual(Math.round((f.until - now()) / 60000), 15);
  assert.ok(b.flagged(7));
  now.add(16 * 60000);
  assert.strictEqual(b.flagged(7), null, "it ends");
  f = burst(7);
  assert.strictEqual(Math.round((f.until - now()) / 3600000), 2, "second time: 2 hours");
  now.add(3 * 3600000);
  f = burst(7);
  assert.strictEqual(Math.round((f.until - now()) / 3600000), 24, "third time within a day: 24 hours");
  assert.strictEqual(b.list().filter((x) => x.id === 7).length, 3);
  assert.strictEqual(b.clear(7), true);
  assert.strictEqual(b.flagged(7), null);
  assert.deepStrictEqual(b.list(), []);
});
