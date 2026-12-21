# DK Code Lab — Engineering Handoff

> Where this differs from DECISIONS.md (for example, "unpublish"), DECISIONS.md wins.

## 1. Project overview

Build **DK Code Lab**, a creative coding platform and community under Digits & Kineto.

The motivation is to provide a dedicated home for programming creators, particularly people coming from Khan Academy's programming community.

This is a programming-focused platform, not a general-purpose discussion forum.

The primary goals are:
- Let users create and run programs in a browser.
- Publish programs for other people to discover.
- Browse and search published programs.
- Vote on programs.
- Create remixes/spin-offs of other people's programs.
- Preserve compatibility with existing Khan Academy ProcessingJS programs.
- Reuse the existing Digits & Kineto account system.

**Important:** DK Code Lab is not implemented yet. The repositories below contain the existing D&K website, account system, scores backend, and moderation system. Do not assume a Code Lab API or database already exists.

## 2. Existing repositories

### Frontend website
Repository: https://github.com/ActuallyDigitsofpi314159/DigitsAndKineto

This is the main Digits & Kineto website.

Relevant existing files:

- `assets/dk-scores.js` — centralized frontend account/authentication library.
- `account/` — account page.
- `admin/admin.js` — existing administration dashboard.
- `admin/index.html` — admin page.
- `admin/admin.css` — admin styling.
- `README.md` — website structure and development documentation.

The website is primarily HTML, CSS, and JavaScript.

### Backend
Repository: https://github.com/ActuallyDigitsofpi314159/Dash-Parkour

Relevant files:

- `dash-server/scores-server.js` — centralized D&K accounts, authentication, scores, reports, bans, saved progress, and admin API.
- `dash-server/scores-server.test.js` — existing backend tests.
- `dash-server/scores-*.js` — game-specific score validation.
- `dash-server/README.md` — deployment, server architecture, admin functionality, and operational documentation.

The scores server runs on the Raspberry Pi, separately from the multiplayer party server.

It currently listens on:
- Scores server: `127.0.0.1:8792`
- Local admin command server: `127.0.0.1:8793`

The public scores API is:

`https://party.digitsandkineto.com/scores`

The API internally strips the `/scores` prefix and handles routes under `/api/`.

The scores server is built with Node.js built-in modules and currently has no external package dependencies.

**Do not disrupt the existing multiplayer party server.** The scores server is a separate service.

---

## 3. Existing D&K account system

This is the most important integration requirement.

**Do not create a second account system. Reuse D&K Accounts.**

Every D&K game uses the same account and the same browser login.

### Account data

The server stores player records in `players.json`.

The player records contain fields including:

- `id` — stable numeric player ID.
- `name` — username.
- `lc` — lowercase username.
- `keys` — hashes of active device authentication keys.
- `pass` — salted password hash.
- `at` — account creation timestamp.
- `hide` — leaderboard visibility setting.
- `dev` — developer identity, when applicable.
- `helper` — whether the account is an appointed helper.
- `email` — account email, when supplied.
- `lock` — temporary ban information, when applicable.

The account ID is the stable identity. Do not use the username as a database foreign key because usernames can change.

### Username and password rules

Current username rules:
- 3–16 characters.
- Letters, numbers, underscores.
- Case-insensitive uniqueness.
- Certain inappropriate or reserved names are blocked.

Current password rules:
- 8–64 characters for new passwords.
- Passwords are hashed using Node.js `crypto.scrypt`.
- A random salt is generated for each password.

Legacy passwords of 4–7 characters may still authenticate, but password changes require the current minimum.

### Authentication implementation

After registration or login, the server generates a random 24-byte device key:

`crypto.randomBytes(24).toString("base64url")`

The raw key is returned to the authenticated browser. The backend stores only its SHA-256 hash.

A maximum of 10 device keys are retained per account.

The browser stores these values:

- `dk.scores.key` — actual device authentication key.
- `dk.scores.me` — cached public account information.
- `dk.scores.dev` — browser/device identifier.
- `dk.scores.ban` — cached ban information.

Authentication requests send:

`X-DK-Key: <device-key>`

The server's `playerFor(req)` function hashes that supplied key and looks it up in `byKey`.

**Important security distinction:** `X-DK-Dev` is a device identifier, not authentication and not proof of moderator privileges. Actual identity is established by `X-DK-Key`.

### Frontend integration: DKScores

`DigitsAndKineto/assets/dk-scores.js` exposes `window.DKScores`.

Important public methods and properties:

