import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { actionFields } from "./fields.generated" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { t } from "./i18n";
import {
  I,
  reducedMotion,
  useSwipeBack,
  vibrate,
  type MorphOrigin,
} from "./ui";

/* Card expansion (pattern: entry card grows into its page). The
   page scales out of the tapped entry card's exact position — the
   transform origin is pinned to the card's centre — while the
   page's own content fades in only once the expansion is mostly
   done (.vt-content-late / .vt-head-late delays). Closing shrinks
   the page back into the same point before unmounting. */
function useMorphPage(origin: MorphOrigin | null | undefined, onBack: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !origin || reducedMotion()) return;
    const r = el.getBoundingClientRect();
    el.style.transformOrigin = `${origin.cx - r.left}px ${origin.cy - r.top}px`;
    const anim = el.animate(
      [
        { transform: "scale(0.7)", opacity: "0.3" },
        { transform: "scale(1)", opacity: "1" },
      ],
      { duration: 580, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
    );
    return () => anim.cancel();
    // Mount only: origin is the entry-card tap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const requestClose = () => {
    if (closingRef.current) return;
    closingRef.current = true;
    const el = ref.current;
    if (!el || !origin || reducedMotion()) {
      onBack();
      return;
    }
    el.animate(
      [
        { transform: "scale(1)", opacity: "1" },
        { transform: "scale(0.7)", opacity: "0" },
      ],
      { duration: 340, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" },
    );
    window.setTimeout(onBack, 330);
  };
  return { ref, requestClose };
}

const FIELDS = actionFields<typeof Actions>();

/* Push-page header for the AI 助手 full-screen page: same geometry
   as the settings PushHeader — back button, centred title,
   hairline under a translucent bar. */
function ToolHeader({
  title,
  right,
  onBack,
}: {
  title: string;
  right?: React.ReactNode;
  onBack: () => void;
}) {
  return (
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
          aria-label={t("返回")}
          onClick={onBack}
          className="vt-hit flex h-10 w-10 items-center justify-center rounded-full text-[var(--accent)] active:bg-[var(--surface-3)]"
        >
          {I.chevL(24)}
        </button>
        <h1 className="flex-1 text-center text-base font-semibold text-[var(--text)]">
          {title}
        </h1>
        <span className="flex min-w-10 items-center justify-center">{right}</span>
      </div>
      <div className="vt-hairline" />
    </header>
  );
}

/* ================= AI 助手 =================
   Minimal streaming-style chat with the real AI assistant action.
   Replies are revealed progressively on the client once the action
   returns, so long answers read as a stream instead of a block. */

interface ChatMsg {
  id: number;
  role: "user" | "assistant";
  content: string;
}

const SUGGESTIONS = [
  "「这个多少钱」用越南语怎么说？",
  "帮我把「货明天到」礼貌地翻译成越南语",
  "和越南客户谈价格要注意什么？",
];

