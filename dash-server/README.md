# DASH Parkour server (Raspberry Pi)

This sets up your Raspberry Pi as:

* **the party server**: players find public and private parties in a list
  and press JOIN, with no codes to send. It's at `https://party.digitsandkineto.com`.
* **your website** (optional): `https://digitsandkineto.com` serves the games
  from your GitHub repo and updates itself when you change them.

It uses a **permanent Cloudflare Tunnel**, not the temporary `trycloudflare`
address that stopped working after a few minutes. It starts by itself when the
Pi turns on, so it comes back on its own after power cuts, internet outages or
moving the Pi. A watchdog checks everything every 2 minutes and fixes what it
can.

> **What the Pi does and doesn't do.** The Pi only keeps the party list and
> passes each player's connection code along: a few small messages per player.
> The game itself runs directly between the players (WebRTC). So even a Pi 3
> barely notices, and its fast Wi-Fi is plenty.

---

## Step 1 (once, in a browser): put your domain on Cloudflare

The permanent address needs `digitsandkineto.com` to use Cloudflare's free plan.

1. Make a free account at **dash.cloudflare.com** and choose **Add a domain**.
   Enter `digitsandkineto.com` and pick the **Free** plan.
2. Cloudflare shows two **nameservers** (like `ana.ns.cloudflare.com`). Go to
   where you bought the domain (GoDaddy, Namecheap, Squarespace...) and replace
   its nameservers with those two.
3. Wait until Cloudflare says the domain is **Active**. That's usually minutes,
   sometimes a few hours, and Cloudflare emails you.

If the domain already has email set up, check in Cloudflare's **DNS** page that
the `MX` records were copied over (Cloudflare copies them by itself).

## Step 2: put the files on GitHub

Upload everything from this delivery to your repo
(`ActuallyDigitsofpi314159/Dash-Parkour`), keeping the `dash-server` folder as
a folder. None of these files contain passwords or keys (see **Safety** below).

## Step 3: one command on the Pi

Open a terminal on the Pi (or SSH in) and run:

```bash
curl -fsSL https://raw.githubusercontent.com/ActuallyDigitsofpi314159/Dash-Parkour/main/dash-server/setup.sh | bash
```

All the questions come first, so you only need to be there for the first
minute or two:

