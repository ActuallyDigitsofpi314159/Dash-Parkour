"use strict";
// [2026-12-26] DK Code Lab Learn: each lesson has Tips & Thanks and Questions of its own, kept
// like a program's comments under the id "learn-SLUG". Only the course's lessons (course.js on the
// website) have them: add a lesson there, add its slug here.
const LESSONS = (
  "intro circles snowman shapes floor color paint more beautiful text emojis variables bridge anysize smiley drawloop bridgemoves ifs bridgeslides animated mouse artmaker random eightball clicker loops checkers arrays thankful collision buttons keys reaction guess drawfunctions snowfunction returns calculator objects snowobject cats classes flowers platformer vectors fish perlin landscape astar enemy dda sight pseudo3d walk billboards decorate horror intro3d solar shapes3d room collision3d crates platformer3d final"
).split(" ");
const KNOWN = new Set(LESSONS);
// the lesson as the comment routes see a program: nobody owns it
function lesson(id) {
  const slug = /^learn-([a-z0-9]{2,20})$/.exec(String(id || ""));
  return slug && KNOWN.has(slug[1]) ? { id: slug[0], by: 0, title: "Learn: " + slug[1] } : undefined;
}
module.exports = { lesson, LESSONS };