export function AssistantPage({
  onBack,
  notify,
  origin,
}: {
  onBack: () => void;
  notify: (m: string, tone?: "ok" | "error") => void;
  origin?: MorphOrigin | null;
}) {
  const { ref: morphRef, requestClose } = useMorphPage(origin, onBack);
  const swipe = useSwipeBack(requestClose);
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);
  const [draft, setDraft] = useState("");
  const [waiting, setWaiting] = useState(false);
  // True while a reply is still being revealed character by
  // character. Sending in that window used to hand the assistant a
  // half-revealed reply as its history AND orphan the reveal timer
  // (the ref was overwritten, so the first interval was never
  // cleared) — the composer stays closed until the reveal lands.
  const [revealing, setRevealing] = useState(false);
  // A failed send keeps its question (and the history it was sent
  // with) here so an in-place 重新发送 row can retry the exact same
  // ask. It is UI state only — never added to msgs, so it never
  // enters the history sent to the assistant.
  const [failed, setFailed] = useState<{ text: string; history: ChatMsg[] } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const revealRef = useRef<number | null>(null);
  const idRef = useRef(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs, waiting]);

  useEffect(
    () => () => {
      if (revealRef.current) window.clearInterval(revealRef.current);
    },
    [],
  );

  const ask = useMutation({
    mutationFn: async (payload: { text: string; history: ChatMsg[] }) =>
      await api.askAssistant({
        message: payload.text,
        history: payload.history.slice(-10).map((h) => ({
          role: h.role,
          content: h.content,
        })),
      }),
    onSuccess: (res) => {
      const full = res.reply;
      const id = ++idRef.current;
      setMsgs((m) => [...m, { id, role: "assistant", content: "" }]);
      setWaiting(false);
      if (revealRef.current) window.clearInterval(revealRef.current);
      setRevealing(true);
      let shown = 0;
      revealRef.current = window.setInterval(() => {
        shown = Math.min(full.length, shown + 6);
        const slice = full.slice(0, shown);
        setMsgs((m) => m.map((x) => (x.id === id ? { ...x, content: slice } : x)));
        if (shown >= full.length && revealRef.current) {
          window.clearInterval(revealRef.current);
          revealRef.current = null;
          setRevealing(false);
        }
      }, 18);
    },
    onError: (_e, vars) => {
      setWaiting(false);
      setFailed({ text: vars.text, history: vars.history });
      notify(t("助手暂时不可用：服务没有回应，请检查网络后重新发送"), "error");
    },
  });

  const send = (raw?: string) => {
    const text = (raw ?? draft).trim();
    if (!text || ask.isPending || waiting || revealing) return;
    vibrate(8);
    const history = msgs;
    setMsgs((m) => [...m, { id: ++idRef.current, role: "user", content: text }]);
    setDraft("");
    setFailed(null);
    setWaiting(true);
    ask.mutate({ text, history });
  };

  // Retry the failed ask in place: the question bubble is already
  // in the list, so only the request is re-issued — no duplicate
  // bubble, and the error row clears the moment the retry starts.
  const resend = () => {
    if (!failed || ask.isPending || waiting || revealing) return;
    const { text, history } = failed;
    vibrate(8);
    setFailed(null);
    setWaiting(true);
    ask.mutate({ text, history });
  };

  return (
    <div
      ref={morphRef}
      className="absolute inset-0 z-30 flex flex-col"
      style={{ background: "var(--chat-bg)" }}
      {...swipe}
    >
      <ToolHeader title={t("AI 助手")} onBack={requestClose} />

      <div ref={scrollRef} className="vt-content-late min-h-0 flex-1 overflow-y-auto px-4 pt-3 pb-2">
        {msgs.length === 0 && !waiting ? (
          <div className="vt-fade-in px-2 pt-10 text-center">
            <span className="tint-lavender inline-flex h-14 w-14 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
              {I.sparkle(28)}
            </span>
            <p className="mt-3 text-lg font-semibold text-[var(--text)]">{t("中越沟通，随时问我")}</p>
            <p className="mx-auto mt-1 max-w-[280px] text-sm leading-relaxed text-[var(--dim)]">
              {t("越南语怎么说、这句话怎么翻译、和越南伙伴沟通的习惯，都可以问。")}
            </p>
            <div className="mt-5 flex flex-col items-center gap-2">
              {SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send(s)}
                  className="lg-press vt-card tint-pink max-w-full rounded-full bg-[var(--surface)] px-4 py-2.5 text-sm text-[var(--text)]"
                >
                  {/* The chip label follows the UI language; the
                      question sent stays the Chinese original — the
                      assistant is asked how to say it in Vietnamese. */}
                  {t(s)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <ul className="flex flex-col">
            {msgs.map((m) =>
              m.role === "user" ? (
                <li key={m.id} className="vt-msg-in mt-2.5 flex justify-end">
                  <div className="vt-bubble-me max-w-[82%] rounded-[20px] rounded-br-[6px] px-3.5 py-2.5 text-white">
                    <p className="text-base leading-relaxed whitespace-pre-wrap">{m.content}</p>
                  </div>
                </li>
              ) : (
                <li key={m.id} className="vt-msg-in mt-2.5 flex justify-start">
                  <div className="vt-bubble-them max-w-[82%] rounded-[20px] rounded-bl-[6px] px-3.5 py-2.5 text-[var(--text)]">
                    <p className="text-base leading-relaxed whitespace-pre-wrap">
                      {m.content}
                      {m.content === "" ? "…" : null}
                    </p>
                  </div>
                </li>
              ),
            )}
            {failed && !waiting ? (
              <li className="mt-2.5 flex justify-start">
                <div className="flex max-w-[82%] items-center gap-2 rounded-[20px] rounded-bl-[6px] bg-[var(--red)]/10 px-3.5 py-2.5 text-sm text-[var(--red)]">
                  <span className="shrink-0">{I.alert(15)}</span>
                  <span>{t("发送失败，助手没有回应")}</span>
                  <button
                    type="button"
                    onClick={resend}
                    className="shrink-0 font-semibold text-[var(--accent)]"
                  >
                    {t("重新发送")}
                  </button>
                </div>
              </li>
            ) : null}
            {waiting ? (
              <li className="mt-2.5 flex justify-start" aria-label={t("助手正在输入")}>
                <div className="vt-bubble-them flex items-center gap-1.5 rounded-[20px] rounded-bl-[6px] px-4 py-3.5">
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className="vt-dot h-[7px] w-[7px] rounded-full bg-[var(--dim)]"
                      style={{ animationDelay: `${i * 160}ms` }}
                    />
                  ))}
                </div>
              </li>
            ) : null}
          </ul>
        )}
      </div>

      <div className="glass-bar vt-content-late shrink-0 border-t border-[var(--glass-rim)] pb-safe">
        <div className="flex items-end gap-2 px-3 py-2">
          <input
            aria-label={t("向 AI 助手提问")}
            {...FIELDS.askAssistant.message}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={t("问问越南语、翻译或沟通习惯…")}
            className="vt-well min-h-[44px] min-w-0 flex-1 rounded-[20px] px-4 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
          />
          <button
            type="button"
            aria-label={t("发送问题")}
            disabled={!draft.trim() || ask.isPending || waiting || revealing}
            onClick={() => send()}
            className="lg-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white disabled:opacity-35"
          >
            {I.send(19)}
          </button>
        </div>
      </div>
    </div>
  );
}
