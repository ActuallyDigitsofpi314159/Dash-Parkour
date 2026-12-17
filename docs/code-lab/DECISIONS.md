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
- **Permanently banned authors:** their programs are kept, hidden. Each program stores its author's display name when it's saved, so spin-off credit still works after the account record is gone. Moderators can delete the programs.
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
- **Runner:** for now each run is an `<iframe sandbox="allow-scripts" srcdoc>` made from `/test/codelab/runner.html`'s text: an opaque origin with a strict Content Security Policy (no network but the pinned runtimes, no storage, no cookies, no parent). **Before Code Lab is public, the runner should move to a domain of its own** (as Khan Academy's kasandbox.org), so a browser bug in the sandbox can't reach digitsandkineto.com.
- **ProcessingJS** works as on Khan Academy: angles in degrees, `draw = function () {}`, `mouseIsPressed`, `keyIsPressed`, `println`, `Program.restart`. Khan Academy's images and sounds (`getImage`, `getSound`) aren't there yet.
- **Loop protection:** a `for`, `while` or `do` loop with braces that runs 2.5 seconds without the page drawing is stopped with a message. A loop without braces isn't protected.
