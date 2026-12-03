import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "./fields.generated";
import type { Actions } from "../../server/src/actions";
import { Button as GlisseButton } from "glisse";
import { api } from "./api";
import { ahaClaim } from "./aha";
import {
  AnchoredMenu,
  Avatar,
  ConfirmSheet,
  ErrorState,
  I,
  Segmented,
  Sheet,
  SkeletonRows,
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
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  if (d.getFullYear() === now.getFullYear())
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
}

function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const GROUP_GAP_MS = 5 * 60 * 1000;

export function ChatRoom({
  conversation,
  settings,
  origin,
  onBack,
  onCall,
  notify,
  celebrate,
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
}) {
  const qc = useQueryClient();
  const messages = useQuery({
    queryKey: ["messages", conversation.id],
    queryFn: () => api.listMessages({ conversation_id: conversation.id }),
  });
  const [draft, setDraft] = useState("");
  const [sender, setSender] = useState<"me" | "them">("me");
  // The sender the in-flight message was actually sent as. The
  // waiting bubble must wear THIS side, not the composer's current
  // toggle: flipping 我/对方 while a send is in flight used to move
  // the waiting bubble to the other side (and the other colour)
  // until the real message landed back on the side it was sent from.
  const [pendingSender, setPendingSender] = useState<"me" | "them">("me");
  const [sendError, setSendError] = useState("");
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
  const swipe = useSwipeBack(closeAnimated);
  // Telegram keeps your reading position when new messages arrive and
  // offers a jump-to-bottom button instead of yanking the scroll.
  const nearBottomRef = useRef(true);
  const rows = messages.data?.messages ?? [];

  useEffect(() => {
    const el = scrollRef.current;
    if (el && nearBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [rows.length, messages.isPending]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    nearBottomRef.current = dist < 120;
    setShowJump(dist > 240);
  };

  const jumpToBottom = () => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? "instant" : "smooth" });
  };

  const send = useMutation({
    mutationFn: async (vars: { text: string; override?: string }) =>
      await api.sendMessage({
        conversation_id: conversation.id,
        sender,
        text: vars.text,
        translation_override: vars.override,
      }),
    onSuccess: (res, vars) => {
      // Aha (07): the first message that ever comes back WITH a
      // translation is the moment the app proves itself. Judged
      // from the SERVER's message list, fetched fresh after this
      // row landed — never from the `rows` closure, which holds
      // whatever the query cache had when the send started and
      // races any refetch (a translation that landed in between
      // would be missed, or this one double-counted). "First"
      // means no OTHER row in the server list carries a
      // translation. Claimed once ever — the milestone toast
      // replaces nothing and interrupts nothing; it simply glows
      // once, in place.
      if (res.message.translation && celebrate) {
        const newId = res.message.id;
        void api
          .listMessages({ conversation_id: conversation.id })
          .then((r) => {
            const hadEarlier = r.messages.some(
              (m) => m.id !== newId && m.translation,
            );
            if (!hadEarlier && ahaClaim("translation")) {
              celebrate("已保存第一条双语消息");
            }
          })
          .catch(() => {});
      }
      const sentText = vars.text;
      // Clear only the text that was actually sent: anything typed
      // while the send was in flight is the next message's draft
      // and must survive (previously a successful send wiped it).
      setDraft((cur) => (cur.trim() === sentText ? "" : cur));
      setSendError("");
      // The composer grew with the draft; collapse it back to one row.
      if (textareaRef.current) textareaRef.current.style.height = "auto";
      nearBottomRef.current = true;
      qc.invalidateQueries({ queryKey: ["messages", conversation.id] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
    },
    onError: (e) => {
      // Same rule as the list error states: a server message in
      // Chinese is shown as-is; anything else (an English transport
      // error like "Failed to fetch") is replaced by the plain
      // retry wording instead of leaking implementation detail.
      // (The old branch blamed the translation service whenever
      // auto-translate was on — including plain network failures.)
      const raw = e instanceof Error ? e.message : "";
      setSendError(
        /[一-鿿]/.test(raw)
          ? raw
          : "发送失败：消息没有发出去，你的文字还在输入框里，检查网络后重试。",
      );
    },
  });

  const submitSend = (override?: string) => {
    const text = draft.trim();
    if (!text || send.isPending) return;
    setPendingSender(sender);
    send.mutate({ text, override });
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
  const excludedFor = (m: Message) =>
    (m.sender === "them" && noTranslateLang === "vi") ||
    (m.sender === "me" && noTranslateLang === "zh");
  useEffect(() => {
    if (!chatTranslate) return;
    for (const m of rows) {
      if (m.translation || excludedFor(m)) continue;
      if (requestedTranslateIds.current.has(m.id)) continue;
      requestedTranslateIds.current.add(m.id);
      translateOne.mutate(m.id);
    }
    // translateOne is a stable mutation object; rows drive this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatTranslate, rows]);
  const toggleChatTranslate = (v: boolean) => {
    setChatTranslate(v);
    try {
      window.localStorage.setItem(`yl-chat-translate-${conversation.id}`, v ? "1" : "0");
    } catch {
      /* preference is best-effort */
    }
    vibrate(6);
  };
  const themCount = rows.filter((m) => m.sender === "them").length;
  const foreignDominant =
    rows.length >= 3 && themCount / rows.length >= 0.6 && noTranslateLang !== "vi";
  const untranslatedCount = rows.filter((m) => !m.translation && !excludedFor(m)).length;

  /* ---- Send-with-preview （发送前翻译预览） ----
     The 译 toggle shows the draft's translation above the composer
     BEFORE anything is sent; 用译文发送 stores exactly the text the
     user just read (translation_override), so what they checked is
     what lands in the bubble. */
  const [previewOn, setPreviewOn] = useState(false);
  const [preview, setPreview] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  useEffect(() => {
    if (!previewOn) {
      setPreview("");
      return;
    }
    const text = draft.trim();
    if (!text) {
      setPreview("");
      return;
    }
    setPreviewBusy(true);
    const t = setTimeout(() => {
      void api
        .translateFast({
          text,
          from: sender === "me" ? "zh" : "vi",
          to: sender === "me" ? "vi" : "zh",
          record: false,
        })
        .then((res) => setPreview(res.translation))
        .catch(() => setPreview(""))
        .finally(() => setPreviewBusy(false));
    }, 400);
    return () => clearTimeout(t);
  }, [previewOn, draft, sender]);

  /* ---- Tap-to-correct a translation （字幕/译文可点可改） ----
     Tapping a bubble's translation opens the editor; saving writes
     the correction back (bubble gains a 已更正 marker) and, by
     default, files the corrected pair into the personal glossary
     so the same term translates right next time. */
  const [editMsg, setEditMsg] = useState<{ msg: Message; draft: string } | null>(null);
  const [editToGlossary, setEditToGlossary] = useState(true);
  const correct = useMutation({
    mutationFn: async (vars: { msg: Message; translation: string; toGlossary: boolean }) => {
      await api.correctMessage({ message_id: vars.msg.id, translation: vars.translation });
      if (vars.toGlossary) {
        const pair =
          vars.msg.sender === "me"
            ? { zh: vars.msg.original, vi: vars.translation }
            : { zh: vars.translation, vi: vars.msg.original };
        await api.addGlossaryTerm(pair).catch(() => {});
      }
    },
    onSuccess: (_res, vars) => {
      qc.invalidateQueries({ queryKey: ["messages", conversation.id] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
      qc.invalidateQueries({ queryKey: ["glossary"] });
      setEditMsg(null);
      notify(vars.toGlossary ? "译文已更正，并记入我的词库" : "译文已更正");
    },
    onError: () => notify("更正失败：译文没有存下，请检查网络后重试", "error"),
  });
  const addToGlossary = useMutation({
    mutationFn: async (m: Message) =>
      await api.addGlossaryTerm(
        m.sender === "me"
          ? { zh: m.original, vi: m.translation }
          : { zh: m.translation, vi: m.original },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["glossary"] });
      notify("已加入我的词库");
    },
    onError: () => notify("加入词库失败，请检查网络后重试", "error"),
  });

  const translateOne = useMutation({
    mutationFn: (id: number) => api.translateMessage({ message_id: id }),
    onSuccess: (res, id) => {
      // Same first-translation milestone as the send path: an
      // on-demand 翻译 that lands as the conversation's first-ever
      // translation counts exactly the same — and is judged the
      // same way, from a fresh server list rather than the `rows`
      // closure (see the send path above for the race).
      if (res.translation && celebrate) {
        void api
          .listMessages({ conversation_id: conversation.id })
          .then((r) => {
            const hadEarlier = r.messages.some(
              (m) => m.id !== id && m.translation,
            );
            if (!hadEarlier && ahaClaim("translation")) {
              celebrate("这条消息已附上译文");
            }
          })
          .catch(() => {});
      }
      qc.invalidateQueries({ queryKey: ["messages", conversation.id] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
    },
    onError: () => notify("翻译失败：翻译服务暂时不可用，请稍后长按这条消息重新翻译", "error"),
  });

  const delConv = useMutation({
    mutationFn: () => api.deleteConversation({ id: conversation.id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["conversations"] });
      setConfirmDelete(false);
      notify("会话已删除");
      onBack();
    },
    onError: () => notify("删除失败：会话还在，请检查网络后重试", "error"),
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
      notify("复制失败：剪贴板不可用，请长按消息手动复制", "error");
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
          style={{
            background: "var(--navbar)",
            backdropFilter: "blur(24px) saturate(160%) brightness(1.05)",
            WebkitBackdropFilter: "blur(24px) saturate(160%) brightness(1.05)",
          }}
        >
          <button
            type="button"
            aria-label="返回聊天列表"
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
              {conversation.contact_note || "中文 ⇄ 越南语 · 自动翻译"}
            </p>
          </div>
          <button
            type="button"
            aria-label="语音通话"
            onClick={() => {
              const el = headAvRef.current;
              const r = el?.getBoundingClientRect();
              onCall(
                "voice",
                r
                  ? { cx: r.left + r.width / 2, cy: r.top + r.height / 2, size: r.width }
                  : undefined,
              );
            }}
            className="vt-hit flex h-10 w-10 items-center justify-center rounded-full text-[var(--accent)] active:bg-[var(--surface-3)]"
          >
            {I.phone(22)}
          </button>
          <button
            type="button"
            aria-label="视频通话"
            onClick={() => {
              const el = headAvRef.current;
              const r = el?.getBoundingClientRect();
              onCall(
                "video",
                r
                  ? { cx: r.left + r.width / 2, cy: r.top + r.height / 2, size: r.width }
                  : undefined,
              );
            }}
            className="vt-hit flex h-10 w-10 items-center justify-center rounded-full text-[var(--accent)] active:bg-[var(--surface-3)]"
          >
            {I.video(22)}
          </button>
          <button
            type="button"
            aria-label="更多操作"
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
      {rows.length > 0 ? (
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
                ? `整聊翻译已开启 · 正在补齐 ${untranslatedCount} 条`
                : "整聊翻译已开启 · 全部消息已附译文"
              : foreignDominant
                ? "检测到本对话以越南语为主，开启整聊自动翻译？"
                : noTranslateLang === "vi"
                  ? "越南语已在设置里设为不翻译"
                  : "整聊翻译：一次给全部消息附上译文"}
          </p>
          <button
            type="button"
            role="switch"
            aria-checked={chatTranslate}
            aria-label="整聊自动翻译"
            onClick={() => toggleChatTranslate(!chatTranslate)}
            className={`lg-press shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium ${
              chatTranslate
                ? "bg-[var(--surface-2)] text-[var(--dim)]"
                : "bg-[var(--accent)] text-white"
            }`}
          >
            {chatTranslate ? "关闭" : "开启"}
          </button>
        </div>
      ) : null}

      {messages.isError && messages.data ? (
        <div className="flex shrink-0 items-center justify-between gap-2 bg-[var(--surface-2)] px-4 text-sm text-[var(--dim)]">
          <p role="status" className="min-w-0">暂未同步新消息，仍可阅读已加载内容。</p>
          <button type="button" onClick={() => void messages.refetch()} className="min-h-11 shrink-0 px-2 font-medium text-[var(--accent)]">
            重试
          </button>
        </div>
      ) : null}

      {/* Keep the scroll container mounted across refreshes. */}
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="h-full overflow-y-auto"
        >
          {messages.isPending ? (
            <SkeletonRows count={4} />
          ) : messages.isError && !messages.data ? (
            <ErrorState
              message="消息加载失败：记录还在，只是暂时读不到，请检查网络后重试。"
              onRetry={() => void messages.refetch()}
            />
          ) : rows.length === 0 ? (
            <div className="vt-fade-in mx-auto mt-10 max-w-[300px] px-4 text-center">
              {/* Same fill as the chat field; border + shadow carry it,
                  exactly like the other side's bubbles below. */}
              <div className="vt-bubble-them rounded-[24px] px-5 py-5">
                <span className="text-[var(--accent)]">{I.languages(28)}</span>
                <p className="mt-2 text-lg font-semibold text-[var(--text)]">
                  双语对话，从这里开始
                </p>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
                  以「我」发送时输入中文，气泡下方自动附越南语译文；切换到「对方」可把对方的越南语粘贴进来，附中文译文。
                </p>
              </div>
            </div>
          ) : (
            <ul className="vt-chat-rise flex flex-col px-4 pt-2 pb-3">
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
                      readReceipts={settings?.read_receipts ?? true}
                      tail={!groupedNext}
                      copied={copiedId === m.id}
                      translating={
                        translateOne.isPending &&
                        translateOne.variables === m.id
                      }
                      onCopy={() => void copyMessage(m)}
                      onTranslate={() => translateOne.mutate(m.id)}
                      onEditTranslation={() => {
                        setEditToGlossary(true);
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
                <li
                  className={`mt-2.5 flex ${pendingSender === "me" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[80%] rounded-[20px] px-3 pt-2 pb-1.5 ${
                      pendingSender === "me"
                        ? "vt-bubble-me rounded-br-[6px] text-white opacity-70"
                        : "vt-bubble-them rounded-bl-[6px] text-[var(--text)] opacity-70"
                    }`}
                  >
                    <p dir="auto" className="whitespace-pre-wrap [overflow-wrap:anywhere] text-base leading-relaxed">{send.variables?.text ?? ""}</p>
                    <p className="mt-0.5 flex items-center justify-end gap-1 text-xs tabular-nums opacity-80">
                      {I.clock(11)} {autoTranslate ? "翻译中…" : "发送中…"}
                    </p>
                  </div>
                </li>
              ) : null}
            </ul>
          )}
        </div>

        {/* Jump to latest — Telegram's floating down chevron */}
        {showJump ? (
          <GlisseButton
            aria-label="回到最新消息"
            onClick={jumpToBottom}
            icon={I.chevD(22)}
            className="vt-pop glisse-abs absolute right-4 bottom-4"
            style={{ width: 44, height: 44, borderRadius: 9999, color: "var(--dim)" }}
          />
        ) : null}
      </div>

      {/* Composer — solid bar, bordered pill field, round send button */}
      <div className="glass-bar shrink-0 border-t border-[var(--glass-rim)] pb-safe">
        <div className="flex items-center gap-2 px-3 pt-2">
          <div className="w-[168px]">
            <Segmented
              ariaLabel="消息发送方"
              value={sender}
              onChange={(v) => setSender(v)}
              options={[
                { value: "me", label: "我 · 中文" },
                { value: "them", label: "对方 · 越语" },
              ]}
            />
          </div>
          <button
            type="button"
            aria-pressed={previewOn}
            aria-label="发送前翻译预览"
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
            译
          </button>
          <span className="flex-1 text-right text-xs text-[var(--faint)]">
            {previewOn
              ? "预览模式：先看译文再发送"
              : autoTranslate
                ? "译文由 AI 生成"
                : "自动翻译已关闭"}
          </span>
        </div>
        {previewOn && draft.trim() ? (
          <div className="mx-3 mt-2 rounded-2xl bg-[var(--surface-2)] px-3.5 py-2.5">
            <p className="text-xs font-medium text-[var(--faint)]">
              {sender === "me" ? "越南语预览" : "中文预览"} · 发送后气泡保留原文 + 此译文
            </p>
            <p className="mt-1 text-base leading-relaxed text-[var(--text)]">
              {previewBusy && !preview
                ? "翻译中…"
                : preview || "翻译失败，检查网络后重试"}
            </p>
            <div className="mt-2 flex justify-end">
              <button
                type="button"
                disabled={!preview || send.isPending}
                onClick={() => {
                  vibrate(8);
                  submitSend(preview);
                  setPreview("");
                }}
                className="lg-press rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-medium text-white disabled:opacity-35"
              >
                用此译文发送
              </button>
            </div>
          </div>
        ) : null}
        {sendError ? (
          <p role="alert" className="px-4 pt-1.5 text-sm text-[var(--red)]">
            {sendError}
          </p>
        ) : null}
        <div className="flex items-end gap-2 px-3 py-2">
          <textarea
            ref={textareaRef}
            aria-label={sender === "me" ? "输入中文消息" : "输入对方的越南语消息"}
            {...FIELDS.sendMessage.text}
            rows={1}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = `${Math.min(e.target.scrollHeight, 110)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                submitSend();
              }
            }}
            placeholder={
              sender === "me"
                ? "输入中文，自动翻译成越南语…"
                : "Dán tiếng Việt của đối phương…"
            }
            className="vt-well max-h-[110px] min-h-[40px] flex-1 resize-none rounded-[20px] px-4 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
          />
          <button
            type="button"
            aria-label="发送消息"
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

      <ConfirmSheet
        open={confirmDelete}
        title={`删除与“${conversation.contact_name}”的会话？`}
        message="会话中的全部消息会一并删除，无法撤销。"
        confirmLabel="删除会话"
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => delConv.mutate()}
      />

      {/* Correction editor: tap a translation, fix it, and the
          bubble re-renders with the correction + 已更正 marker;
          the pair is filed into 我的词库 unless unchecked. */}
      <Sheet
        open={editMsg !== null}
        onClose={() => setEditMsg(null)}
        title="修改译文"
      >
        {editMsg ? (
          <div className="pb-4">
            <p className="text-sm text-[var(--dim)]">原文</p>
            <p className="mt-1 text-base leading-relaxed text-[var(--text)]">
              {editMsg.msg.original}
            </p>
            <label htmlFor="edit-translation" className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
              译文（点保存后对方看到的就是这一版）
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
              placeholder="输入更准确的译文…"
            />
            <button
              type="button"
              role="checkbox"
              aria-checked={editToGlossary}
              onClick={() => setEditToGlossary((v) => !v)}
              className="mt-3 flex items-center gap-2 text-sm text-[var(--dim)]"
            >
              <span
                className={`flex h-5 w-5 items-center justify-center rounded-md ${
                  editToGlossary
                    ? "bg-[var(--accent)] text-white"
                    : "border border-[var(--card-border)] bg-[var(--surface)]"
                }`}
                style={{ borderWidth: "0.5px" }}
              >
                {editToGlossary ? I.check(13) : null}
              </span>
              同时记入我的词库（下次自动用这个译法）
            </button>
            <div className="mt-4 flex gap-2.5 pb-2">
              <button
                type="button"
                onClick={() => setEditMsg(null)}
                className="lg-press rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] px-6 py-3.5 text-base font-semibold text-[var(--text)]"
                style={{ borderWidth: "0.5px" }}
              >
                取消
              </button>
              <button
                type="button"
                disabled={!editMsg.draft.trim() || correct.isPending}
                onClick={() =>
                  correct.mutate({
                    msg: editMsg.msg,
                    translation: editMsg.draft.trim(),
                    toGlossary: editToGlossary,
                  })
                }
                className="btn-gloss lg-press flex-1 rounded-2xl py-3.5 text-base font-semibold disabled:opacity-50"
              >
                保存更正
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
          label="消息操作"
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
            <span className="text-[var(--dim)]">{I.copy(19)}</span> 复制消息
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
              <span className="text-[var(--dim)]">{I.languages(19)}</span> 翻译这条消息
            </button>
          ) : (
            <button
              type="button"
              onClick={async () => {
                const t = menu.msg.translation;
                setMenu(null);
                const ok = await copyText(t);
                notify(
                  ok ? "译文已复制" : "复制失败：剪贴板不可用，请长按译文手动复制",
                  ok ? "ok" : "error",
                );
              }}
              className="vt-menu-item flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--text)] active:bg-[var(--surface-2)]"
              style={{ animationDelay: "25ms" }}
            >
              <span className="text-[var(--dim)]">{I.languages(19)}</span> 只复制译文
            </button>
          )}
          {menu.msg.translation ? (
            <>
              <button
                type="button"
                onClick={() => {
                  const m = menu.msg;
                  setMenu(null);
                  setEditToGlossary(true);
                  setEditMsg({ msg: m, draft: m.translation });
                }}
                className="vt-menu-item flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--text)] active:bg-[var(--surface-2)]"
                style={{ animationDelay: "50ms" }}
              >
                <span className="text-[var(--dim)]">{I.pencil(19)}</span> 修改译文
              </button>
              <button
                type="button"
                onClick={() => {
                  const m = menu.msg;
                  setMenu(null);
                  addToGlossary.mutate(m);
                }}
                className="vt-menu-item flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--text)] active:bg-[var(--surface-2)]"
                style={{ animationDelay: "75ms" }}
              >
                <span className="text-[var(--dim)]">{I.book(19)}</span> 加入词库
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
          label="会话操作"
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
            <span>{I.trash(19)}</span> 删除会话
          </button>
        </AnchoredMenu>
      ) : null}
    </div>
  );
}

function Bubble({
  message: m,
  readReceipts,
  tail,
  copied,
  translating,
  onCopy,
  onTranslate,
  onEditTranslation,
  onLongPress,
}: {
  message: Message;
  /* 隐私 → 已读回执: off hides the double-check on own messages. */
  readReceipts: boolean;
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
        <p dir="auto" className="text-base leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-[var(--tr-orig)]">{m.original}</p>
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
              aria-label="修改译文"
              onClick={onEditTranslation}
              className="block w-full text-left"
            >
              <span dir="auto" lang={m.corrected ? undefined : me ? "vi" : "zh"} className="block text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-[var(--tr-text)]">
                {m.translation}
              </span>
              {m.corrected ? (
                <span
                  className={`mt-0.5 flex items-center gap-1 text-xs ${me ? "text-white/75" : "text-[var(--faint)]"}`}
                >
                  {I.pencil(11)} 已更正
                </span>
              ) : null}
            </button>
          </>
        ) : null}
        {/* Footer: quiet actions on the left, Telegram's time (+ double
            check on own messages) tucked into the bottom-right corner */}
        <div className="mt-1 flex items-end gap-2">
          <div className="flex flex-1 items-center gap-3">
            {!m.translation ? (
              <button
                type="button"
                disabled={translating}
                onClick={onTranslate}
                className={`flex items-center gap-1 text-xs font-medium ${me ? "text-white/90" : "text-[var(--accent)]"}`}
              >
                {I.languages(13)} {translating ? "翻译中…" : "翻译"}
              </button>
            ) : null}
            <button
              type="button"
              aria-label="复制消息"
              onClick={onCopy}
              className={`flex items-center gap-1 text-xs ${me ? "text-white/70" : "text-[var(--faint)]"}`}
            >
              {copied ? I.check(13) : I.copy(13)} {copied ? "已复制" : "复制"}
            </button>
          </div>
          <span
            className={`flex shrink-0 items-center gap-[3px] text-xs leading-none tabular-nums ${
              me ? "text-white/75" : "text-[var(--faint)]"
            }`}
          >
            {hhmm(m.created_at)}
            {me && readReceipts ? I.checks(15) : null}
          </span>
        </div>
      </div>
    </div>
  );
}
