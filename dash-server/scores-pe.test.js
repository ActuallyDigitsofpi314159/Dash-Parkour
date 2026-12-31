"use strict";
// The Platformer Engine's shared games: who can change what, and what gets stored.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const PE = require("./scores-pe");

const game = (extra) => ({ map: [["--@--p", "rrrrrr"]], signs: [], bgs: ["classic"], ...extra });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pe-"));
  const names = { 1: "Ann", 2: "Bo", 3: "Cy", 4: "Di" };
  const pe = PE.open({ dir, now: () => Date.now(), body: async (req) => req.body, over: () => false, nameOf: (id) => names[id] || "", shut: (id) => id === 9 });
  const call = async (method, a, body, id, role) => {
    let out;
    const url = new URL("http://x/api/pe/" + a);
    await pe.handle({ method, body }, {}, url, url.pathname, { me: id ? { id } : null, role: role || "", ip: "1", ok: (o) => (out = { code: 200, ...o }), fail: (code, error) => (out = { code, error }) });
    return out;
  };
  return { call, names, dir };
}

test("only the owner changes a shared game; anyone plays it", async () => {
  const { call } = setup();
  assert.equal((await call("POST", "publish", { local: "abcdef123", name: "Mine", game: game() })).code, 401);
  const { id } = await call("POST", "publish", { local: "abcdef123", name: "Mine", game: game() }, 1);
  assert.equal((await call("GET", "game?id=" + id)).code, 200);
  await call("POST", "unpublish", { local: "abcdef123" }, 2); // someone else's same local id
  assert.equal((await call("GET", "list")).games.length, 1);
  assert.equal((await call("POST", "remove", { id }, 2)).code, 403);
  await call("POST", "unpublish", { local: "abcdef123" }, 1);
  assert.equal((await call("GET", "list")).games.length, 0);
});

test("hostile input is refused or stripped", async () => {
  const { call } = setup();
  for (const bad of [null, {}, { map: [] }, { map: [[1]] }, { map: [["x".repeat(301)]] }, { map: Array(31).fill(["-"]) }, { map: [Array(200).fill("-".repeat(300))] }]) {
    assert.equal((await call("POST", "publish", { local: "abcdef123", game: bad }, 1)).code, 400);
  }
  const { id } = await call("POST", "publish", { local: "abcdef123", name: "a\u202eb", game: game({ junk: "x", bgs: ["<img>"], signs: [{ sText: "y".repeat(999), level: 99 }] }) }, 1);
  const got = (await call("GET", "game?id=" + id)).game;
  assert.deepEqual(Object.keys(got), ["map", "signs", "bgs"]);
  assert.equal(got.bgs[0], "classic");
  assert.equal(got.signs[0].sText.length, 160);
  assert.equal(got.signs[0].level, 0);
  assert.equal((await call("GET", "list")).games[0].name, "ab");
  assert.equal((await call("GET", "game?id=__proto__")).code, 404);
  assert.equal((await call("POST", "report", { id: "constructor" }, 2)).code, 404);
});

test("limits, reports and deleted accounts", async () => {
  const { call, names } = setup();
  for (let i = 0; i < 12; i++) assert.equal((await call("POST", "publish", { local: "local000" + i, game: game() }, 1)).code, 200);
  assert.equal((await call("POST", "publish", { local: "local0099", game: game() }, 1)).code, 400);
  const id = (await call("GET", "list")).games[0].id;
  for (const who of [2, 2, 3]) await call("POST", "report", { id }, who);
  assert.equal((await call("GET", "list")).games.length, 12);
  await call("POST", "report", { id }, 4);
  assert.equal((await call("GET", "list")).games.length, 11);
  assert.equal((await call("GET", "game?id=" + id)).code, 404);
  delete names[1];
  assert.equal((await call("GET", "list")).games.length, 0);
});

test("a held game is hidden from players until staff show it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pe-"));
  const pe = PE.open({ dir, now: () => Date.now(), body: async (req) => req.body, over: () => false, nameOf: () => "Ann", shut: () => false });
  const call = async (method, a, body, id, role) => {
    let out;
    const url = new URL("http://x/api/pe/" + a);
    await pe.handle({ method, body }, {}, url, url.pathname, { me: id ? { id } : null, role: role || "", ip: "1", ok: (o) => (out = { code: 200, ...o }), fail: (code, error) => (out = { code, error }) });
    return out;
  };
  const share = () => call("POST", "publish", { local: "abcdef123", name: "Mine", game: game() }, 1);
  const { id } = await share();
  pe.hold(id);
  assert.equal((await call("GET", "list")).games.length, 0);
  assert.equal((await call("GET", "game?id=" + id)).code, 404);
  assert.equal((await call("GET", "list", null, 2, "helper")).games[0].held, true);
  await call("POST", "unpublish", { local: "abcdef123" }, 1);
  await share(); // sharing it again doesn't undo the hold
  assert.equal((await call("GET", "list")).games.length, 0);
  assert.equal((await call("POST", "show", { id }, 1)).code, 403);
  await call("POST", "show", { id }, 2, "helper");
  assert.equal((await call("GET", "list")).games.length, 1);
});