- `DKScores.player` — current account, or null.
- `DKScores.on(fn)` — listen for account changes.
- `DKScores.call(path, body)` — make an authenticated API request.
- `DKScores.refresh()` — refresh account state.
- `DKScores.accountForm(element, options)` — render the normal account form inside a page.
- `DKScores.openNameBox(options)` — open the account popup used by games.
- `DKScores.ban()` — retrieve locally cached ban information.
- `DKScores.checkBan()` — refresh and display ban information.
- `DKScores.sync(game, data)` — synchronize game progress.

For Code Lab, use `DKScores.call()` rather than implementing another login flow.

### How DKScores.call works

The frontend API base is:

`https://party.digitsandkineto.com/scores`

The helper sends requests to:

`API + "/api" + path`

For example:

```js
DKScores.call("/me");
```

sends a GET request to:

`https://party.digitsandkineto.com/scores/api/me`

And:

```js
DKScores.call("/name", {
    name: "username",
    pass: "password",
    mode: "login"
});
```

sends a POST request to:

`https://party.digitsandkineto.com/scores/api/name`

The helper automatically:
- Attaches `X-DK-Key` when available.
- Attaches `X-DK-Dev` as the device identifier.
- Sends JSON.
- Uses `cache: "no-store"`.
- Applies an eight-second default timeout.
- Parses JSON responses.
- Rejects failed requests with an object containing `code`, `error`, and `data`.
- Processes ban information returned by the server.

It also listens for browser `storage` events so account changes in one tab propagate to other D&K tabs.

### Existing account API routes

These are existing server routes, not proposed Code Lab routes:

- `/api/me`
- `/api/name`
- `/api/pass`
- `/api/email`
- `/api/forgot`
- `/api/forgot/state`
- `/api/forgot/finish`
- `/api/signout`
- `/api/delete`

The frontend uses the corresponding shortened paths through `DKScores.call()`, such as `call("/me")`.

Forgotten passwords use a moderator-approved reset workflow. A reset request is associated with the requesting browser/device; Digits and Kineto approve or deny it, and the requesting device then completes the reset.

### Developer and helper roles

The server determines account roles using `roleOf(p)`.

There are three effective levels:

1. `dev` — Digitsofpi and Kineto.
2. `helper` — people appointed by the developers.
3. Normal player — no moderator role.

The server derives these privileges from its player database. Never trust a role supplied by the browser.

There are no ordinary reusable admin keys for website administration anymore. The developers' original DASH admin credentials were converted into normal D&K account passwords during the first sign-in.

---

## 4. Existing moderation and reporting system

The moderation implementation lives primarily in:

`Dash-Parkour/dash-server/scores-server.js`

The dashboard is:

`DigitsAndKineto/admin/admin.js`

The current system has separate collections for:
- Player reports.
- Bug reports.
- Password reset requests.
- Banned accounts.
- Temporary account locks.

The backend persists these in separate JSON files under its data directory.

### Existing player report workflow

A signed-in player can report another player using:

`/report NAME`

in DASH Parkour.

The game sends a request to:

`POST /scores/api/report`

The request contains:

```js
{
    name: "reported username",
    lines: [
        { n: "PlayerOne", x: "message one" },
        { n: "PlayerTwo", x: "message two" }
    ],
    party: "party identifier"
}
```

The server:
1. Requires an authenticated D&K account.
2. Rejects self-reporting.
3. Applies rate limits.
4. Sanitizes the supplied chat.
5. Resolves the reported username to an account ID, if one exists.
6. Creates a unique report ID.
7. Stores the report.
8. Sends a phone notification linking directly to the report in `/admin/`.

A report has this structure:

```js
{
    id,
    at,
    by,
    byRole,
    name,
    pid,
    lines: [
        { n, x }
    ],
    party,
    state,
    decidedBy,
    decidedAt,
    flag
}
```

Where:
- `by` is the reporter.
- `byRole` is `player`, `helper`, or `dev`.
- `name` is the reported username.
- `pid` is the reported account ID, or `0` when no D&K account exists.
- `lines` contains the chat context.
- `state` begins as `"open"`.
- `decidedBy` identifies the moderator who handled it.
- `decidedAt` is the decision timestamp.
- `flag` contains indices of messages specifically selected as offending.

Current chat capture:
- Last 60 supplied messages.
- Username truncated to 16 characters.
- Message truncated to 300 characters.
- Control characters are replaced.
- Messages retain speaker names and chronological order.
- Older reports containing strings are still supported.

The report data is stored in `reports.json`.

