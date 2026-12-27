"use strict";
// [2026-12-26] What Code Lab keeps out of its lists: programs with pictures pasted in as code
// (DK Converter, Imagenator), and titles that need a moderator's look.
// PASTED and pasted() are the same as in the website's codelab/runner.html: change both.
const PASTED = [
    /\bdraw(Image|GIF|SVG)\d{3}\.createData\b/, /\b(drawJPEGImage|drawReadablePixelArt|drawHugePixelArt|dkDrawSVG)\b/,
    /DK CONVERTER UTILITY|\bDKC5\b|\bDKP2\b/, /["'`](!yn0\u0132|\$\u012d\u0113Z\u0145)/,
    /\bimg180\b|\bKAImage4U\b|1689796942|\(\)\*\+,-\.\/0123456789:;<=>\?@ABCDEFGHIJ/,
    /\bvexIMG\b|\bbase185\b| !#\$%&'\(\)\*\+-\.\/0123456789/,
    /\bbase64ToPImage\b|["'`](data:[^"'`,]{0,40},)?cW9pZ/, /5733417664643072/
];
function pasted(files) {
    var s = Object.keys(files || {}).map(function (k) { return String(files[k]); }).join('\n').replace(/["'`]\s*\+\s*["'`]/g, '');
    return PASTED.some(function (r) { return r.test(s); });
}

// [2026-12-26] a picture written into the code as text, whatever its names: how much of the code is
// data. Counted: runs of strings and numbers with nothing but commas, brackets and + between them that
// are packed (almost no spaces: base64, hex, converters' own alphabets, number lists) or use only a
// few symbols (pixel-art rows); base64 or hex anywhere (an HTML element's text, a comment); and blocks
// of pixel-art rows outside quotes. A list of words isn't data. data(files): null, or { size, run, key }:
// key is a hash of the data itself (a moderator's OK goes with it, so changing other code keeps it).
const DATA_RUN = 1500, DATA_ALL = 4000;
const TOKEN = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`|\b0x[0-9a-f]+\b|-?\d*\.?\d+(?:e[+-]?\d+)?/gi;
const BETWEEN = /^[\s,+\[\]{}()]*$/;
function wordy(s) {
    // (mostly letters, many different ones, about as many vowels as words have: a word list, names, a
    // sentence. Base64 and made-up alphabets have far fewer vowels.)
    const l = s.replace(/[^a-z]/gi, "");
    if (l.length < s.replace(/\s/g, "").length * 0.75 || new Set(l.toLowerCase()).size <= 12) return false;
    const v = (l.match(/[aeiouy]/gi) || []).length / (l.length || 1);
    return v >= 0.28 && v <= 0.6;
}
const LINK = /^(https?:)?\/\/[^\s"'`]*$/i;
function datalike(s) {
    if (s.length < 64 || wordy(s)) return false;
    const ws = (s.match(/\s/g) || []).length;
    if (ws <= s.length * 0.03) return true;
    return new Set(s.replace(/\s/g, "")).size <= 12 && !/\b[a-z]{3,}\b/i.test(s.replace(/(.)\1+/g, "$1"));
}
function data(files) {
    const text = Object.keys(files || {}).map(function (k) { return String(files[k]); }).join("\n");
    const found = [];
    // runs of literals
    let run = [], last = 0, m;
    const flush = () => { const s = run.join(""); if (datalike(s)) found.push(s); run = []; };
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(text))) {
        if (run.length && !BETWEEN.test(text.slice(last, m.index))) flush();
        const t = m[0], q = t[0] === '"' || t[0] === "'" || t[0] === "`", s = q ? t.slice(1, -1) : t;
        // (a web address isn't data: pictures from the web don't load in programs anyway)
        if (q && LINK.test(s)) { flush(); last = m.index + t.length; continue; }
        run.push(s);
        last = m.index + t.length;
    }
    flush();
    // base64 or hex anywhere, quoted or not (counted again only if the runs missed it)
    const inRuns = found.join("\n");
    for (const b of text.match(/[A-Za-z0-9+\/=_-]{200,}/g) || []) if (!inRuns.includes(b) && !wordy(b)) found.push(b);
    // pixel-art rows outside quotes: 8 or more lines in a row of few symbols
    let rows = [];
    const flushRows = () => { if (rows.length >= 8) found.push(rows.join("\n")); rows = []; };
    for (const line of text.split("\n")) {
        const t = line.trim();
        if (t.length >= 16 && new Set(t.replace(/\s/g, "")).size <= 10 && new Set(t.replace(/\s/g, "")).size >= 2 && !/[a-z]{3,}/i.test(t.replace(/(.)\1+/g, "$1"))) rows.push(t);
        else flushRows();
    }
    flushRows();
    const size = found.reduce((a, s) => a + s.length, 0), most = found.reduce((a, s) => Math.max(a, s.length), 0);
    if (size < DATA_ALL && most < DATA_RUN) return null;
    return { size, run: most, key: require("crypto").createHash("sha1").update(found.join("\u0000")).digest("hex").slice(0, 16) };
}

// (NFKC: look-alike "fonts" and full-width letters read as plain ones)
const RUDE = /\b(porn\w*|p0rn\w*|cornhub|xvideos|xnxx|onlyfans|hentai|vulvas?|vaginas?|penis(es)?|nudes?|nsfw|boobs?)\b/i;
const explicit = (title, desc) => RUDE.test((String(title || "") + " " + String(desc || "")).normalize("NFKC"));

module.exports = { pasted, explicit, data, DATA_RUN, DATA_ALL };
