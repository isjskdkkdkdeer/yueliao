import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "./fields.generated" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { Button as GlisseButton } from "glisse";
import { api } from "./api";
import { ahaClaim } from "./aha";
import { t } from "./i18n";
import { getSessionToken } from "./session";
import { isManualContact, markConversationRead } from "./pages";
import {
  AnchoredMenu,
  Avatar,
  ConfirmSheet,
  ErrorState,
  I,
  Segmented,
  Sheet,
  SkeletonRows,
  Toggle,
  copyText,
  reducedMotion,
  useSwipeBack,
  vibrate,
  type AppSettings,
  type Conversation,
  type Message,
  type MorphOrigin,
} from "./ui";

const FIELDS = actionFields<typeof Actions>();

/* ---- Telegram-style chat formatting --------------------------------
   Date pills carry the day; each bubble carries only its HH:mm time,
   tucked into the bubble's bottom-right corner like Telegram. */

function sameDay(a: string, b: string): boolean {
  const x = new Date(a);
  const y = new Date(b);
  return (
    x.getFullYear() === y.getFullYear() &&
    x.getMonth() === y.getMonth() &&
    x.getDate() === y.getDate()
  );
}

function fmtDatePill(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const start = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86400000);
  if (diff === 0) return t("今天");
  if (diff === 1) return t("昨天");
  if (d.getFullYear() === now.getFullYear())
    return t("{month}月{day}日", { month: d.getMonth() + 1, day: d.getDate() });
  return t("{year}年{month}月{day}日", {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
  });
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const GROUP_GAP_MS = 5 * 60 * 1000;

/* Send failure, in the user's words: network vs not-a-friend vs
   save failure. Anything else shows the server's own static
   message verbatim instead of a bare "发送失败". */
function classifySendError(e: unknown): string {
  const msg = e instanceof Error ? e.message : "";
  if (/网络|network|Failed to fetch|fetch failed|超时|timeout|offline|离线|ERR_/i.test(msg))
    return t("网络异常，请检查网络");
  if (/好友|越聊号|添加好友|friend/i.test(msg)) return t("对方还不是越聊好友");
  if (msg) return msg;
  return t("保存失败，请重试");
}