// [2026-12-30] sharing again doesn't get around reports or a hold, and new accounts can't hide a game
test("reports and holds can't be dodged, and new accounts' reports don't hide a game", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pe-"));
  const told = [];
  const opts = { dir, now: () => Date.now(), body: async (req) => req.body, over: () => false, nameOf: (id) => "P" + id, shut: () => false, voice: (id) => (id >= 50 ? "" : id === 5 ? "p4" : "p" + id), told: (id) => told.push(id) };
  let pe = PE.open(opts);
  const call = async (method, a, body, id, role) => {
    let out;
    const url = new URL("http://x/api/pe/" + a);
    await pe.handle({ method, body }, {}, url, url.pathname, { me: id ? { id } : null, role: role || "", ip: "1", ok: (o) => (out = { code: 200, ...o }), fail: (code, error) => (out = { code, error }) });
    return out;
  };
  const share = (local) => call("POST", "publish", { local, name: "Mine", game: game() }, 1);
  const count = async () => (await call("GET", "list")).games.length;
  const { id } = await share("abcdef123");
  for (const who of [50, 51, 52, 53]) await call("POST", "report", { id }, who);
  assert.equal(await count(), 1); // new accounts
  for (const who of [3, 4, 5]) await call("POST", "report", { id }, who);
  assert.equal(await count(), 1); // (4 and 5 are one device)
  await call("POST", "unpublish", { local: "abcdef123" }, 1);
  await share("abcdef123");
  await call("POST", "report", { id }, 6); // the earlier reports still count
  assert.equal(await count(), 0);
  assert.deepEqual(told, [id]);
  assert.equal((await share("another99")).code, 403);
  await call("POST", "unpublish", { local: "abcdef123" }, 1);
  assert.equal((await share("another99")).code, 403);
  pe = PE.open(opts); // after a restart too
  assert.equal((await share("another99")).code, 403);
  assert.equal((await share("abcdef123")).code, 200);
  assert.equal(await count(), 0);
  await call("POST", "remove", { id }, 2, "helper");
  assert.equal((await share("another99")).code, 200);
  assert.equal(await count(), 1);
});

test("a bad word can't be split over several signs", async () => {
  const { call } = setup();
  const sign = (sText, c, r) => ({ level: 0, sx: c * 35, sy: r * 35, sText });
  const stored = async (signs, n) => {
    const { id } = await call("POST", "publish", { local: "signtest0" + n, game: game({ signs }) }, 1);
    return (await call("GET", "game?id=" + id)).game.signs.map((s) => s.sText);
  };
  assert.deepEqual(await stored([sign("f", 1, 0), sign("u", 3, 0), sign("c", 5, 0), sign("k", 7, 0)], 1), ["###", "###", "###", "###"]);
  assert.deepEqual(await stored([sign("fu", 2, 0), sign("ck", 2, 4)], 2), ["###", "###"]);
  const fine = ["this", "hit", "Welcome to level two", "go", "up"];
  assert.deepEqual(await stored(fine.map((t, i) => sign(t, i * 2, 0)), 3), fine);
});

test("likes: one each, never your own, and they rank the lists", async () => {
  const { call } = setup();
  const a = (await call("POST", "publish", { local: "aaaaaaa1", name: "Old", game: game() }, 1)).id;
  await new Promise((r) => setTimeout(r, 5));
  const b = (await call("POST", "publish", { local: "bbbbbbb1", name: "New", game: game() }, 1)).id;
  assert.equal((await call("POST", "like", { id: a, on: true })).code, 401);
  assert.equal((await call("POST", "like", { id: a, on: true }, 1)).code, 400);
  assert.equal((await call("POST", "like", { id: "constructor", on: true }, 2)).code, 404);
  for (const who of [2, 2, 3]) await call("POST", "like", { id: a, on: true }, who);
  const names = async (sort) => (await call("GET", "list?sort=" + sort)).games.map((g) => g.name);
  assert.deepEqual(await names("recent"), ["New", "Old"]);
  assert.deepEqual(await names("top"), ["Old", "New"]);
  assert.deepEqual(await names("trending"), ["Old", "New"]);
  const first = (await call("GET", "list?sort=top", null, 2)).games[0];
  assert.equal(first.likes, 2);
  assert.equal(first.liked, true);
  assert.deepEqual(first.thumb, { rows: ["--@--p", "rrrrrr"], bg: "classic" });
  await call("POST", "unpublish", { local: "aaaaaaa1" }, 1);
  await call("POST", "publish", { local: "aaaaaaa1", name: "Old", game: game() }, 1);
  assert.equal((await call("GET", "list?sort=top")).games[0].likes, 2);
  assert.equal((await call("POST", "like", { id: a, on: false }, 2)).likes, 1);
  assert.ok(b);
});

test("a report keeps its reason, which only staff see", async () => {
  const { call } = setup();
  const { id } = await call("POST", "publish", { local: "abcdef123", name: "Mine", game: game() }, 1);
  await call("POST", "report", { id, why: "stolen" }, 2);
  await call("POST", "report", { id, why: "<script>" }, 3);
  await call("POST", "report", { id, why: "words" }, 3);
  assert.equal((await call("GET", "list", null, 2)).games[0].why, undefined);
  const seen = (await call("GET", "list", null, 4, "dev")).games[0];
  assert.equal(seen.reports, 2);
  assert.deepEqual(seen.why, { stolen: 1, words: 1 });
  await call("POST", "show", { id }, 4, "dev");
  assert.equal((await call("GET", "list", null, 4, "dev")).games[0].reports, undefined);
});
