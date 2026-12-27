"use strict";
// [2026-12-16] The chat filter on the server, for DK Code Lab's titles, descriptions and
// (later) comments: the browser's filter (DigitsAndKineto assets/dk-multiplayer.js, "CHAT AND
// NAME FILTER" and hidePrivate) runs only in the browser, so anyone can get around it. Bad
// words, links and personal info come back as ###, as in chat; nothing is rejected.
// Never run on program source.
// This is a copy of dk-multiplayer.js's built-in list and its matching (txtBuiltin) and of
// hidePrivate, kept the same so chat and Code Lab hide the same things: change both together.
// (Code Lab Phase 5 adds the "obscenity" library's English word list here too, copied in: no
// packages on the Pi.)

// The built-in list, in ROT13 (every letter moved 13 places) so the words don't show up as
// plain text. A "*" before or after a word lets it be part of a longer word on that side;
// without it only the whole word counts. Look-alike letters (0 for o, $ for s...), repeated
// letters, dots or dashes inside a word and spaced-out letters are all caught.
const TXT_LIST = "*shpx*,shx*,shd*,cuhpx*,cuhx*,spx*,sphx*,sxvat,sxa,sxva,sx,spxvat,rssvat,zbgures*,zbsb,fgsh," +
  "tgsb,jgs,yzsnb,bzst,szy,*fuvg*,fug,fuvgr,ohyyfuvg*,*ovgpu*,ovngpu*,ovpu,ovgpurf,phag*," +
  "*gjng*,*jnax*,*wvmm*,*qvyqb*,*cbea*,*avttre*,*avttn*,*snttbg*,*juber*,*fyhg*,nff,nmm,nefr," +
  "qhzonff*,wnpxnff*,sngnff*,fznegnff*,onqnff*,nffubyr*,nefrubyr*,nffung*,nffjvcr*,nffpybja*," +
  "xvffnff,qnza,qnzarq,qnzzvg,qnzavg,tbqqnza*,tbqqnz,uryy,uryyn,penc,penccl,cvff*,obyybpxf,ohttre," +
  "cevpx,cevpxf,qvpx,qvpxf,qvpxurnq*,qvpxsnpr*,qvpxjnq*,pbpx,pbpxf,pbpxfhpx*,onfgneq*,qbhpur*," +
  "wrexbss,wrex bss,wnpx bss,chffl,chffvrf,obbo,obbof,obbovrf,obbol,gvg,gvgf,gvggl,gvggvrf,avccyr*," +
  "cravf*,intvan*,nahf,nany,pyvg,pyvgbevf,phz,phzf,phzzvat,phzfubg*,pernzcvr*,betnfz*,rerpgvba," +
  "obare,obaref,frzra,ubeal,uragnv,zvys,gubg,gubgf,ubr,ubrf,fxnax*,fynt,fyntf,oybjwbo*,unaqwbo*," +
  "evzwbo*,qrrcguebng*,ohggcyht*,ohggubyr*,znfgheong*,snc,snccvat,kkk,afsj,baylsnaf,cbeauho,ahqr," +
  "ahqrf,frkl,frk,frkgvat,frkg,encr,encrf,encrq,encvat,encvfg*,zbyrfg*,crqb,crqbf,crqbcuvyr*,cnrqb," +
  "cnrqbcuvyr*,vaprfg,avt,avtf,avttnu,arteb,puvax,puvaxf,tbbx,tbbxf,fcvp,fcvpf,jrgonpx*,xvxr,xvxrf," +
  "ornare*,pbba,pbbaf,gbjryurnq*,enturnq*,cnxv,cnxvf,snt,sntf,sntbg*,snttl,qlxr,qlxrf,genaal," +
  "genaavrf,ubzb,ubzbf,yrfob,yrfobf,furznyr*,ergneq*,gneq,gneqf,fcnm,fcnfgvp,zbat,anmv,anmvf,urvy," +
  "fvrt urvy,uvgyre,xxx,juvgr cbjre,xlf,xvyy lbhefrys,xvyy hefrys,xvyy he frys,xvyylbhefrys," +
  "arpx lbhefrys";