Reports are deleted after 30 days.

### Report submission rate limits

Normal signed-in players:
- Maximum 5 reports per hour.
- Cannot report the same target more than once every 30 minutes.

Helpers and developers:
- Maximum 20 reports per hour.

The duplicate-target check returns a success-style response without creating another report.

### Admin review

The admin frontend calls:

```js
DKScores.call("/admin/reports", {});
```

This reaches:

`POST /scores/api/admin/reports`

The response returns reports with open reports first, then decided reports, newest first. The response is capped at 100 entries.

For every report, the admin UI:
- Shows the reported username.
- Shows the report status.
- Shows the reporter and their role.
- Shows the timestamp and party ID.
- Displays the captured chat.
- Highlights messages written by the reported person.
- Allows moderators to select individual offending messages.

### Report decisions

The admin frontend calls:

```js
DKScores.call("/admin/report", {
    id: reportId,
    ban: true,
    flag: [0, 3]
});
```

Permanent ban example.

Temporary ban example:

```js
DKScores.call("/admin/report", {
    id: reportId,
    tempban: 3600,
    flag: [0, 3]
});
```

Dismissal example:

```js
DKScores.call("/admin/report", {
    id: reportId,
    ban: false,
    flag: []
});
```

Valid report states after review:

- `dismissed`
- `temp banned`
- `banned`

Only messages written by the reported player are accepted as flagged messages. Selected lines are passed into the ban workflow and displayed to the banned account in its ban dialog.

If no messages are selected, the ban dialog simply says that an admin issued the ban.

Reports involving someone without a D&K account cannot directly temp-ban or permanently ban that person through this workflow.

### Existing notification behavior

A report sends a phone notification containing:
- Reported username.
- Reporter username.
- A short excerpt of the reported person's messages, when available.
- Direct URL to the report:

`https://digitsandkineto.com/admin/?report=REPORT_ID`

The admin dashboard reads the query parameter and opens the Reports tab with that report highlighted.

Preserve this useful direct-link behavior where practical.

---

## 5. Existing ban system

There are two kinds of account enforcement.

### Temporary ban

Stored in the player's record as:

```js
lock: {
    until,
    at,
    by,
    secs,
    msgs
}
```

The temporary ban:
- Prevents account sign-in and normal account actions.
- Prevents multiplayer.
- Prevents score posting.
- Prevents saving progress.
- Retains the account, scores and saved progress.
- Has a duration supplied in seconds.
- Can be ended early by an authorized developer.

The server allows durations from 1 second through 10 years.

Temporary bans also immediately kick the player from their active party using the internal server-to-server party API.

### Permanent ban

`banPlayer(p, by, msgs)` removes:
- The account record.
- Scores.
- Denied scores.
- Runs awaiting review.
- Playtime.
- Saved game progress.
- Pending password reset requests.
- Active runs.

The username is reserved in `banned.json`.

The server retains the former device-key hashes so the affected browser can still be shown its ban notice. The ban notice may include the specific messages selected by the moderator.

A permanent ban does not block the person's Wi-Fi or physical device. The system bans the account and reserves its username.

Developer accounts cannot be banned.

The player is also removed from active parties.

### Deleted accounts

Voluntary account deletion is separate from permanent moderation bans.

A self-deleted account is retained for 30 days so developers can restore it if requested. After that it is permanently removed.

Do not confuse the temporary restoration mechanism with the permanent banned-username reservation.

---

## 6. Bug reports are separate

The existing bug reporting route is:

`POST /scores/api/bug`

It requires a signed-in D&K user.

It stores:

```js
{
    id,
    at,
    by,
    byRole,
    pid,
    text,
    game,
    where,
    ua,
    state,
    decidedBy,
    decidedAt
}
```

The server:
- Requires at least 10 characters.
- Limits description length to 1,000 characters.
- Stores game, location and browser user agent.
- Sends a phone notification.
- Retains bug reports for 60 days.

Normal user limits are 3 per hour and 8 per day. Helpers and developers have a higher hourly limit.

Bug statuses:
- `open`
- `fixed`
- `notbug`

The admin dashboard supports reopening bugs.

This system is intended for genuine technical bug reports, not content moderation.

**For Code Lab, keep technical bug reports separate from reports about inappropriate programs or user behavior.**

---

## 7. Admin dashboard and permission enforcement

Existing frontend:

`DigitsAndKineto/admin/admin.js`

Existing backend:

`Dash-Parkour/dash-server/scores-server.js`

The admin dashboard uses the same D&K account form as the website.

