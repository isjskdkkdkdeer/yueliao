# VERIFY.md — verification record for this source package

Verified on 2026-12-03 (Asia/Ho_Chi_Minh) on the build machine.
Environment: Node v24.22.1, npm 10.9.4. No provider keys were set
(`RESEND_API_KEY`, `DEEPGRAM_API_KEY`, `GROQ_API_KEY`, `ZHIPU_API_KEY`,
`OPENROUTER_API_KEY` all unset), so every keyed channel ran in its
honest "未配置" state and translation/assistant used the labelled
no-key demo fallback (see §7).

## 1. Install

```bash
npm run install:all
```

Result: **PASS** — `up to date`, client + server dependencies installed
(no errors).

## 2. Typecheck

```bash
npm run typecheck
```

Result: **PASS** — `tsc --noEmit` for client and server, zero errors.

## 3. Build

```bash
npm run build
```

Result: **PASS**
- Client: `vite build`, `✓ 152 modules transformed`, `✓ built in 4.97s`;
  `dist/index.html 0.78 kB`, JS `1,346.19 kB` (gzip 382.51 kB),
  CSS `81.22 kB` (chunk-size warning only: one chunk > 500 kB).
- Server: `tsc -p tsconfig.json`, exit 0, `server/dist/host.js` emitted.

## 4. Server + smoke test

```bash
PORT=3102 DB_PATH=/tmp/yueliao-final/test.db node server/dist/host.js
node server/src/smoke.mjs http://localhost:3102
```

Result: **PASS — SMOKE: ALL PASS** (14/14)

```
PASS health: ok
PASS list contacts (empty on fresh DB): 0 contacts
PASS create contact: id=1
PASS get or create conversation: conversation id=1
PASS send message (demo translation expected without key): translation=Xin chào
PASS list messages: 1 message, translation=Xin chào
PASS translate text: Cảm ơn
PASS list calls (empty): 0 calls
PASS log a call: call id=1 duration=42s
PASS settings + profile ID (no credential fields): VT113437524
PASS STT status (deepgram/groq unconfigured): active=none
PASS service status (system TTS, no azure fields): tts.mode=system, no azure fields
PASS livekit status (unconfigured): configured=false
PASS cleanup smoke contact: deleted
SMOKE: ALL PASS
```

Also verified in the same run: `GET /api/health` → `{"ok":true}`;
`GET /` → 200 serving the built SPA. (An earlier server-worker run on
port 3101 produced the same 14/14 with account ID VT608258532 — the ID
is generated per fresh database, as designed.)

## 5. Sync check — repo vs live artifact (v63, 2026-12-03)

`diff` of the staged tree against the live artifact source
(`~/workspace/ts-spaces/zhong-yue-shi-pin-tong-hua-fan-yi-app/`):

- `DATA-PLAN.md`, `drizzle/` (0001–0013 + journal), `server/src/schema.ts`,
  `client/src/mic.ts` — **byte-identical**.
- `client/src/CallScreen.tsx`, `App.tsx`, `ChatRoom.tsx`, `ai.tsx`,
  `pages.tsx`, `settings.tsx`, `deepgram.ts`, `main.tsx` — differ by
  **one import line each** (SDK import → local `./rpc` / `./fields.generated`).
- `server/src/actions.ts`, `privileged.ts` — differ by **import
  specifiers only** (`@hatch/space-sdk` → `./sdk.js`,
  `@space/privileged` → `./privileged.contract.js`).
- Subtitle-gate fix (v63) present in the staged copy, confirmed by grep:
  `client/src/mic.ts:183` `export class MicGateMonitor {`;
  `client/src/CallScreen.tsx:12` import, `:1908`
  `const gateMon = new MicGateMonitor();`, `:1945`
  `gateMon.takeUtteranceVoiced()`, `:1955` `gateMon.isVoiced()`;
  `DATA-PLAN.md:436` records fix 5 (MicGateMonitor + interim-confidence
  sentinel semantics).

## 6. Secret scan

Whole staged tree excluding `node_modules/` and `dist/`:

- Key patterns (`gsk_…`, `sk-proj-…`, `sk-…`, `re_…`, `AKIA…`):
  **zero hits** (the only `re_…` substring in the tree is
  `re_configured` inside `DATA-PLAN.md`, a false positive).
