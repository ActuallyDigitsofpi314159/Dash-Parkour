"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { open } = require("./scores-admin-chat");

test("admin chat: send, live wait, kept across a restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "achat-"));
  let t = 1000;
  const C = open({ dir, now: () => t });
  const a = { id: 1, name: "Digitsofpi" }, k = { id: 2, name: "Kineto" };
  assert.strictEqual(C.send(a, "   ")[0], 400);
  assert.strictEqual(C.send(a, "x".repeat(1001))[0], 400);
  assert.strictEqual(C.send(a, "hi Kineto")[0], 200);
  let r = await C.poll(k, 0, 0);
  assert.deepStrictEqual(r.messages.map((m) => m.text), ["hi Kineto"]);
  assert.ok(r.here.includes("Kineto"));
  // a waiting poll wakes when a message comes
  const waiting = C.poll(k, r.last, 5000);
  setTimeout(() => C.send(a, "ping"), 20);
  r = await waiting;
  assert.deepStrictEqual(r.messages.map((m) => m.text), ["ping"]);
  // nothing new: answers empty after the wait
  r = await C.poll(k, r.last, 30);
  assert.deepStrictEqual(r.messages, []);
  // kept
  const C2 = open({ dir, now: () => t });
  assert.deepStrictEqual((await C2.poll(a, 0, 0)).messages.map((m) => m.text), ["hi Kineto", "ping"]);
  assert.strictEqual(C2.send(a, "again")[1].message.id, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});
