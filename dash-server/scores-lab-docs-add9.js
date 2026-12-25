"use strict";
// [2026-12-24] Digitsofpi's documentation programs for reading a program's own votes, title and comments, one per language.
const about = "Read your program's votes, title and comments";
module.exports = { key: "program-read-1", entries: [
  ["pjs", "Program", "iu791am184io"],
  ["p5", "Program", "k05uxyfu5a9x"],
  ["html", "Program", "o29o3k9bzcjj"],
  ["py", "Program", "vno9jnm1mgjp"],
  ["lua", "Program", "vvzhgobtel91"],
  ["cpp", "Program", "cr9lec6e08vn"],
  ["cs", "CodeLab", "4eywsktcfwee"]
].map(([lib, obj, pid]) => ({ lib, cat: "Code Lab", name: obj + ".getVotes() and comments", about, pid })) };
