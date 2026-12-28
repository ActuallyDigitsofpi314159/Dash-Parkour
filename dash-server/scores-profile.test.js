"use strict";
// Tests for account profiles, friends news and invites: node --test scores-profile.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dk-profile-test-"));
const ADMIN_KEY = "kineto-test-key-123";
fs.writeFileSync(path.join(DIR, "admins.json"), JSON.stringify([{ name: "kineto", hash: crypto.createHash("sha256").update(ADMIN_KEY).digest("hex") }]));
process.env.DATA_DIR = path.join(DIR, "data");
process.env.ADMINS_FILE = path.join(DIR, "admins.json");
process.env.QUIET = "1";
process.env.DK_TEST_NETS = "1"; // (10.x and 192.168.x skip some sign-up limits, in the tests only)
process.env.SOCIAL_CHAT = "1"; // (chats are off since 2026-12-23: the old ones are still tested with them on)
process.env.PARTY_ADMIN = ""; // (no party server to kick from)
// phone notices go to a stand-in for ntfy, to see what Digits and Kineto would get
const http = require("http");
const NOTES = [];
const NOTE_PORT = 20000 + ((process.pid + 7) % 20000);
fs.writeFileSync(path.join(DIR, "notify.json"), JSON.stringify({ topic: "dk-test-notices", server: "http://127.0.0.1:" + NOTE_PORT }));
const noteServer = http.createServer((req, res) => {
  let s = "";
  req.on("data", (c) => (s += c));
  req.on("end", () => { NOTES.push({ title: req.headers.title, click: req.headers.click, body: s }); res.end("{}"); });
});
const S = require("./scores-server");

let base;
test.before(async () => {
  await new Promise((ok) => noteServer.listen(NOTE_PORT, "127.0.0.1", ok));
  await new Promise((ok) => S.server.listen(0, "127.0.0.1", ok));
  base = "http://127.0.0.1:" + S.server.address().port + "/scores";
});
test.after(() => { S.server.close(); S.admin.close(); noteServer.close(); fs.unwatchFile(process.env.ADMINS_FILE); });

// a request as DKScores.call sends it; raw: a body sent as it is (not as JSON). [2026-12-17]
// Each account comes from an address of its own (as separate people do: Code Lab's limits are
// per address too), unless ip says which.
const ipOfKey = (key) => "10.9." + (crypto.createHash("sha256").update(key).digest()[0]) + "." + (crypto.createHash("sha256").update(key).digest()[1]);
async function call(p, body, key, raw, ip) {
  if (p === "/api/name" && body && !("email" in body)) body = { ...body, email: "tester@example.com", age: true };
  const h = { "Content-Type": "application/json", Origin: "https://digitsandkineto.com" };
  if (key) h["X-DK-Key"] = key;
  if (ip || key) h["CF-Connecting-IP"] = ip || ipOfKey(key);
  const r = await fetch(base + p, body === undefined && raw === undefined ? { headers: h } : { method: "POST", headers: h, body: raw !== undefined ? raw : JSON.stringify(body) });
  const t = await r.text();
  let j;
  try { j = JSON.parse(t); } catch (e) { j = { notJson: t }; }
  return { code: r.status, j };
}
const PW = "test-pass-1234";
// (an account past its first week, unless fresh: a new one gets less room, see NEW_DAYS)
const named = async (name, fresh) => {
  const key = (await call("/api/name", { name, pass: PW }, undefined, undefined, "10.8." + crypto.randomInt(256) + "." + crypto.randomInt(256))).j.key;
  if (!fresh) { const p = Object.values(S.DB.players.list).find((x) => x.lc === name.toLowerCase()); p.at = Date.now() - 30 * 86400000; }
  return key;
};
const rec = (name) => Object.values(S.DB.players.list).find((x) => x.lc === name.toLowerCase());
const see = async (name, key) => (await call("/api/profile?name=" + name, undefined, key)).j.profile;

test("a profile: public things for anyone, the email and settings only for its owner", async () => {
  const a = await named("Prof_Ann");
  await named("Prof_Bob");
  S.DB.play.dash = { p: { [rec("Prof_Ann").id]: { all: 3600000, d: {}, at: 1 } }, dev: {} };
  assert.strictEqual((await see("prof_ann")).online, false);
  await call("/api/social/poll", undefined, a); // (signed in and here)
  const pub = await see("prof_ann");
  assert.strictEqual(pub.name, "Prof_Ann");
  assert.deepStrictEqual(pub.games, [{ key: "dash", game: "DASH Parkour", ms: 3600000 }]);
  assert.strictEqual(pub.recent.key, "dash");
  assert.strictEqual(pub.online, true);
  assert.ok(pub.joined && pub.last);
  assert.ok(!pub.mine && !JSON.stringify(pub).includes("tester@example.com"));
  const own = await see("Prof_Ann", a);
  assert.strictEqual(own.mine.email, "tester@example.com");
  assert.strictEqual((await call("/api/profile?name=nobody_here")).code, 404);
});

