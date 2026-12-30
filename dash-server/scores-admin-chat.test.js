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

test("admin chat: helpers see what was said from when they were let in", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "achat-"));
  // a chat from before helpers were let in
  fs.writeFileSync(path.join(dir, "admin-chat.json"), JSON.stringify({ seq: 2, m: [{ id: 1, at: 1, by: 1, name: "Digitsofpi", text: "old one" }, { id: 2, at: 2, by: 2, name: "Kineto", text: "old two" }] }));
  const C = open({ dir, now: () => 1000 });
  const a = { id: 1, name: "Digitsofpi" }, h = { id: 3, name: "Help_Er" };
  assert.strictEqual(C.send(h, "hi all")[0], 200);
  assert.deepStrictEqual((await C.poll(h, 0, 0, true)).messages.map((m) => m.text), ["hi all"]);
  assert.deepStrictEqual((await C.poll(a, 0, 0)).messages.map((m) => m.text), ["old one", "old two", "hi all"]);
  // (asking from before it doesn't help)
  assert.deepStrictEqual((await C.poll(h, 1, 0, true)).messages.map((m) => m.text), ["hi all"]);
  // kept across a restart
  const C2 = open({ dir, now: () => 1000 });
  assert.deepStrictEqual((await C2.poll(h, 0, 0, true)).messages.map((m) => m.text), ["hi all"]);
  // a chat that starts with helpers in it: all of it
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "achat-"));
  const C3 = open({ dir: dir2, now: () => 1000 });
  C3.send(a, "first");
  assert.deepStrictEqual((await C3.poll(h, 0, 0, true)).messages.map((m) => m.text), ["first"]);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(dir2, { recursive: true, force: true });
});

test("admin chat: what others said is unread until you've had it on screen", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "achat-"));
  const C = open({ dir, now: () => 5000 });
  const a = { id: 1, name: "Digitsofpi" }, k = { id: 2, name: "Kineto" };
  C.send(a, "one");
  C.send(a, "two");
  assert.strictEqual(C.unread(a).n, 0, "your own never is");
  assert.strictEqual(C.unread(k).n, 2);
  const r = await C.poll(k, 0, 0);
  assert.strictEqual(C.unread(k).n, 2, "sent, but not yet said to have arrived");
  await C.poll(k, r.last, 0, false, false);
  assert.strictEqual(C.unread(k).n, 2, "their page was out of sight");
  await C.poll(k, r.last, 0);
  assert.strictEqual(C.unread(k).n, 0);
  C.send(a, "three");
  assert.strictEqual(open({ dir, now: () => 5000 }).unread(k).n, 1, "kept across a restart");
});

test("admin chat: the others see who is typing, until they send, stop or go quiet", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "achat-"));
  let t = 1000;
  const C = open({ dir, now: () => t });
  const a = { id: 1, name: "Digitsofpi" }, k = { id: 2, name: "Kineto" };
  const waiting = C.poll(k, 0, 5000);
  setTimeout(() => C.type(a, true), 20);
  assert.deepStrictEqual((await waiting).typing, ["Digitsofpi"], "a waiting poll answers at once");
  assert.deepStrictEqual((await C.poll(a, 0, 0)).typing, [], "not your own");
  C.type(a, false);
  assert.deepStrictEqual((await C.poll(k, 0, 0)).typing, []);
  C.type(a, true);
  C.send(a, "done");
  assert.deepStrictEqual((await C.poll(k, 0, 0)).typing, []);
  C.type(a, true);
  t += 7000;
  assert.deepStrictEqual((await C.poll(k, 0, 0)).typing, []);
});

test("admin chat: pictures, kept with the last 500 messages", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "achat-"));
  let t = 1000;
  const C = open({ dir, now: () => t });
  const a = { id: 1, name: "Digitsofpi" };
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(200)]).toString("base64");
  assert.strictEqual(C.send(a, "", Buffer.from("<svg>".repeat(40)).toString("base64"))[0], 400);
  assert.strictEqual(C.send(a, "", Buffer.alloc(600 * 1024).toString("base64"))[0], 400);
  const [code, { message }] = C.send(a, "", jpg);
  assert.strictEqual(code, 200);
  assert.strictEqual(C.pic(message.id, false), jpg);
  assert.strictEqual(C.pic("../../etc", false), null);
  t += 7 * 86400000; // age alone deletes nothing
  assert.strictEqual(C.pic(message.id, false), jpg);
  for (let n = 0; n < 500; n++) C.send(a, "n" + n);
  assert.strictEqual(C.pic(message.id, false), null);
  assert.deepStrictEqual(fs.readdirSync(path.join(dir, "admin-chat-img")), []);
});
