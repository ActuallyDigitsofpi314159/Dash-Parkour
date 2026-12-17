# DK Code Lab: build brief

## 0. Before you start

Read these before writing any code:
- `docs/code-lab/HANDOFF.md`: the engineering handoff. Its sections on accounts, moderation, bans, persistence and security are binding.
- `docs/code-lab/COMMUNITY.md`: the spin-off, comment and community spec.
- `docs/code-lab/DECISIONS.md`: the settled decisions.

Then read the existing code. The handoff documents are a summary, and the code is the source of truth:
- `dash-server/scores-server.js` (accounts, `playerFor()`, `over()` rate limits, `body()`, the `/api/report` and `/api/bug` handlers, `staffCheck()`, `notifySend()`, the flush and save logic)
- `dash-server/scores-server.test.js` (follow its test style)
- DigitsAndKineto `assets/dk-scores.js` (`window.DKScores`, especially `call()`)
- DigitsAndKineto `admin/admin.js` (the Reports tab, for patterns to extend)
- DigitsAndKineto `assets/dk-multiplayer.js`: the chat filter near line 3044 and `cleanChat` near line 3278

Do not start coding until you've read these and written a short plan. The plan should cover the files you expect to change, the new files, and the order of work. Show it for approval and wait.

## 1. What we're building

DK Code Lab is a creative-coding platform under Digits & Kineto. It replaces Khan Academy's programming community, which is shutting down, and its users come from that community. Users write programs in a browser, publish them, discover them, vote on them, comment on them, and make spin-offs (remixes) of each other's work.

The program is the center. Community features exist to support programs. This is not a social network. Don't add messaging, followers, profiles beyond what the account system already has, or general forum posts.

Preserve compatibility with existing Khan Academy ProcessingJS programs. Don't silently translate ProcessingJS into p5.js.

The goal is to make programming collaborative and iterative: someone makes something, others learn from it and build on it.

## 2. Hard constraints

**Accounts.** Reuse D&K accounts. Do not build a second login, password system or user table. Identity is the stable numeric account ID from `playerFor(req)`, resolved from the `X-DK-Key` header. Never use usernames as foreign keys, since usernames can change. Never trust a role or user ID from the browser.

**Scores server.** It's a Node.js service with no external dependencies, and that must stay true. Use only built-in modules (`zlib`, `crypto`, `fs`, `http`). It runs on a Raspberry Pi. Don't disrupt the multiplayer party server, which is a separate service.

**Storage and the microSD card.** The existing store rewrites whole JSON collections on a timer. Program source must not go in those files. Give each program its own file, write it only when it changes, and use write-to-temp-then-rename. The Pi has a 128 GB microSD card, so write volume matters. Compress all program data with zlib brotli or gzip.

**Request size.** `body()` returns `{}` silently when a request exceeds its limit, which makes errors look like "missing field." Code Lab's save route must set an explicit limit above the 1 MB program cap and return a clear 413 error when a program is too large. Never fail silently.

**Size cap.** Each program is capped at 1 MB of source, counted as typed (uncompressed) and stored compressed. Over the cap, the save is rejected and nothing is written.

**Security.** Program code is untrusted. It never runs in the main site's JavaScript context. Run it in a sandboxed iframe on an isolated origin with a strict Content Security Policy. Don't expose `DKScores`, `localStorage`, auth keys or parent APIs to a program. Use a `postMessage` protocol with per-run nonces, checking the iframe's `contentWindow` rather than relying on `event.origin`. Start with `sandbox="allow-scripts"` and don't add `allow-same-origin` without an explicit reason. Reset the runner when a program is re-run or closed.

**CORS.** A new subdomain must be added deliberately to `ALLOW_ORIGINS`. Don't assume it's allowed.

**Server authority.** Every check happens on the server: ownership before edit or delete, one vote per account per program or comment, comment and report rate limits, lock status before comments. The browser only renders.

**Chat filter.** The existing filter runs only in the browser, so it's bypassable. Code Lab applies the same filtering on the server to comment text, titles and descriptions. Don't run it on program source. Vendor the word list and matching logic into a server module, because the `obscenity` npm package would add a dependency.

**Account enforcement.** Temporary and permanent bans apply to Code Lab. A banned account can't create, edit, vote, comment or report.

**Scope.** Work incrementally. Don't add asset uploads, private messaging, or features outside this brief. If something isn't covered here, ask.

## 3. Settled decisions

Treat these as fixed. The full list is in DECISIONS.md, which is the reference.

## 4. Build phases

Build in this order. After each phase, stop, summarize what changed, list the tests, and wait for approval before continuing.

1. **Storage and program CRUD.** Create, read, save and delete programs. Enforce the size cap with an explicit 413, use compression, and enforce per-account limits on creates and saves. Tests: oversized rejection, ownership checks, and saves don't rewrite unrelated files.
2. **Discovery.** Recent, Votes and Hot lists, and title-first search. Show the Hot formula before enabling it.
3. **Program votes.** Unique votes, server-side counts, and the Votes list.
4. **Spin-offs.** Create a spin-off from a program, store the parent link, show attribution and direct children, and handle deleted parents with the tombstone record.
5. **Comments.** Flat list, server masking with private originals, edit and soft delete, comment votes, pin and lock, and comment reports.
6. **Program reports and admin.** Report submission, a Code Lab Reports tab in the admin page (using `staffCheck()` for permissions), and decisions that hide, delete or leave programs alone without banning authors.
7. **Frontend.** The editor and runner, the publish flow with the MIT notice, and the program, spin-off and comment UI.

## 5. Open items: ask, don't guess

- Editor library. Not chosen. Propose two or three options with tradeoffs.
- Where the frontend lives. Possibly a new subdomain, which requires CORS and CSP changes. Propose options.
- Runner origin. The isolated origin for untrusted code isn't decided. Propose a design.
- Program report reasons. Placeholder list only.
- Hot formula constant. Show before enabling.
- Search at scale. Propose a simple approach for now (title match over an index file). Don't add a database without asking.

## 6. Things to verify, not fix

- The `/api/report` route uses the default 4 KB body limit. A long chat in a report may be silently dropped, and the existing test doesn't cover it. Confirm with a test and report it. Don't change existing report behavior without approval, because it's live.
- The in-memory rate-limit buckets reset on restart. Note this for Code Lab. Don't change the existing ones.

## 7. Working style

- Read before writing. Follow the existing code conventions, comments and test style.
- Keep changes small and reviewable. Prefer several small commits to one large one.
- Don't change existing game behavior, the party server, or the existing account and ban logic.
- When unsure, stop and ask. A question costs less than a wrong guess in a system that handles accounts and user code.
