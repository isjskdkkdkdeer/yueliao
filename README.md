# 越聊 App — China–Vietnam video-call translation app

Mobile-first React + Vite + TypeScript frontend, Node.js / Express +
SQLite backend (Node 22+, `drizzle-orm` + `@libsql/client`).
Single repo, two folders: `client/` and `server/`. The server serves the
built client, so one process runs the whole app.

This is the deployable source package of the live 越聊 App, reconstructed
from the current hosted version (artifact v63, 2026-12-03). It is **not**
the older demo package: remote calls, signalling, the voice chain and
email accounts below are all in this tree.

## What is inside

- **Bottom nav, exactly 4 tabs** in order: 联系人 / 通话 / 聊天 / 设置.
  No separate Translation tab — translation lives inside chat and calls.
- **Contacts**: list, search, avatar, quick voice/video call buttons,
  add / edit / delete.
- **Calls**: recent call log, one-tap call, immersive full-screen call
  screen with bilingual subtitles, floating glass controls, timer,
  mute / flip camera / camera off, end call — the call is saved to the log.
- **Real calls via LiveKit Cloud**: the server issues short-lived join
  tokens (`livekitToken`, 2h) from credentials stored server-side only
  (settings write-only fields `livekit_ws_url` / `livekit_api_key` /
  `livekit_api_secret`, never returned to the client). In-app call
  signalling (`call_signals` table): ringing → accepted / declined /
  cancelled / missed; the caller polls the status. A device whose app is
  closed cannot be reached — true push needs a server + native app and is
  not faked.
- **Chat**: native iMessage style — solid background, grey incoming
  bubbles, blue bilingual bubbles, date pills, message grouping / tails,
  long-press (480 ms) bottom menu (copy / translate / copy translation
  only), swipe-back from the left edge, jump-to-latest button. Sending
  can preview the translation before sending.
- **AI Assistant** (from the Chat page): minimal streaming chat with
  suggestion questions.
- **Real-time voice chain (01–10)**:
  - 02 Mic: one shared mic stream, WebRTC AEC / noise suppression /
    AGC, RMS speech gate (`SPEECH_RMS_THRESHOLD = 0.02`, 350 ms hangover).
  - 03/04 STT: Deepgram Nova-3 primary (chunked 16 kHz WAV relay, zh/vi),
    Groq Whisper (`whisper-large-v3-turbo`) backup with 60 s cooldown
    auto-failover and `stt_switches` logging; usage in `stt_usage`.
    Both channels unconfigured → browser SpeechRecognition fallback.
  - 05 Translation: one channel layer (`translateViaChannels`) — GLM
    primary, GPT (OpenRouter free model) second, 60 s cooldown failover,
    `translation_switches` / `translation_usage` accounting, trade
    glossary (18 terms) wins over generic rendering. No channel key →
    OpenRouter-backed inference fallback; no key at all → labelled demo
    phrasebook fallback (see `server/src/inference.ts`).
  - 06 Subtitles: server `call_captions` records + polling (no server
    WebSocket exists on this stack), final-only persistence, dedup by
    uid, append-only with "有新字幕" capsule. Subtitles only start after
    the remote peer joins (`peerJoined` gate); interim results update
    one bubble in place (stable uid); low-confidence interim results
    are filtered. Interim confidence of 0 means "not reported"
    (Chrome/Safari sentinel) and is never used as a pass/fail signal —
    the RMS gate is the first line of defence.
  - 07 Voice translation (译声): system `speechSynthesis` on each
    device (local synthesis per side, no LiveKit audio track), switch
    default off, final subtitles only, unavailable when the device has
    no voice for the target language.
  - 08 Calls: LiveKit (above). 09 Push: not built (needs paid Apple
    Developer $99/yr + native app + deployed server — documented in
    `DATA-PLAN.md`). 10 Failover overview: Settings → 通用 → 服务状态
    (`getServiceStatus`) aggregates every channel's configured / healthy
    state, active channel, switch log and monthly usage.
- **Email accounts**: register, password-or-code login, change email
  with re-verification. 6-digit codes, hashed, 10-minute expiry,
  single-use, locked after 5 wrong attempts; mail via Resend
  (`RESEND_API_KEY`). Without a key the UI honestly shows
  "邮件服务未配置".
- **Settings**: 7 entries, each with its own sub-page — 个人资料,
  账号安全, 翻译, 通用, 帮助反馈, 关于, 退出登录. Profile fields:
  名字 / 性别 / 地区 / 邮箱 / ID / 二维码 / 签名. ID is `VT` + 9 digits,
  generated once, copyable; the QR code is generated from the ID itself.
- **Design**: Apple HIG + minimalist. Telegram colours (accent
  `#0088FF`, own bubbles deep blue `#0B54D9`), pearl iridescent mesh
  background as the app identity, Liquid Glass only on the functional
  layer (tab bars, sheets, call controls). AI Canvas Line icons.
  Appearance: 跟随系统 / 浅色 / 深色 / 夜色.

## Honest labels — what is NOT connected

- **Remote audio/video needs LiveKit credentials.** Without them
  `livekitStatus` reports `configured=false` and the call screen says
  so; nothing is faked.
- **STT / translation channels report "未配置"** until their keys are
  set. Deepgram/Groq/GLM/GPT calls are never faked.
- **Real-time speech recognition** falls back to the browser Web Speech
  API when no STT channel is configured; otherwise the app says so.
