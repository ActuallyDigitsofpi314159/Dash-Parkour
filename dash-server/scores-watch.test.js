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
  const accounts = [acc(1, "a", 9 * DAY, "1.1.1.1"), acc(2, "b", 1000, "1.1.1.1"), acc(3, "c", 9 * DAY, "1.1.1.1"), acc(4, "d", 9 * DAY, "1.1.1.1")];
  const programs = Array.from({ length: 15 }, (_, n) => ({ id: "p" + (n + 1), by: 2, at: now }));
  const [w] = run({
    accounts, programs, banned: [{ name: "gone", ips: [{ ip: "1.1.1.1" }] }],
    votes: { p1: { 1: now, 3: now, 4: now }, p2: { 1: now, 3: now, 4: now } },
    comments: [1, 2, 3].map((by) => ({ by, x: "go visit my cool site right now", at: now })),
    hits: [{ net: "1.1.1.1", kind: "trap", at: now }, { net: "1.1.1.1", kind: "cap", at: now }]
  });
  assert.strictEqual(w.why.length, 5);
  assert.ok(!w.id.includes("1.1"), "no address in the id (it goes in links)");
  assert.strictEqual(W.isNew(w.marks, w.marks), false, "dismissed");
  assert.strictEqual(W.isNew(w.marks.concat("a:9"), w.marks), true, "a new account brings it back");
});
test("watch: a bot with no account at all", () => {
  assert.strictEqual(run({ hits: [{ net: "2.2.2.2", kind: "trap", at: now }] })[0].accounts.length, 0);
});
test("watch: friends at one school are no warning", () => {
  const accounts = [1, 2, 3].map((n) => acc(n, "k" + n, 9 * DAY, "3.3.3.3"));
  assert.deepStrictEqual(run({
    accounts, programs: [{ id: "p", by: 1, at: now }, { id: "q", by: 2, at: now }],
    votes: { p: { 2: now, 3: now }, q: { 1: now, 3: now } },
    comments: [1, 2, 3].map((by) => ({ by, x: "nice program!", at: now })).concat([1, 2].map((by) => ({ by, x: "this is really cool, i love it", at: now })))
  }), []);
});