It first calls:

```js
DKScores.call("/admin/me", {});
```

The server returns the signed-in account and its verified role.

The frontend displays the appropriate tabs, but **the server independently enforces every permission**.

Existing permission model:

| Capability | Developer | Helper | Player |
|---|---|---|---|
| View pending runs | Yes | Yes | No |
| Review runs | Yes | Yes | No |
| View limited stats | Yes | Yes | No |
| Submit reports | Yes | Yes | Yes |
| View player management | Yes | No | No |
| Manage password resets | Yes | No | No |
| Review player reports | Yes | No | No |
| Review bug reports | Yes | No | No |
| Permanently ban accounts | Yes | No | No |
| Temp-ban accounts | Yes | No | No |
| Developer tools | Yes | No | No |

The server has a `staffCheck()` function. It checks the authenticated account's role and applies an additional staff API rate limit.

Within `/api/admin/`:
- `/me` identifies the current user and role.
- `/pending`, `/run`, `/review`, and `/stats` are available to helpers as well as developers.
- The remaining developer administration commands require `dev`.

A helper cannot approve their own DASH run.

The admin UI hides developer-only tabs from helpers, but this is only presentation. The backend is the security boundary.

For Code Lab administration, preserve this pattern.

---

## 8. Persistence and backend constraints

The existing scores server uses JSON files in:

`DATA_DIR`, defaulting to `/var/lib/dk-scores`

Important storage files include:
- `players.json`
- `boards.json`
- `denied.json`
- `play.json`
- `review.json`
- `resets.json`
- `banned.json`
- `reports.json`
- `bugs.json`
- `saves.json`
- `deleted.json`

The backend maintains data in memory and periodically writes modified collections.

Writes use a temporary file followed by a rename. The flush interval is approximately two seconds.

There is no existing program/project storage system.

Do not store all user-submitted source code inside player account records.

Create a separate storage design for Code Lab programs, votes and project reports. Consider source sizes, concurrency, atomic writes, backups and cleanup.

### Important request-size detail

The scores server has a request-body size limit. Ordinary POST bodies default to approximately 4 KB; some existing routes explicitly receive larger limits.

Program source code will exceed this.

Any new program create/save/publish endpoint must explicitly set a suitable maximum request size and enforce it server-side. Do not simply accept arbitrary-sized source code.

Existing generic IP rate limiting is not a substitute for per-account limits on program creation, saves, publishing, voting and reporting.

### CORS

The scores server's default allowed origins include:

- `https://digitsandkineto.com`
- `https://www.digitsandkineto.com`
- `https://learn.digitsandkineto.com`
- `https://math.digitsandkineto.com` (the old address of the same copy, still allowed)

Localhost and 127.0.0.1 origins are also permitted for development.

The configured `ALLOW_ORIGINS` environment variable controls the allowed production origins.

If Code Lab is hosted on a new subdomain, that origin must be deliberately added. Do not assume it is already allowed.

---

## 9. Confirmed DK Code Lab product decisions

These decisions have already been made and should not be changed without asking.

### Discovery

The program discovery page will have three lists:

1. Recent
2. Votes
3. Hot

There will also be a program search bar.

The exact Hot ranking formula and search ranking have not been finalized.

### Editor

The editor uses a split-screen layout:

- Code editor on the left.
- Live program preview on the right.

### Supported languages

**ProcessingJS**
- A Khan Academy compatibility mode is required.
- The chosen mode is referred to as `ka`.
- Supporting existing KA ProcessingJS programs with minimal changes is a central goal.
- Do not silently translate ProcessingJS programs into p5.js.

**p5.js**
- Intended as the main creative-coding mode for new projects.

**HTML**
- Separate HTML, CSS and JavaScript files.
- These should be editable independently.

The final editor library has not been chosen.

### Community functionality

The intended functionality includes:
- Publishing programs.
- Program discovery.
- Search.
- Voting.
- Remixes/spin-offs.

Uploaded project assets, such as images and sound files, have explicitly been deferred until later.

Do not expand the initial scope by building a full asset upload system without approval.

Existing D&K accounts must be reused.

---

## 10. Recommended Code Lab security architecture

User-submitted programs are untrusted code.

Do not execute user programs in the main Digits & Kineto website's JavaScript context.

Recommended architecture:

