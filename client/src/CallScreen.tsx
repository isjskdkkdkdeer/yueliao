import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ConnectionQuality, ConnectionState, Room, RoomEvent, Track, createLocalVideoTrack, type Participant, type RemoteTrack, type RemoteTrackPublication, type RemoteParticipant } from "livekit-client";
import { actionFields } from "./fields.generated" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { Button as GlisseButton, Glass, Switch as GlisseSwitch } from "glisse";
import { api } from "./api";
import { getSessionToken } from "./session";
import { t } from "./i18n";
import { ahaClaim } from "./aha";
import {
  MIC_AUDIO_CAPTURE_DEFAULTS,
  MIC_AUDIO_CONSTRAINTS,
  MicGateMonitor,
  registerSharedMicTrack,
} from "./mic";
import { DeepgramStreamer } from "./deepgram";
import { NetworkDiagnostics } from "./netdiag";
import {
Avatar,
I,
fmtClock,
reducedMotion,
vibrate,
type AppSettings,
type MorphOrigin,
} from "./ui";

const FIELDS = actionFields<typeof Actions>();

type Phase = "connecting" | "active";
type CamState = "pending" | "on" | "denied" | "off";

/* Confidence floor for INTERIM recognition results (bug fix,
   2026-12-03) — an AUXILIARY filter only. An interim the engine
   itself barely believes is how room noise and echo residue
   become phantom captions, so an interim alternative reporting a
   confidence under this floor is dropped before it can touch
   the caption pipeline. But the number cannot be the defence:
   on Chrome and Safari an interim result's confidence is ALWAYS
   0 — an unset sentinel, since confidence is only meaningful on
   final results — so 0 is read as "not reported", never as low
   or as passing, and this filter only bites when a confidence
   greater than 0 is actually reported. The FIRST line of
   defence for interim captions is the RMS speech gate
   (MicGateMonitor in mic.ts, fed from the shared mic track):
   audio under the speech floor produces no interim caption at
   all, whatever any confidence value says. The server-relay
   channel applies its own floor to chunk transcripts in
   deepgram.ts. */
const MIN_INTERIM_CONFIDENCE = 0.35;

/* LiveKit connection quality -> a 0–4 score (0 = not reported yet).
   excellent/good read as 良好, poor as 一般, lost as 较差. */
function qScore(q: ConnectionQuality): number {
  switch (q) {
    case ConnectionQuality.Excellent:
      return 4;
    case ConnectionQuality.Good:
      return 3;
    case ConnectionQuality.Poor:
      return 2;
    case ConnectionQuality.Lost:
      return 1;
    default:
      return 0;
  }
}

