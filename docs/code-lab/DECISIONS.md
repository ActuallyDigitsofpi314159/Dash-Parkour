# DK Code Lab: settled decisions

Treat these as fixed. Don't change them without asking.

## Programs
- Three formats: ProcessingJS (ka compatibility mode, as close to Khan Academy as possible), p5.js (pinned runtime), and HTML/CSS/JS (three separately editable files).
- No unpublished state. A program is either visible in lists or hidden. Hidden programs open only by direct link or from the creator's profile. Hidden programs can have spin-offs, and those can be visible.
- No unpublishing. Owners can only delete.
- Deleting a program also deletes its comments and votes. Spin-offs remain.
- Source cap: 1 MB, counted as typed, stored compressed.

## Spin-offs
- A spin-off is an independent program with its own ID, author, source and title, plus a parentProgramId.
- Changes to the parent never change the spin-off, and vice versa.
- Each program stores only its immediate parent. The original ancestor is found by following parents.
- Spin-offs show "Spin-off of [parent title] by [parent author]" with a link to the parent.
- If the parent is deleted, the spin-off shows "Spin-off of a deleted program by [author]." Keep the parent's title and author as a record.
- Owners cannot disable spin-offs.
- A project page shows direct spin-offs only.

## Discovery
- Three lists: Recent, Votes, Hot.
- Hot: time-decayed vote score, like Khan Academy's Hot list. Exact formula and constant TBD. Show before enabling.
- Search: title matches first, then votes.

## Comments
- Flat list. No threaded replies.
- Masked with #####, not rejected. Store the original privately for moderators; show the masked version publicly.
- Authors can edit and delete their own comments. Deletion is soft (kept for moderation) and disappears from the UI with no placeholder.
- Upvote and downvote. One vote per account per comment, enforced on the server. Vote changes are rate-limited.
- Owners can pin and lock comments. Locking blocks new comments.
- Comment reports are separate from program reports and from player-chat reports.

## Program votes
- One active vote per account per program, enforced by a unique key on (programId, accountId).
- The Votes list uses server data only.

## Program reports
- Reasons for now: AI-generated, inappropriate, stolen or plagiarized. Full list TBD. Keep it in one config value.
- Separate Code Lab collection, not reports.json.
- Store a server-side snapshot of the code at report time.
- Reporting never automatically bans the author or deletes the program. Moderators decide.

## Publish flow
- Shows: "This program is released under the MIT license." The user must confirm.
- Each saved program includes an MIT license header. Spin-offs keep the original's copyright notice.

## Decided 2026-12-16 (planning Phase 1)
- **Permanently banned authors:** their programs stay on disk but (since 2026-12-23) don't open for anyone, links included. Each program stores its author's display name when it's saved, so spin-off credit still works after the account record is gone.
- **Hiding:** owners can hide and unhide their own programs (list visibility only). Moderators can hide any program; a program a moderator hid can't be unhidden by its owner. Deletion stays the only removal, so there is still no unpublishing.
- **Creator's profile:** a "programs by this creator" list, hidden programs included. Nothing else: no bio, followers or other profile content.
- **MIT header:** the server adds it, in each format's own comment syntax (`/* */` for ProcessingJS, p5.js, CSS and JS; `<!-- -->` for HTML). It doesn't count toward the 1 MB cap. If an edit removes it, the server puts it back. A spin-off keeps every earlier copyright line and adds its new author's.
- **The 1 MB cap** counts UTF-8 bytes of the source as typed; an HTML program's three files count together.
- **Temp-banned accounts** can view Code Lab programs and lists (as they can view leaderboards) but can't create, edit, vote, comment or report.
- **Frontend, runner origin and editor:** decided while building Phase 7 (below).