1. **Your Pi password**, if the Pi asks for it (often it doesn't).
2. **Three questions.** Just press Enter for each to accept the default: your
   domain, the party address (`party`), and whether to host the website (`y`).
3. **One Cloudflare login.** It prints a link. Open it on any device (your
   phone is fine), log in, click `digitsandkineto.com`, then **Authorize**.

When it says **"That's everything I need from you!"** you can leave. The rest
installs by itself, which takes about 10 to 30 minutes on a Pi 3.

You can run the same command again at any time. It skips what's already done
and fixes anything missing.

## When you're back: `dash-party`

Type `dash-party` on the Pi to see a live status screen:

```
DASH PARKOUR server   Thu 20:50:47   Ctrl+C to leave

● Party server running
● Cloudflare tunnel running
● Internet
● https://party.digitsandkineto.com reachable

  2 parties now, 5 players   | since start: 14 parties, 31 joins | up 9h 12m | 0 banned
  Pi: 0.08 load, 610 MB memory free, 21000 MB SD card free, temp=48.3'C

What the watchdog did lately (checks every 2 minutes)
  ...
Recent errors
  none in the last 6 hours
```

Other commands:

| Command | What it does |
|---|---|
| `dash-party log` | everything as it happens |
| `dash-party errors` | just the problems |
| `dash-party keys` | the admin keys for /kick and /ban |
| `dash-party setkey NAME` | choose your own admin key instead of the long random one (`NAME` is `digitsofpi` or `kineto`; 8 characters or more, spaces are ignored). Works within a few seconds; the game asks for the new key the next time the old one is refused |
| `dash-party history` | the last 50 parties: who made them, how long they were up, who joined and left, wrong passcodes, kicks and bans |
| `dash-party history N` | the full timeline of party number N from that list |
| `dash-party stats` | how the game is doing: players online now, the most at once, players and new players per day, multiplayer use, parties and joins, and the busiest hours. **A player counts only after a minute of play that day** (on screen): quick visits are left out of players, new players, multiplayer, skins, how far players get and the different players ever. The update recounts the days that have playtime (since v1.9) the same way; days before that keep counting everyone. Also **how long people really played** each day (1 to 10 minutes, 10+ minutes, the median and the total, and how many quick visits were left out); **skins** (how many players used each and its share of playtime, last 7 days); **multiplayer modes** (the share of multiplayer playing time in LINKED, RACE, RELAY and FREEZE, last 7 days, from v1.10); and **how far players get** (how many beat each of the 16 levels, and the percent who beat the game). Playtime only counts while the game is on screen. Every game on the website checks in (not only multiplayer); only a random device id is kept, never names or addresses |
| `dash-party bans` / `dash-party unban NAME` | see bans (the D&K accounts banned, from `dk-scores banned`, and any multiplayer bans from before), let someone back in (both kinds) |
| `dash-party notify on` | phone notices (ntfy app): a party with 2 or more players in it, the server back after being down (a crash, a power cut, or stopped for over 2 minutes; normal restarts and updates stay quiet) or crashing, a new record of players online or in multiplayer, the Cloudflare relay hard-stopping or coming back, and someone guessing admin keys or using a developer's name. It prints the topic to subscribe to. `notify test` sends one, `notify off` stops them |
| `dash-party restart` | restart the server and the tunnel |
| `dash-party fix` | run the watchdog's checks and fixes now |
| `dash-party update` | get the newest setup from GitHub and run it again |
| `dash-party remote on` | lets Kineto's Mac in by SSH from outside the house, with a key only (see Remote SSH below). `remote off` closes it, `remote` says whether it's on |
| `dash-party move ...` | moves everything to another Pi (the same as `dk-move ...`, see Moving to another Pi below) |

The full setup log is in `~/dash-setup.log`.

### From anywhere: the admin page, `https://YOURSITE/admin`

Digitsofpi and Kineto sign in with their D&K accounts (the website's account box) and get
everything there: **Runs** (the DASH runs waiting for review, grouped by game, the game with
the most first and each game's oldest run first: watch one right in the page, with a speed
slider from 0.25x to 6x, then Approve or Deny; a run whose game clock fell behind the
server's says so, and Approve puts it on the board with that lag added), **Stats** (players
now, with the parties open and Kick, the only thing to change there; players by day and by
hour, accounts and boards (with the accounts used each day: the different accounts that played signed in), playtime and deaths per game, runs, reports and bugs waiting, the game errors since the
restart (what went wrong in a frame and where; Digits and Kineto), and the
Cloudflare relay's usage), **Players** (find an account: ban, temp ban, helper, hide, rename, erase its
DASH runs; unban usernames and end temp bans; click a name for a dropdown with its email, playtime, top games,
board scores with Remove, and internet addresses, with where each one is and which other
accounts use it, and a world map of where everyone plays), **Helpers** (appoint a helper by
username, or take it away), **Resets** (password reset requests), **Reports** (a player's
`/report`: the player's chat lines and who sent it, Temp ban, Ban or Dismiss), **Bugs** (a
player's `/bugreport`: what they wrote, where they were and their browser; Fixed, Not a bug,
Open again, and Temp ban or Ban for the sender) and **Pi** (the console's commands below,
the Cloudflare relay's setup, and wiping every board at the bottom). The phone notices for a
run, a reset, a report or a bug open it there (`?run=ID`, `?reset=ID`, `?report=ID`, `?bug=ID`).

**Helpers** (appointed on the admin page or with `dk-scores helper NAME`) sign in the same
way and see only Runs and Stats: they approve or deny runs, kick players (also `/kick`
in DASH, where their name shows a green **ADMIN** tag) and report them (`/report NAME` in
DASH). They can't ban or change anything on Stats, and they don't get the developer tools
in DASH.

There are **no admin keys** any more ([v1.12]): the first time Digitsofpi or Kineto signs in
with their old admin key as the password, it becomes an ordinary password (change it on the
Account page). Every check is made on the Pi: the party server asks the scores server who an
account is (kept a minute, so it costs nothing).

### Also from anywhere: `https://party.YOURSITE/console`

The older pages (`/console`, `/cloudflare`, `/relay`, the status page) still work as a
backup. Open `/console` on the party address, sign in with Digitsofpi's or Kineto's D&K
username and password, and press a button (Status, Update, Restart, Fix, Errors, Log, Stats, History, Bans, Relay, Test notice) or type a command like `history 12` or `unban NAME`. The output shows as it runs; during an update the server restarts near the end, and the page waits and shows the rest when it's back.

- It only works after one `dash-party update` on the Pi (that installs the part that runs the commands). After that, updates work from the page.
- Only these commands, nothing else: status, stats, errors, log, history [N], bans, unban NAME, notify [on|off|test], turn [guide|off], fix, restart, update. Typing relay passwords (`turn set`, `turn metered`) stay on the Pi.
- How it's safe: the server (the locked-down `dashparty` user) can only leave a request in a file. A separate small program on the Pi, `dash-cmd` (run by `dash-cmd.path`), reads it, checks it against that list itself, and runs it. So even a broken or hacked server can't run anything else. Wrong sign-ins lock out after 5 a minute, like the other admin pages, and each command is written to the log (`CONSOLE: ... ran dash-party ...`).

### What fixes itself

| Problem | What happens |
|---|---|
| power cut, the Pi restarts, you move it | everything starts by itself at boot |
| the internet drops | it waits, then reconnects by itself when the internet is back |
| the server crashes or freezes | the watchdog restarts it within 2 minutes |
| the tunnel stops working | the watchdog restarts it. If nothing helps for an hour (with the internet working), it restarts the Pi, at most twice a day |
| the SD card is almost full | old system logs are cleared |
| you change games on GitHub | the website updates within 15 minutes |

## The game and your website

* **Server mode turns on by itself on your website.** At the top of
  `dash-parkour.html` it says `on: "auto"`, which means "on when the game is
  played on digitsandkineto.com". Khan Academy keeps using codes, because its
  programs can't reach outside servers.
* **Your games:** any `.html` file in the repo is on the website. For example,
  `dash-parkour.html` is at `https://digitsandkineto.com/dash-parkour.html`.
  Add an `index.html` for a home page; until then the Pi shows a simple list
  of the games.
* Hidden files, `.git` and the `dash-server` folder are never served.

## Other games (the shared multiplayer file)

DASH's multiplayer connection and party-server code is in the website's shared
file `assets/dk-multiplayer.js` (`window.DKMP`), so other D&K games can use the
same party server. Each game sends its tag as `app` (DASH: `dash`) with the
party list, making and joining a party, `hello`, `online`, `pinvite` and
`invite`:

* a game lists, joins and invites only to its own parties; joining another
  game's party says "That party is in another game";
* the invite list shows only the players online in the same game, and a
  developer's INVITE EVERYONE reaches only that game's players;
* no `app` means DASH (its copies from before the tag, and their parties).

Bans, helpers, reports and the stats are the same for every game.

## Chat commands: /kick, /ban, /tempban (Digitsofpi and Kineto; helpers: /kick; everyone: /rules, /commands, /report, /bugreport)

Sign in to your D&K account in DASH (the account button), use your name in
multiplayer, and in a server-mode game type in chat:

* `/kick NAME`: takes them out of that party (they can come back).
* `/ban NAME`: on the website deletes their
  D&K account: the account, all its scores and saved progress go, and nobody can
  use that username again (`dk-scores ban NAME` does the same on the Pi). Their
  Wi-Fi and device aren't blocked: they can make a new account and play. Once
  the account is gone they're taken out of the party too; a name with no D&K
  account gets "There's no D&K account called NAME" and nobody is kicked.
* `/tempban NAME SECONDS`: locks their account for that many seconds (also on
  the admin page's Players, Reports and Bugs tabs). Until then it can't sign in,
  play multiplayer, post times or save; its times and progress stay. They're
  taken out of the party too.
* `/unban NAME`: that username can be used again, or a temp ban ends now (`dk-scores unban NAME`). It also
  ends a multiplayer ban from before (those blocked a device and its internet
  address; `dash-party unban NAME` does the same on the Pi).

* `/report NAME` (every signed-in player): sends the chat as the reporter saw it
  (everyone's lines in order, as typed, the last 60) to Digitsofpi and Kineto, with a
  phone notice. NAME must be in the party or in that chat (the start of a name is
  enough when only one fits). They read it on the admin page's Reports tab (it says
  who sent it: a player, a helper or a developer), with the reported player's lines
  highlighted: tapping one of their lines marks it, and a Temp ban or Ban from the
  report shows the marked lines to that player in the ban box (DASH and the Account
  page; nothing marked, or a ban from chat or `dk-scores`: "You were banned by an
  admin"). A banned (deleted) account's browser still gets the box: its device keys
  are kept with the ban. Reports are kept 30 days. A player can send 5 an hour, and
  report the same name once every 30 minutes (helpers and developers: 20 an hour).
  The chat lines come from the reporter's own game, so read them knowing who sent
  them.
* Every ban and temp ban (chat, admin page, `dk-scores`) also takes the player out of
  every party they're in right away: the scores server tells the party server
  (`/api/acct-kick`, with the scores server's admin token), which kicks them as a
  moderator would (a party they host closes), and for 2 minutes kicks them as soon as
  a host's player list shows them (a player still joining).

* `/bugreport` (every signed-in player): a box to describe a bug, which warns that
  sending anything that isn't a bug, or a suggestion, gets a ban. It goes to the
  admin page's Bugs tab with where they were in the game and their browser, and
  a phone notice. 3 an hour and 8 a day (helpers and developers: 30 an hour).
  Kept 60 days.
* `/rules` and `/commands` (everyone): the rules, and the commands that player can
  use (different for players, helpers and developers).

In a level, / opens the chat without typing the /: a line that starts with a
command's name (`rules`, `report NAME`, `kick NAME`...) is that command, and `//rules`
works too. Helpers can only `/kick` and `/report` (and the commands everyone has).
Other players who type `/kick`, `/ban` or another command they can't use see
"Unknown command. Type /commands to see them."

Digitsofpi and Kineto see players' chat lines as typed (bad words not masked) to judge
reports; everyone else sees them filtered. Links and personal info are taken out in the
sender's game, so nobody gets those.

---

## Safety

**Safe to post on GitHub** (everything in this delivery): `setup.sh`,
`server.js`, `dash-party`, `dash-watchdog`, `README.md`, and the game files.
None of them contain a password, key or token.

**Never post these anywhere** (GitHub, Khan Academy, Discord, screenshots):

| Secret | Where it is | Why |
|---|---|---|
| your **D&K account passwords** (Digitsofpi, Kineto) | | they open the admin page |
| **Cloudflare login and tunnel files** | `~/.cloudflared/` (`cert.pem`, `*.json`), `/etc/dash-party/tunnel.json` | these control your domain's tunnel |
| your **Pi password** | | |

The setup never puts any of these inside the repo folder, so pushing the repo
can't leak them. Don't copy them into it.

> **Note:** the developers' names in the game (Digitsofpi and Kineto, and
> look-alikes such as "K1neto" or "Digits of Pi") are locked to their D&K
> accounts: the game sends the signed-in account, which this server checks with
> the scores server; there is no passcode in the game's code. Without it the
> name can't be used: the
> server refuses to make or join a party with it, removes a player in a party who
> uses one, and closes a party whose host does. The admin tools in the game (fly,
> strikes...) come with the name, so they need the account too.

**How the Pi is protected:**

* **Nothing on the Pi is open to the internet.** The server only listens inside
  the Pi (`127.0.0.1`), and the tunnel is an outgoing connection to
  Cloudflare. No router port forwarding is needed, so don't add any.
* Cloudflare sits in front and blocks common attacks.
* The server runs as its own locked-down user (`dashparty`). It can't log in,
  can't read your files, can only write its own data folder, and is limited to
  200 MB of memory.
* Requests are rate-limited, sizes are capped, and passcodes and internet
  addresses are stored only as hashes. Wrong admin sign-ins are limited to 5 tries
  a minute.
* Security updates for the Pi install by themselves.
* The website and `server.js` update by themselves from GitHub, but only run as
  the locked-down user. The setup and watchdog, which run with full rights,
  change only when **you** run the setup or `dash-party update`.

**Your part:**

1. Give the Pi a strong password. Run `passwd` to change it, especially if
   it's still the default.
2. Turn on two-factor login for your GitHub and Cloudflare accounts, since the
   website updates from GitHub.
3. If you don't use SSH, you can turn it off with `sudo raspi-config` →
   Interface Options → SSH.

---

## If something's wrong

* **Run the command from step 3 again.** It repairs most things.
* **The Cloudflare login page doesn't list digitsandkineto.com:** the domain
  isn't active on Cloudflare yet (step 1).
* **"Couldn't set up the address"**: same as above. Or, if something else
  (an old website host) uses those names, check Cloudflare's DNS page.
* **Start over with new questions:** `sudo rm /etc/dash-party/setup.conf`, then
  run the setup.
* **New admin keys:** `sudo rm /var/lib/dash-party/admins.json`, then run the
  setup.
* **Look closer:** `dash-party errors`, `~/dash-setup.log`.

<details><summary>Where everything lives</summary>

| Path | What |
|---|---|
| `/opt/dash-party/server.js` | the server |
| `/opt/dash-party/repo/` | your GitHub repo (the website) |
| `/var/lib/dash-party/` | admin key hashes, bans, status, party history, watchdog log |
| `/etc/dash-party/` | tunnel settings and credentials, admin keys copy |
| `/etc/systemd/system/dash-party.service`, `dash-tunnel.service`, `dash-watchdog.timer` | what starts at boot |

</details>

## Relay for players who can't link directly (TURN)

Games link to each other directly. Some networks (phone data, school and work
Wi-Fi, strict routers) block that, and those joins stop at "Almost there". With a
relay the server hands games short-lived relay logins (`GET /api/ice`); they still
link directly when they can and only go through the relay when that fails
(the browser always prefers a direct path, and moves off the relay if one opens
up). Games on a relayed link also send less: 15 updates a second instead of 30,
and world updates 10 a second instead of 20. Every game also sends only what
changed in each update (a full one every 3 s), which is about a tenth of the data
the full updates used. On a relayed link, games that both have it also put every
player's update and the world in one packet each time (each packet carries about
90 bytes of wrapping), skip updates of a Dash standing still (3 a second keep it
from looking paused), and send them as bytes instead of text: together about 60%
less through the relay (about 12 MB an hour for one relayed player, measured; the
free 500 MB on Metered is then about 40 hours of relayed play a month, and Cloudflare's 1,000 GB about 80,000, more when players stand
still). Add `?relaytest` to the game's address to make that copy link only through
the relay: it says on screen when it did. Three free options:

### Metered's free plan (`dash-party turn metered`): can never charge

Sign up at metered.ca for the free plan **with no card** (email only). The easiest
way to connect it: open `https://party.YOURSITE/relay` in a browser, log into Metered
in another tab, copy the line or example from **TURN Server > Developers** (it has
`NAME.metered.live` and `apiKey=` in it), and paste it there (signed in with your D&K account). The
server checks it with Metered and turns the relay on. Or, on the Pi: With no card
on the account it can't charge you: past its free amount each month it just stops
until the next month, and games link directly only. The command asks for the app
name (`NAME.metered.live`) and the API key of a TURN credential, checks them with
Metered, and saves them in `/var/lib/dash-party/turn.json`. The server hands out
one relay by UDP and one by TCP on port 443 (which gets through strict networks).
The free amount is small (Metered lists 500 MB a month), which is why games only
use it when they must and send as little as possible through it.

### Cloudflare's relay (`https://party.YOURSITE/cloudflare`)

Free for 1,000 GB a month, then $0.05/GB, and Cloudflare has no spending cap of
its own, so the server guards it.

**Setting it up (in a browser).** Open `https://party.YOURSITE/cloudflare`. It asks for:

1. Your **Account ID** (on the account's home page, or in the dashboard's address).
2. One **API token**: **My Profile** > **API Tokens** > **Create Token** > **Create
   Custom Token**, with two Account permissions, **Calls** (or **Realtime**): **Edit**,
   and **Account Analytics**: **Read**, for your account.
3. Your D&K username and password (or use the bottom of the admin page's **Pi** tab; its usage is on **Stats**).

The server checks the token, makes its own relay key with it, and turns the relay on.
**Check usage** on the same page (signed in) shows the last 30 days and today.
`dash-party turn` shows the same on the Pi. (`dash-party turn set` still works for a key
made by hand, but without the account token there is no key-deleting hard stop.)

**The guard:**

- Every minute it reads Cloudflare's own usage meter (the number Cloudflare bills on;
  it shows traffic about 30 seconds after it happens): the last 30 days, and today.
- It uses the last 30 days, not the calendar month, so it doesn't matter which day
  Cloudflare's billing month starts. Any 30 days stay under the limit (900 GB by
  default, at most 950), and with the daily share any 31 days stay under 1,000.
- **Daily share:** a fifteenth of the limit (60 GB at 900). It is the most bots or a
  misused login could use up in a day, and then the relay is only off until the next
  day (UTC), not for the month.
- **Hard stop:** at the 30-day limit, at the daily share, when the traffic is fast
  enough to reach either within 15 minutes, or when the meter hasn't been read for 10
  minutes (Cloudflare or the internet down), the server **deletes the relay key at
  Cloudflare**. Every login ever made from it stops at once, including ones the server
  no longer knows about. It makes a new key by itself once the relay is allowed again.
  New logins stop earlier: at 97% of either limit, or 3 minutes without a meter reading.
- **Who gets a login:** only a game hosting a party (with its party token) or asking to
  join one (with its join request). Each login lasts 3 hours. There's no limit on how
  many (a whole school shares one address); the traffic limits above guard the cost. A login that
  moves over 300 MB is cancelled (an evening of DASH through the relay is about 50 MB).
  When the host closes a party, its logins are cancelled.
- The logins given out are kept in `turn-issued.json`, so a restart can still cancel them.

The token and key are kept in `/var/lib/dash-party/turn.json` (only the server can
read it), so running setup.sh again keeps them.

### A relay on the Pi (`dash-party turn pi`)

Installs coturn on the Pi and sets it all up with no questions (`dash-relay`).
Free with no meter, but it uses your home connection, and the router has to
forward **UDP+TCP 3478** and **UDP 49160-49200** to the Pi (Cloudflare's tunnel
can't carry it). The Pi asks the router to open those by itself (UPnP), and the
watchdog keeps them open and follows your home IP (and the Pi's home address) when
they change. If the router won't let it, `dash-party turn guide` walks through
forwarding them by hand. If your provider shares one address between homes
(carrier NAT), `dash-party turn` says so: use Cloudflare's relay then. Players
linking through it can see your home IP. It is limited to about 0.25 MB/s per
player (a game needs well under 0.1), never relays into your home network, and
logins are shared-secret ones from the server with the same bot protection as
above. `dash-party turn pi NAME` uses a DNS-only name instead of the IP.

### DK Remote's share of Cloudflare's relay

DK Remote (Kineto's remote desktop, which has its own relay on this Pi, `dk-remote-turn`)
gets its receivers' relay logins from this server's Cloudflare relay at
`/api/dkremote/turn`. Only DK Remote can ask: each request is signed with the secret it
shares with `dk-remote-turn` (copied to `/var/lib/dash-party/dkremote.json` as
`{"secret": "..."}`, only the server can read it; without that file the address answers
"Not found"). Its traffic is read from Cloudflare's meter with DASH's, and capped apart:
20 GB a day and 200 GB in any 30 days; past either, DK Remote's logins are cancelled and
it gets none until there's room, while DASH keeps the rest of the guard. The answer also
gives this Pi's home address (DK Remote follows the Pi when it moves) and whether this Pi
can reach the PC's DK Remote port (8765), which the backup tunnel connector here needs.
The logins it was given are kept in `turn-dkremote.json` (31 days, for the meter).

`dash-party turn off` removes either. Relay addresses are only sent to games that
can read them (older versions reject a code that has them), so mixed versions keep
working without the relay.

## Bot protection

- **A puzzle before making or joining a party.** The game asks `GET /api/pow`,
  finds a number whose hash with the puzzle starts with 17 (making) or 15 (joining)
  zero bits (a few hundredths of a second in a browser), and sends it with the
  request. Puzzles are signed by the server, work once and expire after 3 minutes,
  so a script making thousands of parties or joins has to do that work every time.
  A game too old to solve them is told to refresh the page.
- **Limits per home connection** (IPv4 address or IPv6 /64): 3 parties open at
  once, 12 made an hour, 12 join requests a minute, 4 joins waiting at once. Plus
  the general limit on requests (150 every 10 s) and bans.
- **One account once in a party**: a join from an account already in that party (the
  host, or a name on the host's list of players) is refused, so a second tab or device
  can't add the same player again. Someone who just dropped out may have to wait a few
  seconds, until the host's game notices they left.
- **In the game**, the host drops a player whose game floods it (far more messages
  than a game sends), passes on at most 5 chat lines every 8 s from one player, and
  cuts chat lines to 200 characters.
- **Relay logins** only go to a game hosting a party or asking to join one (no daily
  limit: the relay's traffic budget guards the cost).

## Joins that don't link up

`dash-party stats` ends with **Joins that never linked up (last 7 days), and why**.
A joiner whose link doesn't open reports it (no addresses: just which kinds of
address each side had and how far the link got), e.g.
`no link ice:checking/checking me:pub host:pub`. Each heartbeat also tells the
server which answers the host got (`acks`; an answer is sent again until then)
and which joins it gave up on (`drop`; the joiner then asks again at once).

The server adds **where the join stopped** (`stage:`), from what it saw itself,
and the joiner's own status (`joiner:`):

| stage | what happened |
|---|---|
| `host-away` | the host's game never picked the request up: its tab was hidden or asleep (browsers pause games in the background) |
| `no-invite` | the host's game got the request but never sent its invite (busy letting others in, `+full`, or its connection setup failed) |
| `no-reply` | the invite reached the joiner, but no reply came back (making it failed on the joiner's device) |
| `host-no-read` | the reply was never collected by the host's game |
| `linking` | both codes went through and the link itself didn't open: a network that blocks direct links (and the relay) |
| `party-closed` | the party ended while they waited |

`+away` means the host's game wasn't checking in at the time. When the link never
started (`ice:none`), the address fields are left out: there were none to report,
and the host's could be left over from an earlier join.

## Player invites

Everyone in a party has an **INVITE PLAYERS** button on the Multiplayer screen.
It lists the players online right now (with a search bar); each has its own
INVITE button, usable once every 15 seconds per player (at most 12 invites a
minute). The invited player gets a notice within about 10 seconds:
"(name) invited you to their party!" with JOIN. The invite lasts 2 minutes and
lets them in without the passcode of a private party (someone in the party
invited them). Players who turn off **Settings > General > Receive Invites**
aren't listed and don't get player invites; developer invites still reach them.
The list shows names only, by a random id, never the device id.

| | |
|---|---|
| `POST /api/online` `{dev, q, app}` | who is online in that game (named, taking invites), up to 60 |
| `POST /api/pinvite` `{dev, party, to, from, app}` | invite one player (`key` = the D&K account key of Digitsofpi or Kineto: ignores Receive Invites) |
| `POST /api/hello` | now also sends `name` and `inv`; answers with `pinvites` |

## Developer invites

Digitsofpi and Kineto (signed in to their accounts) see an **INVITE EVERYONE** button
inside INVITE PLAYERS while they are in a party. Every player of that game on the
website (in multiplayer or not) gets a notice within about 15 seconds:
"Kineto, a developer of this game, invited you to play with him!", with JOIN
and a close button. The invite lasts 2 minutes and lets players into the party
even if it is private.

## Remote SSH (Kineto, from outside the house)

`dash-party remote on` (once, on the Pi, after `dash-party update`):

- puts the keys in `dash-server/remote-keys.pub` (public keys only, one per line) on the user that ran the setup;
- adds `dk-ssh.YOURSITE` to the party tunnel, pointing at the Pi's SSH;
- makes logins that come through the tunnel **key only** (no passwords, no root). On the home network SSH works as before, passwords included, because DK Remote's PC setup uses one.

From the Mac (with `cloudflared` installed and this in `~/.ssh/config`):

```
Host dk-pi
  HostName dk-ssh.digitsandkineto.com
  User THE-PI-USERNAME
  IdentityFile ~/.ssh/dk_pi_ed25519
  IdentitiesOnly yes
  ProxyCommand cloudflared access ssh --hostname %h
```

then `ssh dk-pi`. Nobody signs in anywhere: only the key gets in. `dash-party remote off` takes the address away again and removes the keys.

## Moving to another Pi (`dk-move`)

Everything this Pi runs for Digits & Kineto moves to another Pi with its data, settings, secrets and Cloudflare tunnels, and the addresses stay the same. That means the DASH Parkour party server (and its relay), the DK News email sender, and DK Remote's tunnel connector, video relay and internet backup. Nobody logs in to Cloudflare again.

Run it on the **old** Pi, as the user that ran the setup:

| Command | What it does |
|---|---|
| `dk-move check USER@NEWPI` | looks at both Pis and says what would move. Changes nothing |
| `dk-move prepare USER@NEWPI` | installs the programs on the new Pi and copies everything there, but starts nothing. Safe any time, as often as you like |
| `dk-move switch USER@NEWPI` | the move itself, about a minute (see below). Only between 22:00 and 05:00 Pi time; add `now` at the end to do it anyway |
| `dk-move to USER@NEWPI` | `prepare`, then `switch` |
| `dk-move back USER@NEWPI` | undoes a switch, with the data the new Pi saved meanwhile. If the new Pi is broken: unplug it, then `dk-move back USER@NEWPI unplugged` |

What the new Pi needs: Raspberry Pi OS, a name different from the old Pi's (for example `dk-pi4`), SSH that lets the old Pi in with a key (or `ssh -A` from a computer that has one), and sudo without a password (Raspberry Pi Imager's user has it).

What `switch` does:

1. Players see "Updating the D&K server, please stand by. This will take about a minute." The party server saves once more and stops saving.
2. The watchdog, the console commands, the email sender and the leaderboards stop on the old Pi, so nothing writes or sends twice.
3. The last changes are copied.
4. The new Pi starts. If it doesn't answer, everything goes back to the old Pi by itself.
5. The old Pi stops its services and closes its router ports, then the new Pi starts the relays and DK Remote.
6. It waits until `https://party.YOURSITE` answers from the new Pi.
7. The old Pi becomes the nightly backup (see Backups below).

Players in a party wait for the minute; hosts' parties come back by themselves. `switch` and `back` go on by themselves even if the SSH connection they were typed on drops (it may run through the tunnel that moves). Their output is in `/var/log/dk-move.out`.

After the move: in the router, give the new Pi the old Pi's home address (DK Remote's PC uses it) and the old Pi a new one, then restart both Pis. The old Pi's files stay where they were, so `dk-move back` keeps working. `dash-party update` on the old Pi then only updates its commands (`dk-backup` and the others) and starts nothing, so the party server never runs on both Pis.

## Backups (`dk-backup`)

After a move, the old Pi keeps a copy of the new Pi's scores and party data (`/var/lib/dash-party`, `/var/lib/dk-scores`):

- Every night at about 03:30, the old Pi pulls a compressed copy over the home network, into `/var/backups/dk`.
- It keeps the last 14 nights. If a night's copy is less than half the size of the biggest one kept (was data lost?), it deletes nothing and sends a phone notice.
- A night that fails also sends a phone notice (the `dash-party notify` topic).
- The old Pi's key can only fetch a copy or put one back, and only from the home network.

| Command (on the old Pi) | What it does |
|---|---|
| `dk-backup` | the copies there are, and how the last nights went |
| `dk-backup now` | take a copy now |
| `dk-backup restore` | put the newest copy back on the new Pi (players see the maintenance message for a moment). `dk-backup restore 2026-12-10` puts that night's copy back. The new Pi's data from before is kept in `/var/lib/dk-backup-before-restore-...` |
| `dk-backup setup USER@NEWPI` | set it up (the move does this by itself) |
| `dk-backup off` | no more nightly copies (the ones there stay) |

Kineto's Mac and Digits' Windows PC keep their own nightly copies too (the last 30 nights), so losing both Pis can't wipe every account. Each has its own key that can only take a copy:

| On | What it does |
|---|---|
| the Mac: `./dk-backup-mac.sh setup` | once: a key and a nightly job (04:00, or when the Mac wakes up after that); copies go to `~/DK-Backups/copies`. `./dk-backup-mac.sh` shows them, `now` takes one, `off` stops |
| the PC: `powershell -ExecutionPolicy Bypass -File dk-backup-pc.ps1 setup` | once: a key and a scheduled task (4:30 AM, or as soon as the PC is on after that); copies go to `Documents\DK-Backups\copies`. Same `now` / `off`, nothing for the list |
| the new Pi: `dk-backup allow NAME "ssh-ed25519 AAAA..."` | lets that computer's key take copies (the line its setup shows); `dk-backup disallow NAME` takes it away |

The DK News state (which posts were already emailed) is not in the backup on purpose: an old copy would email the newer posts again, while losing it is safe.

## Leaderboards (`dk-scores`)

The scores server (`scores-server.js`) keeps the D&K accounts (one per player, for every D&K game) and the leaderboards, at `https://party.YOURSITE/scores`. It is its own service, so a bug in it can't take parties down, and it never trusts a score a browser sends: it plays, replays or times every game itself (below).

`dash-party update` installs it (the `dk-scores` service, data in `/var/lib/dk-scores`) and has the tunnel send `https://party.YOURSITE/scores` to it. It moves with everything else (`dk-move`: the games going on wait with "Reconnecting..." for that minute and then go on), the nightly backup copies its data, and the watchdog restarts it if it stops answering and installs its updates from GitHub, like the party server's. It's on the `dash-party` screen as "Leaderboards". The games only use it once their pages (with `assets/dk-scores.js`) are on the website.

- Accounts: a username (3 to 16 letters, numbers or `_`, unique, capitals don't count) and a password (8 to 64 characters, required, stored hashed, 5 wrong tries a minute at most). Developers' names belong to their accounts, as in DASH; some names are never allowed. Making an account or logging in gives the browser a secret key (stored hashed), shared by every game on the website: one log-in counts for all of them. "Log in" never makes an account; "Create" never logs in to one that exists. The website's Account page (`/account/`) and every game's account box do the same.
- A forgotten password ("Forgot your password? REQUEST RESET" under the password in the account box; pressed, the button goes dark and reads REQUEST PENDING): Digits and Kineto get a phone notice like "Password reset request for NAME. This device: signed in to NAME before, 3 times, last on Dec 4." (the server remembers which devices signed in to each account, by their hashed device ids). Its link opens the admin page's Resets tab with Approve and Deny, or use `dk-scores resets` and `dk-scores approve ID` / `deny ID`. Once approved, the device that asked (only that one: it keeps the request's secret token) chooses a new password and is logged in: its account box asks the server every 20 seconds while it's open, and when it opens. A request lasts 7 days; an account gets at most 3 a day. Digits's and Kineto's accounts can't be reset while their password is still their old admin key.
- Kineto and Digitsofpi have their accounts from the start: their first password is their old DASH admin key (`dash-party keys`); signing in with it once makes it an ordinary password, changed on the Account page. Their accounts (and the helpers') open the admin page, `/admin`. A player with a DASH Parkour multiplayer name from before is offered it ("Keep NAME for your D&K account?"), never given it without asking: the first device to make an account with it gets it, and another device logs in to it with its password.
- Progress kept with the name (`POST /api/save`, `GET /api/save/GAME`, in `saves.json`): DASH Parkour's whole save, and the Maze Man 2 and Path of Light bests. Every device signed in to the name has the same: when a device signs in, or saves on top of another device's newer copy, the game combines the two as the best of both (DASH: every level, area, skin and achievement either one has, each level's faster time, the higher coin count; settings stay each device's) and sends it back. The server only stores it (it never counts toward a board). Starting fresh, or loading an older save code, on a device signed in to a name gets the name's progress combined back in.
- DASH Parkour's 3 save files (picked in the game's save code panel: "Save files / Save code" at the start, LOAD SAVE, Settings): each is kept on its own (`dash`, `dash2`, `dash3`). ERASE FILE N (`POST /api/save/erase`) erases one on every device signed in: the server counts the erases (`ep`), and a device whose copy is from before an erase drops it instead of combining it in. A file's runs count for the account like any other.
- Everyone's times start from zero: only runs timed by this server go on the boards (a save's times from before the leaderboards don't).
- Scores are stored under the player's number, so a new name shows everywhere at once. Only each player's best per board is kept.
- Wumpus Hunt: the board is the longest win streak in points (Normal 1, Blindfolded 2, Mega Mode 3, Predator 2), put on the board once the streak ends (no live "on a streak"): a death, leaving a round half-way (so a hard cave can't be skipped), or closing the page. A game played before setting a name can still be put on the board for 15 minutes after. A round left alone for 30 minutes ends the streak; between rounds (after a win) it waits 12 hours. Games going on survive a restart of the server.
- Maze Man 2: the board is the highest level reached. The server makes every maze (`scores-maze.js`, the game's own rules), and at each exit the game sends every step it took (60 a second, on a 1/1024-tile grid). The server replays them: no step faster than walking, none into a wall, the Larrys chasing exactly as they did in the game (the server hands out their random seed), and the exit reached without being caught. Only then does the next level count. A level that doesn't check out ends that game's counting. A game played before setting a name can be put on the board too.
- Generic Platformer and Path of Light (`scores-timed.js`): the server times every level itself, from the game's "go" to its "goal", and stops its clock while the game is paused. About once a second the game checks in its position, and each one must be reachable from the ones before it at the game's top speed (walking plus the fastest moving platform, jumps and trampolines; a second of slack for the internet). A pause must end where it began, the last position must be on the goal (worked out from the game's own levels; Path of Light's two random levels are built from a seed the server hands out), and no level time can be under 1 second (`MIN_MS`). Generic Platformer: a respawn starts the level's time again, as in the game; a board per level, and a total that is the sum of a player's best level times (once all 9 have one). Path of Light: one go from the first level to the end, deaths included; a board per level and one for the whole go. Times are in milliseconds. The games send what happens one event at a time, in order (`dk-scores.js` on the website): the server drops an event that arrives after a later one, so two sent at once could lose the "resume" that starts its clock.
- A score that fails a check is denied at once, and that player alone sees it ("Denied" and why) on that board for 24 hours.
- DASH Parkour speedruns (`scores-dash.js`): timed like the other two, from the game's "go" to its finish, with the server's clock stopped whenever the game's run clock stops (the menu, dying and appearing again, a red light, the start line in multiplayer, a cutscene, the page out of view). Each position must be reachable at the level's top speed (running plus its belts; trampolines and rising arenas upwards) and inside the level; a launcher only sends you to its own target from on top of it, a respawn only puts you on the start or a checkpoint you touched, and X-4 goes part by part, then the vortex and the chase. The finish must be on the level's portal (1-4, 2-4, 3-4: on the boss arena; X-4: in the chase), and no level time can be under 1 second (`MIN_MS` in `scores-dash.js`). The levels come from the game's own level data: if they change, `node scores-dash.js --levels ../dash-parkour.html` prints the new table (the tests fail until it's updated). Multiplayer race, linked and freeze times count; relay, a run you watched part of, or admin tools don't (the game doesn't send them). Boards: `dash-1` (1-1) to `dash-16` (X-4, the final chase included), each area's total (`dash-a1`, `dash-a2`, `dash-a3`, `dash-ax`) and the full game (`dash-total`): the sum of a player's best level times, once each level has one.
- DASH review: a time that would make its board's top 20 waits ("Pending", to that player only) and the game sends its recording. A phone notice (the party server's ntfy topic, `dash-party notify on`) links to the run on the admin page (`/admin/?run=ID`): watch it (DASH plays it in the page, `/dash-parkour/?review=ID&embed=1`), with a bar to go back to anything suspicious (marks for deaths, menus, checkpoints, launchers and X-4's parts) and a speed slider (0.25x to 6x, 2x to start), and Approve or Deny it, signed in as Digitsofpi, Kineto or a helper. (`/dash-parkour/?review=ID` alone still works, with its own Approve and Deny.) Only Dash is recorded (20 times a second): the enemies and the boss's attacks you see are the game's own. `dk-scores pending` lists them too (`approve` / `deny ID`). The recording is deleted once the run is reviewed. Note: while a board has fewer than 20 players, every new best on it is a top-20 time.
- DASH Parkour playtime: the time spent playing levels (solo, multiplayer, runs, old levels again), not menus, pauses or watching someone else, and only with a key pressed (or the screen touched) in the last 2 minutes. The game checks in about every 10 seconds with the time it played; the server never adds more than the real time since that player's last check-in, nor more than 15 seconds at once, so a second tab adds nothing. No daily limit. Every browser counts it, under a device id until it has a username (kept a year after it last played); setting a name adds the device's time to it. Boards: `dash-play` (all time) and `dash-play7` (this week: Sunday to today, the Pi's time, so it starts again from nothing every Sunday at midnight; it was the last 7 days until 2026-12-12), in `play.json`. The same for every game's playtime and deaths boards.
- Tests: `node --test scores-server.test.js`

| Command | What it does |
|---|---|
| `dk-scores` | players, boards and games going on now |
| `dk-scores top [BOARD]` | a board's top 100 (hidden players marked). Boards: `wumpus`, `maze`, `gp-total`, `gp-1` to `gp-9`, `pol-total`, `pol-1` to `pol-9`, `dash-1` to `dash-16`, `dash-a1` `dash-a2` `dash-a3` `dash-ax`, `dash-total`, `dash-play`, `dash-play7` |
| `dk-scores pending` | DASH runs waiting for review, with their links |
| `dk-scores approve ID` / `deny ID` | put a waiting DASH run on its board, or turn it down; or approve or deny a password reset |
| `dk-scores resets` | password reset requests (whether the device asking ever signed in to that account), with their links |
| `dk-scores players [TEXT]` | accounts, or those whose names contain TEXT |
| `dk-scores rename NAME NEW` | another name for a player (their scores stay) |
| `dk-scores hide NAME` / `unhide NAME` | hide-ban: their scores only show to themselves |
| `dk-scores remove BOARD NAME` | take a score off a board (`dash-play`: all of their DASH playtime) |
| `dk-scores restore BOARD NAME SECONDS` | put a time back on a board (a run denied or removed by mistake), if it's their best there: `dk-scores restore dash-14 FILIPE 41.35` (`dash-14` is X-2). Also in the admin page: Players, open the account, Put a DASH time back |
| `dk-scores banned` / `dk-scores unban NAME` | the banned usernames, or let one be used again |
| `dk-scores deleted` / `dk-scores undelete NAME` | accounts their players deleted on the Account page (each kept 30 days, then gone for good; the username stays taken until then), or put one back with its scores and progress. Also in the admin page: Players, Deleted accounts |
| `dk-scores erase NAME` | erase all of a player's DASH runs: their time on every DASH board, runs waiting for review, "Denied" notes (asks for the name again; playtime, progress and the account stay) |

### DASH: game errors, old times, the steady check, names

- **Game errors** (`POST /api/oops`): when DASH hits an error while drawing a frame it now keeps going (it puts the drawing back in order and draws the next frame) instead of freezing, and sends the error once per visit (at most 5 different ones, 10 an hour per address) with where it happened: the scene, level, boss, menu, multiplayer and Dash's position. They're in the journal as `[oops]` (`journalctl -u dk-scores | grep oops`) and the last 50 on the admin `/oops` command. Use these to find the cause of a freeze.
- **Old times got slower** (once, on the update after Dec 9, 2026): DASH times set before the game's clock fix (`DASH_CLOCK_LIVE`, Dec 9 03:15:50 UTC) got 0.5 s added, 1.5 s on the boss levels (1-4, 2-4, 3-4, X-4), so newer, fairly timed runs can beat them without wiping the boards. The boards from before are kept in `boards.before-nerf.json`, and `dash-nerf-20261209.done` stops it running twice.
- **Digitsofpi's and Kineto's test runs**: a level where they used an admin tool that helps (fly, noclip, invincible, air jump, flipped gravity, teleporting, slow motion, or the orbital cannon killing a boss) is denied ("admin tools used (...)"): the game says which with the finish. The rainbow trail, freecam (Dash waits) and spectating don't count.
- **The steady check**: the game sends its own run clock with every pause, resume, checkpoint and finish. If it falls more than 0.4 s behind the server's clock (`DASH_LAG_MS`, 5 samples or more), the run goes to review whatever its place, and the review says how far it fell behind. Approving it puts it on the board with that lag added (the time the player really took). A browser can't be trusted for tenths of a millisecond (the game counts in 60ths of a second), so the server's own clock is the time, and this catches a game slowed down on purpose.
- **Reserved names**: `NAME_ALIASES` in `scores-server.js` gives a name to another account without showing it (`digitsofpi314159` signs in to Digitsofpi). Nobody else can take it or rename to it.
- **Search** (`GET /api/find?q=`, 40 per 10 s): up to 8 players matching the text, with their 3 best places; the leaderboard page's search uses it.

### Internet addresses and places

The scores server keeps the last 5 internet addresses each account is used from (updated at most every 10 minutes, local addresses skipped), for 90 days (the account box says so). Only Digitsofpi and Kineto see them, on the admin page's Players tab.

The places come from a free city database read on the Pi, so no address is ever sent anywhere: `dk-geoip` downloads **DB-IP's IP to City Lite** (`/var/lib/dk-scores/geo/dbip-city-lite.mmdb`, about 125 MB, CC BY 4.0: "IP Geolocation by DB-IP", https://db-ip.com) and the watchdog runs `dk-geoip auto` to get the new one each month. `dk-geoip status` shows which one is there, `sudo dk-geoip` gets it now. The scores server notices the new file by itself. Without it, the Players tab still shows the addresses, without places.

`dash-party update` installs `scores-geo.js`, `dk-geoip` and the newest `dash-party` and `dk-scores` commands. The watchdog installs every `scores-*.js` from GitHub, but on purpose never the commands it runs as root, so run `dash-party update` once after they change.


## DK Code Lab

People's programs (ProcessingJS, p5.js, HTML) for DK Code Lab, under their D&K accounts: `scores-lab.js`, at `https://party.YOURSITE/scores/api/lab/...`. The plan and the decisions are in `docs/code-lab` (DECISIONS.md is the reference). The website's side is `/codelab/` (open to everyone since 2026-12-16; `/test/codelab/` sends people there), and its reports are on the admin page's Code Lab tab.

Each program is its own compressed file, `/var/lib/dk-scores/lab/p/xx/ID.lab`, written only when that program changes; `lab/index.json.gz` lists them all for the lists and is rebuilt from the program files if it's lost or behind. A program's code is at most 1 MB as typed; each account's programs at most 50 MB as stored; 10 new programs an hour and 30 a day. Titles and descriptions go through the chat filter (`scores-filter.js`, a copy of the website's), the code never does. `dk-backup` copies it all with the rest of `/var/lib/dk-scores`.

The rest, in `lab/` too: `votes.json.gz` (one vote per account per program), `c/xx/ID.json.gz` (a program's comments: filtered, as typed kept for moderators, deleted ones kept and never shown), `reports.json.gz` with `r/ID.lab` (each program report keeps a copy of the program as it was) and `creports.json.gz` (comment reports), `contests.json.gz` (contests: Digits and Kineto and the helpers post them, people enter their programs), `t/xx/ID.jpg` (each program's 250 × 250 thumbnail, made when it's saved), `profiles.json.gz` (display names, bios, pinned programs, subpages (each one of its owner's programs) and their subscribers), `av/ID.jpg` (approved profile pictures, 256 × 256; `av/new/ID.jpg` waits for a moderator on the admin page's Code Lab tab, with a phone notice; 6 uploads a day) and `notes.json.gz` (each account's newest 60 notifications). Comments are in two sections, Tips & Thanks and Questions, with one level of replies. Reports go after 30 days, and send a phone notice that opens the admin page (`CODELAB_ADMIN`, default `/admin/`). Lists: Recent, Votes, and Hot = votes / (hours since made + 24)^1.5 (`HOT_GRAVITY`, `HOT_OFFSET` in scores-lab.js). Report reasons are `REPORT_REASONS` in scores-lab.js. Comments: 10 in 10 minutes and 100 a day per account; votes 120 an hour (never on your own program or comment); reports 5 an hour; profile changes 20 an hour; subpage posts 30 an hour, new subpages 10 a day. Against bots, these are also kept per address (higher: `IP_LIMITS`), a new account's first week gets 10 programs a day and 5 MB, and Code Lab stops taking new programs, saves and comments (with a phone notice) when its programs reach `LAB_MAX` (8 GB) or the disk has under `LAB_DISK_FREE_MIN` (1 GB) free: both can be set in the service's environment. Like the server's other limits, the hourly ones are in memory and start again when it restarts (the day's count of new programs is kept on disk).

Editing together (since 2026-12-17): a program's owner can let up to 5 people edit it (`collab` in the program's details). While it's open, the people editing it share a room in the server's memory (the text, the last 400 changes, who's there): changes are merged with `scores-ot.js` and reach the others by long-polling `/api/lab/live` (held up to 25 seconds; its own limit, 1500 a minute per account). Nothing of a room is on disk: a restart ends it (the pages reload the saved code), and a room nobody's in for 10 minutes goes.
