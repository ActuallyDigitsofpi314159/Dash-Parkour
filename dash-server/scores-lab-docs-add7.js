"use strict";
// [2026-12-24] Blank documentation entries for Python colors and pygame (like scores-lab-docs-add5.js: no "pid", so only entries
// that aren't there yet are made, blank, to be written later).
const L = (lib, rows) => rows.map(([cat, name, about]) => ({ lib, cat, name, about }));
module.exports = { key: "py-colors-pygame-1", entries: L("py", [
  ["Colors", "coloring text", "Red, green, blue and more in print(), with codes like \\033[31m"],
  ["Colors", "background colors", "Color behind the text, with codes like \\033[44m"],
  ["Colors", "RGB text colors", "Any color for text: \\033[38;2;r;g;bm"],
  ["Colors", "bold, underline and reset", "Style text, and \\033[0m to go back to normal"],
  ["Pygame", "import pygame", "Draw and make games: what pygame can do in Code Lab"],
  ["Pygame", "pygame.init() and set_mode()", "Start pygame and make the window"],
  ["Pygame", "pygame game loop", "while running: events, update, draw, flip"],
  ["Pygame", "pygame events", "Find out about key presses, clicks and quitting"],
  ["Pygame", "display.flip() and Clock.tick()", "Show the frame and set the speed"],
  ["Pygame", "pygame colors", "(red, green, blue), color names, and screen.fill()"],
  ["Pygame", "pygame.draw shapes", "rect, circle, line and polygon"],
  ["Pygame", "pygame Rect", "Boxes to move, draw and check for touching"],
  ["Pygame", "key.get_pressed()", "Move while a key is held down"],
  ["Pygame", "pygame mouse", "Where the mouse is and which button is pressed"],
  ["Pygame", "pygame text and fonts", "Write words and scores on the screen"],
  ["Pygame", "Surface and blit()", "Draw one picture onto another"],
  ["Pygame", "pygame collisions", "colliderect, collidepoint and distance checks"],
]) };