## Decided 2026-12-16 (building Phases 2 to 7)
- **Hot:** votes / (hours since it was made + 2)^1.8. The constants are `HOT_GRAVITY` and `HOT_OFFSET` in scores-lab.js; a bigger gravity lets new programs take over sooner.
- **Lists:** a program is in Recent, Votes, Hot, search and a parent's spin-off list only when it isn't hidden (by its owner or a moderator) and its author's account still exists.
- **Search:** title matches first (the whole title, then titles starting with it, then a word starting with it, then anywhere), then creators' names; each group by votes.
- **Votes:** one per account per program, and you can vote for your own program (as on Khan Academy).
- **Spin-offs:** a spin-off of a hidden program is allowed (its link was shared). The spin-off list shows direct spin-offs; a program also shows its original at the top of the chain. A deleted program's title and author stay as its spin-offs' credit.
- **Comments:** up and down votes, the program's owner pins and locks, the author edits (the earlier text is kept for moderators) and deletes (kept for moderation, never shown, no placeholder). Comments by an account that's gone aren't shown.
- **Report reasons:** AI-generated, Inappropriate, Stolen or plagiarized, in one setting (`REPORT_REASONS`) until the project guidelines settle the list.
- **Moderators' decisions** on a program report: dismiss, hide (sticks: the owner can't show it again) or delete. On a comment report: dismiss or delete. None of them bans; that stays the Players tab.
- **Editor:** Ace 1.36.5 from cdnjs. **Runtimes:** processing.js 1.6.6 and p5.js 1.11.1, pinned, from cdnjs.
- **Runner:** for now each run is an `<iframe sandbox="allow-scripts" srcdoc>` made from `/codelab/runner.html`'s text: an opaque origin with a strict Content Security Policy (no network but the pinned runtimes, no storage, no cookies, no parent). **Before Code Lab is public, the runner should move to a domain of its own** (as Khan Academy's kasandbox.org), so a browser bug in the sandbox can't reach digitsandkineto.com.
- **ProcessingJS** works as on Khan Academy: angles in degrees, `draw = function () {}`, `mouseIsPressed`, `keyIsPressed`, `println`, `Program.restart`. Khan Academy's images and sounds (`getImage`, `getSound`) aren't there yet.
- **Loop protection:** a `for`, `while` or `do` loop with braces that runs 2.5 seconds without the page drawing is stopped with a message. A loop without braces isn't protected.

