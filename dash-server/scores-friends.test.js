// [2026-12-23] friend and group chats are gone: without the switch, nothing can be sent or read, and requests still work
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");

test("no chat: friends still work; messages and groups are refused", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dk-nochat-"));
  const names = { 1: "Ann", 2: "Ben" };
  const S = require("./scores-friends").open({ dir, now: () => Date.now(), log: () => {}, notify: () => {}, adminUrl: "", clean: (x) => x,
    nameOf: (id) => names[id] || "", idOfName: (lc) => Number(Object.keys(names).find((k) => names[k].toLowerCase() === lc)) || 0, hasEmail: () => true, roleOf: () => undefined, places: () => [] });
  const call = (method, p, body, id, get) => S.handle(method, p, body, (k) => (get || {})[k], { id, name: names[id] }, () => false);
  assert.strictEqual(call("POST", "/request", { name: "Ben" }, 1)[0], 200);
  assert.strictEqual(call("POST", "/accept", { name: "Ann" }, 2)[0], 200);
  for (const [method, p] of [["POST", "/dm"], ["GET", "/dm"], ["GET", "/group"], ["POST", "/group/new"], ["POST", "/group/send"]]) assert.strictEqual(call(method, p, { name: "Ben", text: "hi" }, 1, { name: "Ben" })[0], 410, method + " " + p);
  const me = call("GET", "/me", {}, 1)[1];
  assert.deepStrictEqual([me.friends.map((f) => [f.name, f.dm, f.unread]), me.groups, me.unread], [[["Ben", false, 0]], [], 0]);
  assert.deepStrictEqual(call("GET", "/poll", {}, 1)[1].dms, []);
  fs.rmSync(dir, { recursive: true, force: true });
});