export function ChatRoom({
  conversation,
  settings,
  origin,
  onBack,
  onCall,
  notify,
  celebrate,
  onGoAddFriend,
}: {
  conversation: Conversation;
  settings: AppSettings | undefined;
  /* Where the tapped conversation/contact row sits — the header
     avatar flies in from it and returns to it on close (pattern b). */
  origin?: MorphOrigin | null;
  onBack: () => void;
  onCall: (kind: "video" | "voice", origin?: MorphOrigin) => void;
  notify: (m: string, tone?: "ok" | "error") => void;
  celebrate?: (m: string) => void;
  /* Manual-contact intercept: jump to add-by-ID. */
  onGoAddFriend?: () => void;
}) {
  const qc = useQueryClient();
  const messages = useQuery({
    queryKey: ["messages", conversation.id],
    queryFn: () => api.listMessages({ conversation_id: conversation.id, limit: 50 }),
    refetchInterval: 4000,
    refetchOnWindowFocus: true,
  });
  const [draft, setDraft] = useState("");
  const [draftLang, setDraftLang] = useState<"zh" | "vi">(() =>
    settings?.default_from === "vi" ? "vi" : "zh",
  );
  // Manual contact (no verified YueLiao ID): no friend relation,
  // so nothing sent here can arrive and calls fail server-side.
  // The room becomes an intercept, not a chat — see the render
  // below. Fail open while the contacts list is still loading.
  const contactsQuery = useQuery({
    queryKey: ["contacts"],
    queryFn: () => api.listContacts({ session_token: getSessionToken() }),
  });
  const manualContact = (() => {
    const c = contactsQuery.data?.contacts.find((x) => x.id === conversation.contact_id);
    return c ? isManualContact(c) : false;
  })();
  const startCallGuarded = (kind: "video" | "voice") => {
    if (manualContact) {
      notify(t("对方还不是越聊好友，先用越聊 ID 添加"), "error");
      return;
    }
    const el = headAvRef.current;
    const r = el?.getBoundingClientRect();
    onCall(
      kind,
      r
        ? { cx: r.left + r.width / 2, cy: r.top + r.height / 2, size: r.width }
        : undefined,
    );
  };
  const submitRef = useRef(false);
  const retryRef = useRef<{ text: string; source: "zh" | "vi"; override?: string; id: string } | null>(null);
  const [older, setOlder] = useState<Message[]>([]);
  const [olderCursor, setOlderCursor] = useState<number | null | undefined>(undefined);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState(false);
  const scrollAnchor = useRef<{ height: number; top: number } | null>(null);
  const [hasUnreadTail, setHasUnreadTail] = useState(false);
  const [translationFailed, setTranslationFailed] = useState<ReadonlySet<number>>(new Set());
  const [sendError, setSendError] = useState("");
  // The message that failed to send, kept in the list as an
  // "unsent" bubble until it is retried or a later send lands.
  // The retry reuses the same client_message_id (see submitSend),
  // so a retried message can never double-deliver.
  const [failedSend, setFailedSend] = useState<{
    text: string;
    source: "zh" | "vi";
    override?: string;
    id: string;
    reason: string;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [showJump, setShowJump] = useState(false);
  const [menu, setMenu] = useState<{
    msg: Message;
    anchor: { x: number; y: number; w: number; h: number };
  } | null>(null);
  // Header "更多" menu: deleting the conversation lives here, not
  // as a bare trash button beside the call actions where a stray
  // tap could reach it.
  const [moreMenu, setMoreMenu] = useState<{
    anchor: { x: number; y: number; w: number; h: number };
  } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const headAvRef = useRef<HTMLDivElement>(null);
  const headTitleRef = useRef<HTMLParagraphElement>(null);
  const closingRef = useRef(false);

  const headAvFlight = (el: HTMLElement, reverse: boolean) => {
    if (!origin) return;
    const r = el.getBoundingClientRect();
    const dx = origin.cx - (r.left + r.width / 2);
    const dy = origin.cy - (r.top + r.height / 2);
    const s = Math.min(Math.max(origin.size / r.width, 0.25), 1);
    const fromTf = `translate(${dx}px, ${dy}px) scale(${s})`;
    el.animate(
      reverse
        ? [{ transform: "translate(0px, 0px) scale(1)" }, { transform: fromTf }]
        : [{ transform: fromTf }, { transform: "translate(0px, 0px) scale(1)" }],
      {
        duration: reverse ? 320 : 560,
        easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        fill: reverse ? "forwards" : "none",
      },
    );
  };

  // The header title flies with the avatar: in the row, the name
  // sits right of the avatar, roughly one avatar-width further right
  // and a few px above the avatar's centre — the title starts there,
  // slightly larger (it was the row's 17px name), and settles into
  // the header on the same curve and duration.
  const headTitleFlight = (el: HTMLElement, reverse: boolean) => {
    if (!origin) return;
    const r = el.getBoundingClientRect();
    const sx = origin.cx + origin.size * 0.75 + 10;
    const sy = origin.cy - 9;
    const dx = sx - (r.left + 4);
    const dy = sy - (r.top + r.height / 2);
    const fromTf = `translate(${dx}px, ${dy}px) scale(1.06)`;
    el.animate(
      reverse
        ? [
            { transform: "translate(0px, 0px) scale(1)", opacity: "1" },
            { transform: fromTf, opacity: "0.4" },
          ]
        : [
            { transform: fromTf, opacity: "0.4" },
            { transform: "translate(0px, 0px) scale(1)", opacity: "1" },
          ],
      {
        duration: reverse ? 320 : 560,
        easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        fill: reverse ? "forwards" : "none",
      },
    );
  };

  // Entry flight: the header avatar travels from the tapped row.
  useLayoutEffect(() => {
    if (!origin || reducedMotion()) return;
    const el = headAvRef.current;
    if (el) headAvFlight(el, false);
    const t = headTitleRef.current;
    if (t) headTitleFlight(t, false);
    // Mount only: origin is the tap that opened the room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving reverses the flight — avatar back to its row, page
  // fading towards it — instead of the room simply vanishing.
  const closeAnimated = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    if (reducedMotion() || !origin) {
      onBack();
      return;
    }
    const av = headAvRef.current;
    if (av) headAvFlight(av, true);
    const t = headTitleRef.current;
    if (t) headTitleFlight(t, true);
    rootRef.current?.animate(
      [{ opacity: "1" }, { opacity: "0" }],
      { duration: 300, easing: "ease-in", fill: "forwards" },
    );
    window.setTimeout(onBack, 310);
  };
  const swipe = useSwipeBack(onBack);
  // Telegram keeps your reading position when new messages arrive and
  // offers a jump-to-bottom button instead of yanking the scroll.
  const nearBottomRef = useRef(true);
  const [nearBottom, setNearBottom] = useState(true);
  const [visible, setVisible] = useState(() => !document.hidden);
  const markedThrough = useRef(0);
  useEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  const rows = useMemo(() => {
    const byId = new Map(older.map((item) => [item.id, item]));
    for (const item of messages.data?.messages ?? []) byId.set(item.id, item);
    return [...byId.values()].sort((a, b) => a.id - b.id);
  }, [older, messages.data?.messages]);
  const latestId = rows.at(-1)?.id;
  // Unread watermark: while this room is open, what we have seen
  // counts as read — the dock badge and chat list clear for it.
  // App re-marks from a fresh list when the room closes.
  useEffect(() => {
    const last = rows.at(-1);
    if (!last) return;
    const cached = qc.getQueryData<{ conversations?: { id: number; last_at: string | null; message_count: number }[] }>([
      "conversations",
    ]);
    const entry = cached?.conversations?.find((x) => x.id === conversation.id);
    markConversationRead(
      conversation.id,
      last.created_at,
      Math.max(conversation.message_count, entry?.message_count ?? 0, rows.length),
    );
    // Runs when the newest message changes while the room is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation.id, latestId]);
  const highestIncomingId = [...rows].reverse().find((message) => message.sender === "them")?.id ?? 0;
  useEffect(() => {
    if (!nearBottom || !visible || !settings?.read_receipts || highestIncomingId <= markedThrough.current) return;
    const before = markedThrough.current;
    markedThrough.current = highestIncomingId;
    void api.markConversationRead({ conversation_id: conversation.id, through_id: highestIncomingId }).catch(() => {
      if (markedThrough.current === highestIncomingId) markedThrough.current = before;
    });
  }, [conversation.id, highestIncomingId, nearBottom, visible, settings?.read_receipts]);
  const previousLatestId = useRef<number | undefined>(undefined);
  const cursor = olderCursor === undefined ? messages.data?.next_before_id : olderCursor;

  const loadOlder = async () => {
    if (cursor == null || loadingOlder) return;
    setLoadingOlder(true);
    setOlderError(false);
    try {
      const result = await api.listMessages({
        conversation_id: conversation.id, before_id: cursor, limit: 50,
      });
      const el = scrollRef.current;
      if (el) scrollAnchor.current = { height: el.scrollHeight, top: el.scrollTop };
      setOlder((previous) => [...result.messages, ...previous]);
      setOlderCursor(result.next_before_id ?? null);
    } catch {
      setOlderError(true);
    } finally {
      setLoadingOlder(false);
    }
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const anchor = scrollAnchor.current;
    if (anchor) {
      scrollAnchor.current = null;
      el.scrollTop = anchor.top + (el.scrollHeight - anchor.height);
      return;
    }
    if (nearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    } else if (latestId !== undefined && previousLatestId.current !== undefined &&
               latestId > previousLatestId.current) {
      setHasUnreadTail(true);
      setShowJump(true);
    }
    previousLatestId.current = latestId;
  }, [rows, latestId, messages.isPending]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    nearBottomRef.current = dist < 120;
    setNearBottom(nearBottomRef.current);
    setShowJump(dist > 240);
    if (nearBottomRef.current) setHasUnreadTail(false);
  };

  const jumpToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    nearBottomRef.current = true;
    setNearBottom(true);
    setHasUnreadTail(false);
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? "auto" : "smooth" });
  };

  const clearTranslationFailure = (id: number) => setTranslationFailed((prev) => {
    if (!prev.has(id)) return prev;
    const next = new Set(prev);
    next.delete(id);
    return next;
  });
  const markTranslationFailure = (id: number) =>
    setTranslationFailed((prev) => new Set(prev).add(id));
  const milestone = () => {
    if (celebrate && ahaClaim("translation")) celebrate(t("第一条消息翻译成功"));
  };

  const send = useMutation({
    mutationFn: (vars: { text: string; source: "zh" | "vi"; override?: string; id: string }) =>
      api.sendMessage({
        conversation_id: conversation.id,
        sender: "me",
        text: vars.text,
        source_lang: vars.source,
        client_message_id: vars.id,
        translation_override: vars.override,
      }),
    onSuccess: (res, vars) => {
      retryRef.current = null;
      setFailedSend(null);
      setDraft((cur) => (cur.trim() === vars.text ? "" : cur));
      setSendError("");
      nearBottomRef.current = true;
      setHasUnreadTail(false);
      qc.setQueryData<typeof messages.data>(["messages", conversation.id], (previous) => {
        if (!previous) return { messages: [res.message], next_before_id: null };
        return { ...previous, messages: [...previous.messages.filter((m) => m.id !== res.message.id), res.message] };
      });
      void qc.invalidateQueries({ queryKey: ["messages", conversation.id] });
      void qc.invalidateQueries({ queryKey: ["conversations"] });
      if (res.message.translation) {
        if (res.message.translation.trim() !== res.message.original.trim()) milestone();
      } else if ((settings?.auto_translate ?? true) && settings?.no_translate_lang !== vars.source && !chatTranslate) {
        translateOne.mutate(res.message.id);
      }
    },
    onError: (err) => {
      const reason = classifySendError(err);
      setSendError(t("发送失败：{reason}。点按重试。", { reason }));
      const attempt = retryRef.current;
      setFailedSend(
        attempt
          ? { ...attempt, reason }
          : { text: draft.trim(), source: draftLang, id: crypto.randomUUID(), reason },
      );
    },
    onSettled: () => {
      submitRef.current = false;
    },
  });

  const submitSend = (override?: string) => {
    const text = draft.trim();
    if (!text || submitRef.current) return;
    const previous = retryRef.current;
    const id = previous?.text === text && previous.source === draftLang && previous.override === override
      ? previous.id
      : crypto.randomUUID();
    const next = { text, source: draftLang, override, id };
    retryRef.current = next;
    submitRef.current = true;
    setSendError("");
    send.mutate(next);
  };

  /* Retry the failed send with its original client_message_id —
     the server dedupes on it, so a retry can never double-send. */
  const retryFailedSend = () => {
    if (!failedSend || submitRef.current || send.isPending) return;
    const { reason: _reason, ...vars } = failedSend;
    retryRef.current = vars;
    submitRef.current = true;
    setSendError("");
    send.mutate(vars);
  };

  /* ---- Whole-chat translation (Telegram Premium style) ----
     One tap translates every message in this conversation that
     still lacks a translation, and keeps the mode on for this
     conversation (persisted locally per conversation). Languages
     the user excluded in 设置 → 翻译 → 不翻译的语言 are skipped.
     When the conversation is mostly the other side's Vietnamese
     and whole-chat translation is off, a prompt bar offers it. */
  const [chatTranslate, setChatTranslate] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(`yl-chat-translate-${conversation.id}`) === "1";
    } catch {
      return false;
    }
  });
  const requestedTranslateIds = useRef<Set<number>>(new Set());
  const noTranslateLang = settings?.no_translate_lang ?? "none";
  const sourceOf = (m: Message) => m.source_lang ?? (m.sender === "me" ? "zh" : "vi");
  const excludedFor = (m: Message) => sourceOf(m) === noTranslateLang;
  const autoTranslation = useRef(false);
  const toggleChatTranslate = (v: boolean) => {
    setChatTranslate(v);
    try {
      window.localStorage.setItem(`yl-chat-translate-${conversation.id}`, v ? "1" : "0");
    } catch {
      /* preference is best-effort */
    }
  };
  const vietnameseCount = rows.filter((m) => sourceOf(m) === "vi").length;
  const foreignDominant =
    rows.length >= 3 && vietnameseCount / rows.length >= 0.6 && noTranslateLang !== "vi";
  const untranslatedCount = rows.filter((m) => !m.translation && !excludedFor(m)).length;

  /* ---- Send-with-preview （发送前翻译预览） ----
     The 译 toggle shows the draft's translation above the composer
     BEFORE anything is sent; 用译文发送 stores exactly the text the
     user just read (translation_override), so what they checked is
     what lands in the bubble. */
  const [previewOn, setPreviewOn] = useState(false);
  const [previewResult, setPreviewResult] = useState<{ text: string; source: "zh" | "vi"; translated: string } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const preview = previewResult?.text === draft.trim() && previewResult.source === draftLang
    ? previewResult.translated
    : "";
  useEffect(() => {
    const text = draft.trim();
    if (!previewOn || !text) {
      setPreviewResult(null);
      setPreviewBusy(false);
      return;
    }
    let active = true;
    setPreviewResult(null);
    setPreviewBusy(true);
    const timer = window.setTimeout(() => {
      void api.translateFast({
        text,
        from: draftLang,
        to: draftLang === "zh" ? "vi" : "zh",
        record: false,
      }).then((res) => {
        if (active) setPreviewResult({ text, source: draftLang, translated:
          res.translation.trim() !== text ? res.translation : "" });
      }).catch(() => {
        if (active) setPreviewResult(null);
      }).finally(() => {
        if (active) setPreviewBusy(false);
      });
    }, 400);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [previewOn, draft, draftLang]);

  // Save a correction on the message without adding a glossary entry.
  const [editMsg, setEditMsg] = useState<{ msg: Message; draft: string } | null>(null);
  const correct = useMutation({
    mutationFn: (vars: { msg: Message; translation: string }) =>
      api.correctMessage({ message_id: vars.msg.id, translation: vars.translation }),
    onSuccess: (_result, vars) => {
      const patch = (m: Message) => m.id === vars.msg.id
        ? { ...m, translation: vars.translation, corrected: true }
        : m;
      setOlder((previous) => previous.map(patch));
      qc.setQueryData<typeof messages.data>(["messages", conversation.id], (previous) =>
        previous && { ...previous, messages: previous.messages.map(patch) });
      qc.invalidateQueries({ queryKey: ["messages", conversation.id] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
      setEditMsg(null);
      notify(t("译文已更正"));
    },
    onError: () => notify(t("更正失败：译文没有存下，请检查网络后重试"), "error"),
  });

  const translateOne = useMutation({
    mutationFn: async (id: number) => {
      clearTranslationFailure(id);
      const res = await api.translateMessage({ message_id: id });
      const current = rows.find((m) => m.id === id);
      if (!res.translation || res.translation.trim() === current?.original.trim()) {
        throw new Error("No confirmed translation");
      }
      return res;
    },
    onSuccess: (res, id) => {
      const patch = (m: Message) => m.id === id ? { ...m, translation: res.translation } : m;
      setOlder((previous) => previous.map(patch));
      qc.setQueryData<typeof messages.data>(["messages", conversation.id], (previous) =>
        previous && { ...previous, messages: previous.messages.map(patch) });
      milestone();
      void qc.invalidateQueries({ queryKey: ["conversations"] });
    },
    onError: (_err, id) => markTranslationFailure(id),
  });
  const pendingTranslation = translateOne.isPending;
  useEffect(() => {
    if (pendingTranslation || autoTranslation.current) return;
    // Bound work to one request at a time. The auto preference applies
    // only to the newest incoming bubble, not to an old backlog.
    const candidates = chatTranslate ? [...rows].reverse()
      : settings?.auto_translate !== false ? rows.slice(-1).filter((m) => m.sender === "them") : [];
    const next = candidates.find((m) =>
      !m.translation && !excludedFor(m) && !requestedTranslateIds.current.has(m.id));
    if (!next) return;
    autoTranslation.current = true;
    requestedTranslateIds.current.add(next.id);
    void translateOne.mutateAsync(next.id).catch(() => {}).finally(() => {
      autoTranslation.current = false;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, chatTranslate, pendingTranslation, noTranslateLang, settings?.auto_translate]);

  const delConv = useMutation({
    mutationFn: () => api.deleteConversation({ id: conversation.id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["conversations"] });
      setConfirmDelete(false);
      notify(t("会话已删除"));
      onBack();
    },
    onError: () => notify(t("删除失败：会话还在，请检查网络后重试"), "error"),
  });

  const autoTranslate = settings?.auto_translate ?? true;

  const copyMessage = async (m: Message) => {
    const text = m.translation ? `${m.original}\n${m.translation}` : m.original;
    // Tick first, before the clipboard answers; revert only on refusal.
    setCopiedId(m.id);
    if (await copyText(text)) {
      setTimeout(() => setCopiedId(null), 1400);
    } else {
      setCopiedId(null);
      notify(t("复制失败：剪贴板不可用，请长按消息手动复制"), "error");
    }
  };

  return (
    <div
      ref={rootRef}
      className="vt-push-in absolute inset-0 z-30 flex flex-col"
      style={{ backgroundColor: "var(--chat-bg)" }}
      {...swipe}
    >
      {/* Header — flat bar, avatar + name + status line, call actions */}
      <header className="pt-safe shrink-0">
        <div
          className="vt-navbar flex items-center gap-1 px-2 pb-2"
        >
          <button
            type="button"
            aria-label={t("返回聊天列表")}
            onClick={closeAnimated}
            className="vt-hit flex h-10 w-10 items-center justify-center rounded-full text-[var(--accent)] active:bg-[var(--surface-3)]"
          >
            {I.chevL(24)}
          </button>
          <div ref={headAvRef} className="shrink-0">
            <Avatar name={conversation.contact_name} size={40} />
          </div>
          <div className="min-w-0 flex-1 px-1.5">
            <p
              ref={headTitleRef}
              className="truncate text-base leading-tight font-semibold text-[var(--text)]"
              style={{ transformOrigin: "0 50%" }}
            >
              {conversation.contact_name}
            </p>
            <p className="truncate text-sm leading-tight text-[var(--dim)]">
              {conversation.contact_note || t("中文 ⇄ 越南语 · 自动翻译")}
            </p>
          </div>
          <button
            type="button"
            aria-label={t("语音通话")}
            onClick={() => startCallGuarded("voice")}
            className="vt-hit flex h-10 w-10 items-center justify-center rounded-full text-[var(--accent)] active:bg-[var(--surface-3)]"
          >
            {I.phone(22)}
          </button>
          <button
            type="button"
            aria-label={t("视频通话")}
            onClick={() => startCallGuarded("video")}
            className="vt-hit flex h-10 w-10 items-center justify-center rounded-full text-[var(--accent)] active:bg-[var(--surface-3)]"
          >
            {I.video(22)}
          </button>
          <button
            type="button"
            aria-label={t("更多操作")}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const root = rootRef.current?.getBoundingClientRect();
              setMoreMenu({
                anchor: root
                  ? {
                      x: rect.left - root.left,
                      y: rect.top - root.top,
                      w: rect.width,
                      h: rect.height,
                    }
                  : { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
              });
            }}
            className="vt-hit flex h-10 w-10 items-center justify-center rounded-full text-[var(--accent)] active:bg-[var(--surface-3)]"
          >
            {I.more(22)}
          </button>
        </div>
        <div className="vt-hairline" />
      </header>

      {/* Whole-chat translation bar: one tap translates the whole
          conversation; a foreign-language-dominant conversation
          prompts for it instead of assuming. */}
      {rows.length > 0 && !manualContact ? (
        <div
          className="flex shrink-0 items-center gap-2 px-4 py-2"
          style={{
            background: "var(--navbar)",
            backdropFilter: "blur(24px) saturate(160%)",
            WebkitBackdropFilter: "blur(24px) saturate(160%)",
          }}
        >
          <span className="text-[var(--accent)]">{I.languages(16)}</span>
          <p className="min-w-0 flex-1 truncate text-sm text-[var(--dim)]">
            {chatTranslate
              ? untranslatedCount > 0
                ? t("整聊翻译已开启 · 正在补齐 {untranslatedCount} 条", {
                    untranslatedCount,
                  })
                : t("整聊翻译已开启 · 全部消息已附译文")
              : foreignDominant
                ? t("检测到本对话以越南语为主，开启整聊自动翻译？")
                : noTranslateLang === "vi"
                  ? t("越南语已在设置里设为不翻译")
                  : t("整聊翻译：一次给全部消息附上译文")}
          </p>
          <Toggle
            ariaLabel={t("整聊自动翻译")}
            on={chatTranslate}
            onChange={toggleChatTranslate}
          />
        </div>
      ) : null}

      {/* Messages — Telegram wallpaper field */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="h-full overflow-y-auto"
        >
          {manualContact ? (
            /* Manual contact: no friend relation exists, so nothing
               sent here can arrive. Intercept on open — explain and
               offer add-by-ID — instead of a room that silently
               drops messages. */
            <div className="vt-fade-in mx-auto mt-16 max-w-[320px] px-4 text-center">
              <div className="vt-bubble-them rounded-[24px] px-5 py-5">
                <span className="text-[var(--accent)]">{I.contacts(28)}</span>
                <p className="mt-2 text-lg font-semibold text-[var(--text)]">
                  {t("对方还不是越聊好友")}
                </p>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
                  {t("“{name}”是手动记进通讯录的联系人，没有越聊好友关系：消息发不出去，对方也接不到电话。先用对方的越聊 ID 添加好友。", {
                    name: conversation.contact_name,
                  })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (onGoAddFriend) onGoAddFriend();
                  else closeAnimated();
                }}
                className="btn-gloss lg-press mt-4 w-full rounded-2xl py-3.5 text-base font-semibold"
              >
                {t("用越聊 ID 添加好友")}
              </button>
              <button
                type="button"
                onClick={closeAnimated}
                className="lg-press mt-2.5 w-full rounded-2xl bg-[var(--surface-2)] py-3.5 text-base font-semibold text-[var(--text)]"
              >
                {t("返回")}
              </button>
            </div>
          ) : messages.isPending ? (
            <SkeletonRows count={4} />
          ) : messages.isError ? (
            <ErrorState
              message={t("消息加载失败：记录还在，只是暂时读不到，请检查网络后重试。")}
              onRetry={() => void messages.refetch()}
            />
          ) : rows.length === 0 ? (
            <div className="vt-fade-in mx-auto mt-10 max-w-[300px] px-4 text-center">
              {/* Same fill as the chat field; border + shadow carry it,
                  exactly like the other side's bubbles below. */}
              <div className="vt-bubble-them rounded-[24px] px-5 py-5">
                <span className="text-[var(--accent)]">{I.languages(28)}</span>
                <p className="mt-2 text-lg font-semibold text-[var(--text)]">
                  {t("双语对话，从这里开始")}
                </p>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
                  {t("以「我」发送时输入中文，气泡下方自动附越南语译文；切换到「对方」可把对方的越南语粘贴进来，附中文译文。")}
                </p>
              </div>
            </div>
          ) : (
            <ul className="vt-chat-rise flex flex-col px-4 pt-2 pb-3">
              {cursor != null ? (
                <li className="my-2 flex justify-center">
                  <button type="button" onClick={() => void loadOlder()} disabled={loadingOlder}
                    className="rounded-full px-3 py-2 text-sm text-[var(--accent)]">
                    {loadingOlder ? t("加载中…") : olderError ? t("重试") : t("加载更早消息")}
                  </button>
                </li>
              ) : null}

              {rows.map((m, i) => {
                const prev = rows[i - 1];
                const next = rows[i + 1];
                const newDay = !prev || !sameDay(prev.created_at, m.created_at);
                const gapFrom = (a: Message, b: Message) =>
                  new Date(b.created_at).getTime() -
                  new Date(a.created_at).getTime();
                const groupedPrev =
                  !!prev &&
                  !newDay &&
                  prev.sender === m.sender &&
                  gapFrom(prev, m) < GROUP_GAP_MS;
                const groupedNext =
                  !!next &&
                  sameDay(m.created_at, next.created_at) &&
                  next.sender === m.sender &&
                  gapFrom(m, next) < GROUP_GAP_MS;
                return (
                  <li
                    key={m.id}
                    className={`vt-msg-in ${
                      newDay
                        ? "mt-2 first:mt-0"
                        : groupedPrev
                          ? "mt-[3px]"
                          : "mt-2.5"
                    }`}
                  >
                    {newDay ? (
                      <div className="mt-1 mb-2.5 flex justify-center">
                        {/* iMessage day separator: quiet centred text */}
                        <span className="text-xs font-medium text-[var(--faint)]">
                          {fmtDatePill(m.created_at)}
                        </span>
                      </div>
                    ) : null}
                    <Bubble
                      message={m}
                      translationFailed={translationFailed.has(m.id)}
                      tail={!groupedNext}
                      copied={copiedId === m.id}
                      translating={
                        translateOne.isPending &&
                        translateOne.variables === m.id
                      }
                      onCopy={() => void copyMessage(m)}
                      onTranslate={() => translateOne.mutate(m.id)}
                      onEditTranslation={() => {
                              setEditMsg({ msg: m, draft: m.translation });
                      }}
                      onLongPress={(rect) => {
                        const root = rootRef.current?.getBoundingClientRect();
                        setMenu({
                          msg: m,
                          anchor: root
                            ? {
                                x: rect.left - root.left,
                                y: rect.top - root.top,
                                w: rect.width,
                                h: rect.height,
                              }
                            : { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
                        });
                      }}
                    />
                  </li>
                );
              })}
              {send.isPending ? (
                <li className="mt-2.5 flex justify-end" role="status">
                  <div className="vt-bubble-me max-w-[80%] rounded-[20px] rounded-br-[6px] px-3 pt-2 pb-1.5 text-white opacity-70">
                    <p className="text-base leading-relaxed whitespace-pre-wrap">{send.variables?.text ?? ""}</p>
                    <p className="mt-0.5 flex items-center justify-end gap-1 text-xs tabular-nums opacity-80">
                      {I.clock(11)} {t("发送中…")}
                    </p>
                  </div>
                </li>
              ) : null}
              {failedSend && !send.isPending ? (
                <li className="mt-2.5 flex justify-end">
                  <button
                    type="button"
                    onClick={retryFailedSend}
                    aria-label={t("重新发送未发送的消息")}
                    className="vt-bubble-me max-w-[80%] rounded-[20px] rounded-br-[6px] px-3 pt-2 pb-1.5 text-left text-white"
                  >
                    <p className="text-base leading-relaxed whitespace-pre-wrap">{failedSend.text}</p>
                    <p className="mt-0.5 flex items-center justify-end gap-1 text-xs tabular-nums opacity-90">
                      <span className="text-[#ff8a80]">{I.alert(12)}</span>
                      {t("未发送 · 点按重试")}
                    </p>
                  </button>
                </li>
              ) : null}
            </ul>
          )}
        </div>

        {/* Jump to latest — Telegram's floating down chevron */}
        {hasUnreadTail ? (
          <button type="button" onClick={jumpToBottom}
            className="absolute right-4 bottom-4 rounded-full bg-[var(--accent)] px-4 py-2 text-sm text-white">
            {t("有新消息")}
          </button>
        ) : showJump ? (
          <GlisseButton
            aria-label={t("回到最新消息")}
            onClick={jumpToBottom}
            icon={I.chevD(22)}
            className="vt-pop glisse-abs absolute right-4 bottom-4"
            style={{ width: 44, height: 44, borderRadius: 9999, color: "var(--dim)" }}
          />
        ) : null}
      </div>

      {/* Composer — solid bar, bordered pill field, round send button.
          Hidden for a manual contact: the intercept above owns the
          room, and there is nothing to type into. */}
      {manualContact ? null : (
      <div className="glass-bar shrink-0 border-t border-[var(--glass-rim)] pb-safe">
        <div className="flex items-center gap-2 px-3 pt-2">
          <div className="w-[168px]">
            <Segmented
              ariaLabel={t("输入语言")}
              value={draftLang}
              onChange={(v) => setDraftLang(v)}
              options={[
                { value: "zh", label: t("中文") },
                { value: "vi", label: t("越南语") },
              ]}
            />
          </div>
          <button
            type="button"
            aria-pressed={previewOn}
            aria-label={t("发送前翻译预览")}
            onClick={() => {
              vibrate(6);
              setPreviewOn((v) => !v);
            }}
            className={`lg-press flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
              previewOn
                ? "bg-[var(--accent)] text-white"
                : "bg-[var(--surface-2)] text-[var(--dim)]"
            }`}
          >
            {t("译")}
          </button>
          <span className="flex-1 text-right text-xs text-[var(--faint)]">
            {previewOn
              ? t("预览模式：先看译文再发送")
              : autoTranslate
                ? t("译文由 AI 生成")
                : t("自动翻译已关闭")}
          </span>
        </div>
        {previewOn && draft.trim() ? (
          <div className="mx-3 mt-2 rounded-2xl bg-[var(--surface-2)] px-3.5 py-2.5">
            <p className="text-xs font-medium text-[var(--faint)]">
              {t("{previewLabel} · 发送后气泡保留原文 + 此译文", {
                previewLabel: t(draftLang === "zh" ? "越南语预览" : "中文预览"),
              })}
            </p>
            <p className="mt-1 text-base leading-relaxed text-[var(--text)]">
              {previewBusy && !preview
                ? t("翻译中…")
                : preview || t("翻译失败，检查网络后重试")}
            </p>
            <div className="mt-2 flex justify-end">
              <button
                type="button"
                disabled={!preview || send.isPending}
                onClick={() => {
                  vibrate(8);
                  submitSend(preview);
                  setPreviewResult(null);
                }}
                className="lg-press rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-35"
              >
                {t("用此译文发送")}
              </button>
            </div>
          </div>
        ) : null}
        {sendError ? (
          <p role="alert" className="flex items-center gap-2 px-4 pt-1.5 text-sm text-[var(--red)]">
            <span className="min-w-0 flex-1">{sendError}</span>
            {failedSend ? (
              <button
                type="button"
                onClick={retryFailedSend}
                className="shrink-0 rounded-full bg-[var(--red)] px-3 py-1 text-xs font-semibold text-white"
              >
                {t("重试")}
              </button>
            ) : null}
          </p>
        ) : null}
        <div className="flex items-end gap-2 px-3 py-2">
          <textarea
            ref={textareaRef}
            aria-label={t(draftLang === "zh" ? "输入中文消息" : "输入越南语消息")}
            {...FIELDS.sendMessage.text}
            rows={1}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(e.target.scrollHeight, 110)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submitSend();
              }
            }}
            placeholder={
              draftLang === "zh" ? t("输入中文消息") : t("输入越南语消息")
            }
            className="vt-well max-h-[110px] min-h-[40px] flex-1 resize-none rounded-[20px] px-4 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
          />
          <button
            type="button"
            aria-label={t("发送消息")}
            disabled={!draft.trim() || send.isPending}
            onClick={() => {
              vibrate(8);
              submitSend();
            }}
            className="lg-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white disabled:opacity-35"
          >
            {I.send(19)}
          </button>
        </div>
      </div>
      )}

      <ConfirmSheet
        open={confirmDelete}
        title={t("删除与“{contact_name}”的会话？", {
          contact_name: conversation.contact_name,
        })}
        message={t("此操作会移除你列表中的会话，不会替对方删除。")}
        confirmLabel={t("删除会话")}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => delConv.mutate()}
      />

      {/* Correction editor: tap a translation, fix it, and the
          bubble re-renders with the correction + 已更正 marker. */}
      <Sheet
        open={editMsg !== null}
        onClose={() => setEditMsg(null)}
        title={t("修改译文")}
      >
        {editMsg ? (
          <div className="pb-4">
            <p className="text-sm text-[var(--dim)]">{t("原文")}</p>
            <p className="mt-1 text-base leading-relaxed text-[var(--text)]">
              {editMsg.msg.original}
            </p>
            <label htmlFor="edit-translation" className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
              {t("可在此更正译文")}
            </label>
            <textarea
              id="edit-translation"
              {...FIELDS.correctMessage.translation}
              rows={3}
              value={editMsg.draft}
              onChange={(e) =>
                setEditMsg((cur) => (cur ? { ...cur, draft: e.target.value } : cur))
              }
              className="vt-well w-full resize-none rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
              placeholder={t("输入更准确的译文…")}
            />
            <div className="mt-4 flex gap-2.5 pb-2">
              <button
                type="button"
                onClick={() => setEditMsg(null)}
                className="lg-press rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] px-6 py-3.5 text-base font-semibold text-[var(--text)]"
                style={{ borderWidth: "0.5px" }}
              >
                {t("取消")}
              </button>
              <button
                type="button"
                disabled={!editMsg.draft.trim() || correct.isPending}
                onClick={() =>
                  correct.mutate({
                    msg: editMsg.msg,
                    translation: editMsg.draft.trim(),
                  })
                }
                className="btn-gloss lg-press flex-1 rounded-2xl py-3.5 text-base font-semibold disabled:opacity-50"
              >
                {t("保存更正")}
              </button>
            </div>
          </div>
        ) : null}
      </Sheet>

      {/* Long-press menu (pattern f): grows out of the pressed
          bubble's corner, items stagger in 25ms apart. */}
      {menu ? (
        <AnchoredMenu
          anchor={menu.anchor}
          label={t("消息操作")}
          onClose={() => setMenu(null)}
        >
          <p className="line-clamp-2 px-4 pt-2 pb-1 text-sm text-[var(--dim)]">
            {menu.msg.original}
          </p>
          <button
            type="button"
            onClick={() => {
              void copyMessage(menu.msg);
              setMenu(null);
            }}
            className="vt-menu-item flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--text)] active:bg-[var(--surface-2)]"
            style={{ animationDelay: "0ms" }}
          >
            <span className="text-[var(--dim)]">{I.copy(19)}</span> {t("复制消息")}
          </button>
          {!menu.msg.translation ? (
            <button
              type="button"
              onClick={() => {
                translateOne.mutate(menu.msg.id);
                setMenu(null);
              }}
              className="vt-menu-item flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--text)] active:bg-[var(--surface-2)]"
              style={{ animationDelay: "25ms" }}
            >
              <span className="text-[var(--dim)]">{I.languages(19)}</span> {t("翻译这条消息")}
            </button>
          ) : (
            <button
              type="button"
              onClick={async () => {
                const txt = menu.msg.translation;
                setMenu(null);
                const ok = await copyText(txt);
                notify(
                  ok ? t("译文已复制") : t("复制失败：剪贴板不可用，请长按译文手动复制"),
                  ok ? "ok" : "error",
                );
              }}
              className="vt-menu-item flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--text)] active:bg-[var(--surface-2)]"
              style={{ animationDelay: "25ms" }}
            >
              <span className="text-[var(--dim)]">{I.languages(19)}</span> {t("只复制译文")}
            </button>
          )}
          {menu.msg.translation ? (
            <>
              <button
                type="button"
                onClick={() => {
                  const m = menu.msg;
                  setMenu(null);
                  setEditMsg({ msg: m, draft: m.translation });
                }}
                className="vt-menu-item flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--text)] active:bg-[var(--surface-2)]"
                style={{ animationDelay: "50ms" }}
              >
                <span className="text-[var(--dim)]">{I.pencil(19)}</span> {t("修改译文")}
              </button>

            </>
          ) : null}
        </AnchoredMenu>
      ) : null}

      {/* Header 更多 menu: the conversation's destructive action
          lives one deliberate tap away from the call buttons. */}
      {moreMenu ? (
        <AnchoredMenu
          anchor={moreMenu.anchor}
          label={t("会话操作")}
          onClose={() => setMoreMenu(null)}
        >
          <button
            type="button"
            onClick={() => {
              setMoreMenu(null);
              setConfirmDelete(true);
            }}
            className="vt-menu-item flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--red)] active:bg-[var(--surface-2)]"
            style={{ animationDelay: "0ms" }}
          >
            <span>{I.trash(19)}</span> {t("删除会话")}
          </button>
        </AnchoredMenu>
      ) : null}
    </div>
  );
}

