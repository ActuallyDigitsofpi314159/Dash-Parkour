"use strict";
// [2026-12-21] DK Code Lab: linking a GitHub account, so a Godot or Unity program can stay on its maker's own GitHub Pages
// (nothing is stored here: the game is just shown from the maker's site).
//
// Why link: an address like https://someone.github.io/game/ could be anyone's. Linking proves the program's maker is
// that GitHub user, and only the linked user's own github.io site can be used. The proof: GitHub shows a person's
// profile bio publicly, so we hand out a short code, the person puts it in their bio, and we read the bio from GitHub's
// public API (no password, no GitHub login through us, nothing GitHub-side to approve). The code can be taken out of the bio again afterwards.
//
// One GitHub name belongs to one account at a time, and an account has one GitHub name.
// Storage: DIR/github.json, { links: { "<account id>": { login, at } }, pending: { "<account id>": { login, code, at } } }.
const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");
const crypto = require("crypto");

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/; // (a GitHub name: up to 39 letters, digits and single inner hyphens)
const PENDING_MS = 60 * 60 * 1000;

// the public profile of a GitHub user: { login, bio }, or null if there is no such user. (api: the API's address, for the tests)
function fetchUser(api, login) {
  return new Promise((ok, no) => {
    let u; try { u = new URL(api.replace(/\/$/, "") + "/users/" + encodeURIComponent(login)); } catch (e) { return no(new Error("bad address")); }
    const r = (u.protocol === "http:" ? http : https).get(u, { timeout: 8000, headers: { "User-Agent": "DK-Code-Lab", Accept: "application/vnd.github+json" } }, (res) => {
      const chunks = []; let n = 0;
      res.on("data", (d) => { n += d.length; if (n > 512 * 1024) { res.destroy(); no(new Error("too big")); } else chunks.push(d); });
      res.on("end", () => {
        if (res.statusCode === 404) return ok(null);
        if (res.statusCode !== 200) return no(new Error("GitHub said " + res.statusCode));
        try { const j = JSON.parse(Buffer.concat(chunks).toString("utf8")); ok({ login: String(j.login || ""), bio: String(j.bio || "") }); } catch (e) { no(e); }
      });
      res.on("error", no);
    });
    r.on("timeout", () => { r.destroy(new Error("timeout")); });
    r.on("error", no);
  });
}

function open(o) {
  const file = path.join(o.dir, "github.json");
  const now = o.now || Date.now;
  const API = o.api || process.env.DK_GITHUB_API || "https://api.github.com";
  let S = { links: {}, pending: {} };
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); S = { links: j.links || {}, pending: j.pending || {} }; } catch (e) {}
  const save = () => {
    fs.mkdirSync(o.dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + ".tmp", JSON.stringify(S), { mode: 0o600 });
    fs.renameSync(file + ".tmp", file);
  };
  const holder = (login) => Object.keys(S.links).find((k) => S.links[k].login.toLowerCase() === login.toLowerCase());
  const live = (id) => { const p = S.pending[id]; if (p && now() - p.at > PENDING_MS) { delete S.pending[id]; return null; } return p || null; };

  return {
    LOGIN,
    // the linked GitHub name of an account, or ""
    login(id) { return S.links[id] ? S.links[id].login : ""; },
    // what the account page shows: the link, or the code being waited on
    status(id) {
      const p = live(id);
      return { login: S.links[id] ? S.links[id].login : "", pending: p ? { login: p.login, code: p.code } : null };
    },
    // is this host (someone.github.io) the linked user's own?
    owns(id, host) { const l = this.login(id); return !!l && String(host).toLowerCase() === l.toLowerCase() + ".github.io"; },
    // a name to link: hands out the code to put in the bio
    start(id, login) {
      login = String(login || "").trim().replace(/^@/, "");
      if (!LOGIN.test(login)) return { error: "That isn't a GitHub name. It is the part after github.com/ on your profile." };
      const h = holder(login);
      if (h && h !== String(id)) return { error: "That GitHub account is already linked to another Code Lab account." };
      const code = "dk-" + crypto.randomBytes(6).toString("hex");
      S.pending[id] = { login, code, at: now() };
      save();
      return { pending: { login, code } };
    },
    // reads the bio from GitHub; links the account if the code is in it
    async check(id) {
      const p = live(id);
      if (!p) return { error: "Start again: press Get my code first." };
      let u;
      try { u = await fetchUser(API, p.login); } catch (e) { return { error: "Couldn't reach GitHub just now. Try again in a minute.", retry: true }; }
      if (!u) return { error: "GitHub has no user called " + p.login + "." };
      if (u.login.toLowerCase() !== p.login.toLowerCase()) return { error: "GitHub answered with a different name. Try again." };
      if (!u.bio.toLowerCase().includes(p.code.toLowerCase())) return { error: "The code isn't in " + u.login + "’s bio yet. Put " + p.code + " in the bio at github.com/settings/profile, save it, then press Check again (GitHub can take a minute).", notYet: true };
      const h = holder(u.login);
      if (h && h !== String(id)) { delete S.pending[id]; save(); return { error: "That GitHub account is already linked to another Code Lab account." }; }
      S.links[id] = { login: u.login, at: now() };
      delete S.pending[id];
      save();
      return { login: u.login };
    },
    unlink(id) { delete S.links[id]; delete S.pending[id]; save(); }
  };
}

module.exports = { open, LOGIN };
