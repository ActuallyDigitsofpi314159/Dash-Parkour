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

// (NFKC: look-alike "fonts" and full-width letters read as plain ones)
const RUDE = /\b(porn\w*|p0rn\w*|cornhub|xvideos|xnxx|onlyfans|hentai|vulvas?|vaginas?|penis(es)?|nudes?|nsfw|boobs?)\b/i;
const explicit = (title, desc) => RUDE.test((String(title || "") + " " + String(desc || "")).normalize("NFKC"));

module.exports = { pasted, explicit };