test("a game not out yet (Aero 2000 until January 11) is left out of profiles: the next one moves up", async () => {
  await named("Prof_Aero");
  const id = rec("Prof_Aero").id, t = Date.now();
  const put = (g, ms, at) => { S.DB.play[g] = S.DB.play[g] || { p: {}, dev: {} }; S.DB.play[g].p[id] = { all: ms, d: {}, at }; };
  put("aero", 9000000, t); put("dash", 5000000, t - 5000); put("wumpus", 3000000, t - 9000); put("maze", 2000000, t - 7000);
  S.setAeroLive(t + 86400000);
  let pr = await see("prof_aero");
  assert.deepStrictEqual(pr.games.map((g) => g.key), ["dash", "wumpus", "maze"]);
  assert.strictEqual(pr.recent.key, "dash");
  S.setAeroLive(t - 1); // (out now)
  pr = await see("prof_aero");
  assert.deepStrictEqual(pr.games.map((g) => g.key), ["aero", "dash", "wumpus"]);
  assert.strictEqual(pr.recent.key, "aero");
  S.setAeroLive(new Date(2027, 0, 11).getTime());
});

test("badges: only ones the game reported can be shown, and three at most", async () => {
  const a = await named("Prof_Cat");
  assert.strictEqual((await call("/api/profile/settings", { badges: ["pointy"] }, a)).code, 400);
  await call("/api/dash/badges", { got: ["pointy", "nonStop", "hotStuff", "lightwork", "<b>", 7] }, a);
  assert.strictEqual((await call("/api/profile/settings", { badges: ["pointy", "nonStop", "hotStuff", "lightwork"] }, a)).code, 400);
  assert.strictEqual((await call("/api/profile/settings", { badges: ["pointy", "nonStop"] }, a)).code, 200);
  assert.deepStrictEqual((await see("Prof_Cat")).badges, ["pointy", "nonStop"]);
  assert.deepStrictEqual((await see("Prof_Cat", a)).mine.got, ["pointy", "nonStop", "hotStuff", "lightwork"]);
});

test("private: only the name to strangers, everything to friends; banned: only the name to everyone", async () => {
  const a = await named("Prof_Dee"), b = await named("Prof_Eve");
  await call("/api/profile/settings", { private: true }, a);
  assert.deepStrictEqual(await see("Prof_Dee"), { name: "Prof_Dee", private: true });
  assert.deepStrictEqual(await see("Prof_Dee", b), { name: "Prof_Dee", private: true });
  assert.strictEqual((await call("/api/lab/profile?name=Prof_Dee", undefined, b)).j.profile.private, true);
  await call("/api/social/request", { name: "Prof_Eve" }, a);
  await call("/api/social/accept", { name: "Prof_Dee" }, b);
  assert.ok((await see("Prof_Dee", b)).joined);
  rec("Prof_Dee").lock = { until: Date.now() + 3600000, at: Date.now() };
  assert.deepStrictEqual(await see("Prof_Dee", b), { name: "Prof_Dee", banned: true });
});

test("news and invites: friends only; an invite shows until answered", async () => {
  const a = await named("Prof_Fay"), b = await named("Prof_Gus");
  assert.strictEqual((await call("/api/social/invite", { name: "Prof_Gus", game: "dash", code: "ABCD" }, a)).code, 403);
  await call("/api/social/request", { name: "Prof_Gus" }, a);
  assert.deepStrictEqual((await call("/api/social/poll", undefined, b)).j.requests, ["Prof_Fay"]);
  await call("/api/social/accept", { name: "Prof_Fay" }, b);
  await call("/api/social/dm", { name: "Prof_Gus", text: "hello there" }, a);
  assert.strictEqual((await call("/api/social/invite", { name: "Prof_Gus", game: "dash", code: "<x>" }, a)).code, 400);
  assert.strictEqual((await call("/api/social/invite", { name: "Prof_Gus", game: "dash", code: "ABCD" }, a)).code, 200);
  let n = (await call("/api/social/poll", undefined, b)).j;
  assert.strictEqual(n.dms[0].x, "hello there");
  assert.deepStrictEqual([n.invites[0].name, n.invites[0].code], ["Prof_Fay", "ABCD"]);
  await call("/api/social/invite/done", { name: "Prof_Fay" }, b);
  assert.deepStrictEqual((await call("/api/social/poll", undefined, b)).j.invites, []);
});

test("[2026-12-28] online status off: \"Not showing\" on the profile and in friends lists, to everyone but the owner", async () => {
  const a = await named("Prof_Hal"), b = await named("Prof_Ida");
  await call("/api/social/request", { name: "Prof_Ida" }, a);
  await call("/api/social/accept", { name: "Prof_Hal" }, b);
  await call("/api/social/poll", undefined, a); // (Hal is here)
  const friend = async () => (await call("/api/social/me", undefined, b)).j.friends.find((f) => f.name === "Prof_Hal");
  assert.strictEqual((await see("Prof_Hal")).online, true);
  assert.strictEqual((await friend()).online, true);
  assert.strictEqual((await see("Prof_Hal", a)).mine.showOnline, true);
  const r = await call("/api/profile/settings", { showOnline: false }, a);
  assert.strictEqual(r.j.showOnline, false);
  for (const pr of [await see("Prof_Hal"), await see("Prof_Hal", b)]) {
    assert.strictEqual(pr.status, "hidden");
    assert.ok(!("online" in pr) && !("last" in pr));
  }
  const f = await friend();
  assert.ok(f.hideOn && !f.online && !("last" in f));
  const own = await see("Prof_Hal", a);
  assert.strictEqual(own.mine.showOnline, false);
  assert.strictEqual(own.online, true); // (the owner still gets their own)
  assert.strictEqual((await call("/api/profile/settings", { showOnline: true }, a)).j.showOnline, true);
  assert.strictEqual((await see("Prof_Hal")).online, true);
  assert.ok(!rec("Prof_Hal").hideOn);
});