const TXT_LOOK = { a: "a4@", b: "b8", e: "e3", g: "g9", i: "i1!l|", l: "l1i|!", o: "o0", s: "s5$", t: "t7+", z: "z2s" };
const TXT_HOMO = { "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "х": "x", "у": "y", "і": "i", "к": "k", "м": "m", "т": "t", "в": "b", "н": "h", "ѕ": "s", "ј": "j", "ο": "o", "α": "a", "ι": "i", "κ": "k", "ν": "v", "ρ": "p", "τ": "t", "ß": "ss" };
const rot13 = (s) => s.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97));
// each word as a pattern over the simplified text (TXT_RX), and its bare form for words split
// by spaces (TXT_RXS)
const TXT_RX = [], TXT_RXS = [];
for (let word of rot13(TXT_LIST).split(",")) {
  const pre = word.charAt(0) === "*", post = word.charAt(word.length - 1) === "*";
  word = word.replace(/\*/g, "");
  if (!word) continue;
  let core = "";
  const letters = word.replace(/ /g, "").length;
  for (let i = 0; i < word.length; i++) {
    const c = word.charAt(i);
    if (c === " ") { core += " *"; continue; }
    const cls = (TXT_LOOK[c] || c).replace(/[\\\]\[^$.|?*+()\-]/g, "\\$&");
    // (a doubled letter ("ass") must stay doubled in short words, so "as" is fine)
    if (word.charAt(i + 1) === c) { core += "[" + cls + "]" + (letters <= 4 ? "{2,}" : "+"); i++; }
    else core += "[" + cls + "]+";
  }
  TXT_RX.push(new RegExp("(^| )(" + (pre ? "[^ ]*?" : "") + core + (post ? "[^ ]*" : "") + ")" + (post ? "" : "(?= |$)"), "g"));
  TXT_RXS.push(letters >= 4 ? { rx: new RegExp(core, "g"), pre, post } : null);
}
// a simplified copy of the text: lower case, look-alike letters undone, separators inside
// words dropped; map[] points back into the original
// [2026-12-27] the server does one thing at a time, so checking text must never take long:
// MOST is the most that is checked (every text box allows less), and a "word" longer than
// WORD (nothing real is) is checked in pieces. A pattern also starts only where a word starts.
const MOST = 12000, WORD = 200;
function pieces(V) {
  let s = "", n = 0;
  const map = [];
  for (let i = 0; i < V.s.length; i++) {
    const c = V.s.charAt(i);
    if (c === " ") n = 0;
    else if (++n > WORD) { s += " "; map.push(V.map[i]); n = 1; }
    s += c; map.push(V.map[i]);
  }
  return { s, map };
}
function plainOf(s) {
  let plain = "";
  const map = [];
  for (let i = 0; i < s.length; i++) {
    let ch = s.charAt(i).toLowerCase();
    if (TXT_HOMO[ch]) ch = TXT_HOMO[ch].charAt(0);
    else if (ch > "\u007f") ch = ch.normalize("NFD").charAt(0); // (e with an accent -> e)
    const last = plain.charAt(plain.length - 1);
    if (/[a-z0-9@$!|+]/.test(ch)) { plain += ch; map.push(i); }
    else if (/[.\-_*,'"`~^=:;]/.test(ch) && last && last !== " ") continue; // ("f.u.c.k")
    else if (last !== " ") { plain += " "; map.push(i); }
  }
  return { s: plain, map };
}
// "f u c k": runs of 3+ single letters are joined into one word
function joinedOf(P) {
  const parts = P.s.split(" "), map = [];
  let s = "", at = 0;
  for (let k = 0; k < parts.length; k++) {
    const single = parts[k].length === 1;
    const run = single && ((k + 2 < parts.length && parts[k + 1].length === 1 && parts[k + 2].length === 1) || (k > 0 && parts[k - 1].length === 1 && ((k + 1 < parts.length && parts[k + 1].length === 1) || (k > 1 && parts[k - 2].length === 1))));
    const nextRun = k + 1 < parts.length && parts[k + 1].length === 1 && single && run;
    for (let q = 0; q < parts[k].length; q++) { s += parts[k].charAt(q); map.push(P.map[at + q]); }
    at += parts[k].length;
    if (k < parts.length - 1) {
      if (!nextRun) { s += " "; map.push(P.map[at]); }
      at++;
    }
  }
  return { s, map };
}
// [2026-12-25] "Fonts": letters typed as look-alike characters (\ud835\udc1b\ud835\udc28\ud835\udc25\ud835\udc1d, \ud835\udcfc\ud835\udcec\ud835\udcfb\ud835\udcf2\ud835\udcf9\ud835\udcfd, \uff57\uff49\uff44\uff45, \u24d2\u24d8\u24e1\u24d2\u24db\u24d4\u24d3, s\u1d0d\u1d00\u029f\u029f \u1d04\u1d00\u1d18s,
// \ud83c\uddeb\ud83c\uddf1\ud83c\udde6\ud83c\uddec letters, s\u0336t\u0336r\u0336u\u0336c\u0336k\u0336 letters, upside-down text...) got past the checks below, which only knew plain
// letters. Now each character is first turned into the plain letters it stands for (foldChar), the
// checks run on that, and what they find is hidden in the text as typed (each of its characters as #,
// one # per UTF-16 unit, so the text keeps its length). Upside-down text is also read turned round.
// (The same as txtFold in dk-multiplayer.js: change both together.)
const SMALL_CAPS = { "\u1d00": "a", "\u0299": "b", "\u1d04": "c", "\u1d05": "d", "\u1d07": "e", "\ua730": "f", "\u0262": "g", "\u029c": "h", "\u026a": "i", "\u1d0a": "j", "\u1d0b": "k", "\u029f": "l", "\u1d0d": "m", "\u0274": "n", "\u1d0f": "o", "\u1d18": "p", "\u01eb": "q", "\u0280": "r", "\ua731": "s", "\u1d1b": "t", "\u1d1c": "u", "\u1d20": "v", "\u1d21": "w", "\u028f": "y", "\u1d22": "z" };
// upside-down letters, and (read turned round) the plain letters that are another one upside down
const FLIP = { "\u0250": "a", "\u0254": "c", "\u01dd": "e", "\u025f": "f", "\u0183": "g", "\u1d77": "g", "\u0265": "h", "\u0131": "i", "\u1d09": "i", "\u027e": "j", "\u029e": "k", "\u05df": "l", "\u026f": "m", "\u0279": "r", "\u0287": "t", "\u028c": "v", "\u028d": "w", "\u028e": "y" };
const FLIP_PLAIN = { b: "q", q: "b", d: "p", p: "d", n: "u", u: "n" };
const INVISIBLE = /^[\u00ad\u034f\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0]$/;
const MARKS = /\p{M}+/gu;
function foldChar(ch) {
  if (ch < "\u0080") return ch;
  const cp = ch.codePointAt(0);
  if (cp >= 0x1f1e6 && cp <= 0x1f1ff) return String.fromCharCode(97 + cp - 0x1f1e6); // \ud83c\udde6 (flag letters)
  if (cp >= 0x1f150 && cp <= 0x1f169) return String.fromCharCode(97 + cp - 0x1f150); // \ud83c\udd50
  if (cp >= 0x1f170 && cp <= 0x1f189) return String.fromCharCode(97 + cp - 0x1f170); // \ud83c\udd70
  if (INVISIBLE.test(ch)) return "";
  const low = ch.toLowerCase();
  if (SMALL_CAPS[low]) return SMALL_CAPS[low];
  // NFKD: \ud835\udc1b -> b, \uff57 -> w, \u24d2 -> c, \u00e9 -> e + its accent; then the accents and other marks go
  return low.normalize("NFKD").replace(MARKS, "");
}
// the text as plain letters: text, and owner[j] = which character (of chars) text[j] came from
function foldRun(chars, order, turn) {
  let text = "";
  const owner = [];
  for (const k of order) {
    let ch = chars[k];
    if (turn) { const low = ch.toLowerCase(); ch = FLIP[low] || FLIP_PLAIN[low] || ch; }
    const f = foldChar(ch);
    for (let q = 0; q < f.length; q++) { text += f.charAt(q); owner.push(k); }
  }
  return { text, owner };
}
// the bad words as ###, in any of those fonts
function words(s) {
  s = String(s == null ? "" : s).slice(0, MOST);
  if (!s) return s;
  const chars = Array.from(s); // (whole characters: \ud835\udc1b is two UTF-16 units)
  const hit = new Array(chars.length).fill(false);
  const mark = (R) => {
    const r = wordsPlain(R.text);
    for (let j = 0; j < r.length; j++) if (r.charAt(j) === "#" && R.text.charAt(j) !== "#") hit[R.owner[j]] = true;
  };
  const order = chars.map((c, k) => k);
  mark(foldRun(chars, order, false));
  if (chars.some((c) => FLIP[c.toLowerCase()])) mark(foldRun(chars, order.slice().reverse(), true));
  if (!hit.includes(true)) return s;
  return chars.map((c, k) => (hit[k] && /\S/.test(c) ? "#".repeat(c.length) : c)).join("");
}
// [2026-12-25] letters the checks above still can't read: look-alikes from other alphabets (\u13df\u13bb\u13ac\u13a1\u13be\u13e6\u13ac\u13ac, \u13de, \ua4ee...)
// or a word mixing English letters with Russian or Greek ones. Not hidden: a moderator is asked to look.
const ODD = /[\u0250-\u02af\u02b0-\u02ff\u1d00-\u1dbf\u13a0-\u13ff\uab70-\uabbf\u1400-\u167f\u16a0-\u16ff\u2c60-\u2c7f\ua4d0-\ua4ff\ua720-\ua7ff\uab30-\uab6f\u{10780}-\u{107bf}\u{1df00}-\u{1dfff}]/u;
function oddLetters(s) {
  s = String(s == null ? "" : s);
  if (!s || /^[\x00-\x7f]*$/.test(s)) return false;
  const chars = Array.from(s);
  const R = foldRun(chars, chars.map((c, k) => k), false);
  const left = Array.from(R.text).filter((c) => !FLIP[c]).join(""); // (upside-down text is read: see words)
  if (ODD.test(left)) return true;
  return left.split(/[^\p{L}]+/u).some((w) => w.length >= 3 && /[a-z]/i.test(w) && /[\u0370-\u03ff\u0400-\u052f]/.test(w));
}

// the bad words as ### in plain letters (txtBuiltin in dk-multiplayer.js)
// [2026-12-19] "he'll" is "hell" with the apostrophe taken out (that's how "f.u.c.k" is caught), and it hashed the
// "he'll" in "he'll be there" (and the word after it, as "hell a" is "hella"). A contraction is put aside as plain
// letters while the rest is checked, and put back after.
const CONTRACTION = /\bhe['\u2019]ll\b/gi;
function wordsPlain(s) {
  s = String(s == null ? "" : s);
  const mask = [];
  CONTRACTION.lastIndex = 0;
  const t = s.replace(CONTRACTION, (m, at) => { mask.push([at, m.length]); return "z".repeat(m.length); });
  if (mask.length) {
    const r = wordsPlain(t).split("");
    for (const [at, n] of mask) for (let j = at; j < at + n; j++) r[j] = s.charAt(j);
    return r.join("");
  }
  const out = s.split("");
  const P = plainOf(s);
  for (const V of [pieces(P), pieces(joinedOf(P))]) {
    for (const rx of TXT_RX) {
      rx.lastIndex = 0;
      let m;
      while ((m = rx.exec(V.s)) !== null) {
        const start = m.index + m[1].length, end = start + m[2].length - 1;
        if (m[2].length === 0) { rx.lastIndex++; continue; }
        for (let j = V.map[start]; j <= V.map[end]; j++) if (/\S/.test(out[j])) out[j] = "#";
        if (rx.lastIndex <= m.index) rx.lastIndex = m.index + 1;
      }
    }
  }
  // a word split up by spaces ("fu ck"): the text with the spaces taken out. It only counts
  // when the word starts where a typed word starts and runs across a space ("this hit" is fine).
  let Q = "";
  const qmap = [], qstart = [];
  let run = 0;
  for (let c = 0; c < P.s.length; c++) {
    if (P.s.charAt(c) === " ") continue;
    if (++run > WORD) { Q += " "; qmap.push(P.map[c]); qstart.push(true); run = 1; }
    qstart.push(c === 0 || P.s.charAt(c - 1) === " ");
    Q += P.s.charAt(c);
    qmap.push(P.map[c]);
  }
  for (const S of TXT_RXS) {
    if (!S) continue;
    S.rx.lastIndex = 0;
    let m;
    while ((m = S.rx.exec(Q)) !== null) {
      const a = m.index, b = a + m[0].length - 1;
      let spans = false;
      for (let q = a + 1; q <= b; q++) if (qstart[q]) spans = true;
      // [2026-12-17] it ends where a typed word ends, or a short ending runs on ("fu cking"):
      // "who really" had "whore" run on into "ally"
      let e = b + 1;
      while (e < Q.length && !qstart[e]) e++;
      const endsOk = e === b + 1 || (S.post && /^(s|es|er|ers|ed|ing|in|y)$/.test(Q.slice(b + 1, e)));
      if (spans && qstart[a] && endsOk) for (let j = qmap[a]; j <= qmap[b]; j++) if (/\S/.test(out[j])) out[j] = "#";
      S.rx.lastIndex = a + 1;
    }
  }
  return out.join("");
}

// links and personal info as ### (hidePrivate in dk-multiplayer.js): web addresses and
// "something dot com", emails, phone numbers, @handles, street addresses, and the names of
// apps people use to move a chat somewhere else
const PRIVATE = [
  /\b(?:https?:\/\/|www\.)\S+/gi,
  /\b[\w.+-]+\s*(?:@|\(at\)|\[at\]|\s+at\s+)\s*[\w-]+\s*(?:\.|\(dot\)|\[dot\]|\s+dot\s+)\s*[a-z]{2,}\b/gi,
  /\b[a-z0-9-]{2,}(?:\.|\s*\(dot\)\s*|\s*\[dot\]\s*|\s+dot\s+)(?:com|net|org|gg|io|co|me|tv|app|xyz|ly|us|uk|ca|link|site|online|info|be|gl|to|live|fun)\b(?:\/\S*)?/gi,
  /(?:\+?\d[\s().-]*){10,}/g,
  /\(?\b\d{3}\)?[\s.-]+\d{3}[\s.-]+\d{4}\b/g,
  /\b\d{3}[\s.-]\d{4}\b/g,
  /(^|\s)@[a-z0-9_.]{3,}/gi, // (an @name of a real account stays: see clean's keep)
  /\b\d{1,6}\s+(?:[a-z]+\s+){1,2}(?:street|avenue|ave|road|rd|drive|lane|ln|court|boulevard|blvd|circle|parkway|pkwy|highway|hwy|terrace)\b\.?/gi,
  /\b(?:discord|snapchat|snap chat|instagram|tiktok|tik tok|whatsapp|whats app|telegram|kik|facebook|messenger)\b/gi
];
// mention: (name) => true when that's an account, so "@name" stays as typed (Code Lab: people tag each other)
function hidePrivate(text, mention) {
  let out = String(text == null ? "" : text);
  for (const rx of PRIVATE) {
    out = out.replace(rx, (m, lead) => {
      if (mention && /^\s*@[a-z0-9_.]{3,}$/i.test(m)) { const nm = m.replace(/^\s*@/, "").replace(/\.+$/, ""); try { if (mention(nm)) return m; } catch (e) {} }
      const keep = typeof lead === "string" && /^\s*$/.test(lead) ? lead : "";
      return keep + m.slice(keep.length).replace(/\S/g, "#");
    });
  }
  return out;
}

// what everyone sees: bad words, links and personal info as ### (the same length as typed)
function clean(s, mention) {
  let r = String(s == null ? "" : s).slice(0, MOST);
  try { r = words(r); } catch (e) {}
  try { r = hidePrivate(r, mention); } catch (e) {}
  try { r = privateInFonts(r, mention); } catch (e) {}
  return r;
}
// [2026-12-25] links and personal info typed in those fonts too (a full-width www..., a bold "discord", full-width phone numbers)
function privateInFonts(s, mention) {
  if (/^[\x00-\x7f]*$/.test(s)) return s;
  const chars = Array.from(s);
  const R = foldRun(chars, chars.map((c, k) => k), false);
  const r = hidePrivate(R.text, mention);
  if (r === R.text) return s;
  const hit = new Array(chars.length).fill(false);
  for (let j = 0; j < r.length; j++) if (r.charAt(j) === "#" && R.text.charAt(j) !== "#") hit[R.owner[j]] = true;
  return chars.map((c, k) => (hit[k] && /\S/.test(c) ? "#".repeat(c.length) : c)).join("");
}

module.exports = { clean, words, hidePrivate, oddLetters };