- `api_key` with a non-empty value: **zero hits**.
- No `.env` file and no `*.db` file anywhere in the repo.
- `server/src` contains no live Azure code: the only `azure` hits are
  verbatim historical comments in `schema.ts`/`actions.ts`, the
  migration `0013` DELETE statement, the smoke test's own assertion
  strings, and the `DATA-PLAN.md` historical record.

## 7. Not verified (stated honestly)

- **Groq real transcription / Deepgram→Groq failover**: no valid Groq
  key exists yet (the key supplied 2026-12-03 is rejected by Groq as
  invalid); the channel code is wired and the unconfigured state is
  verified, the live call is not.
- **GLM direct translation**: two fresh z.ai keys return 401
  "token expired or incorrect"; the cause is still unexplained
  (no registration step left, no free grant to claim, account $0).
  Translation in this run used the no-key demo fallback.
- **OpenRouter live translation / assistant**: no key was set in this
  run; the code path is the same one the privileged handlers use, but
  it was not live-tested here.
- **LiveKit real calls**: server issues tokens and the signalling flow
  is in the tree, but no real two-device call has succeeded yet (the
  user's network/proxy blocks the signal connection); not claimed.
- **System TTS real audio**: the switch and unavailable-state are
  verified; actual spoken output needs a device with zh/vi voices.
- **Real accent samples (south/central/north Vietnamese)** and
  **microphone echo**: need real people and real devices.
- **Mobile-device UI walkthrough**: no physical phone walkthrough was
  performed in this verification.

## 8. Fresh-clone verification (2026-12-03, after the push)

The user explicitly confirmed this step ("可以，验证那份克隆").
Fresh `git clone https://github.com/isjskdkkdkdeer/yueliao.git` into
`/tmp/yueliao-fresh`: HEAD `a9ffc95e4f574ad7381598b91cee078544d5d5ac`,
877 files, branch `main`. (The clone directory made by the push run
had already been cleaned from `/tmp`, so the clone was re-run from
the pushed repo — same commit.) Environment: Node v24.22.1,
npm 10.9.4. No provider keys set; temp database only
(`/tmp/yueliao-fresh-test.db`, deleted after the run).

- **Install** (`npm run install:all`): **PASS** — client 118 packages,
  server 109 packages, no errors.
- **Typecheck** (`npm run typecheck`): **PASS** — client + server,
  zero errors.
- **Build** (`npm run build`): **PASS** — Vite `✓ 152 modules
  transformed`, `✓ built in 8.03s`; JS `1,346.19 kB` (gzip 382.51 kB),
  CSS `81.22 kB`; server `tsc` exit 0.
- **Server + smoke** (`PORT=3101 DB_PATH=/tmp/yueliao-fresh-test.db
  node server/dist/host.js`, `node server/src/smoke.mjs
  http://localhost:3101`): **PASS — SMOKE: ALL PASS** (14/14),
  same 14 checks as §4 (account ID `VT305386091` — generated per
  fresh database, as designed). `GET /` → 200 serving the built SPA.
- **Subtitle-gate fix present in the clone**, confirmed by grep:
  `client/src/mic.ts:183` `export class MicGateMonitor {`;
  `client/src/CallScreen.tsx:1908` `new MicGateMonitor()`, `:1945`
  `gateMon.takeUtteranceVoiced()`, `:1955` `gateMon.isVoiced()`.

Conclusion: the pushed commit builds and passes the full smoke test
from a clean clone with no keys set. The honest gaps in §7 are
unchanged.

## 9. Add-friend by ID + email registration (2026-12-03, artifact v64)

Artifact: `zhong-yue-shi-pin-tong-hua-fan-yi-app` v64 (was v63).
Repo changes: migration `0014_friend_ids` (`accounts.yueliao_id`
unique, `contacts.yueliao_id`), `server/src/actions.ts`
(`addFriendById`, per-account `readSettings` ID, `ensureAccountYueliaoId`
lazy backfill, `listContacts` self-exclusion, `contactOut.yueliao_id`),
`client/src/pages.tsx` (InviteSheet calls `addFriendById`, server
errors shown verbatim, `already_friend` → "已经是好友"),
`client/src/fields.generated.ts` regenerated (53 actions).
`npm run typecheck` zero errors (client + server); `npm run build`
passes (Vite 152 modules, JS 1,346.33 kB, server `tsc` exit 0).
Migration note: the first 0014 draft lacked drizzle-kit's
`--> statement-breakpoint` separators, so only its first statement
ran on a fresh DB (accounts column added, contacts column and unique
index silently dropped, migration still recorded as applied). Fixed
by rewriting the file with breakpoints and re-verifying on a fresh
DB: both columns + `accounts_yueliao_id_unique` present, 14
migrations recorded.

- **Local two-account functional test** (repo server on a temp DB,
  port 3100, no keys; test accounts `a/b/c@test.local`, known-code
  rows seeded by computing the server's salted SHA-256 directly):
  **33/33 checks PASS** — `getMailStatus` configured=false;
  `sendEmailCode` without a key returns `{sent:false,
  mail_configured:false}`; A and B register with the seeded codes
  and get different VT+9 IDs; wrong code rejected; bad-format /
  unknown-ID / own-ID (incl. lowercase input) rejected with the
  exact messages; A adds B (`already_friend=false`), A's list has B
  (chosen name, note carries B's ID), no self row, exactly 1 contact;
  re-add returns the same id with `already_friend=true`, still 1
  contact; B logs in and sees A (reciprocal row, name = A's
  profile_name, note carries A's ID), no self row, exactly 1 contact;
  B reverse-adds A → `already_friend`, no new row; A `signalCall`s
  B's contact, `pollIncomingCall` returns the ringing signal
  (matching contact_id/name/kind), `respondCall` accepted;
  logged-out add is blocked ("请先登录"), the list is unfiltered
  (2 rows), `account_id` falls back to the device ID; legacy
  account C (NULL `yueliao_id`) gets a VT+9 ID lazily on first
  login, stable on re-read, distinct from A/B.
- **Smoke test** (fresh DB, port 3101): **SMOKE: ALL PASS (14/14)**,
  same 14 checks as §4.
- **Sandbox (artifact v64) spot-check**: `getMailStatus` →
  `{"configured": false}`; `addFriendById` while logged out →
  "请先登录越聊账号，再用 ID 添加好友". The full sandbox
  two-account chain (A adds B, B logs in sees A, dedupe, four
  error messages, call signal) was verified end-to-end by the
  builder in the sandbox (test accounts deleted afterwards).

## 10. Not verified live (stated honestly) — needs Ha

- **Live add-friend and live email registration are NOT verified
  on https://yueliao.eu.cc.** Both need two real accounts on the
  live server, and account creation needs email OTP, which needs a
  Resend key that does not exist anywhere (live `getMailStatus`
  → `{"configured": false}`, checked 2026-12-03). Nothing was
  faked: no Resend account or key was created on Ha's behalf.
- **What Ha must do** (in order): (1) sign up for Resend free
  (https://resend.com) with his Gmail `jameswilson199079@gmail.com`
  — with the default sender `onboarding@resend.dev`, Resend free
  only delivers to the account owner's own email, so using his
  Gmail as the Resend account email is what makes OTPs arrive;
  (2) create an API key in the Resend dashboard; (3) get it onto
  the server: after the redeploy below, put
  `RESEND_API_KEY=<the key>` in the `.env` at the root of
  `yueliao-source/` on the Nodaroo panel (Files), then restart;
  (4) register two accounts in the app (the OTPs will arrive at
  his Gmail), then A adds B by YueLiao ID, B logs in and sees A,
  A calls B from the contact. Only then is this job live-proven.
- **Redeploy** (repo changes above are not yet on the live
  server): back up the live DB first
  (`server/data/yueliao.db` — copy it out of the panel before
  deleting anything), delete `yueliao-source/`, upload +
  unarchive the new source zip, restore the DB file if it held
  real data, restart, verify https://yueliao.eu.cc/ and
  `/api/health` → `{"ok":true}`. Live DB state checked
  2026-12-03: `listContacts` → `[]`, no session — essentially
  empty, so wipe risk is currently minimal, but the backup step
  stays mandatory.
