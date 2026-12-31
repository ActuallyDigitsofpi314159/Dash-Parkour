> **This repo has moved** (2026-12-31). The server, game tools and notes now live in
> [DigitsAndKineto](https://github.com/ActuallyDigitsofpi314159/DigitsAndKineto): `_server/`, `_dash/` and `_docs/`;
> the game is in `dash-parkour/`. Nothing here is updated anymore.

# DASH Parkour

A parkour platformer by Digitsofpi and Kineto, with multiplayer.

| File | What it is |
|---|---|
| `dash-parkour.html` | the game, easy to edit. Open it in a browser to play. This is also the website version |
| `audio/` | the soundtrack and sound effects, made live in the browser (the game loads these three files) |
| `assets/no-zoom.js` | stops pinch-zoom on phones (the game loads it too) |
| `compress.py` | `python3 compress.py dash-parkour.html` makes the small `dash-parkour.ka.html` |
| `dash-parkour.ka.html` | the small file for Khan Academy (it fits KA's size limit) |
| `dash-parkour-save-editor.html` | see and change everything in a save code |
| `dash-server/` | the party server and website host for the Raspberry Pi. Setup: [dash-server/README.md](dash-server/README.md) |

With **Developer Keybinds** on (Settings), **X** shows everything drawn as only its hitbox, colored by what it is, on a plain white background (press again to go back).

Set up the Raspberry Pi server with one command:

```bash
curl -fsSL https://raw.githubusercontent.com/ActuallyDigitsofpi314159/Dash-Parkour/main/dash-server/setup.sh | bash
```

Nothing in this repo is secret. The admin keys and Cloudflare files stay on
the Pi; never add them here.