export function CallScreen({
  contact,
  kind,
  settings,
  origin,
  direction = "out",
  signalId = null,
  onClose,
  onEndedNotice,
  onFirstCall,
}: {
  contact: { id: number | null; name: string };
  kind: "video" | "voice";
  settings: AppSettings | undefined;
  /* The tapped row avatar / quick-call button the call expands
     out of (pattern: card expansion to full screen). */
  origin?: MorphOrigin | null;
  /* "out" = I dialled (this screen writes the ringing signal);
     "in" = I answered from the incoming-call screen (the signal
     was already flipped to accepted there). Drives the call log's
     direction and whether a signal is created here. */
  direction?: "out" | "in";
  /* The call signal that opened this call when I answered it
     (outgoing calls pass null and mint their own below). Together
     with my own outgoing signal it keys this call's server caption
     record set (task 06): `yueliao-signal-<id>`. */
  signalId?: number | null;
  onClose: () => void;
  onEndedNotice?: (message: string) => void;
  /* Aha (07): fired once ever, when the call that just ended was
     the first one that ever connected. App turns it into the
     milestone toast — unless the wrap-up sheet is up, where the
     moment is written into the sheet instead (see firstCall). */
  onFirstCall?: () => void;
}) {
  const qc = useQueryClient();
  const [phase, setPhase] = useState<Phase>("connecting");
  const [seconds, setSeconds] = useState(0);
  const [cam, setCam] = useState<CamState>(kind === "video" ? "pending" : "off");
  const [muted, setMuted] = useState(false);
  const [speaker, setSpeaker] = useState(true);
  const [facing, setFacing] = useState<"user" | "environment">("user");
  const [draft, setDraft] = useState("");
  // Initial subtitle direction comes from 设置 → 翻译 → 默认翻译方向.
  const [dir, setDir] = useState<"zh2vi" | "vi2zh">(
    settings?.default_from === "vi" ? "vi2zh" : "zh2vi",
  );
  const [subError, setSubError] = useState("");
  const configured = Boolean(settings?.livekit_configured);
  const [lkState, setLkState] = useState<"idle" | "token" | "connecting" | "waiting" | "connected" | "error" | "disconnected">("idle");
  const [lkError, setLkError] = useState("");
  const [hasRemote, setHasRemote] = useState(false);
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  // The call is CONNECTED — a remote participant is actually in
  // the room. This is the gate for everything caption-related
  // (bug fix, 2026-12-03: captions appearing while the screen
  // still said 等待对方加入）: microphone-driven recognition
  // starts only once this is true and stops the moment it goes
  // false again, so the waiting state captures nothing,
  // recognises nothing and shows no captions. Set exclusively
  // from real remote-presence signals in the LiveKit effect
  // below; the ref mirror lets the recognition callbacks and the
  // caption pipeline read the current value without re-binding.
  const [peerJoined, setPeerJoined] = useState(false);
  const peerJoinedRef = useRef(false);
  const notePeerJoined = (v: boolean) => {
    peerJoinedRef.current = v;
    setPeerJoined(v);
  };
  const [lkAttempt, setLkAttempt] = useState(0);
  // ---- Call timer anchor + network quality + peer state ----
  // connectedAtRef is stamped the moment the call actually
  // connects — and ONLY then: markConnected is called exclusively
  // from real remote-presence signals (a remote track subscribed,
  // a participant connected, remotes already in the room after
  // connect). Demo mode never calls it: its phase flip is a local
  // UI state, not a connection, so the demo timer never starts,
  // hang-up logs duration 0, and nothing about a demo call can be
  // mistaken for a real connection downstream. The displayed timer
  // and the logged duration both count from the stamp — never
  // from when I entered the room alone.
  const connectedAtRef = useRef<number | null>(null);
  // True once a remote participant has genuinely been present in
  // THIS call. Written to the call log as `connected`; the
  // first-call milestone counts only log rows carrying it.
  const hadRemoteRef = useRef(false);
  const markConnected = () => {
    hadRemoteRef.current = true;
    if (connectedAtRef.current == null) connectedAtRef.current = Date.now();
  };
  // LiveKit-reported connection quality for each leg, so the status
  // line can say whose network is struggling (mine vs 对方网络).
  const [localQ, setLocalQ] = useState<ConnectionQuality>(ConnectionQuality.Unknown);
  const [remoteQ, setRemoteQ] = useState<ConnectionQuality>(ConnectionQuality.Unknown);
  // The peer was in and then left — distinct from never having
  // joined （等待对方加入） and from a refusal （对方已拒绝）.
  const [peerLeft, setPeerLeft] = useState(false);
  const [declinedByPeer, setDeclinedByPeer] = useState(false);
  // My outgoing ringing signal (direction "out" only): created on
  // mount, cancelled on hang-up, polled while waiting so a decline
  // reaches me instead of an endless ring.
  const activeSignalRef = useRef<number | null>(signalId);
  const [outSignalId, setOutSignalId] = useState<number | null>(null);
  const activeSignalId = signalId ?? outSignalId;
  const [callState, setCallState] = useState<Awaited<ReturnType<typeof api.getSignal>>["status"]>(
    signalId == null ? "ringing" : "accepted",
  );
  const mayJoin = callState === "accepted" || callState === "active";
  const mediaReadyRef = useRef(false);
  const [mediaReady, setMediaReady] = useState(false);
  // Floating chrome visibility: tapping the video / empty stage
  // hides the status pills, composer and controls for a clean
  // full-screen picture; tapping again brings them back. Captions
  // stay visible either way — they are content, not chrome.
  const [chrome, setChrome] = useState(true);
  // PiP <-> main swap: false = remote on the big screen, my camera
  // in the small top-right window; true = the two trade places.
  const [swapped, setSwapped] = useState(false);
  // ---- Call-screen extras (this round) ----
  // Lock: hides EVERY control including hang-up so a pocketed
  // phone can't end the call; only the lock key itself stays.
  const [locked, setLocked] = useState(false);
  // Caption correction editor (tap a finished caption).
  const [capEdit, setCapEdit] = useState<{ id: number; draft: string } | null>(null);
  const [capEditToGlossary, setCapEditToGlossary] = useState(true);
  // Caption history drawer + in-call AI drawer + diagnostics sheet.
  const [histOpen, setHistOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [diagOpen, setDiagOpen] = useState(false);
  // Post-call wrap-up: when a call with captions ends, this sheet
  // (AI note + transcript export) shows before the screen closes.
  const [postCall, setPostCall] = useState(false);
  // True when the call that just ended was the first connected
  // call ever (set by the logCall success check below).
  const [firstCall, setFirstCall] = useState(false);
  const lastInteractRef = useRef(Date.now());
  // In-call AI chat (private; grounded in this call's captions).
  const [aiMsgs, setAiMsgs] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [aiDraft, setAiDraft] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  // Post-call AI note state.
  const [note, setNote] = useState<{
    has_captions: boolean;
    summary: string;
    decisions: string[];
    actions: string[];
    numbers: string[];
    saved_to_chat: boolean;
  } | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteFailed, setNoteFailed] = useState(false);
  const noteAskedRef = useRef(false);

  // Bilingual transcript export （中文 | 越南语）: TXT reads as a
  // confirmation letter, SRT as subtitle cues. Both are built from
  // the real caption history — nothing is reconstructed.
  const zhViOf = (h: { original: string; translation: string; from: "zh" | "vi" }) =>
    h.from === "zh"
      ? { zh: h.original, vi: h.translation }
      : { zh: h.translation, vi: h.original };
  const buildTxt = () => {
    const lines = [
      t("越聊通话对照稿 · {contact_name} · {datetime}", { contact_name: contact.name, datetime: new Date().toLocaleString("zh-CN", { hour12: false }) }),
      "",
      ...capHistoryRef.current.map((h) => {
        const { zh, vi } = zhViOf(h);
        return t("[{time}] {who}：{zh} | {vi}{corrected}", { time: fmtClock(h.atSec), who: h.who === "me" ? t("我") : contact.name, zh, vi, corrected: h.corrected ? t("（已更正）") : "" });
      }),
    ];
    return lines.join("\n");
  };
  const srtTime = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const p = (n: number) => String(n).padStart(2, "0");
    return `${p(h)}:${p(m)}:${p(s)},000`;
  };
  const buildSrt = () =>
    capHistoryRef.current
      .map((h, i, arr) => {
        const { zh, vi } = zhViOf(h);
        const end = arr[i + 1] ? arr[i + 1]!.atSec : h.atSec + 3;
        return `${i + 1}\n${srtTime(h.atSec)} --> ${srtTime(Math.max(end, h.atSec + 1))}\n${zh}\n${vi}`;
      })
      .join("\n\n");
  const downloadText = (filename: string, text: string) => {
    try {
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch {
      // Download blocked (sandbox): the 复制全文 path still works.
    }
  };
  const [exportCopied, setExportCopied] = useState(false);
  const copyTranscript = async () => {
    try {
      await navigator.clipboard.writeText(buildTxt());
      setExportCopied(true);
      window.setTimeout(() => setExportCopied(false), 1600);
    } catch {
      // Clipboard unavailable in this webview — downloads remain.
    }
  };

  // Saving a caption correction: my copy updates, the peer's copy
  // updates over the data channel with 已更正， and (by default) the
  // corrected pair joins the personal glossary.
  const saveCapCorrection = () => {
    if (!capEdit) return;
    const cap = captions.find((c) => c.id === capEdit.id);
    const text = capEdit.draft.trim();
    if (!cap || !cap.original || !cap.from || !text) {
      setCapEdit(null);
      return;
    }
    const from = cap.from;
    updateCaption(cap.id, {
      ...captionFor(cap.original, text, from),
      translation: text,
      corrected: true,
    });
    patchHistory(cap.id, { translation: text, corrected: true });
    if (cap.who === "me") {
      const revision = cap.uid ? (myCaptionRevisions.current.get(cap.uid) ?? 1) + 1 : 2;
      if (cap.uid) myCaptionRevisions.current.set(cap.uid, revision);
      broadcastSubtitleEdit(cap.original, text, from, cap.uid, revision);
      // Task 06: the correction also lands in the server caption
      // record (same uid — the append upserts the translation), so
      // a peer who catches this caption up by polling later still
      // receives the corrected text, not the first version.
      if (cap.uid) {
        const entry = capHistoryRef.current.find((h) => h.capId === cap.id);
        persistMyCaption({
          uid: cap.uid,
          original: cap.original,
          translation: text,
          from,
          atSec: entry?.atSec ?? secondsRef.current,
          revision,
        });
      }
    }
    if (capEditToGlossary) {
      const pair =
        from === "zh"
          ? { zh: cap.original, vi: text }
          : { zh: text, vi: cap.original };
      void api
        .addGlossaryTerm(pair)
        .then(() => qc.invalidateQueries({ queryKey: ["glossary"] }))
        .catch(() => {});
    }
    setCapEdit(null);
    vibrate(6);
  };

  const askInCall = async (raw?: string) => {
    const q = (raw ?? aiDraft).trim();
    if (!q || aiBusy) return;
    setAiDraft("");
    setAiMsgs((m) => [...m, { role: "user", content: q }]);
    setAiBusy(true);
    try {
      const res = await api.askCallAssistant({
        question: q,
        contact_name: contact.name,
        captions: capHistoryRef.current.map((h) => ({
          who: h.who,
          original: h.original,
          translation: h.translation,
        })),
      });
      setAiMsgs((m) => [...m, { role: "assistant", content: res.reply }]);
    } catch {
      setAiMsgs((m) => [
        ...m,
        { role: "assistant", content: t("助手暂时不可用：服务没有回应，请检查网络后重试。") },
      ]);
    }
    setAiBusy(false);
  };

  // The wrap-up sheet auto-generates the note once, from the real
  // caption history; the server stores it into the chat as a
  // bilingual message both sides can read back.
  useEffect(() => {
    if (!postCall || noteAskedRef.current) return;
    noteAskedRef.current = true;
    setNoteBusy(true);
    void api
      .generateCallNote({
        contact_id: contact.id,
        contact_name: contact.name,
        captions: capHistoryRef.current.map((h) => ({
          who: h.who,
          original: h.original,
          translation: h.translation,
        })),
      })
      .then((res) => {
        setNote(res);
        qc.invalidateQueries({ queryKey: ["conversations"] });
        qc.invalidateQueries({ queryKey: ["messages"] });
      })
      .catch(() => setNoteFailed(true))
      .finally(() => setNoteBusy(false));
    // Runs once when the wrap-up sheet opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [postCall]);
  // ---- Live voice-translation captions ----
  // Auto-on: the switch starts ON every time the call screen opens
  // (voice and video alike) — but recognition itself waits for
  // the call to connect (peerJoined): while the peer has not
  // joined, nothing is captured, nothing is recognised and no
  // caption can appear (bug fix, 2026-12-03).
  // The recogniser is chosen per call: Deepgram Nova-3 through the
  // server relay when the server reports it configured (audio from
  // the shared mic track, see deepgram.ts), otherwise the
  // browser's SpeechRecognition — both hear MY mic in the language
  // picked by the subtitle direction (zh-CN for 中→越, vi-VN for
  // 越→中). Turning it off is respected for the rest of this call;
  // the next call auto-starts again. Interim results stream into
  // provisional captions and are translated as they grow; each
  // final sentence is re-translated, shown as a finished bilingual
  // caption and pushed to the peer over the LiveKit data channel;
  // the peer's captions arrive the same way, already translated.
  const [liveOn, setLiveOn] = useState(true);
  type RecogStatus =
    | "off"
    | "listening"
    | "translating"
    | "done"
    | "unsupported"
    | "denied"
    | "error";
  const [recogStatus, setRecogStatus] = useState<RecogStatus>("off");
  const recogRef = useRef<SpeechRecognitionLike | null>(null);
  // Server STT relay (voice chain 03/04): when the server has a
  // Deepgram and/or Groq key, recognition runs through the
  // server relay off the shared mic track instead of the
  // browser's recogniser — the relay itself routes Deepgram-first
  // with automatic Groq failover, so this side only needs to
  // know whether ANY server channel is configured. dgFailed
  // latches a mid-call relay failure so the effect below falls
  // back to SpeechRecognition for the rest of the call instead of
  // retrying a dead relay.
  const dgRef = useRef<DeepgramStreamer | null>(null);
  const [dgFailed, setDgFailed] = useState(false);
  const sttQuery = useQuery({
    queryKey: ["stt-status"],
    queryFn: () => api.getSttStatus({}),
  });
  const dgConfigured = sttQuery.data?.deepgram_configured === true;
  const gqConfigured = sttQuery.data?.groq_configured === true;
  const useDeepgram = (dgConfigured || gqConfigured) && !dgFailed;
  const liveOnRef = useRef(false);
  const dirRef = useRef<"zh2vi" | "vi2zh">("zh2vi");
  const mutedRef = useRef(false);
  const heardTimer = useRef<number | undefined>(undefined);
  const srSupported =
    typeof window !== "undefined" &&
    Boolean(window.SpeechRecognition ?? window.webkitSpeechRecognition);
  const roomRef = useRef<Room | null>(null);
  // ---- Translated voice (TTS, voice chain task 07) ----
  // When the user turns 译声 on, every FINAL caption's translation
  // is spoken by the DEVICE's own speech synthesis
  // (window.speechSynthesis), locally on each side, in the
  // listener's language: the peer's Vietnamese -> Chinese is
  // spoken here, in Chinese, on this device; my Chinese ->
  // Vietnamese is spoken on the PEER's device when the caption
  // lands there, by this same code path from their side. Nothing
  // is synthesized on a server and no translated-voice audio
  // track is published into the room — both ends run the app, so
  // each device speaks for itself. Interim captions never
  // trigger it. The switch starts OFF on every entry — nobody is
  // spoken over without choosing it — and when this device has
  // no system voice for the language I listen in, the switch
  // shows 不可用 and cannot be opened: no voice is faked and no
  // placeholder audio exists.
  const [ttsOn, setTtsOn] = useState(false);
  const ttsOnRef = useRef(false);
  useEffect(() => {
    ttsOnRef.current = ttsOn;
  }, [ttsOn]);
  // The system voices this device actually has.
  // speechSynthesis.getVoices() is empty until the browser
  // finishes loading its voice list, so the set is re-read on
  // every voiceschanged event; a language with no matching voice
  // stays unavailable — honestly, not hopefully.
  const [sysVoices, setSysVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const read = () => setSysVoices(window.speechSynthesis.getVoices());
    read();
    window.speechSynthesis.addEventListener("voiceschanged", read);
    return () =>
      window.speechSynthesis.removeEventListener("voiceschanged", read);
  }, []);
  const pickSysVoice = (
    voices: SpeechSynthesisVoice[],
    lang: "zh" | "vi",
  ): SpeechSynthesisVoice | null => {
    const tag = lang === "zh" ? "zh-cn" : "vi-vn";
    const norm = (v: SpeechSynthesisVoice) =>
      v.lang.replace("_", "-").toLowerCase();
    return (
      voices.find((v) => norm(v) === tag) ??
      voices.find((v) => norm(v).startsWith(lang)) ??
      null
    );
  };
  // The language I listen in is my own side of the call
  // direction; the switch's availability is judged on the voice
  // for THAT language on THIS device.
  const myLang: "zh" | "vi" = dir === "zh2vi" ? "zh" : "vi";
  const ttsAvailable = pickSysVoice(sysVoices, myLang) != null;
  // One serial chain: utterances speak strictly in caption order
  // and never overlap. The generation counter invalidates jobs
  // already chained when the switch goes off or the screen
  // unmounts, so a queued sentence never speaks after stop.
  const ttsChainRef = useRef<Promise<void>>(Promise.resolve());
  const ttsGenRef = useRef(0);

  /* The one entry point the remote-caption path calls for a
     FINISHED translation. Only the PEER's translations are ever
     spoken on this device — my own translations are spoken on
     the peer's device when the caption arrives there. All gating
     lives here: switch on, synthesis exists, and a real system
     voice for the target language; any gate failing is silence. */
  const speakTranslation = (p: { text: string; lang: "zh" | "vi" }) => {
    if (!ttsOnRef.current) return;
    const text = p.text.trim();
    if (!text) return;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const gen = ttsGenRef.current;
    const job = async () => {
      if (gen !== ttsGenRef.current || !ttsOnRef.current) return;
      const synth = window.speechSynthesis;
      const voice = pickSysVoice(synth.getVoices(), p.lang);
      if (!voice) return;
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice;
      u.lang = voice.lang;
      await new Promise<void>((resolve) => {
        u.onend = () => resolve();
        u.onerror = () => resolve();
        synth.speak(u);
        // Safety net: an utterance that never fires onend (a
        // wedged engine, a backgrounded tab) must not stall the
        // queue behind it forever.
        window.setTimeout(resolve, Math.max(4000, text.length * 600));
      });
    };
    ttsChainRef.current = ttsChainRef.current.then(job, job);
  };
  const speakTranslationRef = useRef(speakTranslation);
  speakTranslationRef.current = speakTranslation;

  // Turning 译声 off stops the voice now: cancel whatever is
  // queued or speaking and invalidate the chained jobs.
  useEffect(() => {
    if (ttsOn) return;
    ttsGenRef.current += 1;
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }, [ttsOn]);
  // Leaving the screen silences the voice with it.
  useEffect(() => {
    return () => {
      ttsGenRef.current += 1;
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);
  // PiP clearance: the small window must sit below the whole top
  // bar (capsule row + whichever banner is showing). The bar's
  // height is MEASURED with a ResizeObserver instead of the old
  // hardcoded 64/196 offsets, which drifted whenever a banner's
  // copy wrapped taller.
  const topBarRef = useRef<HTMLDivElement>(null);
  const [topBarH, setTopBarH] = useState(0);
  useEffect(() => {
    const el = topBarRef.current;
    if (!el) return;
    const measure = () => setTopBarH(el.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const mainVideoRef = useRef<HTMLVideoElement>(null);
  const pipBoxRef = useRef<HTMLDivElement>(null);
  const audioSinkRef = useRef<HTMLDivElement>(null);
  const pipVideoRef = useRef<HTMLVideoElement>(null);
  const remoteTrackRef = useRef<RemoteTrack | null>(null);
  const swappedRef = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);
  const secondsRef = useRef(0);
  const loggedRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const stageAvRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);

  // Stage avatar flight: out of the tapped row/button into centre
  // stage on entry, back along the same path on hang-up.
  const stageFlight = (el: HTMLElement, reverse: boolean) => {
    if (!origin) return;
    const r = el.getBoundingClientRect();
    const dx = origin.cx - (r.left + r.width / 2);
    const dy = origin.cy - (r.top + r.height / 2);
    const s = Math.min(Math.max(origin.size / r.width, 0.2), 1);
    const fromTf = `translate(${dx}px, ${dy}px) scale(${s})`;
    el.animate(
      reverse
        ? [{ transform: "translate(0px, 0px) scale(1)" }, { transform: fromTf }]
        : [{ transform: fromTf }, { transform: "translate(0px, 0px) scale(1)" }],
      {
        duration: reverse ? 340 : 620,
        easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        fill: reverse ? "forwards" : "none",
      },
    );
  };

  useLayoutEffect(() => {
    const el = stageAvRef.current;
    if (el && origin && !reducedMotion()) stageFlight(el, false);
    // Mount only: origin is the tap that started the call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopStream = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    // The demo-mode mic track dies with its stream; the shared
    // tap must not hand a dead track to a future consumer.
    registerSharedMicTrack(null);
  };

  // Slot reconciliation: the main stage and the PiP are fixed
  // <video> elements; who appears in which follows `swapped`
  // (default: remote = main, local = PiP). Called after every
  // event that can change a track — subscribe, publish, camera
  // toggle, camera flip, swap — it detaches each track and
  // re-attaches it to the element that currently owns its slot.
  const syncVideoSlots = () => {
    if (kind !== "video") return;
    const main = mainVideoRef.current;
    const pip = pipVideoRef.current;
    if (!main || !pip) return;
    const localEl = swappedRef.current ? main : pip;
    const remoteEl = swappedRef.current ? pip : main;
    localEl.muted = true;
    if (configured) {
      const room = roomRef.current;
      const localTrack =
        room?.localParticipant.getTrackPublication(Track.Source.Camera)
          ?.videoTrack ?? null;
      if (localTrack) {
        localTrack.detach();
        localTrack.attach(localEl);
      }
      const remote = remoteTrackRef.current;
      if (remote) {
        remote.detach();
        remote.attach(remoteEl);
      }
    } else {
      const stream = streamRef.current;
      const live =
        !!stream &&
        stream.getVideoTracks().some((t) => t.readyState === "live");
      main.srcObject = null;
      pip.srcObject = null;
      if (stream && live) localEl.srcObject = stream;
    }
  };

  // Caption layout rule (same for speech and typed captions): the
  // TRANSLATION is the big line, the ORIGINAL the small line —
  // whichever language each is in. The reader's own language is
  // the original half the time, so a fixed "Vietnamese always big"
  // rule would bury the translation exactly when the peer is
  // speaking. While a translation is still in flight liveLines()
  // below keeps the original big with a 翻译中… second line.
  const captionFor = (
    original: string,
    translation: string,
    _from: "zh" | "vi",
  ) => ({ main: translation, sub: original });

  // Push one finished bilingual caption to the peer over the LiveKit
  // data channel (topic "subtitle"); the peer renders it as-is.
  // The caption's uid rides along (task 06): the same uid is in the
  // server caption record, so the peer's sync poll recognises this
  // caption as already delivered and never renders it twice.
  const broadcastSubtitle = (
    original: string,
    translation: string,
    from: "zh" | "vi",
    to: "zh" | "vi",
    uid?: string,
    revision = 1,
  ) => {
    const room = roomRef.current;
    if (!room) return;
    try {
      const payload = new TextEncoder().encode(
        JSON.stringify({ t: "yueliao-subtitle", original, translation, from, to, uid, revision }),
      );
      void room.localParticipant
        .publishData(payload, { reliable: true, topic: "subtitle" })
        .catch(() => {});
    } catch {
      // Data channel is best-effort; the caption still shows locally.
    }
  };

  // A correction to one of MY captions rides the same data
  // channel so the peer's copy updates in place with 已更正.
  const broadcastSubtitleEdit = (
    original: string,
    translation: string,
    from: "zh" | "vi",
    uid?: string,
    revision = 1,
  ) => {
    const room = roomRef.current;
    if (!room) return;
    try {
      const payload = new TextEncoder().encode(
        JSON.stringify({ t: "yueliao-subtitle-edit", original, translation, from, uid, revision }),
      );
      void room.localParticipant
        .publishData(payload, { reliable: true, topic: "subtitle" })
        .catch(() => {});
    } catch {
      // Best-effort, like the captions themselves.
    }
  };

  // ---- Streaming caption pipeline (边说边翻) ----
  // Captions form a short conversation feed instead of one centred
  // overlay: my captions align right, the peer's align left, and a
  // speaker's consecutive captions stay on their side. The feed
  // keeps the latest few entries so the stage never fills up.
  interface Caption {
    id: number;
    main: string;
    sub: string;
    who: "me" | "them";
    provisional?: boolean;
    pending?: boolean;
    /* The raw pair behind the rendered lines, kept so a caption
       can be corrected (tap to edit), filed into the glossary and
       exported after the call. `from` is the ORIGINAL's language. */
    original?: string;
    translation?: string;
    from?: "zh" | "vi";
    corrected?: boolean;
    /* Task 06: the caption's unique id, minted by its speaker.
       Since the 2026-12-03 dedupe fix it is minted when the
       utterance's FIRST interim opens the caption and stays the
       same through the final that replaces that interim — one
       utterance, one uid, one bubble. It rides BOTH delivery
       paths (LiveKit data channel and the server caption
       record) and is the dedupe key between them — a caption
       arriving twice still renders once. */
    uid?: string;
  }
  const [captions, setCaptions] = useState<Caption[]>([]);
  const capIdRef = useRef(0);
  /* Synchronous mirror of the caption feed: the caption
     pipeline (recognition callbacks, the sync-poll loop) reads
     and writes captions back-to-back faster than React renders,
     so push/update go through this ref and set state from it.
     The effect below re-syncs it after any render that changed
     captions another way (e.g. a peer correction edit). */
  const captionsRef = useRef<Caption[]>([]);
  useEffect(() => {
    captionsRef.current = captions;
  }, [captions]);
  const pushCaption = (c: Omit<Caption, "id">): number => {
    const id = ++capIdRef.current;
    const next = [...captionsRef.current, { ...c, id }].slice(-4);
    captionsRef.current = next;
    setCaptions(next);
    return id;
  };
  const updateCaption = (id: number, patch: Partial<Omit<Caption, "id">>) => {
    const next = captionsRef.current.map((c) =>
      c.id === id ? { ...c, ...patch } : c,
    );
    captionsRef.current = next;
    setCaptions(next);
  };

  /* ---- Full caption history (drawer + export + call note) ----
     The on-stage feed keeps only the latest 4, but every FINISHED
     caption also lands here with its elapsed call time, so the
     history drawer can scroll back to a missed number, the call
     can be exported as a bilingual transcript, and the post-call
     AI note is generated from exactly these real records. */
  interface HistoryEntry {
    capId: number;
    who: "me" | "them";
    original: string;
    translation: string;
    from: "zh" | "vi";
    atSec: number;
    corrected?: boolean;
    uid?: string;
  }
  const [capHistory, setCapHistory] = useState<HistoryEntry[]>([]);
  const capHistoryRef = useRef<HistoryEntry[]>([]);
  const recordHistory = (e: HistoryEntry) => {
    capHistoryRef.current = [...capHistoryRef.current, e];
    setCapHistory(capHistoryRef.current);
  };
  const patchHistory = (capId: number, patch: Partial<HistoryEntry>) => {
    capHistoryRef.current = capHistoryRef.current.map((h) =>
      h.capId === capId ? { ...h, ...patch } : h,
    );
    setCapHistory(capHistoryRef.current);
  };

  /* ---- Server caption sync (task 06) ----
     A second delivery path beside the LiveKit data channel. The
     platform has no WebSocket server endpoint, so this channel is
     honestly: final captions persisted server-side per call
     (appendCallCaption) + this screen polling by sequence number
     (listCallCaptions). It exists for the two things the data
     channel cannot promise: catching up after a disconnect, and
     delivering a caption whose packet never arrived. Both paths
     carry the caption's uid and dedupe against one seen-set, so a
     caption delivered twice still renders exactly once. Captions
     only ever APPEND here — the poll returns ascending seq, the
     feed and history take rows in arrival order, nothing re-sorts.
     The session key is the call signal that opened this call:
     incoming answers bring it in as a prop; outgoing calls set it
     when their own signal lands (see the signal effect below).
     Until a key exists there is simply no server channel — the
     data channel still works on its own. */
  const [capRoomKey, setCapRoomKey] = useState<string | null>(() =>
    signalId != null ? `yueliao-signal-${signalId}` : null,
  );
  const capRoomKeyRef = useRef<string | null>(capRoomKey);
  capRoomKeyRef.current = capRoomKey;
  const seenRemoteRevisions = useRef(new Map<string, number>());
  const myCaptionRevisions = useRef(new Map<string, number>());
  const lastCapSeqRef = useRef(0);
  const capSyncBusyRef = useRef(false);
  const myNameRef = useRef("我");
  myNameRef.current = settings?.profile_name || "我";

  const newCapUid = (): string => crypto.randomUUID();

  /* Persist only a final caption. Local captions are already rendered;
     poll results label my own contributions so they aren't duplicated. */
  const persistMyCaption = (p: {
    uid: string;
    original: string;
    translation: string;
    from: "zh" | "vi";
    atSec: number;
    revision?: number;
  }) => {
    void (async () => {
      for (let i = 0; i < 10 && !capRoomKeyRef.current; i++) {
        await new Promise((r) => window.setTimeout(r, 300));
      }
      const room = capRoomKeyRef.current;
      if (!room) return;
      try {
        await api.appendCallCaption({
          room,
          uid: p.uid,
          revision: p.revision ?? 1,
          who: "me",
          speaker_name: myNameRef.current,
          original: p.original,
          translation: p.translation,
          from: p.from,
          at_sec: p.atSec,
        });
      } catch {
        // Best-effort: the data channel may still have delivered
        // it, and a failed write never blocks the call.
      }
    })();
  };

  /* Render a peer caption that arrived on EITHER path (data
     channel or sync poll). The uid check is the dedupe: whichever
     path delivers second finds the uid already seen and drops it.
     Rows are stored author-relative on the server, so a polled
     row's who="me" means the AUTHOR's own speech — from here it
     is "them"; the flip happens in the poll loop below, this
     helper always takes an already-localised caption. */
  const applyRemoteCaption = (p: {
    uid?: string;
    original: string;
    translation: string;
    from: "zh" | "vi";
    to: "zh" | "vi";
    atSec?: number;
    revision?: number;
  }) => {
    const revision = p.revision ?? 1;
    if (p.uid) {
      const seen = seenRemoteRevisions.current.get(p.uid) ?? 0;
      if (revision <= seen) return;
      seenRemoteRevisions.current.set(p.uid, revision);
      if (seen > 0) {
        const target = capHistoryRef.current.find((h) => h.who === "them" && h.uid === p.uid);
        if (target) {
          updateCaption(target.capId, {
            ...captionFor(p.original, p.translation, p.from),
            translation: p.translation, corrected: true,
          });
          patchHistory(target.capId, { translation: p.translation, corrected: true });
        }
        return;
      }
    } else if (
      captionsRef.current.some(
        (c) =>
          c.who === "them" &&
          c.original === p.original &&
          c.translation === p.translation,
      )
    ) {
      // No uid to dedupe by (a peer on an older build): the
      // identical bilingual caption is already on screen, so a
      // repeat push of it never becomes a second bubble.
      return;
    }
    const newId = pushCaption({
      ...captionFor(p.original, p.translation, p.from),
      who: "them",
      original: p.original,
      translation: p.translation,
      from: p.from,
      uid: p.uid,
      corrected: revision > 1,
    });
    recordHistory({
      capId: newId,
      who: "them",
      original: p.original,
      translation: p.translation,
      from: p.from,
      atSec: p.atSec ?? secondsRef.current,
      uid: p.uid,
      corrected: revision > 1,
    });
    // Task 07: hear the peer's sentence in MY language — the
    // translation spoken by THIS device's system speech
    // synthesis, locally. Only for captions arriving live: a
    // catch-up batch after a reconnect (server rows stamped
    // minutes ago) renders silently, because reading old history
    // aloud would be noise, not translation.
    const liveArrival = p.atSec == null || secondsRef.current - p.atSec <= 20;
    if (liveArrival && revision === 1) {
      speakTranslationRef.current({
        text: p.translation,
        lang: p.to,
      });
    }
    void api
      .saveTranslation({
        source_text: p.original,
        translated_text: p.translation,
        from: p.from,
        to: p.to,
      })
      .then(() => qc.invalidateQueries({ queryKey: ["translations"] }))
      .catch(() => {});
  };
  const applyRemoteCaptionRef = useRef(applyRemoteCaption);
  applyRemoteCaptionRef.current = applyRemoteCaption;

  /* One catch-up pass: everything after the last sequence number
     this screen has consumed, in order. My own rows come back too
     and are dropped by the uid check; the peer's rows append in
     server order, so a backfilled run reads exactly as it was
     spoken. Runs on an interval for the whole call, once at mount,
     and immediately on a LiveKit reconnect (see the room effect). */
  const syncCaptions = async () => {
    const room = capRoomKeyRef.current;
    if (!room || capSyncBusyRef.current) return;
    capSyncBusyRef.current = true;
    try {
      const res = await api.listCallCaptions({
        room,
        after_seq: lastCapSeqRef.current,
        limit: 100,
      });
      for (const row of res.captions) {
        if (row.seq > lastCapSeqRef.current) lastCapSeqRef.current = row.seq;
        if (row.who === "me") continue;
        applyRemoteCaptionRef.current({
          uid: row.uid,
          revision: row.revision,
          original: row.original,
          translation: row.translation,
          from: row.from_lang,
          to: row.from_lang === "zh" ? "vi" : "zh",
          atSec: row.at_sec,
        });
      }
    } catch {
      // Offline or server unreachable: the next tick retries; the
      // sequence cursor only ever advances on rows actually read.
    } finally {
      capSyncBusyRef.current = false;
    }
  };
  const syncCaptionsRef = useRef(syncCaptions);
  syncCaptionsRef.current = syncCaptions;

  useEffect(() => {
    if (!capRoomKey) return;
    let stopped = false;
    const tick = () => {
      if (!stopped) void syncCaptionsRef.current();
    };
    tick();
    const iv = window.setInterval(tick, 2500);
    return () => {
      stopped = true;
      window.clearInterval(iv);
    };
  }, [capRoomKey]);

  /* ---- History drawer scroll discipline (task 06) ----
     The drawer is where a user scrolls back through the call's
     captions. New captions arriving there follow the reader:
     already at the bottom -> the list follows to the newest;
     scrolled up reading history -> the list NEVER moves, and a
     有新字幕 pill counts what arrived until tapped. */
  const histScrollRef = useRef<HTMLDivElement | null>(null);
  const histAtBottomRef = useRef(true);
  const histPrevLenRef = useRef(0);
  const [histNew, setHistNew] = useState(0);

  // Opening the drawer starts at the latest caption.
  useEffect(() => {
    if (!histOpen) return;
    histAtBottomRef.current = true;
    setHistNew(0);
    const raf = requestAnimationFrame(() => {
      const el = histScrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(raf);
  }, [histOpen]);

  useEffect(() => {
    const grew = capHistory.length - histPrevLenRef.current;
    histPrevLenRef.current = capHistory.length;
    if (!histOpen || grew <= 0) return;
    if (histAtBottomRef.current) {
      requestAnimationFrame(() => {
        const el = histScrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    } else {
      setHistNew((n) => n + grew);
    }
  }, [capHistory, histOpen]);

  const histJumpToLatest = () => {
    const el = histScrollRef.current;
    if (el) {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: reducedMotion() ? "auto" : "smooth",
      });
    }
    histAtBottomRef.current = true;
    setHistNew(0);
  };

  // Caption lines while a translation is still in flight: the
  // original is shown at once and the other line reads 翻译中…, so
  // the caption moves within half a second of speech starting
  // instead of waiting for the finished sentence + translation.
  const liveLines = (original: string, translation: string, from: "zh" | "vi") =>
    translation
      ? captionFor(original, translation, from)
      : { main: original, sub: t("翻译中…") };

  // Throttle / dedupe / ordering state for caption translations.
  // Requests never queue behind each other: a newer interim fires
  // its own request, and stale responses are dropped by sequence.
  const capSeqRef = useRef(0);
  const capAppliedSeqRef = useRef(0);
  const capFinalSeqRef = useRef(0);
  const capLastSentRef = useRef("");
  const capDebounceRef = useRef<number | undefined>(undefined);
  const capSlowTimerRef = useRef<number | undefined>(undefined);
  const capSourceRef = useRef("");
  const capAppliedRef = useRef<{ text: string; translation: string } | null>(null);
  const capCurrentIdRef = useRef<number | null>(null);
  /* The open utterance's uid (dedupe fix, 2026-12-03): minted
     when the utterance's first interim opens its caption, kept
     on that caption through every interim revision, and reused
     — never re-minted — by the final that replaces it. One
     utterance, one uid, one bubble. */
  const capUidRef = useRef<string | null>(null);
  /* Texts of MY sentences already finalized in this call. A
     recognition result whose text is already in this set and
     arrives while no caption is open is a duplicate delivery of
     a finished sentence (recogniser restart re-push, relay chunk
     re-transcription, double final) — it is dropped, never a
     second bubble. */
  const capFinalTextsRef = useRef<Set<string>>(new Set());

  const requestCapTranslation = async (
    text: string,
    from: "zh" | "vi",
    to: "zh" | "vi",
    final: boolean,
  ) => {
    // Free OpenRouter quotas apply per request. Still show raw interim
    // recognition, but translate once when the sentence is finalized.
    if (!final && settings?.caption_final_only) return;
    const key = `${from}|${text}`;
    if (!final && capLastSentRef.current === key) return;
    capLastSentRef.current = key;
    const seq = ++capSeqRef.current;
    const capId = capCurrentIdRef.current;
    // The utterance's uid, captured NOW: handleFinal clears the
    // ref the moment it fires this request, and the final below
    // must carry the SAME uid the utterance's interims opened
    // the caption with — never a fresh one minted after the
    // await. (Interims don't use it: they read the ref directly
    // when they update the caption.)
    const uidAtEntry = final ? capUidRef.current : null;
    if (final) {
      // Slow final (>3s): the caption already shows the original
      // with 翻译中…, so just hand the status line back to 正在听…
      // and let the late translation land when it lands.
      window.clearTimeout(capSlowTimerRef.current);
      capSlowTimerRef.current = window.setTimeout(() => {
        if (seq === capSeqRef.current && liveOnRef.current) setRecogStatus("listening");
      }, 3000);
    }
    try {
      const res = await api.translateFast({ text, from, to, record: final });
      if (seq <= capAppliedSeqRef.current) return;
      if (capFinalSeqRef.current > 0 && seq < capFinalSeqRef.current) return;
      if (capSourceRef.current && !capSourceRef.current.startsWith(text)) return;
      capAppliedSeqRef.current = seq;
      capAppliedRef.current = { text, translation: res.translation };
      // Task 06 + dedupe fix: a FINAL caption carries the
      // utterance's uid — minted at its first interim, captured
      // at this request's entry — the one id that ties together
      // my on-screen caption, the data-channel packet and the
      // server record. The newCapUid fallback covers a final
      // that arrived with no preceding interim. Interim results
      // are never persisted and never broadcast.
      const finalUid = final ? (uidAtEntry ?? newCapUid()) : undefined;
      if (final) capFinalTextsRef.current.add(text);
      if (final && capId != null) {
        recordHistory({
          capId,
          who: "me",
          original: text,
          translation: res.translation,
          from,
          atSec: secondsRef.current,
          uid: finalUid,
        });
      }
      if (capId != null) {
        // The original may have grown past this request's text
        // while the translation was in flight: only the translation
        // lands — the caption's original stays at its newest text
        // so the line never jumps backwards.
        const displayText =
          capSourceRef.current && capSourceRef.current.startsWith(text)
            ? capSourceRef.current
            : text;
        updateCaption(capId, {
          ...liveLines(displayText, res.translation, from),
          provisional: !final,
          pending: false,
          original: displayText,
          translation: res.translation,
          from,
          ...(finalUid ? { uid: finalUid } : {}),
        });
      }
      if (final) {
        capFinalSeqRef.current = seq;
        window.clearTimeout(capSlowTimerRef.current);
        // Only finished sentences are shared with the peer and kept
        // in history (translateFast recorded this one server-side).
        // Task 06: the same final also lands in the server caption
        // record, so the peer can poll-catch-up anything the data
        // channel drops.
        if (finalUid) {
          persistMyCaption({
            uid: finalUid,
            original: text,
            translation: res.translation,
            from,
            atSec: secondsRef.current,
          });
        }
        broadcastSubtitle(text, res.translation, from, to, finalUid);
        // Task 07: nothing to speak on THIS device for my own
        // sentence — the peer's device speaks this translation
        // with its system voice when the caption lands there.
        qc.invalidateQueries({ queryKey: ["translations"] });
        if (liveOnRef.current) {
          setRecogStatus("done");
          window.clearTimeout(heardTimer.current);
          heardTimer.current = window.setTimeout(() => {
            if (liveOnRef.current) setRecogStatus("listening");
          }, 1200);
        }
      }
    } catch (error) {
      const status = error instanceof Error && /^(OpenRouter|Z\.AI) /.test(error.message)
        ? t(error.message)
        : t("翻译暂不可用，原文已保留");
      // A failed FINAL translation must not leave the caption
      // sitting at 翻译中… forever: the translation slot says
      // 翻译失败 plainly and the original stays on screen.
      // Interim failures stay provisional — the next interim (or
      // the final) retries on its own. Recognition is never
      // blocked by a failed or slow translation.
      if (final) {
        window.clearTimeout(capSlowTimerRef.current);
        // The sentence IS finalized on screen (with the failure
        // in place of its translation): its text joins the
        // dedupe set, so a duplicate push of it is dropped too.
        capFinalTextsRef.current.add(text);
        if (capId != null) {
          updateCaption(capId, {
            ...(from === "vi"
              ? { main: text, sub: status }
              : { main: status, sub: text }),
            provisional: false,
            pending: false,
          });
        }
        if (liveOnRef.current) setRecogStatus("listening");
      }
    }
  };
  const requestCapTranslationRef = useRef(requestCapTranslation);
  requestCapTranslationRef.current = requestCapTranslation;

  // An interim result arrived: the original goes on screen NOW and
  // its translation is requested immediately (short text) or after
  // a 250ms debounce (longer text still growing). Every interim of
  // one utterance updates THE SAME caption in place — the caption
  // the utterance's first interim opened, under the utterance's
  // one uid — however many times the recogniser revises the text.
  const handleInterim = (raw: string, from: "zh" | "vi", to: "zh" | "vi") => {
    const text = raw.trim();
    if (!text) return;
    // No captions before the call connects: a recogniser being
    // torn down can still deliver a beat late, and the waiting
    // state must stay caption-free.
    if (!peerJoinedRef.current) return;
    // Duplicate delivery: this text is already a finished
    // sentence in this call and no new utterance is open — a
    // re-push of it never opens a second bubble.
    if (capCurrentIdRef.current == null && capFinalTextsRef.current.has(text)) return;
    capSourceRef.current = text;
    const applied = capAppliedRef.current;
    const carried = applied && text.startsWith(applied.text) ? applied.translation : "";
    if (capCurrentIdRef.current == null) {
      const uid = (capUidRef.current ??= newCapUid());
      capCurrentIdRef.current = pushCaption({
        who: "me",
        ...liveLines(text, carried, from),
        provisional: true,
        pending: !carried,
        original: text,
        translation: carried,
        from,
        uid,
      });
    } else {
      updateCaption(capCurrentIdRef.current, {
        ...liveLines(text, carried, from),
        provisional: true,
        pending: !carried,
        original: text,
        translation: carried,
        from,
      });
    }
    setRecogStatus("translating");
    if ([...text].length <= 6) {
      window.clearTimeout(capDebounceRef.current);
      void requestCapTranslationRef.current(text, from, to, false);
    } else {
      window.clearTimeout(capDebounceRef.current);
      capDebounceRef.current = window.setTimeout(() => {
        void requestCapTranslationRef.current(text, from, to, false);
      }, 250);
    }
  };
  const handleInterimRef = useRef(handleInterim);
  handleInterimRef.current = handleInterim;

  // A final sentence: it REPLACES the utterance's interim caption
  // in place (same bubble, same uid), is translated at once (no
  // debounce), and only then does the utterance slot close so the
  // next sentence starts a fresh caption on the same side.
  const handleFinal = (raw: string, from: "zh" | "vi", to: "zh" | "vi") => {
    const text = raw.trim();
    if (!text) return;
    // Same connection gate as the interims: no final lands before
    // the peer has joined.
    if (!peerJoinedRef.current) return;
    // Duplicate final: the recogniser re-delivered a sentence
    // that is already finished (restart re-push, relay flush
    // racing the pause flush). With no utterance open it is
    // dropped whole — never translated, broadcast or persisted
    // a second time, never a second bubble.
    if (capCurrentIdRef.current == null && capFinalTextsRef.current.has(text)) return;
    window.clearTimeout(capDebounceRef.current);
    capSourceRef.current = text;
    const applied = capAppliedRef.current;
    const carried = applied && text.startsWith(applied.text) ? applied.translation : "";
    if (capCurrentIdRef.current == null) {
      const uid = (capUidRef.current ??= newCapUid());
      capCurrentIdRef.current = pushCaption({
        who: "me",
        ...liveLines(text, carried, from),
        provisional: true,
        pending: !carried,
        original: text,
        translation: carried,
        from,
        uid,
      });
    } else {
      updateCaption(capCurrentIdRef.current, {
        ...liveLines(text, carried, from),
        provisional: true,
        pending: !carried,
        original: text,
        translation: carried,
        from,
      });
    }
    setRecogStatus("translating");
    void requestCapTranslationRef.current(text, from, to, true);
    capCurrentIdRef.current = null;
    capUidRef.current = null;
    capAppliedRef.current = null;
    // The dedupe key is per-utterance: clear it so the NEXT
    // sentence — even one identical to this — streams afresh.
    capLastSentRef.current = "";
  };
  const handleFinalRef = useRef(handleFinal);
  handleFinalRef.current = handleFinal;

  // Ring exactly once per outgoing screen. StrictMode rehearsal is deferred.
  useEffect(() => {
    if (direction !== "out" || !configured || activeSignalRef.current != null) return;
    let stopped = false;
    const start = window.setTimeout(() => {
      void api.signalCall({
        contact_id: contact.id,
        contact_name: contact.name,
        kind,
        session_token: getSessionToken(),
      }).then(({ id }) => {
        if (stopped || closingRef.current) {
          void api.cancelSignal({ id }).catch(() => {});
          return;
        }
        activeSignalRef.current = id;
        setOutSignalId(id);
        setCapRoomKey(`yueliao-signal-${id}`);
        setLkState("waiting");
      }).catch((e: unknown) => {
        if (stopped || closingRef.current) return;
        setLkState("error");
        setLkError(e instanceof Error ? t(e.message) : t("暂时无法拨打，请稍后重试"));
      });
    }, 0);
    return () => { stopped = true; window.clearTimeout(start); };
  }, [configured, contact.id, contact.name, direction, kind, lkAttempt]);

  const deferredEnd = useRef<number | null>(null);
  useEffect(() => {
    if (deferredEnd.current != null) window.clearTimeout(deferredEnd.current);
    return () => {
      const id = activeSignalRef.current;
      if (id != null && !closingRef.current) {
        deferredEnd.current = window.setTimeout(() => void api.cancelSignal({ id }).catch(() => {}), 0);
      }
    };
  }, []);

  useEffect(() => {
    if (activeSignalId == null || !configured) return;
    let stopped = false;
    let polling = false;
    let reported = false;
    const tick = async () => {
      if (stopped || polling || closingRef.current) return;
      polling = true;
      try {
        const report = mediaReadyRef.current && !reported;
        const next = await (report
          ? api.markCallReady({ id: activeSignalId })
          : api.getSignal({ id: activeSignalId }));
        if (stopped || closingRef.current) return;
        if (report) reported = next.status === "accepted" || next.status === "active";
        setCallState(next.status);
        if (next.status === "declined") setDeclinedByPeer(true);
        else if (next.status == null || next.status === "ended" || next.status === "cancelled" || next.status === "missed") {
          endFromSignalRef.current(next.status);
        }
      } catch {
        // Retries occur on the next bounded poll; only authoritative states end the call.
      } finally {
        polling = false;
      }
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 1500);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [activeSignalId, configured, mediaReady]);

  useEffect(() => {
    if (callState !== "active" || !mediaReady) return;
    markConnected();
    notePeerJoined(true);
    setLkState("connected");
    setPhase("active");
  }, [callState, mediaReady]);

  // Camera / microphone acquisition (local preview only — real device APIs).
  // Skipped in LiveKit mode: the room publishes the local tracks instead.
  useEffect(() => {
    if (configured) return;
    let cancelled = false;
    async function acquire(face: "user" | "environment") {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: kind === "video" ? { facingMode: face } : false,
          // AEC + noise suppression + AGC, explicitly on — the
          // same three flags LiveKit capture uses (mic.ts).
          audio: MIC_AUDIO_CONSTRAINTS,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        stopStream();
        streamRef.current = stream;
        // This stream's audio track is the call's ONE mic track
        // in demo mode: register it as the shared tap for any
        // future streaming recognition (see mic.ts).
        registerSharedMicTrack(stream.getAudioTracks()[0] ?? null);
        stream.getAudioTracks().forEach((t) => (t.enabled = !muted));
        syncVideoSlots();
        if (kind === "video") setCam("on");
      } catch {
        if (cancelled) return;
        // Fall back to video-only / audio-only before giving up.
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            video: kind === "video" ? { facingMode: face } : false,
            audio: false,
          });
          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          stopStream();
          streamRef.current = stream;
          syncVideoSlots();
          if (kind === "video") setCam("on");
        } catch {
          if (!cancelled && kind === "video") setCam("denied");
        }
      }
    }
    void acquire(facing);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facing, kind, configured]);

  // ---- LiveKit: token -> room -> publish local -> render remote ----
  useEffect(() => {
    if (!configured || !mayJoin || activeSignalId == null || closingRef.current) return;
    const currentSignalId = activeSignalId;
    let cancelled = false;
    let room: Room | null = null;
    let localPublished = false;
    let peerGraceTimer: number | undefined;
    const remoteMedia = new Set<RemoteTrack>();
    const updateMedia = () => {
      const ready = localPublished && remoteMedia.size > 0;
      mediaReadyRef.current = ready;
      setMediaReady(ready);
      if (!ready) {
        notePeerJoined(false);
        setLkState((state) => state === "connected" ? "waiting" : state);
      }
    };
    const attachLocal = () => {
      const pub = room?.localParticipant.getTrackPublication(Track.Source.Camera);
      if (pub?.videoTrack) {
        syncVideoSlots();
        setCam("on");
      }
    };
    // A failure is worth an automatic retry when it is about
    // REACHING LiveKit, not about being refused by it: auth and
    // quota rejections would fail identically on every attempt.
    const isReachFailure = (msg: string) =>
      !/401|403|unauthorized|forbidden|invalid token|api key|secret|quota|limit|exceed|402/i.test(msg) &&
      /NET_UNREACHABLE|could not establish signal connection|failed to fetch|server was not reachable|network|websocket|timed out|timeout/i.test(msg);
    const classifyError = (msg: string): string => {
      if (/AUTH_REJECTED|401|403|unauthorized|forbidden|invalid token|api key|secret/i.test(msg))
        return t("通话服务鉴权失败：服务配置异常，请联系管理员处理。");
      if (/quota|limit|exceed|402/i.test(msg))
        return t("通话服务额度可能已用完：请联系管理员处理，或等额度恢复后再试。");
      if (/NET_UNREACHABLE|could not establish signal connection|failed to fetch|server was not reachable|network|websocket|timed out/i.test(msg))
        return t("暂未建立通话连接，请检查网络后重试。");
      return t("暂未建立通话连接，请检查网络后重试。");
    };
    async function connect() {
      setLkState("token");
      setLkError("");
      const MAX_ATTEMPTS = 3;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const res = await api.livekitToken({
          signal_id: currentSignalId,
          session_token: getSessionToken(),
        });
        if (cancelled || closingRef.current) return;
        if (!res.configured || !res.token) {
          setLkState("error");
          setLkError(res.message || t("通话服务未就绪，请联系管理员配置"));
          return;
        }
        // LiveKit performs region selection itself. The advisory HTTP
        // diagnostic is never a second prerequisite to a real RTC connection.
        // audioCaptureDefaults aligns LiveKit's capture with the
        // raw getUserMedia path (mic.ts): echoCancellation,
        // noiseSuppression and autoGainControl all explicitly on,
        // so every mic this app captures — published or local —
        // goes through the same processing. enableCameraAnd
        // Microphone() below takes no per-call options in this
        // SDK version, so these room defaults are what it (and
        // every later re-capture, e.g. unmute after the mic track
        // was stopped) captures with.
        room = new Room({
          adaptiveStream: true,
          dynacast: true,
          audioCaptureDefaults: MIC_AUDIO_CAPTURE_DEFAULTS,
        });
        roomRef.current = room;
        room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: RemoteTrackPublication, _p: RemoteParticipant) => {
          if (cancelled || closingRef.current) return;
          window.clearTimeout(peerGraceTimer);
          if (track.kind === Track.Kind.Video) {
            remoteTrackRef.current = track;
            setHasRemoteVideo(true);
            syncVideoSlots();
          } else if (track.kind === Track.Kind.Audio) {
            const el = track.attach();
            el.setAttribute("data-lk-audio", "1");
            audioSinkRef.current?.appendChild(el);
          }
          if (track.kind === Track.Kind.Audio || (kind === "video" && track.kind === Track.Kind.Video)) {
            remoteMedia.add(track);
            setHasRemote(true);
            updateMedia();
          }
          setPeerLeft(false);
        });
        room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, _pub?: RemoteTrackPublication) => {
          remoteMedia.delete(track);
          updateMedia();
          for (const el of track.detach()) if (el.hasAttribute("data-lk-audio")) el.remove();
          if (track.kind === Track.Kind.Video) {
            remoteTrackRef.current = null;
            setHasRemoteVideo(false);
          }
        });
        room.on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
          if (cancelled || closingRef.current) return;
          setRemoteQ(p.connectionQuality);
          setPeerLeft(false);
        });
        room.on(RoomEvent.ParticipantDisconnected, () => {
          if (cancelled || closingRef.current) return;
          if (room && room.remoteParticipants.size === 0) {
            remoteMedia.clear();
            updateMedia();
            setHasRemote(false);
            setHasRemoteVideo(false);
            setRemoteQ(ConnectionQuality.Unknown);
            // Someone who was in and left reads differently from
            // someone who never showed up: 对方已离开, not 等待加入.
            if (connectedAtRef.current != null) {
              setPeerLeft(true);
              window.clearTimeout(peerGraceTimer);
              peerGraceTimer = window.setTimeout(() => {
                if (!cancelled && room?.state === ConnectionState.Connected && room.remoteParticipants.size === 0) {
                  void api.cancelSignal({ id: currentSignalId }).catch(() => {});
                }
              }, 15000);
            }
            setLkState("waiting");
          }
        });
        // Per-leg connection quality drives the 网络状态 line:
        // my leg vs the peer's leg are tracked separately so the
        // label can name whose network is the weak one.
        room.on(RoomEvent.ConnectionQualityChanged, (quality: ConnectionQuality, participant: Participant) => {
          if (cancelled || closingRef.current) return;
          if (participant.isLocal) setLocalQ(quality);
          else setRemoteQ(quality);
        });
        // Bilingual captions from the peer (they translated their own
        // speech for me before sending): render as-is and keep a copy
        // in my translation history.
        room.on(RoomEvent.DataReceived, (payload: Uint8Array, participant: RemoteParticipant | undefined, _kind: unknown, topic?: string) => {
          if (cancelled || closingRef.current || !participant || topic !== "subtitle" || payload.byteLength > 12000) return;
          try {
            const msg = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
            if (msg.t !== "yueliao-subtitle" && msg.t !== "yueliao-subtitle-edit") return;
            if (typeof msg.uid !== "string" || msg.uid.length > 80 ||
                typeof msg.original !== "string" || msg.original.length > 1000 ||
                typeof msg.translation !== "string" || msg.translation.length > 1000) return;
            const from = msg.from === "vi" ? "vi" : "zh";
            applyRemoteCaptionRef.current({
              uid: msg.uid, original: msg.original, translation: msg.translation, from,
              to: from === "zh" ? "vi" : "zh",
              revision: typeof msg.revision === "number" && Number.isInteger(msg.revision) && msg.revision > 0 && msg.revision <= 1000
                ? msg.revision : msg.t === "yueliao-subtitle-edit" ? 2 : 1,
            });
          } catch {
            // Malformed peer packet; server caption delivery remains available.
          }
        });
        room.on(RoomEvent.Reconnecting, () => {
          if (cancelled || closingRef.current) return;
          mediaReadyRef.current = false;
          setMediaReady(false);
          notePeerJoined(false);
          setLkState("connecting");
          setLkError(t("网络波动，正在重连 LiveKit…"));
        });
        room.on(RoomEvent.Reconnected, () => {
          if (!cancelled && !closingRef.current) {
            setLkError("");
            setLkState("waiting");
            updateMedia();
            // Task 06: back on the room — immediately pull any
            // captions the outage swallowed, by sequence number.
            void syncCaptionsRef.current();
          }
        });
        room.on(RoomEvent.Disconnected, () => {
          if (!cancelled && !closingRef.current) {
            remoteMedia.clear();
            updateMedia();
            setLkState("disconnected");
            setLkError(t("通话连接已断开，请检查网络后重试。"));
          }
        });
        setLkState("connecting");
        await room.connect(res.ws_url, res.token);
        if (cancelled || closingRef.current) {
          await room.disconnect();
          return;
        }
        // Publish local media.
        try {
          if (kind === "video") {
            await room.localParticipant.enableCameraAndMicrophone();
          } else {
            // Same three processing flags, stated at the publish
            // call too (identical to the room's capture defaults).
            await room.localParticipant.setMicrophoneEnabled(
              true,
              MIC_AUDIO_CAPTURE_DEFAULTS,
            );
          }
        } catch (permErr) {
          if (cancelled || closingRef.current) return;
          const msg = permErr instanceof Error ? permErr.message : String(permErr);
          const isPerm = /permission|notallowed|denied|notfound|device/i.test(msg) || (permErr instanceof Error && (permErr.name === "NotAllowedError" || permErr.name === "NotFoundError"));
          if (isPerm) {
            if (kind === "video") setCam("denied");
            setLkError(t("摄像头/麦克风权限被拒或设备不可用：请在浏览器设置里允许本站使用摄像头与麦克风后重试。已进房，但本地音视频未发布。"));
            // Still in the room (can receive) — fall through to waiting.
          } else {
            throw permErr;
          }
        }
        if (cancelled || closingRef.current) return;
        attachLocal();
        // The published microphone track is the call's ONE mic
        // track: register it as the shared tap (mic.ts) so the
        // streaming recognition of later rounds (Deepgram /
        // Groq) reads THIS track instead of capturing a second
        // one that would sit outside the AEC reference. On a
        // permission failure above there is no mic publication —
        // the tap then honestly reads null.
        registerSharedMicTrack(
          room.localParticipant.getTrackPublication(Track.Source.Microphone)
            ?.track?.mediaStreamTrack ?? null,
        );
        setMuted(!room.localParticipant.isMicrophoneEnabled);
        localPublished = !!room.localParticipant.getTrackPublication(Track.Source.Microphone)?.track
          || (kind === "video" && !!room.localParticipant.getTrackPublication(Track.Source.Camera)?.track);
        setLocalQ(room.localParticipant.connectionQuality);
        room.remoteParticipants.forEach((p) => setRemoteQ(p.connectionQuality));
        setLkState(localPublished ? "waiting" : "error");
        updateMedia();
        return;
      } catch (err) {
        if (cancelled || closingRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        // Tear down this attempt's room before any retry, so a
        // half-open signal socket can never shadow the next attempt.
        // A room that DID connect (only the publish step failed)
        // stays up — the old behaviour — and is not retried.
        const wasConnected = room?.state === ConnectionState.Connected;
        if (room && !wasConnected) {
          const dead = room;
          room = null;
          roomRef.current = null;
          void dead.disconnect();
        }
        if (!wasConnected && isReachFailure(msg) && attempt < MAX_ATTEMPTS) {
          setLkError(t("连接未成功，正在自动重试（第 {attempt} 次）…", { attempt: attempt + 1 }));
          await new Promise((r) => setTimeout(r, attempt === 1 ? 700 : 1600));
          if (cancelled || closingRef.current) return;
          continue;
        }
        setLkState("error");
        setLkError(classifyError(msg));
        return;
      }
      }
    }
    void connect();
    return () => {
      cancelled = true;
      window.clearTimeout(peerGraceTimer);
      remoteTrackRef.current = null;
      mediaReadyRef.current = false;
      setMediaReady(false);
      notePeerJoined(false);
      // Disconnect stops the published mic track; clear the
      // shared tap with it.
      registerSharedMicTrack(null);
      if (room) {
        roomRef.current = null;
        void room.disconnect();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configured, lkAttempt, activeSignalId, mayJoin, kind]);

  useEffect(() => () => stopStream(), []);

  // PiP <-> main swap: keep the ref in step, move both tracks to
  // their new elements, and run the 300ms fade/scale transition on
  // the two surfaces so the exchange reads as one motion.
  const swapInit = useRef(false);
  useEffect(() => {
    swappedRef.current = swapped;
    syncVideoSlots();
    if (!swapInit.current) {
      swapInit.current = true;
      return;
    }
    if (reducedMotion()) return;
    const kf: Keyframe[] = [
      { opacity: "0.25", transform: "scale(0.965)" },
      { opacity: "1", transform: "scale(1)" },
    ];
    const opts: KeyframeAnimationOptions = {
      duration: 300,
      easing: "cubic-bezier(0.23, 1, 0.32, 1)",
    };
    mainVideoRef.current?.animate(kf, opts);
    pipBoxRef.current?.animate(kf, opts);
    // syncVideoSlots reads only refs; this effect is swap-driven.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swapped]);

  // Re-attach tracks whenever their availability changes (remote
  // arrives or leaves, camera flips on/off, room state settles).
  useEffect(() => {
    syncVideoSlots();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cam, hasRemoteVideo, lkState, configured, kind]);

  // Keep refs in sync for the recognition callbacks (they outlive
  // individual renders and must read the CURRENT direction / mute).
  useEffect(() => {
    dirRef.current = dir;
  }, [dir]);
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  // ---- Live speech recognition for translated captions ----
  // Runs only while the 实时翻译 switch is on AND the call is
  // connected (peerJoined). Continuous mode with interim results:
  // interim text drives the 识别中 state, each final sentence is
  // translated and broadcast. Chrome ends recognition on silence,
  // so onend restarts it while the switch stays on.
  useEffect(() => {
    liveOnRef.current = liveOn;
    if (!liveOn) {
      recogRef.current?.stop();
      recogRef.current = null;
      dgRef.current?.stop();
      dgRef.current = null;
      setRecogStatus("off");
      window.clearTimeout(capDebounceRef.current);
      window.clearTimeout(capSlowTimerRef.current);
      capCurrentIdRef.current = null;
      capUidRef.current = null;
      capAppliedRef.current = null;
      capSourceRef.current = "";
      return;
    }
    if (!peerJoined) {
      // Waiting for the peer (or they just left): NO capture, NO
      // recognition, NO captions. Both recognisers stay stopped —
      // the browser one never starts, the relay streamer never
      // taps the shared mic track — and any provisional caption
      // left open by a peer who just left is removed rather than
      // left hanging over the waiting screen. Recognition starts
      // when this effect re-runs with peerJoined true.
      recogRef.current?.stop();
      recogRef.current = null;
      dgRef.current?.stop();
      dgRef.current = null;
      setRecogStatus("off");
      window.clearTimeout(capDebounceRef.current);
      window.clearTimeout(capSlowTimerRef.current);
      if (capCurrentIdRef.current != null) {
        const dangling = capCurrentIdRef.current;
        const kept = captionsRef.current.filter((c) => c.id !== dangling);
        captionsRef.current = kept;
        setCaptions(kept);
        capCurrentIdRef.current = null;
        capUidRef.current = null;
        capAppliedRef.current = null;
        capSourceRef.current = "";
      }
      return;
    }
    if (useDeepgram) {
      // Deepgram Nova-3 via the server relay: chunks of the shared
      // mic track are transcribed server-side; chunk transcripts
      // extend the interim caption and pause-closed sentences go
      // through the exact same handleInterim / handleFinal
      // pipeline as browser recognition results.
      const streamer = new DeepgramStreamer();
      dgRef.current = streamer;
      const from = dir === "zh2vi" ? "zh" : "vi";
      let retryTimer: number | undefined = undefined;
      let retries = 0;
      let cancelled = false;
      const begin = () => {
        if (cancelled) return;
        const started = streamer.start(from, {
          onInterim: (text) => {
            if (!mutedRef.current) {
              const f = dirRef.current === "zh2vi" ? "zh" : "vi";
              handleInterimRef.current(text, f, f === "zh" ? "vi" : "zh");
            }
          },
          onFinal: (text) => {
            if (!mutedRef.current) {
              const f = dirRef.current === "zh2vi" ? "zh" : "vi";
              handleFinalRef.current(text, f, f === "zh" ? "vi" : "zh");
            }
          },
          onError: () => {
            // Dead channel: latch the fallback; the effect re-runs
            // into the SpeechRecognition branch below.
            setDgFailed(true);
          },
        });
        if (started) {
          setRecogStatus("listening");
        } else if (retries < 20) {
          // The shared mic track lands a beat after this screen
          // mounts (LiveKit publish / demo capture); retry briefly
          // instead of giving up on the channel.
          retries++;
          retryTimer = window.setTimeout(begin, 700);
        } else {
          setDgFailed(true);
        }
      };
      begin();
      return () => {
        cancelled = true;
        window.clearTimeout(retryTimer);
        streamer.stop();
        if (dgRef.current === streamer) dgRef.current = null;
      };
    }
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) {
      // No Web Speech API (e.g. Firefox): say so plainly; the typed
      // caption composer below keeps working.
      setRecogStatus("unsupported");
      return;
    }
    const recog = new Ctor();
    recogRef.current = recog;
    recog.lang = dir === "zh2vi" ? "zh-CN" : "vi-VN";
    recog.continuous = true;
    recog.interimResults = true;
    recog.maxAlternatives = 1;
    let stopped = false;
    // RMS speech gate for this path (bug fix, 2026-12-03):
    // SpeechRecognition reports no audio level, and its interim
    // confidence is always 0 on Chrome/Safari (see
    // MIN_INTERIM_CONFIDENCE above), so without a level gate
    // room noise falls straight through to interim captions
    // whenever the Deepgram relay has failed over to here. The
    // monitor samples the SAME shared mic track through the
    // SAME SpeechGate (0.02 RMS, 350ms hangover) the Deepgram
    // path uses: interims are only shown while the gate is open,
    // and a final is only shown when the gate opened at least
    // once during its utterance. The shared track can land a
    // beat after this branch starts, so a failed start retries
    // briefly; until the monitor runs, the gate reads closed.
    const gateMon = new MicGateMonitor();
    let gateTimer: number | undefined = undefined;
    if (!gateMon.start()) {
      let gateRetries = 0;
      const retryGate = () => {
        if (stopped) return;
        if (gateMon.start()) return;
        if (++gateRetries < 20) {
          gateTimer = window.setTimeout(retryGate, 500);
        }
      };
      gateTimer = window.setTimeout(retryGate, 500);
    }
    recog.onstart = () => {
      if (!stopped) setRecogStatus("listening");
    };
    recog.onresult = (event) => {
      let interimText = "";
      // The utterance gate verdict for THIS event, taken lazily
      // by its first final: interim-only events never consume the
      // flag (the utterance is still open), and finals batched
      // into one event share the window they were spoken in.
      let eventVoiced: boolean | null = null;
      const from = dirRef.current === "zh2vi" ? "zh" : "vi";
      const to = from === "zh" ? "vi" : "zh";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const alternative = result?.[0];
        const transcript = alternative?.transcript ?? "";
        if (result?.isFinal) {
          // RMS gate, utterance level: the final is shown only
          // when the gate opened at least once while this
          // sentence was being spoken; a final whose whole
          // utterance stayed under the speech floor is a noise
          // hallucination and is dropped whole. (Taking the flag
          // also resets it for the next utterance.)
          if (eventVoiced === null) {
            eventVoiced = gateMon.takeUtteranceVoiced();
          }
          // While call-muted, my speech must not become captions.
          if (transcript.trim() && !mutedRef.current && eventVoiced) {
            handleFinalRef.current(transcript, from, to);
          }
        } else {
          // RMS gate first: while the mic level is under the
          // speech floor (and outside the hangover tail) this
          // interim never reaches the caption pipeline.
          if (!gateMon.isVoiced()) continue;
          // Auxiliary low-confidence filter: an interim the
          // engine scored under the floor is dropped too. A
          // confidence of 0 is "not reported" (on Chrome/Safari
          // interim confidence is always 0), so the filter only
          // applies when a value greater than 0 was reported.
          const confidence = alternative?.confidence ?? 0;
          if (confidence > 0 && confidence < MIN_INTERIM_CONFIDENCE) continue;
          interimText += transcript;
        }
      }
      // Interim results drive the caption immediately — original on
      // screen and translation in flight while still speaking.
      if (interimText.trim() && !mutedRef.current) {
        handleInterimRef.current(interimText, from, to);
      }
    };
    recog.onerror = (event) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        stopped = true;
        setRecogStatus("denied");
      } else if (event.error === "audio-capture") {
        stopped = true;
        setRecogStatus("error");
      }
      // "no-speech" / "network" / "aborted": onend restarts below.
    };
    recog.onend = () => {
      // Chrome ends recognition on silence: restart quietly after a
      // short beat. Captions and interim state are left untouched,
      // so a restart never interrupts what's on screen.
      if (!stopped && liveOnRef.current) {
        window.setTimeout(() => {
          if (stopped || !liveOnRef.current) return;
          try {
            recog.start();
          } catch {
            // Already running — nothing to do.
          }
        }, 200);
      }
    };
    try {
      recog.start();
      setRecogStatus("listening");
    } catch {
      setRecogStatus("error");
    }
    return () => {
      stopped = true;
      recog.onend = null;
      window.clearTimeout(gateTimer);
      gateMon.stop();
      try {
        recog.stop();
      } catch {
        // Already stopped.
      }
      if (recogRef.current === recog) recogRef.current = null;
    };
    // Restart when the direction flips so the recognition language
    // follows it, and start / stop with the connection gate
    // (peerJoined). The caption pipeline goes through refs on
    // purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveOn, dir, useDeepgram, peerJoined]);

  // Demo mode: connecting -> active is a purely local phase flip
  // so the demo screen settles — it deliberately does NOT call
  // markConnected. Nobody joined, so there is no connect stamp,
  // the timer stays at 0 and hang-up logs a 0-duration,
  // not-connected row. In LiveKit mode the room connection drives
  // the phase instead of this timer.
  useEffect(() => {
    if (configured) return;
    const t = setTimeout(() => {
      setPhase("active");
    }, 1500);
    return () => clearTimeout(t);
  }, [configured]);
  // Call timer: counts wall-clock from the connect stamp, so the
  // number on screen and the duration written to the call log are
  // the time actually spent talking — waiting-for-peer time before
  // the stamp never counts.
  useEffect(() => {
    const iv = setInterval(() => {
      if (connectedAtRef.current == null) return;
      const s = Math.max(
        0,
        Math.floor((Date.now() - connectedAtRef.current) / 1000),
      );
      if (s !== secondsRef.current) {
        secondsRef.current = s;
        setSeconds(s);
      }
    }, 500);
    return () => clearInterval(iv);
  }, []);

  const logCall = useMutation({
    mutationFn: (vars: { duration: number; connected: boolean }) =>
      api.logCall({
        contact_id: contact.id,
        contact_name: contact.name,
        kind,
        direction,
        duration_sec: vars.duration,
        connected: vars.connected,
      }),
    onSuccess: (_res, vars) => {
      qc.invalidateQueries({ queryKey: ["calls"] });
      // Aha (07): was that the first call that ever REALLY
      // connected? Only a call a remote participant actually
      // joined can claim it — a demo call or a call nobody picked
      // up returns here immediately. Judged from the real log
      // right after this row landed: exactly one connected row
      // (connected = true, written only on real peer presence) in
      // the whole history means it was this one. Duration is NOT
      // the signal: pre-fix demo rows carry durations but no
      // connected flag, so they can never crowd out the real
      // first call. Claimed once ever; with the wrap-up sheet up
      // the moment lives in the sheet, otherwise App shows the
      // milestone toast after close.
      if (!vars.connected) return;
      void api
        .listCalls({})
        .then((r) => {
          const connected = r.calls.filter((c) => c.connected);
          if (connected.length === 1 && ahaClaim("call")) {
            setFirstCall(true);
            if (capHistoryRef.current.length === 0) onFirstCall?.();
          }
        })
        .catch(() => {});
    },
  });

  const hangUp = (remote = false) => {
    if (closingRef.current) return;
    closingRef.current = true;
    vibrate([20, 40, 20]);
    // Stop live recognition with the call; captions already written
    // to translation history stay there.
    liveOnRef.current = false;
    try {
      recogRef.current?.stop();
    } catch {
      // Already stopped.
    }
    recogRef.current = null;
    dgRef.current?.stop();
    dgRef.current = null;
    window.clearTimeout(heardTimer.current);
    window.clearTimeout(capDebounceRef.current);
    window.clearTimeout(capSlowTimerRef.current);
    if (roomRef.current) {
      const r = roomRef.current;
      roomRef.current = null;
      void r.disconnect();
    }
    stopStream();
    // A still-ringing outgoing signal dies with the call, so the
    // callee's incoming screen dismisses instead of ringing on.
    const sigId = activeSignalRef.current;
    if (!remote && sigId != null) {
      void api.cancelSignal({ id: sigId }).catch(() =>
        api.cancelSignal({ id: sigId }).catch(() => {}),
      );
    }
    notePeerJoined(false);
    registerSharedMicTrack(null);
    if (!loggedRef.current) {
      loggedRef.current = true;
      // Duration = time actually connected (from the connect
      // stamp); a call nobody joined — demo mode included, which
      // never stamps — logs 0, and `connected` records whether a
      // remote participant was ever really here.
      logCall.mutate({
        duration: hadRemoteRef.current ? secondsRef.current : 0,
        connected: hadRemoteRef.current,
      });
    }
    // A call that produced captions ends with the wrap-up sheet
    // first (AI note from the real records + transcript export);
    // its 完成 button runs finishClose. No captions -> straight out.
    if (capHistoryRef.current.length > 0) {
      setPostCall(true);
      return;
    }
    finishClose();
  };

  // The stage shrinks back to where the call came from: avatar
  // flies home while the stage fades, then the screen unmounts.
  const finishClose = () => {
    if (origin && !reducedMotion()) {
      const av = stageAvRef.current;
      if (av) stageFlight(av, true);
      rootRef.current?.animate(
        [{ opacity: "1" }, { opacity: "0" }],
        { duration: 320, easing: "ease-in", fill: "forwards" },
      );
      window.setTimeout(onClose, 330);
      return;
    }
    onClose();
  };

  const endFromSignalRef = useRef<(status: typeof callState) => void>(() => {});
  endFromSignalRef.current = (status) => {
    const message = status === "missed" ? "对方未接听" : "通话已结束";
    onEndedNotice?.(t(message));
    hangUp(true);
  };

  // The callee declined: the status line shows 对方已拒绝 (rendered
  // from declinedByPeer) and the screen closes itself shortly
  // after — no endless ringing at a closed door.
  useEffect(() => {
    if (!declinedByPeer) return;
    const t = window.setTimeout(() => hangUp(), 2000);
    return () => window.clearTimeout(t);
    // hangUp reads only refs and stable setters; this timer is
    // one-shot per decline.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [declinedByPeer]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    if (roomRef.current) {
      // Unmuting can re-capture the mic; it must come back with
      // the same AEC / noise-suppression / AGC processing.
      void roomRef.current.localParticipant
        .setMicrophoneEnabled(!next, MIC_AUDIO_CAPTURE_DEFAULTS)
        .catch(() => {
          setLkError(t("静音切换失败，请检查麦克风权限后重试"));
        });
    } else {
      streamRef.current?.getAudioTracks().forEach((t) => (t.enabled = !next));
    }
    vibrate(6);
  };

  const toggleCamera = () => {
    if (roomRef.current) {
      const room = roomRef.current;
      const enable = cam !== "on";
      setCam(enable ? "pending" : "off");
      void room.localParticipant
        .setCameraEnabled(enable)
        .then(() => {
          if (enable) {
            syncVideoSlots();
            setCam("on");
          } else {
            setCam("off");
          }
        })
        .catch(() => {
          setCam("denied");
          setLkError(t("摄像头开关失败：权限被拒或设备不可用，请允许摄像头后重试"));
        });
      vibrate(6);
      return;
    }
    if (cam === "on") {
      streamRef.current?.getVideoTracks().forEach((t) => t.stop());
      syncVideoSlots();
      setCam("off");
    } else if (cam === "off") {
      setCam("pending");
      navigator.mediaDevices
        .getUserMedia({ video: { facingMode: facing }, audio: false })
        .then((videoStream) => {
          const old = streamRef.current;
          const audioTracks = old?.getAudioTracks() ?? [];
          old?.getVideoTracks().forEach((t) => t.stop());
          audioTracks.forEach((t) => videoStream.addTrack(t));
          streamRef.current = videoStream;
          syncVideoSlots();
          setCam("on");
        })
        .catch(() => setCam("denied"));
    }
    vibrate(6);
  };

  // Typed captions ride the same streaming pipeline as speech: the
  // original appears on my side the moment I hit send (provisional,
  // 翻译中…), the fast translation replaces it in place, and only
  // then is it broadcast to the peer.
  const genSubtitle = useMutation({
    mutationFn: async (vars: { text: string; capId: number }) =>
      await api.translateFast({
        text: vars.text,
        from: dir === "zh2vi" ? "zh" : "vi",
        to: dir === "zh2vi" ? "vi" : "zh",
        record: true,
      }),
    onSuccess: (res, vars) => {
      const from = dir === "zh2vi" ? "zh" : "vi";
      const to = dir === "zh2vi" ? "vi" : "zh";
      // Task 06: typed finals take the same uid + server record as
      // spoken finals, so they dedupe and catch up identically.
      const uid = newCapUid();
      updateCaption(vars.capId, {
        ...captionFor(vars.text, res.translation, from),
        provisional: false,
        pending: false,
        translation: res.translation,
        uid,
      });
      recordHistory({
        capId: vars.capId,
        who: "me",
        original: vars.text,
        translation: res.translation,
        from,
        atSec: secondsRef.current,
        uid,
      });
      persistMyCaption({
        uid,
        original: vars.text,
        translation: res.translation,
        from,
        atSec: secondsRef.current,
      });
      // Typed captions are shared with the peer too, same channel.
      broadcastSubtitle(vars.text, res.translation, from, to, uid);
      // Task 07: a typed sentence is a finished caption too — the
      // peer's device speaks its translation locally when it
      // arrives there; nothing is spoken on this device for my
      // own sentences.
      setSubError("");
      qc.invalidateQueries({ queryKey: ["translations"] });
    },
    onError: (_err, vars) => {
      updateCaption(vars.capId, { sub: t("翻译失败，请检查网络后重试"), pending: false });
      setSubError(t("字幕生成失败，请检查网络后重试"));
    },
  });

  const sendTypedCaption = () => {
    const text = draft.trim();
    if (!text || genSubtitle.isPending) return;
    const from = dir === "zh2vi" ? "zh" : "vi";
    const capId = pushCaption({
      who: "me",
      ...liveLines(text, "", from),
      provisional: true,
      pending: true,
      original: text,
      translation: "",
      from,
    });
    setDraft("");
    genSubtitle.mutate({ text, capId });
  };

  const subSize = settings?.subtitle_size ?? "standard";
  const mainCls =
    subSize === "small" ? "text-base" : subSize === "large" ? "text-2xl" : "text-lg";
  const subCls =
    subSize === "small" ? "text-sm" : subSize === "large" ? "text-lg" : "text-base";

  /* The caption feed window is a FIXED height (by subtitle size),
     so the rail never grows or collapses as captions appear,
     update or leave — the video area and the hang-up button below
     never move. Heights are measured in a real browser at 375px
     width (the narrowest phone) against the theme's real type
     tokens (text-lg 22px, text-base 17px, text-2xl 28px, all at
     leading-snug 1.375): the longest test caption (a ~120-char
     Vietnamese sentence, 6 main lines + 2 sub lines) is 248px at
     standard size and 173px at small, so those windows fit it
     whole with the py-1 padding (260 / 184). Large is capped at
     272px: a 392px window would fit the same extreme there, but
     top bar + rail + controls would pass 667px height and push
     the hang-up button off small screens — so in large mode a
     typical-long caption still fits whole and only an extreme
     one clips its top lines. The feed is bottom-anchored
     (justify-end) with older captions clipping at the top, so the
     newest caption is always fully visible; the empty state
     centres its hint in the same box, so even the first caption
     causes no shift. */
  const feedH =
    subSize === "small"
      ? "h-[184px]"
      : subSize === "large"
        ? "h-[272px]"
        : "h-[260px]";

  // Network status text for the status line: the worse of the two
  // legs decides the tier, and when the peer's leg is the weak one
  // (and the tier isn't 良好) the label names them — 对方网络一般 /
  // 对方网络较差 — so a struggling peer is not mistaken for a
  // hang-up. Empty until LiveKit reports any leg's quality; demo
  // mode has no real call, so it stays empty there too.
  const netText = (() => {
    if (!configured || !hasRemote) return "";
    const ls = qScore(localQ);
    const rs = qScore(remoteQ);
    const known = [ls, rs].filter((s) => s > 0);
    if (known.length === 0) return "";
    const worst = Math.min(...known);
    const tier = t(worst >= 3 ? "良好" : worst === 2 ? "一般" : "较差");
    const remoteWorst = rs > 0 && rs === worst && worst < 3;
    return t("{network}{tier}", { network: remoteWorst ? `${t("对方")}${t("网络")}` : t("网络"), tier });
  })();

  const myName = settings?.profile_name?.trim() ? settings.profile_name : "我";
  // Which surface currently carries a live picture: the main stage
  // shows the remote feed (or my camera after a swap); the PiP
  // shows the other side.
  const mainHasVideo =
    kind === "video" && (swapped ? cam === "on" : hasRemoteVideo);
  const pipHasVideo =
    kind === "video" && (swapped ? hasRemoteVideo : cam === "on");

  // Tap anywhere that is not a chrome element (chrome is marked
  // data-chrome) to hide / reveal the floating layers.
  const toggleChrome = (e: React.MouseEvent) => {
    if (locked) return;
    if ((e.target as HTMLElement).closest("[data-chrome]")) return;
    lastInteractRef.current = Date.now();
    setChrome((v) => !v);
  };
  // Controls auto-fade: 3 seconds without any touch while the call
  // is live and the chrome melts away; the next tap brings it back
  // (and restarts the clock). Locked mode pins it hidden.
  useEffect(() => {
    if (locked || postCall) return;
    const iv = window.setInterval(() => {
      if (
        phase === "active" &&
        Date.now() - lastInteractRef.current > 3000
      ) {
        setChrome(false);
      }
    }, 600);
    return () => window.clearInterval(iv);
  }, [locked, postCall, phase]);
  const effChrome = chrome && !locked;
  const chromeFade = `transition-opacity duration-300 ${
    effChrome ? "opacity-100" : "pointer-events-none opacity-0"
  }`;

  return (
    /* data-glisse-refraction="off" on BOTH call screens is a
       deliberate performance boundary, not a visual choice: the
       stage behind the call chrome never stops moving (live video,
       pulsing avatar, drifting mesh), and Glisse lenses over a
       marked backdrop repaint that whole scene — canvas rasterise
       + WebGL bend/blur per lens — on EVERY animation frame. That
       perpetual repaint loop saturated the main thread and made
       taps on the 实时翻译 switch intermittently time out. Flat
       glass keeps the same frost, tint and rim light from CSS and
       creates no lens at all, so nothing on this screen repaints
       per frame and a tap is handled at once. */
    <div ref={rootRef} onClick={toggleChrome} onPointerDown={() => { lastInteractRef.current = Date.now(); }} data-glisse-refraction="off" className={`vt-fade-in absolute inset-0 z-40 flex flex-col overflow-hidden text-white ${mainHasVideo ? "" : "call-waiting"}`} style={{ backgroundColor: mainHasVideo ? "#0A141D" : "var(--bg)" }}>
      {/* Opaque stage backdrop — its own layer, painted before
          anything else: the pearlescent iridescent mesh (var(--ambient)
          referenced DIRECTLY — the old var(--call-ambient) alias was
          a second var() hop that WebKit dropped, leaving the stage
          transparent over the page beneath) over the root's solid
          backgroundColor base, so the stage is opaque even if a
          gradient layer ever fails to paint. The .call-waiting
          class flips the waiting ink (identity, status, capsules)
          to dark in light theme via theme.css. Once the main-stage
          video arrives it covers all of this and the deep stage
          returns. */}
      <div
        aria-hidden="true"
        data-glisse-backdrop=""
        className="absolute inset-0"
        style={{
          background: mainHasVideo
            ? "#13293D"
            : "var(--ambient)",
        }}
      />

      {/* Main-stage video: edge-to-edge across the WHOLE screen,
          behind every floating layer — no inset frame, no bars.
          Shows the remote feed, or my own camera after a PiP swap.
          Always mounted on video calls so tracks can attach the
          moment they exist. */}
      {kind === "video" ? (
        <video
          ref={mainVideoRef}
          autoPlay
          playsInline
          aria-label={swapped ? t("我的画面（大屏）") : t("{contact_name} 的远端画面", { contact_name: contact.name })}
          className={`absolute inset-0 h-full w-full object-cover ${mainHasVideo ? "" : "hidden"}`}
          style={swapped && facing === "user" ? { transform: "scaleX(-1)" } : undefined}
        />
      ) : null}

      {/* Top bar — floating chrome over the video */}
      <div ref={topBarRef} data-chrome className="pt-safe relative z-10 shrink-0">
        <div className="flex items-center justify-between px-4 pt-2">
          <span className={chromeFade}>
          <Glass variant="clear" className="glisse-surface call-adapt flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-white/90">
            <span className={`h-1.5 w-1.5 rounded-full ${configured && (lkState === "connected" || lkState === "waiting") ? "bg-[var(--green)]" : "bg-[var(--orange)]"}`} />
            {configured
              ? lkState === "connected"
                ? t("真通话 · 已接通")
                : lkState === "waiting"
                  ? t("真通话 · 等待对方")
                  : lkState === "error" || lkState === "disconnected"
                    ? t("通话连接异常")
                    : t("通话连接中…")
              : t("演示通话")}
          </Glass>
          </span>
          <span className="flex items-center gap-2">
            <span className={chromeFade}>
              <Glass variant="clear" className="glisse-surface call-adapt rounded-full px-3 py-1.5 text-xs font-medium text-white/90">
                {kind === "video" ? t("视频通话") : t("语音通话")}
              </Glass>
            </span>
            {/* Lock key: the ONE control that never fades. Locked,
                every other control (hang-up included) is hidden so
                a pocketed phone can't end the call; tapping the
                lock again restores them. */}
            <button
              type="button"
              aria-label={locked ? t("解锁通话控制") : t("锁定通话控制")}
              aria-pressed={locked}
              onClick={() => {
                vibrate(6);
                setLocked((v) => !v);
                lastInteractRef.current = Date.now();
              }}
              className="lg-press flex h-9 w-9 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-md"
            >
              {locked ? I.lockOpen(17) : I.lock(17)}
            </button>
          </span>
        </div>
        {!configured ? (
          <div className={`call-banner-bg mx-4 mt-2.5 rounded-[18px] bg-white/10 px-4 py-3 backdrop-blur-md ${chromeFade}`}>
            <p className="call-adapt text-sm leading-relaxed text-white/90">
              {t("通话服务未就绪，请联系管理员配置。当前为本地演示：对方画面与声音不会传输。")}
            </p>
          </div>
        ) : null}
        {configured && lkError ? (
          <div role="alert" className={`call-err-bg mx-4 mt-2.5 rounded-[18px] bg-[#ff3b30]/20 px-4 py-3 backdrop-blur-md ${chromeFade}`}>
            <p className="call-adapt-err text-sm leading-relaxed text-white">{lkError}</p>
            {lkState === "error" || lkState === "disconnected" ? (
              <span className="mt-2 flex gap-2">
                <button type="button" onClick={() => { setLkError(""); setLkAttempt((n) => n + 1); }} className="rounded-full bg-white px-4 py-2 text-sm font-semibold text-black">
                  {t("重新连接")}
                </button>
                <button type="button" onClick={() => setDiagOpen(true)} className="rounded-full bg-white/20 px-4 py-2 text-sm font-semibold text-white">
                  {t("网络诊断")}
                </button>
              </span>
            ) : null}
          </div>
        ) : null}
        {/* Remote audio sink (LiveKit attaches <audio> elements here) */}
        <div ref={audioSinkRef} aria-hidden="true" className="hidden" />
      </div>

      {/* Stage — transparent layer over the full-screen video. The
          identity block centres in the space between the top chrome
          and the caption rail, so the avatar never rides up under
          the status capsule. */}
      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-6">
        {!mainHasVideo ? (
          <>
            <div ref={stageAvRef} className={phase === "connecting" ? "vt-pulse-ring rounded-full" : ""}>
              <Avatar name={contact.name} size={104} fontSize={42} />
            </div>
            <h2 className="call-adapt mt-5 text-xl font-semibold">{contact.name}</h2>
          </>
        ) : (
          <div ref={stageAvRef} className={`absolute bottom-3 left-4 rounded-full bg-black/45 px-3.5 py-1.5 text-sm font-medium text-white backdrop-blur-md ${chromeFade}`}>
            {swapped ? t("{name} · 本地画面", { name: myName }) : t("{contact_name} · 远端画面", { contact_name: contact.name })}
          </div>
        )}
        <p className={`${mainHasVideo ? "" : "call-adapt-dim"} mt-1.5 flex items-center gap-2 text-base tabular-nums text-white/70 ${mainHasVideo ? `absolute top-3 left-4 rounded-full bg-black/45 px-3 py-1 backdrop-blur-md ${chromeFade}` : ""}`}>
          {declinedByPeer ? (
            <>
              <span className="inline-block h-2 w-2 rounded-full bg-[var(--red)]" />
              {t("对方已拒绝")}
            </>
          ) : configured ? (
            lkState === "token" || lkState === "connecting" || lkState === "idle" ? (
              <>
                <span className="vt-blink inline-block h-2 w-2 rounded-full bg-[var(--green)]" />
                {t("正在连接通话服务…")}
              </>
            ) : lkState === "waiting" ? (
              peerLeft ? (
                <>
                  <span className="inline-block h-2 w-2 rounded-full bg-[var(--faint)]" />
                  {t("对方已离开 · 本次通话 {duration}", { duration: fmtClock(seconds) })}
                </>
              ) : (
                <>
                  <span className="vt-blink inline-block h-2 w-2 rounded-full bg-[var(--orange)]" />
                  {t(callState === "ringing" ? "等待对方接听" : "正在接通…")}
                </>
              )
            ) : lkState === "error" || lkState === "disconnected" ? (
              <>{t("连接异常 · 见上方提示")}</>
            ) : phase === "connecting" ? (
              <>
                <span className="vt-blink inline-block h-2 w-2 rounded-full bg-[var(--green)]" />
                {t("正在接通…")}
              </>
            ) : (
              <>
                {t("通话中 · {duration}", { duration: fmtClock(seconds) })}
                {netText ? <> · {netText}</> : null}
              </>
            )
          ) : phase === "connecting" ? (
            <>
              <span className="vt-blink inline-block h-2 w-2 rounded-full bg-[var(--green)]" />
              {t("正在接通…")}
            </>
          ) : (
            /* Demo mode never connects anyone: the line says so
               instead of running a fake 通话中 timer. */
            <>{t("演示通话 · 对方未接入")}</>
          )}
        </p>
        {configured && hasRemote && lkState === "connected" && kind === "voice" ? (
          <p className="call-adapt-dim mt-2 text-sm text-white/60">{t("对方已加入 · 语音已接通")}</p>
        ) : null}
        {configured && lkState === "waiting" && !peerLeft ? (
          /* Waiting state, stated plainly: recognition has not
             started and no caption can appear until the peer is
             actually in the room. */
          <p className="call-adapt-dim mt-2 text-sm text-white/60">{t("对方加入后开始显示字幕")}</p>
        ) : null}
        {kind === "video" && cam === "denied" ? (
          <p className="call-adapt-dim mt-3 text-center text-sm whitespace-nowrap text-white/55">
            {t("摄像头未授权，本地预览不可用")}
          </p>
        ) : null}

      </div>

      {/* PiP — fixed at the top-right over the video, clear of the
          status capsule row above it. Shows whichever side is not
          on the main stage; tapping it swaps the two (300ms
          fade/scale, driven by the swap effect). The corner label
          always names whose picture the small window carries, and
          with no live picture it falls back to that side's avatar
          instead of a black box. Stays visible when the rest of
          the chrome is tapped away. */}
      {kind === "video" ? (
        <div
          ref={pipBoxRef}
          data-chrome
          role="button"
          aria-label={swapped ? t("切换画面：把对方画面放大到大屏") : t("切换画面：把我的画面放大到大屏")}
          onClick={() => {
            setSwapped((v) => !v);
            vibrate(6);
          }}
          className="absolute right-4 z-10 h-[168px] w-[112px] cursor-pointer overflow-hidden rounded-[20px] border border-white/50 bg-[#13293D] shadow-[0_10px_28px_rgba(0,0,0,0.42)]"
          style={{
            // Below the measured top bar (its height already
            // includes the safe-area padding and any banner), plus
            // a 12px gap. The calc() fallback only covers the first
            // frame before the ResizeObserver reports.
            top:
              topBarH > 0
                ? topBarH + 12
                : "calc(env(safe-area-inset-top, 0px) + 64px)",
          }}
        >
          <video
            ref={pipVideoRef}
            autoPlay
            playsInline
            muted
            aria-hidden="true"
            className={`h-full w-full object-cover ${pipHasVideo ? "" : "hidden"}`}
            style={!swapped && facing === "user" ? { transform: "scaleX(-1)" } : undefined}
          />
          {!pipHasVideo ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-1 text-white/70">
              <Avatar name={swapped ? contact.name : myName} size={44} fontSize={18} />
              <span className="text-xs">
                {swapped
                  ? t("等待对方画面")
                  : cam === "pending"
                    ? t("开启摄像头…")
                    : cam === "denied"
                      ? t("摄像头未授权")
                      : t("摄像头关")}
              </span>
            </div>
          ) : null}
          <span className="absolute bottom-1.5 left-1.5 max-w-[72px] truncate rounded-full bg-black/50 px-2 py-0.5 text-xs font-medium text-white backdrop-blur-sm">
            {swapped ? contact.name : t("我")}
          </span>
          <span aria-hidden="true" className="absolute top-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm">
            {I.pip(13)}
          </span>
        </div>
      ) : null}

      {/* Subtitle rail — floats over the video. The caption itself
          is bare text (no card, no fill, no border) in the
          app-wide translation colours with a faint halo outline.
          The switch row and composer are chrome and fade with it. */}
      <div data-chrome className="vt-controls-rise relative z-10 shrink-0 px-4" style={{ animationDelay: "300ms" }}>
        {/* Live-translation switch + recognition status */}
        <div className={`mb-2 flex items-center gap-2 ${chromeFade}`}>
          {/* One permanently mounted pill: the Glass wrapper and
              the switch never unmount across toggles (only the
              inline accent fill changes), so a tap can't be
              retargeted onto a freshly mounted twin and toggle
              twice. The wrapper div owns the whole-pill tap; the
              switch owns its own, and the guard keeps the two
              paths from stacking. */}
          <div
            onClick={(e) => {
              if ((e.target as HTMLElement).closest(".lg-switch")) return;
              vibrate(6);
              setLiveOn((v) => !v);
            }}
            className="shrink-0 cursor-pointer"
          >
            <Glass
              variant="clear"
              className="glisse-surface call-adapt flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-medium"
              style={
                liveOn
                  ? { backgroundColor: "var(--accent)", color: "#fff" }
                  : { color: "rgba(255,255,255,0.85)" }
              }
            >
              {I.captions(16)}
              {t("实时翻译")}
              <GlisseSwitch
                checked={liveOn}
                aria-label={t("实时翻译")}
                onCheckedChange={(v) => {
                  vibrate(6);
                  setLiveOn(v);
                }}
              />
            </Glass>
          </div>
          <p aria-live="polite" className="call-adapt-dim min-w-0 flex-1 text-xs leading-relaxed text-white/75" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>
            {!liveOn
              ? useDeepgram
                ? t("打开后说话自动出双语字幕，对方也能看到")
                : srSupported
                  ? t("打开后说话自动出双语字幕，对方也能看到")
                  : t("语音识别不可用（浏览器不支持、服务端识别未配置），可用下方打字字幕")
              : !peerJoined
                ? configured
                  ? t("对方加入后开始显示字幕")
                  : t("对方未接入，暂不生成字幕（可用下方打字）")
                : recogStatus === "listening"
                ? t("正在听…")
                : recogStatus === "translating"
                  ? t("翻译中…")
                  : recogStatus === "done"
                    ? t("已同步 · 对方也能看到")
                    : recogStatus === "unsupported"
                      ? t("识别不可用：此浏览器不支持语音识别，请用下方打字生成字幕")
                      : recogStatus === "denied"
                        ? t("识别不可用：麦克风权限被拒，请允许麦克风后重开开关")
                        : recogStatus === "error"
                          ? t("识别不可用：麦克风不可用，请用下方打字生成字幕")
                          : t("正在听…")}
          </p>
        </div>
        {/* Translated-voice switch (task 07): same pill pattern
            as 实时翻译 above. Default OFF on every entry. The
            voice is this device's system speech synthesis; when
            the device has no system voice for the language I
            listen in, the pill shows 不可用 instead of a switch
            and the whole pill is inert — there is no state in
            which it pretends a voice exists. */}
        <div className={`mb-2 flex items-center gap-2 ${chromeFade}`}>
          <div
            onClick={(e) => {
              if (!ttsAvailable) return;
              if ((e.target as HTMLElement).closest(".lg-switch")) return;
              vibrate(6);
              setTtsOn(!ttsOn);
            }}
            className={`shrink-0 ${ttsAvailable ? "cursor-pointer" : "cursor-not-allowed opacity-70"}`}
          >
            <Glass
              variant="clear"
              className="glisse-surface call-adapt flex h-9 items-center gap-1.5 rounded-full px-3 text-sm font-medium"
              style={
                ttsOn && ttsAvailable
                  ? { backgroundColor: "var(--accent)", color: "#fff" }
                  : { color: "rgba(255,255,255,0.85)" }
              }
            >
              {I.volume(16)}
              {t("译声")}
              {ttsAvailable ? (
                <GlisseSwitch
                  checked={ttsOn}
                  aria-label={t("译声")}
                  onCheckedChange={(v) => {
                    vibrate(6);
                    setTtsOn(v);
                  }}
                />
              ) : (
                <span className="text-xs text-white/60">{t("不可用")}</span>
              )}
            </Glass>
          </div>
          <p aria-live="polite" className="call-adapt-dim min-w-0 flex-1 text-xs leading-relaxed text-white/75" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>
            {!ttsAvailable
              ? t("本机没有可用的{lang}系统语音，译声不可用", { lang: t(myLang === "zh" ? "中文" : "越南语") })
              : ttsOn
                ? t("译声已开：双方各在本机听到对方话的译声（系统语音本地合成）")
                : t("打开后，译文用系统语音读出：对方听到{peerLang}，我听到{myLang}", { peerLang: t(myLang === "zh" ? "越南语" : "中文"), myLang: t(myLang === "zh" ? "中文" : "越南语") })}
          </p>
        </div>
        {/* STT channel honesty line: which recogniser is actually
            feeding the captions. The server relay only when the
            server reports a channel configured (Deepgram primary,
            Groq backup — the relay fails over between them on its
            own); a mid-call relay failure says it fell back;
            otherwise the browser recogniser is named and the
            server channels are stated 未配置 — never implied. */}
        <p className={`call-adapt-dim mb-2 text-xs text-white/55 ${chromeFade}`} style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>
          {useDeepgram
            ? dgConfigured && gqConfigured
              ? t("识别通道：Deepgram Nova-3（服务端主通道 · Groq 备用）")
              : dgConfigured
                ? t("识别通道：Deepgram Nova-3（服务端）")
                : t("识别通道：Groq Whisper（服务端）")
            : (dgConfigured || gqConfigured) && dgFailed
              ? t("识别通道：浏览器识别（服务端识别连接失败，已回退）")
              : sttQuery.isPending
                ? t("识别通道：查询中…")
                : t("识别通道：浏览器识别 · 服务端识别未配置")}
        </p>
        {liveOn && !configured ? (
          <p className={`call-adapt-dim mb-2 text-xs text-white/55 ${chromeFade}`} style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>
            {t("本地演示模式：字幕经服务端记录同步（每 2.5 秒按序拉取，断线重连自动补齐）；接通通话服务后还会多一路实时数据通道。")}
          </p>
        ) : null}
        {/* Caption tools row: full history (scroll back to a missed
            number, export the bilingual transcript) and the private
            in-call AI (answers from THIS call's captions only). */}
        <div className={`mb-2 flex items-center gap-2 ${chromeFade}`}>
          <button
            type="button"
            onClick={() => setHistOpen(true)}
            className="lg-press flex h-8 items-center gap-1.5 rounded-full bg-black/40 px-3 text-xs font-medium text-white/90 backdrop-blur-md"
          >
            {I.clock(14)} {capHistory.length ? t("字幕历史（{count}）", { count: capHistory.length }) : t("字幕历史")}
          </button>
          <button
            type="button"
            onClick={() => setAiOpen(true)}
            className="lg-press flex h-8 items-center gap-1.5 rounded-full bg-black/40 px-3 text-xs font-medium text-white/90 backdrop-blur-md"
          >
            {I.sparkle(14)} {t("问 AI")}
          </button>
          <span className="flex-1" />
          <span className="text-xs text-white/50" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>
            {t("点字幕可改译文")}
          </span>
        </div>
        {/* Caption feed — a conversation, not a centred overlay:
            my captions hug the right edge, the peer's the left,
            each capped at 82% width so both sides keep a safe
            margin clear of the controls and the PiP. Bare text
            only (transparent background); the ink is the app-wide
            translation pair — translation line in --tr-text blue,
            original line in --tr-orig grey — with the faint
            --tr-halo outline keeping both readable over video
            and over the bright waiting mesh alike. Provisional
            captions (interim speech / just-sent typed text) sit
            one opacity notch lower with a · 临时 marker and an
            ellipsis until the final translation replaces them.
            The window is FIXED height (see feedH): captions never
            push the composer or the hang-up button, and no popup
            or overlay ever appears over the call for a caption. */}
        <div
          className={`flex ${feedH} flex-col justify-end overflow-hidden px-1 py-1`}
          aria-live="polite"
        >
          {captions.length ? (
            <div className="flex flex-col gap-2.5">
              {captions.map((c) => (
                <div
                  key={c.id}
                  role={c.provisional || c.pending ? undefined : "button"}
                  aria-label={c.provisional || c.pending ? undefined : t("修改这条字幕的译文")}
                  onClick={() => {
                    if (c.provisional || c.pending || !c.original) return;
                    setCapEditToGlossary(true);
                    setCapEdit({ id: c.id, draft: c.translation ?? "" });
                  }}
                  className={`vt-cap-in max-w-[82%] ${
                    c.who === "me" ? "self-end text-right" : "self-start text-left"
                  } ${c.provisional ? "opacity-70" : ""} ${c.provisional || c.pending ? "" : "cursor-pointer"}`}
                >
                  <p className="mb-0.5 text-xs font-medium" style={{ color: "var(--tr-orig)", opacity: 0.8, textShadow: "var(--tr-halo)" }}>
                    {c.who === "me" ? t("我 · 双语字幕") : t("{contact_name} · 双语字幕", { contact_name: contact.name })}
                    {c.provisional ? ` ${t("· 临时")}` : ""}
                    {c.corrected ? ` ${t("· 已更正")}` : ""}
                  </p>
                  <p className={`${mainCls} leading-snug font-semibold`} style={{ color: "var(--tr-text)", textShadow: "var(--tr-halo)" }}>
                    {c.main}
                    {c.provisional ? "…" : ""}
                  </p>
                  <p className={`${subCls} mt-0.5 leading-snug`} style={{ color: "var(--tr-orig)", textShadow: "var(--tr-halo)" }}>{c.sub}</p>
                </div>
              ))}
            </div>
          ) : (
            <div className={`call-adapt-dim flex flex-1 items-center justify-center px-4 text-center text-sm text-white/60 ${chromeFade}`} style={{ textShadow: "0 1px 3px rgba(0,0,0,0.9)" }}>
              {liveOn
                ? peerJoined
                  ? t("说话即可生成双语字幕，也可以打字")
                  : configured
                    ? t("对方加入后开始显示字幕")
                    : t("对方未接入，暂不生成字幕")
                : t("输入一句话，生成双语字幕")}
            </div>
          )}
        </div>

        {/* Subtitle composer */}
        {subError ? (
          <p role="alert" className={`call-adapt-err pt-1 text-sm text-[#ff6961] ${chromeFade}`} style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>
            {subError}
          </p>
        ) : null}
        <div className={`flex items-center gap-2 pt-2 ${chromeFade}`}>
          <GlisseButton
            size="lg"
            aria-label={t("切换字幕翻译方向")}
            onClick={() => setDir(dir === "zh2vi" ? "vi2zh" : "zh2vi")}
            icon={I.languages(16)}
            className="glisse-keep-type call-adapt shrink-0"
            style={{ color: "rgba(255,255,255,0.9)" }}
          >
            {dir === "zh2vi" ? t("中→越") : t("越→中")}
          </GlisseButton>
          <Glass
            variant="clear"
            className="glisse-surface call-adapt flex min-h-[40px] min-w-0 flex-1 items-center rounded-full"
          >
            <input
              aria-label={t("输入要生成字幕的话")}
              {...FIELDS.translateText.text}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") sendTypedCaption();
              }}
              placeholder={dir === "zh2vi" ? t("输入中文，生成越南语字幕…") : "Nhập tiếng Việt…"}
              className="call-adapt min-w-0 flex-1 bg-transparent px-4 text-base text-white outline-none placeholder:text-white/40"
            />
          </Glass>
          <button
            type="button"
            aria-label={t("生成字幕")}
            disabled={!draft.trim() || genSubtitle.isPending}
            onClick={sendTypedCaption}
            className="lg-press flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white disabled:opacity-35"
          >
            {I.send(18)}
          </button>
        </div>
      </div>

      {/* Controls — floating chrome over the video */}
      <div data-chrome className={`vt-controls-rise relative z-10 shrink-0 px-4 pt-4 pb-safe min-[400px]:px-8 ${chromeFade}`} style={{ animationDelay: "180ms" }}>
        <div className="mx-auto flex max-w-[384px] items-center justify-between pb-4">
          <ControlButton
            label={muted ? t("取消静音") : t("静音")}
            tone={muted ? "off" : "glass"}
            pressed={muted}
            onClick={toggleMute}
            icon={muted ? I.micOff(26) : I.mic(26)}
            caption={muted ? t("已静音") : t("静音")}
          />
          {kind === "video" ? (
            <ControlButton
              label={cam === "on" ? t("关闭摄像头") : t("打开摄像头")}
              tone={cam === "on" ? "on" : cam === "pending" ? "glass" : "off"}
              pressed={cam !== "on"}
              onClick={toggleCamera}
              icon={cam === "on" ? I.video(26) : I.videoOff(26)}
              caption={t("摄像头")}
            />
          ) : (
            <ControlButton
              label={speaker ? t("关闭免提") : t("打开免提")}
              tone={speaker ? "on" : "glass"}
              pressed={speaker}
              onClick={() => {
                setSpeaker(!speaker);
                vibrate(6);
              }}
              icon={I.volume(26)}
              caption={speaker ? t("免提开") : t("免提关")}
            />
          )}
          {kind === "video" ? (
            <ControlButton
              label={t("翻转摄像头")}
              tone="glass"
              onClick={() => {
                const nextFace = facing === "user" ? "environment" : "user";
                setFacing(nextFace);
                const room = roomRef.current;
                if (room) {
                  void (async () => {
                    try {
                      const pub = room.localParticipant.getTrackPublication(Track.Source.Camera);
                      const old = pub?.videoTrack;
                      const fresh = await createLocalVideoTrack({ facingMode: nextFace });
                      if (old) {
                        await room.localParticipant.unpublishTrack(old);
                        old.stop();
                      }
                      await room.localParticipant.publishTrack(fresh);
                      syncVideoSlots();
                      setCam("on");
                    } catch {
                      setLkError(t("翻转摄像头失败：该方向摄像头不可用或权限被拒"));
                    }
                  })();
                }
                vibrate(6);
              }}
              icon={I.flip(26)}
              caption={t("翻转")}
            />
          ) : null}
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              aria-label={t("挂断")}
              onClick={() => hangUp()}
              className="lg-press flex h-16 w-16 items-center justify-center rounded-full border border-white/30 bg-[#FF3B30] text-white shadow-[0_8px_20px_rgba(255,59,48,0.38)]"
            >
              {I.phoneDown(28)}
            </button>
            <span className="call-adapt-dim text-xs text-white/85" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>{t("挂断")}</span>
          </div>
        </div>
      </div>

      {/* ---- Caption correction editor ---- */}
      {capEdit ? (
        <div data-chrome className="absolute inset-0 z-30" role="dialog" aria-modal="true" aria-label={t("修改字幕译文")}>
          <button type="button" aria-label={t("关闭")} onClick={() => setCapEdit(null)} className="vt-fade-in absolute inset-0 h-full w-full cursor-default bg-black/50" />
          <div className="vt-sheet-up absolute inset-x-0 bottom-0 max-h-[80%] overflow-y-auto rounded-t-[28px] bg-[#1B2A38] px-5 pt-4 pb-safe">
            <h3 className="text-center text-base font-semibold text-white">{t("修改译文")}</h3>
            {(() => {
              const cap = captions.find((c) => c.id === capEdit.id);
              return cap?.original ? (
                <p className="mt-2 text-sm leading-relaxed text-white/60">
                  {t("原文：{original}", { original: cap.original })}
                </p>
              ) : null;
            })()}
            <label htmlFor="cap-edit-text" className="mt-3 mb-1.5 block text-sm text-white/60">
              {t("译文（保存后{who}会看到更正版）", { who: t(capEdit && captions.find((c) => c.id === capEdit.id)?.who === "me" ? "对方" : "本机") })}
            </label>
            <textarea
              id="cap-edit-text"
              rows={3}
              {...FIELDS.appendCallCaption.translation}
              value={capEdit.draft}
              onChange={(e) => setCapEdit({ id: capEdit.id, draft: e.target.value })}
              className="w-full resize-none rounded-xl bg-white/10 px-3.5 py-2.5 text-base text-white placeholder:text-white/35"
              placeholder={t("输入更准确的译文…")}
            />
            <button
              type="button"
              role="checkbox"
              aria-checked={capEditToGlossary}
              onClick={() => setCapEditToGlossary((v) => !v)}
              className="mt-3 flex items-center gap-2 text-sm text-white/70"
            >
              <span className={`flex h-5 w-5 items-center justify-center rounded-md ${capEditToGlossary ? "bg-[var(--accent)] text-white" : "border border-white/30"}`}>
                {capEditToGlossary ? I.check(13) : null}
              </span>
              {t("同时记入我的词库")}
            </button>
            <div className="mt-4 flex gap-2.5 pb-4">
              <button type="button" onClick={() => setCapEdit(null)} className="lg-press rounded-2xl bg-white/12 px-6 py-3.5 text-base font-semibold text-white">
                {t("取消")}
              </button>
              <button
                type="button"
                disabled={!capEdit.draft.trim()}
                onClick={saveCapCorrection}
                className="lg-press flex-1 rounded-2xl bg-[var(--accent)] py-3.5 text-base font-semibold text-white disabled:opacity-40"
              >
                {t("保存更正")}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ---- Caption history drawer + transcript export ---- */}
      {histOpen ? (
        <div data-chrome className="absolute inset-0 z-30" role="dialog" aria-modal="true" aria-label={t("字幕历史")}>
          <button type="button" aria-label={t("关闭字幕历史")} onClick={() => setHistOpen(false)} className="vt-fade-in absolute inset-0 h-full w-full cursor-default bg-black/50" />
          <div className="vt-sheet-up absolute inset-x-0 bottom-0 flex max-h-[72%] flex-col rounded-t-[28px] bg-[#1B2A38] px-5 pt-4 pb-safe">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">{t("字幕历史")}</h3>
              <span className="text-sm text-white/50">{t("{count} 条 · 中文 | 越南语对照", { count: capHistory.length })}</span>
            </div>
            <div
              ref={histScrollRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                const atBottom =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 48;
                histAtBottomRef.current = atBottom;
                if (atBottom) setHistNew(0);
              }}
              className="mt-3 min-h-0 flex-1 overflow-y-auto"
            >
              {capHistory.length === 0 ? (
                <p className="py-8 text-center text-sm leading-relaxed text-white/55">
                  {t("还没有字幕记录。说话或打字生成字幕后，这里会按时间留下每一条，方便回翻没听清的数字。")}
                </p>
              ) : (
                <ul className="flex flex-col gap-3 pb-2">
                  {capHistory.map((h) => {
                    const { zh, vi } = zhViOf(h);
                    return (
                      <li key={h.capId} className={h.who === "me" ? "text-right" : "text-left"}>
                        <p className="text-xs text-white/45 tabular-nums">
                          {h.who === "me" ? t("我") : contact.name} · {fmtClock(h.atSec)}
                          {h.corrected ? ` ${t("· 已更正")}` : ""}
                        </p>
                        <p className="mt-0.5 text-base leading-relaxed font-medium text-white">{vi}</p>
                        <p className="text-sm leading-relaxed text-white/60">{zh}</p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
            {/* Task 06: captions arrived while the reader was
                scrolled up — the list stayed put; this pill is
                the way back to the newest. */}
            {histNew > 0 ? (
              <div className="pointer-events-none absolute inset-x-0 bottom-28 flex justify-center">
                <button
                  type="button"
                  onClick={histJumpToLatest}
                  className="lg-press vt-pop pointer-events-auto rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white shadow-lg"
                >
                  {t("有新字幕 · {count} 条", { count: histNew })}
                </button>
              </div>
            ) : null}
            {capHistory.length ? (
              <div className="flex gap-2 pt-3 pb-4">
                <button type="button" onClick={() => downloadText(t("越聊对照稿-{contact_name}.txt", { contact_name: contact.name }), buildTxt())} className="lg-press flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-white/12 py-3 text-sm font-semibold text-white">
                  {I.download(16)} {t("TXT 对照稿")}
                </button>
                <button type="button" onClick={() => downloadText(t("越聊字幕-{contact_name}.srt", { contact_name: contact.name }), buildSrt())} className="lg-press flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-white/12 py-3 text-sm font-semibold text-white">
                  {I.download(16)} {t("SRT 字幕")}
                </button>
                <button type="button" onClick={() => void copyTranscript()} className="lg-press flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-white/12 py-3 text-sm font-semibold text-white">
                  {exportCopied ? I.check(16) : I.copy(16)} {exportCopied ? t("已复制") : t("复制全文")}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* ---- In-call AI drawer (private, caption-grounded) ---- */}
      {aiOpen ? (
        <div data-chrome className="absolute inset-0 z-30" role="dialog" aria-modal="true" aria-label={t("通话中问 AI")}>
          <button type="button" aria-label={t("关闭 AI 助手")} onClick={() => setAiOpen(false)} className="vt-fade-in absolute inset-0 h-full w-full cursor-default bg-black/50" />
          <div className="vt-sheet-up absolute inset-x-0 bottom-0 flex max-h-[72%] flex-col rounded-t-[28px] bg-[#1B2A38] px-5 pt-4 pb-safe">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-1.5 text-base font-semibold text-white">
                {I.sparkle(17)} {t("通话中问 AI")}
              </h3>
              <span className="text-xs text-white/50">{t("只根据本次通话字幕回答 · 仅你可见")}</span>
            </div>
            <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
              {aiMsgs.length === 0 ? (
                <div className="flex flex-col items-start gap-2 py-2">
                  <p className="text-sm leading-relaxed text-white/60">
                    {t("没听清刚才的价格？走神漏了一句？直接问，我只查这次通话的字幕记录，记录里没有的会直说。")}
                  </p>
                  {[t("刚才对方说的价格是多少？"), t("我们决定了什么？"), t("对方提到的交期是多久？")].map((q) => (
                    <button key={q} type="button" onClick={() => void askInCall(q)} className="lg-press rounded-full bg-white/10 px-3.5 py-2 text-sm text-white/90">
                      {q}
                    </button>
                  ))}
                </div>
              ) : (
                <ul className="flex flex-col gap-2.5 pb-2">
                  {aiMsgs.map((m, i) => (
                    <li key={i} className={m.role === "user" ? "text-right" : "text-left"}>
                      <span className={`inline-block max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${m.role === "user" ? "bg-[var(--accent)] text-white" : "bg-white/10 text-white/90"}`}>
                        {m.content}
                      </span>
                    </li>
                  ))}
                  {aiBusy ? (
                    <li className="text-left">
                      <span className="inline-block rounded-2xl bg-white/10 px-3.5 py-2.5 text-sm text-white/60">{t("正在查字幕记录…")}</span>
                    </li>
                  ) : null}
                </ul>
              )}
            </div>
            <div className="flex items-end gap-2 pt-3 pb-4">
              <input
                aria-label={t("向通话 AI 提问")}
                {...FIELDS.askCallAssistant.question}
                value={aiDraft}
                onChange={(e) => setAiDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void askInCall();
                  }
                }}
                placeholder={t("问问这次通话里说过的事…")}
                className="min-h-[44px] min-w-0 flex-1 rounded-full bg-white/10 px-4 text-base text-white placeholder:text-white/35"
              />
              <button
                type="button"
                aria-label={t("发送问题")}
                disabled={!aiDraft.trim() || aiBusy}
                onClick={() => void askInCall()}
                className="lg-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white disabled:opacity-35"
              >
                {I.send(19)}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* ---- Network diagnostics sheet (from the failure banner) ---- */}
      {diagOpen ? (
        <div data-chrome className="absolute inset-0 z-30" role="dialog" aria-modal="true" aria-label={t("网络诊断")}>
          <button type="button" aria-label={t("关闭网络诊断")} onClick={() => setDiagOpen(false)} className="vt-fade-in absolute inset-0 h-full w-full cursor-default bg-black/50" />
          <div className="vt-sheet-up absolute inset-x-0 bottom-0 max-h-[80%] overflow-y-auto rounded-t-[28px] bg-[#1B2A38] px-5 pt-4 pb-safe">
            <h3 className="flex items-center gap-1.5 text-base font-semibold text-white">
              {I.wifi(17)} {t("网络诊断")}
            </h3>
            <div className="pt-3">
              <NetworkDiagnostics onDark />
            </div>
          </div>
        </div>
      ) : null}

      {/* ---- Post-call wrap-up: AI note + export ---- */}
      {postCall ? (
        <div data-chrome className="absolute inset-0 z-30" role="dialog" aria-modal="true" aria-label={t("通话结束")}>
          <div className="vt-fade-in absolute inset-0 bg-black/55" />
          <div className="vt-sheet-up absolute inset-x-0 bottom-0 max-h-[84%] overflow-y-auto rounded-t-[28px] bg-[#1B2A38] px-5 pt-4 pb-safe">
            <h3 className="text-center text-base font-semibold text-white">
              {t("通话结束 · {duration}", { duration: fmtClock(seconds) })}
            </h3>
            {firstCall ? (
              <p className="vt-aha-line mt-2 flex items-center justify-center gap-1.5 text-center text-sm text-white/75">
                <span className="vt-aha-twinkle text-[var(--orange)]">{I.sparkle(14)}</span>
                {t("这是你的第一通跨语言通话 — 字幕和笔记都为你留好了")}
              </p>
            ) : null}
            <p className="mt-3 flex items-center gap-1.5 text-sm font-semibold text-white">
              {I.sparkle(15)} {t("AI 通话笔记")}
            </p>
            {noteBusy ? (
              <p className="mt-2 flex items-center gap-2 text-sm text-white/60">
                <span className="vt-blink inline-block h-2 w-2 rounded-full bg-[var(--orange)]" />
                {t("正在根据本次通话字幕整理笔记…")}
              </p>
            ) : noteFailed ? (
              <p className="mt-2 text-sm leading-relaxed text-white/60">
                {t("笔记生成失败：服务没有回应，笔记没有保存。对照稿仍可在下方导出。")}
              </p>
            ) : note && !note.has_captions ? (
              <p className="mt-2 text-sm leading-relaxed text-white/60">
                {t("本次通话无字幕记录，无法生成笔记。")}
              </p>
            ) : note ? (
              <div className="mt-2 text-sm leading-relaxed text-white/85">
                <p>{note.summary}</p>
                {note.decisions.length ? (
                  <p className="mt-2">
                    <span className="font-semibold text-white">{t("决定事项：")}</span>
                    {note.decisions.join("；")}
                  </p>
                ) : null}
                {note.actions.length ? (
                  <p className="mt-1">
                    <span className="font-semibold text-white">{t("下一步：")}</span>
                    {note.actions.join("；")}
                  </p>
                ) : null}
                {note.numbers.length ? (
                  <p className="mt-1">
                    <span className="font-semibold text-white">{t("关键数字：")}</span>
                    {note.numbers.join("；")}
                  </p>
                ) : null}
                <p className="mt-2 text-xs text-white/50">
                  {note.saved_to_chat
                    ? t("已存入与{contact_name}的聊天，双方都能在聊天里看到这份笔记。", { contact_name: contact.name })
                    : t("这份笔记只显示在这里，未能存入聊天。")}
                </p>
              </div>
            ) : null}
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={() => downloadText(t("越聊对照稿-{contact_name}.txt", { contact_name: contact.name }), buildTxt())} className="lg-press flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-white/12 py-3 text-sm font-semibold text-white">
                {I.download(16)} {t("TXT 对照稿")}
              </button>
              <button type="button" onClick={() => downloadText(t("越聊字幕-{contact_name}.srt", { contact_name: contact.name }), buildSrt())} className="lg-press flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-white/12 py-3 text-sm font-semibold text-white">
                {I.download(16)} {t("SRT 字幕")}
              </button>
              <button type="button" onClick={() => void copyTranscript()} className="lg-press flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-white/12 py-3 text-sm font-semibold text-white">
                {exportCopied ? I.check(16) : I.copy(16)} {exportCopied ? t("已复制") : t("复制全文")}
              </button>
            </div>
            <button
              type="button"
              onClick={finishClose}
              className="btn-gloss lg-press mt-3 w-full rounded-2xl py-3.5 text-base font-semibold"
            >
              {t("完成")}
            </button>
            <div className="pb-4" />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* Full-screen incoming call: shown whenever a ringing signal
   arrives while the app is open but not already in a call. Same
   waiting-stage language as the call screen (pearlescent mesh,
   pulsing avatar, 64px round keys) so answering feels like the
   same room — because it is: accepting mounts CallScreen for the
   same contact, which joins the same deterministic LiveKit room.
   Honest boundary, printed on the screen itself: this ring only
   reaches an OPEN app; waking a closed app needs push on a
   server, which is not connected yet. */
export function IncomingCallScreen({
  contact,
  kind,
  onAccept,
  onDecline,
  onIgnore,
}: {
  contact: { id: number | null; name: string };
  kind: "video" | "voice";
  onAccept: () => void;
  onDecline: () => void;
  /* 忽略： the screen just goes away — no response is written, so
     the caller never sees "declined"; their ring expires into a
     missed call (WeChat's ignore behaviour). */
  onIgnore: () => void;
}) {
  // Ring vibration while the screen is up: one pattern on show,
  // then a gentle repeat — stops with the component on answer,
  // decline or caller cancel. 静音 silences the ring (vibration
  // included) without answering or declining; the call keeps
  // ringing on the caller's side until they hang up.
  const [ringMuted, setRingMuted] = useState(false);
  useEffect(() => {
    if (ringMuted) {
      vibrate(0);
      return;
    }
    vibrate([140, 90, 140, 90, 140]);
    const iv = window.setInterval(() => vibrate([140, 90, 140]), 3200);
    return () => window.clearInterval(iv);
  }, [ringMuted]);

  return (
    <div
      className="vt-fade-in call-waiting absolute inset-0 z-40 flex flex-col overflow-hidden text-white"
      style={{ backgroundColor: "var(--bg)" }}
      data-glisse-refraction="off"
      role="alertdialog"
      aria-label={t("{contact_name} 来电", { contact_name: contact.name })}
    >
      <div
        aria-hidden="true"
        data-glisse-backdrop=""
        className="absolute inset-0"
        style={{ background: "var(--ambient)" }}
      />
      {/* pt-safe owns the wrapper's top padding alone: pt-2 on the
          same element fought it (two padding-top utilities, winner
          decided by stylesheet order), so the 8px breathing room
          moves onto the pill as a margin — the same pattern the
          call screen's top bar uses (wrapper pt-safe, inner pt-2). */}
      <div className="pt-safe relative z-10 flex shrink-0 justify-center px-4">
        <Glass variant="clear" className="glisse-surface call-adapt mt-2 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-white/90">
          <span className="vt-blink h-1.5 w-1.5 rounded-full bg-[var(--green)]" />
          {t("来电 · {kind}", { kind: t(kind === "video" ? "视频通话" : "语音通话") })}
        </Glass>
      </div>

      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center px-6">
        <div className="vt-pulse-ring rounded-full">
          <Avatar name={contact.name} size={104} fontSize={42} />
        </div>
        <h2 className="call-adapt mt-5 text-xl font-semibold">{contact.name}</h2>
        <p className="call-adapt-dim mt-1.5 text-base text-white/70">
          {t("邀请你{kind}通话", { kind: t(kind === "video" ? "视频" : "语音") })}
        </p>
        <p className="call-adapt-dim mt-3 max-w-[300px] text-center text-sm leading-relaxed text-white/55">
          {t("接听后进入同一间通话，通话中自动生成中越双语字幕")}
        </p>
      </div>

      <div data-chrome className="relative z-10 shrink-0 px-4 pb-safe min-[400px]:px-8">
        <div className="flex justify-center pb-3">
          <GlisseButton
            size="lg"
            aria-pressed={ringMuted}
            aria-label={ringMuted ? t("取消静音") : t("静音")}
            onClick={() => setRingMuted((v) => !v)}
            icon={ringMuted ? I.bellOff(16) : I.bell(16)}
            className="glisse-keep-type call-adapt"
            style={{ color: "rgba(255,255,255,0.9)" }}
          >
            {ringMuted ? t("已静音") : t("静音")}
          </GlisseButton>
        </div>
        <div className="mx-auto flex max-w-[340px] items-center justify-between pb-4">
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              aria-label={t("拒绝来电")}
              onClick={onDecline}
              className="lg-press flex h-16 w-16 items-center justify-center rounded-full border border-white/30 bg-[#FF3B30] text-white shadow-[0_8px_20px_rgba(255,59,48,0.38)]"
            >
              {I.phoneDown(28)}
            </button>
            <span className="call-adapt-dim text-xs text-white/85" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.35)" }}>
              {t("拒绝")}
            </span>
          </div>
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              aria-label={t("忽略来电")}
              onClick={onIgnore}
              className="lg-press flex h-12 w-12 items-center justify-center rounded-full bg-black/35 text-white/85 backdrop-blur-md"
            >
              {I.x(22)}
            </button>
            <span className="call-adapt-dim text-xs text-white/60" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.35)" }}>
              {t("忽略")}
            </span>
          </div>
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              aria-label={t("接听来电")}
              onClick={onAccept}
              className="lg-press flex h-16 w-16 items-center justify-center rounded-full border border-white/30 bg-[#34C759] text-white shadow-[0_8px_20px_rgba(52,199,89,0.38)]"
            >
              {kind === "video" ? I.video(28) : I.phone(28)}
            </button>
            <span className="call-adapt-dim text-xs text-white/85" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.35)" }}>
              {t("接听")}
            </span>
          </div>
        </div>
        <p className="call-adapt-dim pb-4 text-center text-xs leading-relaxed text-white/50">
          {t("来电提醒只在 App 打开时响铃；App 未打开时的真推送需服务器支持，等部署到服务器后接入")}
        </p>
      </div>
    </div>
  );
}

function ControlButton({
  label,
  caption,
  icon,
  onClick,
  tone = "glass",
  pressed,
}: {
  label: string;
  caption: string;
  icon: React.ReactNode;
  onClick: () => void;
  /* One colour system for all four call keys, 64px each:
     glass = frosted white translucent (idle), on = Telegram blue
     #0088FF (feature live: camera on, speaker on), off = deep red
     (muted / camera off — the icon itself carries the slash). */
  tone?: "glass" | "on" | "off";
  pressed?: boolean;
}) {
  /* The glass-tone key is a Glisse Button (clear glass over the
     stage, 64px like every key); the solid on / off keys are not
     glass and keep their fills exactly as before. */
  if (tone === "glass") {
    return (
      <div className="flex flex-col items-center gap-1.5">
        <GlisseButton
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          icon={icon}
          className="call-key"
          style={{ width: 64, height: 64, borderRadius: 9999 }}
        />
        <span className="call-adapt-dim text-xs text-white/85" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>{caption}</span>
      </div>
    );
  }
  const style: React.CSSProperties =
    tone === "on"
      ? {
          background: "#0088FF",
          border: "0.5px solid rgba(255,255,255,0.45)",
          boxShadow: "0 8px 20px rgba(0,136,255,0.35)",
        }
      : {
          background: "rgba(122,42,36,0.92)",
          border: "0.5px solid rgba(255,255,255,0.30)",
          boxShadow: "0 8px 20px rgba(0,0,0,0.30)",
        };
  return (
    <div className="flex flex-col items-center gap-1.5">
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        onClick={onClick}
        data-tone={tone}
        className="call-key lg-press flex h-16 w-16 items-center justify-center rounded-full text-white"
        style={style}
      >
        {icon}
      </button>
      <span className="call-adapt-dim text-xs text-white/85" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.85)" }}>{caption}</span>
    </div>
  );
}
