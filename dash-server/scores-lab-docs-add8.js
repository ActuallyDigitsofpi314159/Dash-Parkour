"use strict";
// [2026-12-24] More blank C# entries, to be written later (no "pid": made only where an entry isn't there yet).
module.exports = { key: "csharp-more-1", entries: [
  ["The basics", "Console.Write()", "Show text without starting a new line"],
  ["The basics", "var and const", "Let C# work out a type, or fix a value for good"],
  ["The basics", "Math", "Rounding, powers, square roots and more"],
  ["The basics", "Random", "Random numbers and random picks"],
  ["The basics", "null", "No value, and how ? and ?? help"],
  ["Decisions", "ternary operator ?:", "A short if that gives back a value"],
  ["Loops", "break and continue", "Leave a loop, or skip to the next round"],
  ["Collections", "2D arrays", "Rows and columns, such as a game board"],
  ["Collections", "Queue<T> and Stack<T>", "First in first out, and last in first out"],
  ["Collections", "tuples", "Keep a few values together"],
  ["Classes", "constructors", "Set up an object when it is made"],
  ["Classes", "static", "Things that belong to the class, not to one object"],
  ["Classes", "enum", "A short list of named choices"],
  ["Methods", "async and await", "Wait for something without stopping everything"],
  ["Text", "DateTime", "Dates and times"]
].map(([cat, name, about]) => ({ lib: "cs", cat, name, about })) };
