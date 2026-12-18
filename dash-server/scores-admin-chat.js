"use strict";
// [2026-12-18] The admins' chat: a small live chat on the admin page for Digits and Kineto only
// (scores-server.js checks the role before anything here runs). The last KEEP messages are kept
// in DATA_DIR/admin-chat.json (written to a temporary file and renamed). Live: a client asks
// "anything after message N?" and the answer waits (up to 25 seconds) until there is something.
const fs = require("fs");
const path = require("path");

const KEEP = 500, MAX = 1000, WAIT_MAX = 25000, HERE_MS = 45000;

function open({ dir, now }) {
  const file = path.join(dir, "admin-chat.json");
  let M = [], seq = 0;
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(j.m)) { M = j.m.slice(-KEEP); seq = Math.max(Number(j.seq) || 0, M.length ? M[M.length - 1].id : 0); }
  } catch (e) { /* no chat yet */ }
  const waiting = new Set();
  const seen = new Map(); // account id -> { name, at }: who is looking at the chat

  function save() {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify({ seq, m: M }));
      fs.renameSync(tmp, file);
    } catch (e) { /* kept in memory still */ }
  }
  const here = () => [...seen.values()].filter((x) => now() - x.at < HERE_MS).map((x) => x.name);
  const since = (after) => M.filter((x) => x.id > after).slice(-200);

  // a message: [code, { message } or { error }]
  function send(me, text) {
    text = String(text == null ? "" : text).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    if (!text) return [400, { error: "Type something first." }];
    if (Array.from(text).length > MAX) return [400, { error: "A message is up to " + MAX + " characters." }];
    const m = { id: ++seq, at: now(), by: me.id, name: me.name, text };
    M.push(m);
    if (M.length > KEEP) M = M.slice(-KEEP);
    save();
    for (const wake of [...waiting]) wake();
    return [200, { message: m }];
  }
  // what came after message `after` (0: the latest ones); waits up to `wait` ms for something new
  function poll(me, after, wait) {
    seen.set(me.id, { name: me.name, at: now() });
    after = Number(after) || 0;
    if (after > seq) after = 0; // (the chat started over)
    const reply = () => ({ messages: since(after), last: seq, here: here() });
    const first = since(after);
    if (first.length || !wait) return Promise.resolve(reply());
    return new Promise((resolve) => {
      let timer = null;
      const wake = () => { clearTimeout(timer); waiting.delete(wake); resolve(reply()); };
      timer = setTimeout(wake, Math.min(Number(wait) || 0, WAIT_MAX));
      waiting.add(wake);
    });
  }
  return { send, poll };
}

module.exports = { open };
