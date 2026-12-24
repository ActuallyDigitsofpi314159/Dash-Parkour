# DASH holiday event 2026: "Dashing All the Way"

How the event was made, and how the moving parts fit together. Use it as a guide for the next event.

## What players get

- **When:** Monday Dec 21 2026 through Friday Jan 1 2027. Times use the player's own device clock, never the Pi's.
- **Goal:** Santa Parkour Master hides 20 presents across the 16 levels. Find all 20 to win the **Santa Dash** skin and the **Dashing All the Way** badge.
- **Start:** the event begins for a save when its cutscene is watched. The event button on the title screen, world map or multiplayer lobby plays it. Until then the game is the normal game.
- **Once started:** the save gets Santa hats, snow, Christmas lights, Christmas versions of the songs, present counters on the HUD and the world map, and the present HUD in levels.
- **No login needed:** guests play the event too. Their progress is kept with their save on the device.

## Where the code is

Everything is in `dash-parkour.html`, tagged `[HOLIDAY 2026]`. Search for `HOL_` and `hol`.

| Piece | Name in the code |
|---|---|
| Dates | `HOL_START`, `HOL_END` |
| Phase: `"soon"`, `"on"` or `"over"` | `holPhase()` |
| Event allowed here (main switch, /test, KA) | `holAvail()`, `HOL_LIVE`, `HOL_KA` |
| Event on for this save (cutscene watched) | `holWatched()`, `holSetWatched()`, `holOn()` |
| The 20 presents (level, x, y, colour, riding an enemy) | `HOL_SPOTS` |
| Presents picked up in the current go, kept when the level is finished | `holPend`, `holCommit()` (wraps `recordLevelTime`) |
| Found presents and the win, stored per save file | `holFound()`, `holWon()`, `holStoreKey()` |
| Event button, its words, the drop-down | `holEventButton()`, `holBtnMode()`, `holEventDrop()`, `holDoneDrop()` |
| Cutscene | `holStartCut()`, `holCutDraw()` |
| Santa Dash (skin 26) and the badge | `HOL_EVENT_SKINS`, `holSkinsOwned()`, `holBadgeSync()`, `holShowEvent()` |
| Hats, snow, lights, HUD | `holHatOn()`, `holSnow()`, `holHud()`, `holMapCount()` |
| Stats sent to the Pi | `holReport()` |

## Rules and how they're enforced

- **The event only counts once the level is finished.** A present is pending until the level ends, then `holCommit` keeps it. Leaving the level, or starting it over after a game over, drops the pending ones (`resetStats`). Dying and respawning at a checkpoint keeps them.
- **After the event,** Santa Dash and the badge stay only for players who earned them (`holWon`, saved in the save code). Everyone else no longer sees them.
- **Santa Dash and the badge show (locked) from Dec 21** whether or not the save's event is started (`holShowEvent`). Nothing shows before Dec 21.
- **Save code:** the 1.14 layout (`"uuuuu"`, `SAVE_TEMPLATE_Y`) holds `holiday` as one number:
  - bits 0–19: the presents found
  - bit 20: event started
  - bit 21: won
- **/test and main are kept apart.** The /test page sets `window.dashEventTest`. That turns the event on at any date and stores progress under `dashparkour-holiday-test`, so nothing done on /test counts on main.
- **Khan Academy build:** `compress.py` flips `HOL_KA` to true. That build has no event at all: no button, presents, hats, skin or badge.

## Copies of the game

`dash-parkour.html` is the source. After a change:

1. Copy it to the website's `dash-parkour/index.html` (byte-identical).
2. Copy it to the launcher's `games/dash-parkour.html`, then pin `RPI_CDN_REVISION` in the launcher's `index.html` to that commit.
3. Build the website's `test/dash-parkour/index.html`: the same file with the /test head lines added after line 30 (noindex, `test-gate.js`, `window.dashEventTest = true`) and without the canonical link.

## Website pieces

- **Homepage tag and game-page notice:** `games/dash-parkour/game.js`, in `event: { tag, title, text, from, to }`. It shows by itself between `from` and `to`, on the visitor's clock.
- **Update post:** "Special Event: Dashing All the Way" in `updates/posts.js`. It was scheduled for 7:00 am Central on Dec 21 and emailed then.

## Stats on the Pi

- **Sending:** the game sends `POST /api/dash/holiday` with `{ f: presents found, w: won }`. It sends only when that changes, at most once every 5 s, never from /test, and only once the save's event is on or it has been won.
- **Counting:** the scores server (`dash-server/scores-server.js`, stored in `holiday.json`) keeps one record per D&K account. Guests count once per device. When a guest signs in, the device's record merges into the account so nobody counts twice.
- **Reading:** on the Pi, run `dk-scores event`, or open the admin page's Stats tab (section "DASH holiday event"). It shows how many started, average presents per person, how many beat it, and how many found each number of presents.
- **Updating the Pi:** server changes only reach the Pi after `dash-party update` (or the Update button on the admin page).

## Testing

- Use the /test copy. `window.__holShift` (milliseconds, /test only) moves the event's clock to try other days.
- Point the game at a local party server (`window.dashServerMode = { on: 'auto', url: 'http://127.0.0.1:8787' }`), never the live one.
- Start test browsers muted.

## For the next event

1. Copy the pattern: dates, an `X_LIVE` switch, a separate /test storage key, a KA off-switch, and a save-code bit for "won" so the reward outlives the event.
2. Add the reward skin to an Events skins list and the badge to the `Events` badge section. Both show only while the event runs or once earned.
3. Set the website `event` block's `from` and `to`, and schedule the update post.
4. Add server stats only if they're wanted. Ask first what should be counted.