## Decided 2026-12-16 (after the first test-site version)
- **Error Guy** (Code Lab's own take on an error buddy) checks the code as it's typed, with JSHint on the page (it reads the code, never runs it), plus a tag check for index.html and a { } and name: value check for style.css. He's strict: undefined names (with "Did you mean ...?"), missing semicolons, lines that do nothing, unclosed brackets and tags. While he has something to say, the program keeps running its last version without problems, and a program that has problems when it's opened doesn't start. A mistake while it runs shows in the console, and Error Guy says it too.
- **//ignore errors** at the top of the code (in the comments before any code) keeps Error Guy quiet, and the code runs anyway. **//forever loops** turns loop protection off (a loop that never ends then freezes the program, and can freeze the page it's open on).
- **Live editing** (ProcessingJS and p5.js): an edit that only changes functions (draw, a screen's function, any function f() {} or f = function () {}), or only what a var starts as, goes into the running program without restarting it; variables keep their values. Any other change runs it again from the start. A new setup() in p5.js also starts again. HTML programs always run again.
- **Comments** have two sections, **Tips & Thanks** and **Questions**, and one level of replies (answers, for a question). Only a comment, not a reply, can be pinned. Deleting a comment takes its replies out of sight.
- **Contests:** only Digits and Kineto and the helpers post, edit, close and delete contests, and pick winners (in order). Anyone signed in enters one of their own programs (not a hidden one); one entry per account per contest, entering again swaps it. Entries whose program is deleted or hidden drop out. Contest text isn't filtered (only staff write it), and its links are clickable.
- **Helpers and /test:** the test site already opens for helpers as well as developers; the admin page's Code Lab tab (reports) stays developers-only.
- **Public on the main site (2026-12-16):** Code Lab moved from `/test/codelab` to `/codelab`, in the main menu, with its reports on the main admin page. `/test/codelab` sends people on to it. The runner is still on digitsandkineto.com (an opaque-origin sandbox, see Runner above): moving it to a domain of its own is still to do.

## Decided 2026-12-17 (the second round)
- **Own votes:** nobody votes on their own program or their own comment (the server says no with 403; the page shows the count without a button). Votes people had already given themselves are dropped when the server starts.
- **Hot** is now votes / (hours since made + 24)^1.5 (was + 2 and ^1.8): the + 24 stops a couple of quick votes in the first hours from beating everything, and the gentler 1.5 keeps a good program near the top for a few days.
- **The program page:** a big Restart, then Spin-off, then Save (owner only), then votes, a full-tab button (p5.js and HTML) and a settings gear: run as I type, the canvas size (ProcessingJS), how much of the 1 MB is used, and Edit / Hide / Delete for the owner (Report for anyone else). Under it, four tabs: About (the description and comments), Documentation, Guidelines, Spin-offs.
- **Canvas size (ProcessingJS only):** width and height each 400, 500 or 600, saved with the program (400 × 400 isn't stored); a spin-off keeps its parent's. It's shown scaled down when there isn't room.
- **Full tab (p5.js and HTML):** the program in a tab of its own (`/codelab/full.html`), in the same sandboxed runner, with a Fullscreen button.
- **Thumbnails:** saving (and publishing) takes a 250 × 250 JPEG of the canvas (the middle of the biggest canvas; HTML programs without a canvas get none). The server takes only a JPEG at most 256 × 256 and 60 KB (`lab/t/xx/ID.jpg`), and serves it as an image only (`/api/lab/thumb`); a moderator-hidden program's isn't served.
- **Documentation** is `codelab/docs.txt` on the website: categories per language, and each name points to a Code Lab program that explains it (an empty id shows "coming soon"). Editing that file is all it takes.
- **Guidelines** are in codelab.js (`GUIDELINES`), shown in their tab and linked from the publish box.
- **Profiles** at `/profile/NAME` (GitHub Pages has no page per name: `/404.html` is the profile page and reads the name from the address). A profile has a display name, a bio (500 characters, filtered), up to two pinned programs, the list of their programs (hidden ones only for themselves) and their subpage.
- **Display names** (30 characters) are shown in Code Lab only (comments, cards, profiles), never in games or leaderboards. They go through the chat filter, can't be another account's username, and can't be a reserved name (Digitsofpi, Kineto, admin, moderator, helper, dev and others: `RESERVED` in scores-lab.js), unless the account is a developer's. The username is always shown next to it on hover and on the profile. Laser and living names, and DEV and HELPER tags, show wherever a name does.
- **Subpages (2026-12-17: they are programs):** an account's subpage is one of its own programs (not hidden by a moderator), chosen from the program's settings ("Make this my subpage") or from the profile. That program gets a Subscribe button and an Updates tab where only its owner posts; each update notifies the subscribers and opens the program. Every other program of theirs shows a chip that leads to it. Moving the subpage to another program keeps its subscribers and updates. Older subpages that have no program ask their owner to pick one.
- **Notifications:** a comment on your program (or a question), an answer or reply to your comment, a reply in a thread you've replied in, and a post on a subpage you follow. The newest 60 per account are kept (`lab/notes.json.gz`). The site's header shows the signed-in name with a count of new ones and a menu (profile, notifications, Code Lab, account).
- **ProcessingJS:** `var externals;` (with no value) is no longer an error: Processing's own `externals` (`canvas`, `context`, `sketch`) is kept, as on Khan Academy.
- **Against bots** (a bot can make 60 accounts an hour from one address, and each would get 50 MB): Code Lab's per-account limits are also kept per address, higher, since a school or family shares one (`IP_LIMITS`: 40 new programs an hour, 600 saves, 60 comments in 10 minutes and 600 a day, 600 votes an hour). A new account's first 7 days get 10 new programs a day and 5 MB of space (`NEW_DAYS`, `NEW_CREATE_DAY`, `NEW_ACCOUNT_MAX`). New programs, code saves, thumbnails, comments and subpage posts stop (507, "out of room", with a phone notice every 6 hours) when Code Lab's programs reach `LAB_MAX` (8 GB) or the disk has under `LAB_DISK_FREE_MIN` (1 GB) free. Votes, deletes and hides still work. Staff aren't limited by these.
- **First day, and gone accounts** (2026-12-23, after brand-new accounts uploaded junk 1 MB programs): in an account's first 24 hours one program's code can be up to 256 KB and all of them together 1 MB (`NEW_PROGRAM_MAX`, `NEW_CODE_MAX`; a spin-off of someone else's program may be as big as that one). A deleted or banned account's programs can't be opened by anyone, links included; undeleting the account brings them back.
- **What a program can reach (2026-12-17):** nothing on the internet (no fetch, WebSockets, images, fonts or sounds from elsewhere), except scripts from jsDelivr (`cdn.jsdelivr.net`, which also serves any GitHub repository: `/gh/USER/REPO@VERSION/FILE`) and GitHub Pages (`*.github.io`). Raw GitHub file links (`raw.githubusercontent.com`) can't work as scripts in browsers, so they aren't allowed; jsDelivr's `/gh/` serves the same files. Code Lab's own ProcessingJS, p5.js and Acorn files moved from cdnjs to jsDelivr (the same versions). WebRTC is taken away from programs (it isn't covered by the page's policy). A program that sends its frame to another page or site is stopped and the console says why (the request itself has gone by then: browsers can't block a frame leaving, only notice it). Error Guy doesn't say names are undefined in an HTML program that loads a script from outside, since he can't know what it defines.
- **localStorage in programs:** each program has its own, kept by Code Lab in the website's storage under `dk-codelab-ls:` and the program's id (`new-pjs` and so on before it's saved). Strings only, 100 KB a program (more throws QuotaExceededError, as a browser does), 1 MB for all programs together on a device (the oldest go first). It stays on that device and isn't saved with the program. sessionStorage is the program's own too, gone when it stops. The program never sees the website's own storage (where the D&K key is). Code is `codelab/program-store.js`.
- **Code Lab is a site of its own (2026-12-17):** its own header (Browse, Contests, New program, light/dark, notifications, the name menu) and footer, its own stylesheet; the studio's header and `site.css` aren't loaded. The one way back is the D&K logo at the top right. `/404.html` gives profile addresses Code Lab's look and every other address the studio's. The studio's name menu says "Community programs" for Code Lab and has no Account item (account and profile will be merged later).
- **Light mode** looks like Khan Academy's programming pages (white, Lato, blue `#1865f2`, gray borders), with none of its names or logos; dark is the default. The choice is kept on the device (`dk-codelab-theme`). The editor's theme follows it.
- **No emojis** in Code Lab's own interface: icons are small SVG line drawings in codelab.js (`ICONS`).
- **Lists scroll forever:** the next page loads as the end comes into view (a Load more button stays only as a fallback).
- **Search by creator:** "Creators" searches usernames and display names.
- **Guidelines:** no politics and no preaching or pushing religion (a program about a holiday or a culture is fine); "Politics or religion" is a report reason.
- **Profile pictures:** a 256 × 256 JPEG (at most 60 KB) the browser crops to a square; a moderator approves or rejects it in the admin page's Code Lab tab before anyone sees it (`lab/av/new/ID.jpg` waiting, `lab/av/ID.jpg` approved). The owner is told which. 6 uploads a day. No photos of real people.
- **Pictures and sounds (getImage, getSound):** Code Lab's own, made in `codelab/media.js` (pictures drawn on a canvas, sounds made with Web Audio), so programs download nothing. Khan Academy's names give the closest of ours, and the console says which. The editor shows a picker when you click inside the quotes of getImage("...") or getSound("..."). Adding one is a line in media.js.
- **Number scrubbing:** clicking a number in the editor puts two small arrows over it; dragging them left or right changes it (and the running program). Nothing else appears.
- **Error Guy** doesn't warn that a variable is declared twice when both are `for (var i ...)` loops.
- **The chat filter** reads a word split by a space as one only when it ends where a typed word ends, so "who really" is no longer "wh0re" (`scores-filter.js`, `assets/dk-multiplayer.js`).
- **Links in text (2026-12-17):** comments, subpage updates and bios keep links to Code Lab programs (`digitsandkineto.com/codelab/?p=ID`, written any common way; stored as one form), and the website shows each as the program's card (picture, title, maker: `/api/lab/cards`). Every other link is still ### (the chat filter). At most 10 a post.
- **Notifications** are a dropdown under the bell, 20 at a time, the next ones loading as you scroll. Opening it clears the count; each one stays darker with a dot until it's clicked (or "Mark all as read"). The newest 300 are kept per account. `?notes=1` still shows them on a page.
- **Profile pictures:** dev and helper accounts' own pictures show at once (no check). Everyone else's says it's waiting, in the edit box and under the picture on their profile.
- **Save** works with no changes too: it takes a new thumbnail of the program as it is now. **HTML programs' thumbnails** are the page itself (its top-left corner, drawn through an SVG image of it) unless a canvas fills a good part of it.
- **Editing together (2026-12-17):** a program's owner can let up to 5 people edit it with them (the gear → "Edit together…", by username; they get a notification). They can change the code, the canvas size and the thumbnail, and save; they can't rename, hide, delete or invite, and the program stays the owner's (author, copyright lines, space). The program page says "Made together with …". A collaborator can leave; the owner can take anyone off.
- **Live:** while such a program is open, everyone editing it shares a room on the scores server (in memory: `rooms` in scores-lab.js): each change goes there as insert / delete steps, merged with changes made at the same time (operational transformation: `dash-server/scores-ot.js`, the same code in codelab.js), and reaches the others within a moment by long-polling (`/api/lab/live`: it answers as soon as there's something new, or after 25 seconds). A bar over the editor shows who's there, each in a color, and their cursors show in the code in that color. Saving works as before for any of them; the others hear who saved. A room nobody's in for 10 minutes goes, with any changes nobody saved.
- **Why not WebRTC:** WebRTC connects the people's computers to each other directly. That shows each one's internet address to the others (these are kids), needs outside servers to find a way through home routers (and still fails on some school networks), and leaves our server unable to check who may edit. Going through our server keeps addresses private, works on any network that can open the site, and the server checks access on every change. It needs no new service: the scores server does it.
- **Light or dark** is asked on the first visit on each device (light: like Khan Academy's pages; dark: made for coding). Closing the box keeps dark.
- **Votes** you've given show green (up) or red (down).
- **Comments:** a "Post a comment" button (or "Ask a question") beside the comment tabs jumps down to the comment box under them, once a tab has 2 or more. HTML programs' thumbnails stay automatic (taken from the screen when saved), not picked. Images and sounds as program assets wait: DK Converter covers that for now.
