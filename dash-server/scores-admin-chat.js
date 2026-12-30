"use strict";
// [2026-12-18] The admins' chat: a small live chat on the admin page for Digits and Kineto, and
// ([2026-12-26]) their helpers, who see what was said from when they were let in (helperFrom: the
// last message before that; what came before stays Digits and Kineto's). scores-server.js checks
// the role before anything here runs. A message (and its picture) is deleted after a day
// ([2026-12-30]), and no more than the last KEEP are kept, in DATA_DIR/admin-chat.json (written to a temporary file and renamed). Live: a client asks
// "anything after message N?" and the answer waits (up to 25 seconds) until there is something.
// [2026-12-28] It keeps how far each of them has read, so unread messages show as a task.
const fs = require("fs");
const path = require("path");

const KEEP = 500, MAX = 1000, WAIT_MAX = 25000, HERE_MS = 45000, TYPING_MS = 6000;
const AGE_MS = 24 * 3600000, PIC_MAX = 450 * 1024; // ([2026-12-30] pictures: JPEG, made small by the page)

function open({ dir, now }) {
  const file = path.join(dir, "admin-chat.json");
  let M = [], seq = 0, helperFrom = null, readFrom = null;
  const read = {}; // account id -> the last message they have had on screen
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(j.m)) { M = j.m.slice(-KEEP); seq = Math.max(Number(j.seq) || 0, M.length ? M[M.length - 1].id : 0); }
    if (j.helperFrom >= 0) helperFrom = Number(j.helperFrom);
    if (j.readFrom >= 0) readFrom = Number(j.readFrom);
    Object.assign(read, j.read);
  } catch (e) { /* no chat yet */ }
  const waiting = new Map(); // a waiting poll's wake-up -> whose it is
  const typing = new Map(); // account id -> { name, at }: who is writing right now
  const seen = new Map(); // account id -> { name, at }: who is looking at the chat

  const picDir = path.join(dir, "admin-chat-img");
  const picFile = (id) => path.join(picDir, Math.floor(Number(id)) + ".jpg");
  // delete what's a day old or past KEEP, and any picture with no message left
  function prune() {
    const had = M.length;
    M = M.filter((x) => now() - x.at < AGE_MS).slice(-KEEP);
    let files = [];
    try { files = fs.readdirSync(picDir); } catch (e) {}
    const keep = new Set(M.filter((x) => x.pic).map((x) => x.id + ".jpg"));
    for (const f of files) if (!keep.has(f)) try { fs.unlinkSync(path.join(picDir, f)); } catch (e) {}
    if (M.length !== had) save();
  }

  function save() {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmp = file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify({ seq, m: M, helperFrom, readFrom, read }));
      fs.renameSync(tmp, file);
    } catch (e) { /* kept in memory still */ }
  }
  if (helperFrom === null) { helperFrom = seq; if (seq) save(); }
  // (nothing said before this was counted is unread)
  if (readFrom === null) { readFrom = seq; if (seq) save(); }
  prune();
  setInterval(prune, 10 * 60000).unref();
  const readTo = (id) => (read[id] === undefined ? readFrom : read[id]);
  function mark(id, upTo) { if (upTo > readTo(id)) { read[id] = upTo; save(); } }
  // what others said that this one hasn't had on screen: { n, last, at }
  function unread(me, helper) {
    const from = Math.max(readTo(me.id), helper ? helperFrom : 0);
    const list = M.filter((x) => x.id > from && x.by !== me.id), end = list[list.length - 1];
    return { n: list.length, last: end ? end.id : 0, at: end ? end.at : 0 };
  }
  const here = () => [...seen.values()].filter((x) => now() - x.at < HERE_MS).map((x) => x.name);
  const since = (after) => M.filter((x) => x.id > after).slice(-200);

  // a message: [code, { message } or { error }]
  function send(me, text, pic) {
    text = String(text == null ? "" : text).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").replace(/\n{3,}/g, "\n\n").trim();
    let jpg = null;
    if (pic) {
      jpg = Buffer.from(String(pic), "base64");
      if (jpg.length > PIC_MAX) return [400, { error: "That picture is too big." }];
      if (jpg.length < 100 || jpg[0] !== 0xff || jpg[1] !== 0xd8 || jpg[2] !== 0xff) return [400, { error: "That isn't a picture that can be sent." }];
    }
    if (!text && !jpg) return [400, { error: "Type something first." }];
    if (Array.from(text).length > MAX) return [400, { error: "A message is up to " + MAX + " characters." }];
    const m = { id: ++seq, at: now(), by: me.id, name: me.name, text, ...(jpg ? { pic: true } : {}) };
    if (jpg) try {
      fs.mkdirSync(picDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(picFile(m.id), jpg, { mode: 0o600 });
    } catch (e) { return [500, { error: "The picture couldn't be saved." }]; }
    M.push(m);
    prune();
    read[me.id] = seq; // (writing here, they're reading it)
    save();
    typing.delete(me.id);
    for (const wake of [...waiting.keys()]) wake();
    return [200, { message: m }];
  }
  // a message's picture, as base64 (a helper: only from when they were let in)
  function pic(id, helper) {
    prune();
    const m = M.find((x) => x.id === Number(id) && x.pic);
    if (!m || (helper && m.id <= helperFrom)) return null;
    try { return fs.readFileSync(picFile(m.id)).toString("base64"); } catch (e) { return null; }
  }
  // [2026-12-28] writing (on) or stopped: the others' waiting polls answer at once
  function type(me, on) {
    if (on) typing.set(me.id, { name: me.name, at: now() });
    else if (!typing.delete(me.id)) return;
    for (const [wake, id] of [...waiting]) if (id !== me.id) wake();
  }
  const writing = (me) => [...typing].filter(([id, x]) => id !== me.id && now() - x.at < TYPING_MS).map(([, x]) => x.name);
  // what came after message `after` (0: the latest ones); waits up to `wait` ms for something new.
  // helper: only from helperFrom on. seen: false while their page is out of sight
  function poll(me, after, wait, helper, seen2) {
    prune();
    seen.set(me.id, { name: me.name, at: now() });
    after = Number(after) || 0;
    if (after > seq) after = 0; // (the chat started over)
    // ("after N" says they have everything up to N)
    if (seen2 !== false) mark(me.id, after);
    if (helper) after = Math.max(after, helperFrom);
    const reply = () => ({ messages: since(after), last: seq, here: here(), typing: writing(me) });
    const first = since(after);
    if (first.length || !wait) return Promise.resolve(reply());
    return new Promise((resolve) => {
      let timer = null;
      const wake = () => { clearTimeout(timer); waiting.delete(wake); resolve(reply()); };
      timer = setTimeout(wake, Math.min(Number(wait) || 0, WAIT_MAX));
      waiting.set(wake, me.id);
    });
  }
  return { send, poll, unread, type, pic };
}

module.exports = { open };