function Bubble({
  message: m,
  translationFailed,
  tail,
  copied,
  translating,
  onCopy,
  onTranslate,
  onEditTranslation,
  onLongPress,
}: {
  message: Message;
  translationFailed: boolean;
  /* Last bubble of a same-sender group: gets the iMessage tail and the
     pinched bottom corner on the sender's side. */
  tail: boolean;
  copied: boolean;
  translating: boolean;
  onCopy: () => void;
  onTranslate: () => void;
  onEditTranslation: () => void;
  onLongPress: (rect: DOMRect) => void;
}) {
  const me = m.sender === "me";
  const pressTimer = useRef<number | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const cancelPress = () => {
    if (pressTimer.current !== null) {
      window.clearTimeout(pressTimer.current);
      pressTimer.current = null;
    }
  };
  return (
    <div
      className={`flex select-none ${me ? "justify-end" : "justify-start"}`}
      onPointerDown={() => {
        cancelPress();
        pressTimer.current = window.setTimeout(() => {
          pressTimer.current = null;
          vibrate(12);
          const rect = bubbleRef.current?.getBoundingClientRect();
          if (rect) onLongPress(rect);
        }, 480);
      }}
      onPointerUp={cancelPress}
      onPointerLeave={cancelPress}
      onPointerMove={cancelPress}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div
        ref={bubbleRef}
        className={`relative max-w-[80%] rounded-[20px] px-3 pt-2 pb-1.5 ${
          me
            ? `vt-bubble-me text-white ${tail ? "rounded-br-[5px]" : ""}`
            : `vt-bubble-them text-[var(--text)] ${tail ? "rounded-bl-[5px]" : ""}`
        }`}
      >
        {tail ? (
          <svg
            aria-hidden="true"
            viewBox="0 0 9 18"
            className={`absolute bottom-0 h-[18px] w-[9px] ${
              me ? "-right-[8px]" : "-left-[8px] -scale-x-100"
            }`}
            fill={me ? "var(--bubble-me)" : "var(--bubble-them)"}
            stroke={me ? "none" : "var(--bubble-border)"}
            strokeWidth={me ? 0 : 0.5}
          >
            <path d="M0 18V5.5C.8 11 3.4 15.4 9 18H0z" />
          </svg>
        ) : null}
        {/* Bilingual pair in the app-wide translation colours:
            original in --tr-orig, translation in --tr-text, on
            both sides. Own bubbles sit on the saturated blue
            fill — a dark surface — where theme.css lifts the
            same pair to its bright end; bubble fills unchanged. */}
        <p className="text-base leading-relaxed whitespace-pre-wrap text-[var(--tr-orig)]">{m.original}</p>
        {m.translation ? (
          <>
            {/* No divider line between original and translation:
                the pair separates by size (17/13), ink step
                (--tr-orig vs --tr-text) and this breathing gap —
                hierarchy by typography, not by a rule. */}
            <div className="mt-2" />
            {/* The translation itself is the edit entry: one tap
                opens the correction editor (the long-press menu
                carries the same action for discoverability). */}
            <button
              type="button"
              aria-label={t("修改译文")}
              onClick={onEditTranslation}
              className="block w-full text-left"
            >
              <span className="text-sm leading-relaxed whitespace-pre-wrap text-[var(--tr-text)]">
                {m.translation}
              </span>
              {m.corrected ? (
                <span
                  className={`mt-0.5 flex items-center gap-1 text-xs ${me ? "text-white/75" : "text-[var(--faint)]"}`}
                >
                  {I.pencil(11)} {t("已更正")}
                </span>
              ) : null}
            </button>
          </>
        ) : null}
        {/* A stored outgoing bubble is not a read receipt. */}
        <div className="mt-1 flex items-end gap-2">
          <div className="flex flex-1 items-center gap-3">
            {!m.translation ? (
              <button
                type="button"
                disabled={translating}
                onClick={onTranslate}
                className={`flex items-center gap-1 text-xs font-medium ${me ? "text-white/90" : "text-[var(--accent)]"}`}
              >
                {I.languages(13)} {translating ? t("翻译中…") : translationFailed ? t("重试翻译") : t("翻译")}
              </button>
            ) : null}
            <button
              type="button"
              aria-label={t("复制消息")}
              onClick={onCopy}
              className={`flex items-center gap-1 text-xs ${me ? "text-white/70" : "text-[var(--faint)]"}`}
            >
              {copied ? I.check(13) : I.copy(13)} {copied ? t("已复制") : t("复制")}
            </button>
          </div>
          <span
            className={`flex shrink-0 items-center gap-[3px] text-xs leading-none tabular-nums ${
              me ? "text-white/75" : "text-[var(--faint)]"
            }`}
          >
            {hhmm(m.created_at)}
            {me && m.read_at ? <span aria-label={t("对方已读")} title={t("对方已读")}>{I.checks(13)}</span>
              : me && m.delivered === true ? <span aria-label={t("已发送")} title={t("已发送")}>{I.check(13)}</span>
              : me && m.delivered === false ? <span className="text-[10px]">{t("仅自己可见")}</span> : null}
          </span>
        </div>
      </div>
    </div>
  );
}