- **Push (09)** is not built; the app never pretends a closed device
  can be rung.

## Requirements

- Node.js **22 or newer**
- npm

## Install & run

```bash
# 1. Install dependencies (client + server)
npm run install:all

# 2. (Optional) enable real services — copy and fill in
cp .env.example .env
# edit .env: RESEND_API_KEY, DEEPGRAM_API_KEY, GROQ_API_KEY,
# ZHIPU_API_KEY, OPENROUTER_API_KEY, ...

# 3. Build the client and the server
npm run build

# 4. Start the server (serves the built client + API on :3001)
npm start
# Open http://localhost:3001
```

Development (hot reload, `/actions` proxied to :3001):

```bash
npm start            # terminal 1 — server on :3001
npm run dev          # terminal 2 — Vite on :5173
```

Typecheck both sides:

```bash
npm run typecheck
```

## API

The client talks to the server through one RPC endpoint:

| Method | Path | Description |
|---|---|---|
| POST | /actions | `{action, args}` → `{data}` or `{error}` (52 actions) |
| GET | /api/health | Health check |

Action names (see `server/src/actions.ts`): contacts, conversations,
messages, calls, call signalling (`signalCall`, `pollIncomingCall`,
`respondCall`, `cancelSignal`, `getSignal`), translation
(`translateText`, `translateFast`, `translateMessage`,
`saveTranslation`, `listTranslations`), captions
(`appendCallCaption`, `listCallCaptions`), STT (`getSttStatus`,
`transcribeSpeech`), translation status (`getTranslationStatus`),
service status (`getServiceStatus`), LiveKit (`livekitToken`,
`livekitStatus`, `livekitDiagInfo`), glossary, call notes
(`generateCallNote`, `askCallAssistant`), settings, feedback, mail /
accounts (`getMailStatus`, `sendEmailCode`, `registerAccount`,
`loginWithPassword`, `loginWithCode`, `changeAccountEmail`,
`changePassword`), assistant (`askAssistant`).

## Data

SQLite file: `server/data/yueliao.db` (created on first run, migrations
`drizzle/0001`–`0013` applied at boot). The app **starts empty** — no
seed contacts; add your first contact in the app. Delete
`server/data/yueliao.db` to reset (a new account ID is generated).

## Environment variables

See `.env.example`. Keys are env-var-only (or server-side settings-table
fields for LiveKit / Deepgram / Groq, written through the app's
write-only settings fields and never returned by `getSettings`).
**Never commit a real key.** LiveKit credentials are not env vars.

## Smoke test

```bash
npm start            # terminal 1
npm run test:smoke   # terminal 2 — contacts, messages, translation,
                     # calls, settings ID, STT/service/LiveKit status
```

Verified results for this package are recorded in `VERIFY.md`.

## Deploy

Any Node 22+ host works. Example (single process):

```bash
npm run install:all && npm run build
PORT=3001 npm start
```

Put it behind a reverse proxy (nginx / Caddy) with TLS for production,
and set keys in the environment instead of a `.env` file when possible.
The database file must be writable and persisted (mount a volume for
`server/data/` in Docker).

## Project layout

```
yueliao/
  README.md  VERIFY.md  DATA-PLAN.md  .env.example  package.json
  client/                 # React + Vite + TypeScript
    src/App.tsx           # shell, 4-tab nav, theme, call overlay
    src/api.ts            # typed RPC client (POST /actions)
    src/rpc.ts            # action client, QueryClient, base64 helpers
    src/CallScreen.tsx    # immersive call screen + live subtitles
    src/ChatRoom.tsx      # iMessage-style chat
    src/mic.ts            # shared mic stream, RMS SpeechGate, MicGateMonitor
    src/deepgram.ts       # Deepgram chunked streaming client
    src/settings.tsx  src/pages.tsx  src/ai.tsx  src/ui.tsx
    src/icons/            # AI Canvas Line icons (821 files)
    src/fields.generated.ts  # form field props from server zod schemas
  server/
    src/host.ts           # Express entry: /actions, static client, boot
    src/actions.ts        # 52 actions (contacts/calls/STT/translation/...)
    src/privileged.ts     # keyed third-party calls (Resend/Deepgram/...)
    src/privileged.contract.ts  # privileged contracts (generated shape)
    src/schema.ts         # drizzle schema
    src/sdk.ts            # minimal action/ctx shim (replaces Hatch SDK)
    src/inference.ts      # OpenRouter-backed inference + no-key fallback
    src/db.ts             # libsql + drizzle, migrations runner
    src/smoke.mjs         # smoke test
  drizzle/                # 0001–0013 migrations
  scripts/gen-fields.mjs  # regenerates client/src/fields.generated.ts
```

`client/src/fields.generated.ts` is generated from the server's zod
schemas — regenerate after changing a request schema:

```bash
node scripts/gen-fields.mjs
```

## How this package relates to the hosted app

The hosted 越聊 App runs on the Muse artifact runtime; this repo is a
standalone port of the same code. The port keeps `server/src/actions.ts`,
`server/src/privileged.ts`, `server/src/schema.ts` and `client/src`
verbatim except for the hosting glue: the Hatch action SDK is replaced
by `server/src/sdk.ts` + `server/src/host.ts`, and the client's SDK RPC
client is replaced by `client/src/rpc.ts` (same `{action, args}` →
`{data}` wire shape). Behaviour, response shapes and the database
schema are unchanged, so the same client works against either backend.
