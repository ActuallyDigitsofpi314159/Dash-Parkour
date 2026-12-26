"use strict";
const test = require("node:test");
const assert = require("node:assert");
const W = require("./scores-watch");

const DAY = 86400000, now = 100 * DAY;
const acc = (id, name, age, ip) => ({ id, name, at: now - age, ips: [{ ip }] });
const run = (o) => W.find({ now, netKey: (x) => x, accounts: [], banned: [], votes: {}, programs: [], comments: [], hits: [], ...o });

test("watch: sharing an address alone is no warning", () => {
  assert.deepStrictEqual(run({ accounts: [acc(1, "a", 9 * DAY, "1.1.1.1"), acc(2, "b", 9 * DAY, "1.1.1.1")] }), []);
});
test("watch: alt votes, copied comments, ban evasion, bursts and bots are", () => {
  const accounts = [acc(1, "a", 9 * DAY, "1.1.1.1"), acc(2, "b", 1000, "1.1.1.1")];
  const programs = [1, 2, 3, 4, 5].map((n) => ({ id: "p" + n, by: 2, at: now }));
  const [w] = run({
    accounts, programs, banned: [{ name: "gone", ips: [{ ip: "1.1.1.1" }] }],
    votes: { p1: { 1: now }, p2: { 1: now }, p3: { 1: now, 2: now } },
    comments: [{ by: 1, x: "visit my site now", at: now }, { by: 2, x: "Visit my  site now", at: now }],
    hits: [{ net: "1.1.1.1", kind: "trap", at: now }, { net: "1.1.1.1", kind: "cap", at: now }]
  });
  assert.strictEqual(w.why.length, 5);
  assert.ok(!w.id.includes("1.1"), "no address in the id (it goes in links)");
  assert.strictEqual(W.isNew(w.marks, w.marks), false, "dismissed");
  assert.strictEqual(W.isNew(w.marks.concat("a:3"), w.marks), true, "a new account brings it back");
});
test("watch: a bot with no account at all", () => {
  assert.strictEqual(run({ hits: [{ net: "2.2.2.2", kind: "trap", at: now }] })[0].accounts.length, 0);
});