- Trusted parent application handles accounts, API calls, project metadata and editor UI.
- Isolated runner handles ProcessingJS, p5.js and HTML execution.
- Use a sandboxed iframe.
- Prefer an isolated execution origin, separate from the account-bearing website.
- Do not expose `DKScores`, `localStorage`, authentication keys, or privileged parent APIs to submitted programs.
- Use a carefully validated `postMessage` protocol between editor and preview.
- Validate message source against the specific iframe window, and use per-run identifiers/nonces.
- Do not rely solely on `event.origin` for opaque-origin sandbox frames.
- Add an explicit Content Security Policy. Iframe sandboxing alone does not prevent network requests.
- Reset the execution environment when a program is run again or the preview is closed.

A starting sandbox configuration to evaluate is:

```html
<iframe sandbox="allow-scripts"></iframe>
```

Avoid `allow-same-origin` unless a carefully reviewed technical requirement makes it unavoidable.

The exact network policy, allowed runtime libraries and resource-loading rules still need to be designed.

The ProcessingJS runtime needs to be compatible with the selected KA-style APIs. p5.js should use a pinned runtime version rather than an unversioned CDN URL.

No project-uploaded assets are required initially.

---

## 11. Suggested Code Lab data model

No existing database schema for Code Lab exists. The following is a starting proposal, not an existing implementation.

### Programs

Potential fields:

```js
{
    id,
    authorId,
    title,
    description,
    language,
    files,
    createdAt,
    updatedAt,
    publishedAt,
    remixOf,
    status
}
```

Use the stable D&K account ID for `authorId`.

For ProcessingJS and p5.js, source can be represented as one source file initially. HTML projects need separate HTML, CSS and JS source files.

### Votes

Potential fields:

```js
{
    programId,
    userId,
    createdAt
}
```

Enforce one vote per account per program on the server, not just the frontend.

### Spin-offs

A remix should retain attribution to the original program through a `remixOf` reference.

A remix should have its own program ID and author.

### Program reports

Do not blindly reuse the existing player `reports.json` schema.

The existing report system is specifically designed around reported players, chat transcripts and account bans. Program moderation has different targets and actions.

Recommended approach:
- Create a separate Code Lab report collection.
- Record reporter account ID, program ID, report reason, description, timestamp, status and moderator decision.
- Reuse the existing moderation patterns: authenticated submission, rate limits, unique report IDs, open/decided states, developer-authorized review and phone notifications.
- Add a Code Lab Reports tab or another deliberately integrated admin interface.
- Do not automatically ban a program's author merely because a program was reported.

A program may need to be hidden, unpublished, restored or removed independently of banning its creator.

---

## 12. Implementation guidance

Keep the architecture aligned with the existing codebase.

The simplest account integration is to implement authenticated Code Lab API routes in the existing scores server, where `playerFor(req)` already resolves the account ID from `X-DK-Key`.

If a separate Code Lab backend is selected, it needs an explicit trusted server-to-server identity verification mechanism. Do not duplicate the account database or implement a second password system.

Potential API routes, to be designed and implemented:

```text
GET    /api/programs
GET    /api/programs/:id
POST   /api/programs
PATCH  /api/programs/:id
POST   /api/programs/:id/publish
POST   /api/programs/:id/vote
POST   /api/programs/:id/remix
POST   /api/programs/:id/report
```

These are proposed routes, not existing routes. Define exact request/response formats, ownership checks, validation and authorization before implementing them.

For moderation, ensure every operation is enforced server-side.

For publishing, the server must verify ownership.

For voting, the server must enforce account-level uniqueness.

For editing, the server must prevent modifying another person's program.

For reports, the server must verify the reporter's account and apply rate limits.

For execution, submitted source must remain isolated from the trusted application.

---

## 13. Instructions for continuing development

1. Treat the existing repository implementations described above as the source of truth.
2. Do not rebuild or replace D&K Accounts.
3. Do not weaken authentication, role checks, CORS or existing moderation.
4. Do not mix program reports with player/chat reports without an explicit schema design.
5. Keep new functionality separate from existing game behavior where possible.
6. Preserve existing APIs and backwards compatibility.
7. Respect the existing Node.js backend conventions unless a deliberate architectural change is approved.
8. Do not implement deferred features such as project asset uploads without approval.
9. Work incrementally. Do not expand the scope beyond the currently requested task.
10. Before modifying existing backend files, inspect the relevant functions and tests in the local repository rather than relying exclusively on this summary.

### Key architectural principle

**DK Code Lab should become another D&K product using the existing D&K identity and administration infrastructure, not a separate website with its own accounts and moderation system.**

Reuse the parts that already work, extend them carefully, and isolate untrusted code execution from the rest of the platform.
