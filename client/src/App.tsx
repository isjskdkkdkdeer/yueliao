import { lazy, useEffect, useRef, useState, type ComponentProps } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Glass } from "glisse";
import { LiquidDock } from "./LiquidDock";
import { setFailureNoticeText } from "./rpc";
import { api } from "./api";
import { useFriendRequests } from "./friend-requests";
import {
  getUiLangPref,
  resolveUiLang,
  seedUiLangPref,
  setCurrentUiLang,
  t,
  useUiLang,
} from "./i18n";
import { I, vibrate, type Conversation, type MorphOrigin } from "./ui";
import { CallsPage, ChatsPage, ContactsPage, refreshConversationReadMark, totalUnread, type Nav } from "./pages";
import { PreCallCheck } from "./precall";
import {
  clearTelegramCallbackFromUrl,
  completeTelegramLogin,
  readTelegramCallback,
  type TelegramCallbackParams,
} from "./telegram";
import { mapAuthError } from "./authErrors";
import { getSessionToken } from "./session";
import { DeferredView, ViewLoading } from "./DeferredView";

const LazyCallScreen = lazy(() => import("./CallScreen").then(mod => ({ default: mod.CallScreen })));
const LazyIncomingCallScreen = lazy(() => import("./CallScreen").then(mod => ({ default: mod.IncomingCallScreen })));
const CallScreen = (props: ComponentProps<typeof LazyCallScreen>) => (
  <DeferredView overlay><LazyCallScreen {...props} /></DeferredView>
);
const IncomingCallScreen = (props: ComponentProps<typeof LazyIncomingCallScreen>) => (
  <DeferredView overlay><LazyIncomingCallScreen {...props} /></DeferredView>
);
const ChatRoom = lazy(() => import("./ChatRoom").then(mod => ({ default: mod.ChatRoom })));
const AssistantPage = lazy(() => import("./ai").then(mod => ({ default: mod.AssistantPage })));
const WelcomePage = lazy(() => import("./WelcomePage").then(mod => ({ default: mod.WelcomePage })));
const SettingsPage = lazy(() => import("./settings").then(mod => ({ default: mod.SettingsPage })));
const AboutPage = lazy(() => import("./settings").then(mod => ({ default: mod.AboutPage })));
const DesignSystemPage = lazy(() => import("./settings").then(mod => ({ default: mod.DesignSystemPage })));

setFailureNoticeText((_error, message) =>
  /[一-鿿]/.test(message) ? message : t("操作失败，请检查网络后重试"),
);

type Tab = "contacts" | "calls" | "chats" | "settings";

/* Labels are Chinese source strings; the tab bar renders them
   through t() so they follow the current UI language. */
const TABS: { id: Tab; label: string; icon: (s?: number) => React.ReactNode }[] = [
  { id: "contacts", label: "联系人", icon: I.contacts },
  { id: "calls", label: "通话", icon: I.phone },
  { id: "chats", label: "聊天", icon: I.chat },
  { id: "settings", label: "设置", icon: I.gear },
];

function useSystemDark(): boolean {
  const [dark, setDark] = useState<boolean>(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const fn = (e: MediaQueryListEvent) => setDark(e.matches);
    mq.addEventListener("change", fn);
    return () => mq.removeEventListener("change", fn);
  }, []);
  return dark;
}

function useOnline(): boolean {
  const [online, setOnline] = useState<boolean>(
    () => typeof navigator === "undefined" || navigator.onLine,
  );
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

export function App() {
  const [tab, setTab] = useState<Tab>("contacts");
  // Direction of the last tab switch, so the incoming page slides in
  // from the side the user is travelling towards.
  const [chatConv, setChatConv] = useState<Conversation | null>(null);
  // Morph origins (transitions 2–10): where the tapped row / button /
  // entry card sits, so the surface it opens can grow out of it and
  // shrink back into it.
  const [chatOrigin, setChatOrigin] = useState<MorphOrigin | null>(null);
  const [callOrigin, setCallOrigin] = useState<MorphOrigin | null>(null);
  const [toolOrigin, setToolOrigin] = useState<MorphOrigin | null>(null);
  const [call, setCall] = useState<{
    contact: { id: number | null; name: string };
    kind: "video" | "voice";
    /* The call signal that opened this call (incoming answers
       only; outgoing calls mint their own inside CallScreen). It
       keys the server caption record set for this call (task 06),
       so both ends poll the same session. */
    signalId: number | null;
  } | null>(null);
  const [callDir, setCallDir] = useState<"out" | "in">("out");
  // Incoming call (ringing signal seen by the poller below): while
  // set and no call is open, the full-screen incoming screen owns
  // the surface, over whichever tab / chat was up.
  const [incoming, setIncoming] = useState<{
    signalId: number;
    contact: { id: number | null; name: string };
    kind: "video" | "voice";
  } | null>(null);
  // Call waiting: a second ring that arrives WHILE a call is open.
  // It never interrupts the live call — a compact banner offers
  // 接听 (ends the current call, joins the new one) or 忽略
  // (declines and logs a missed call).
  const [waiting, setWaiting] = useState<{
    signalId: number;
    contact: { id: number | null; name: string };
    kind: "video" | "voice";
  } | null>(null);
  const qc = useQueryClient();
  // Telegram OIDC callback: when Telegram redirects back to
  // /auth/telegram/callback?code=…&state=…, the app opens on this
  // branch before anything else — the callback screen owns the
  // surface until the server exchange settles, then control falls
  // through to the normal tree (signed in on success, back at the
  // welcome page on failure). The ref guard keeps a StrictMode
  // double-effect from consuming the one-time flow twice.
  const [tgParams] = useState<TelegramCallbackParams | null>(() =>
    typeof window !== "undefined" ? readTelegramCallback() : null,
  );
  const [tgPhase, setTgPhase] = useState<"working" | "error" | "done">(
    tgParams ? "working" : "done",
  );
  const [tgError, setTgError] = useState("");
  const tgStarted = useRef(false);
  useEffect(() => {
    if (!tgParams || tgStarted.current) return;
    tgStarted.current = true;
    void (async () => {
      try {
        const outcome = await completeTelegramLogin(tgParams);
        clearTelegramCallbackFromUrl();
        if (outcome.status === "ok") {
          await qc.invalidateQueries({ queryKey: ["settings"] });
          setTgPhase("done");
          notify(t("已通过 Telegram 登录"));
        } else if (outcome.status === "cancelled") {
          setTgPhase("done");
          notify(t("已取消 Telegram 登录"), "error");
        } else {
          setTgError(t("Telegram 登录校验失败，请重新登录"));
          setTgPhase("error");
        }
      } catch (e) {
        clearTelegramCallbackFromUrl();
        setTgError(mapAuthError(e).message);
        setTgPhase("error");
      }
    })();
    // Runs once for the callback this page was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [pushView, setPushView] = useState<"design" | "about" | null>(null);
  const [tool, setTool] = useState<"assistant" | null>(null);
  const [toast, setToast] = useState<{
    msg: string;
    key: number;
    tone: "ok" | "error";
    milestone?: boolean;
  } | null>(null);

  const settings = useQuery({
    queryKey: ["settings"],
    // This device's session token rides along so the account
    // identity in the response is THIS phone's account, not
    // whichever account signed in last on the shared server.
    // A hung fetch must not spin forever: 15s bounds it, then
    // the retry (1) below runs, then isError owns the screen
    // with 重新加载 — including right after a login, when
    // applySession / the OIDC callback refetches settings.
    queryFn: ({ signal }) =>
      api.getSettings(
        { session_token: getSessionToken() },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]) },
      ),
    // One retry: a single transient failure (weak network, a 500)
    // must not look like a logout — see the isError branch below.
    retry: 1,
  });

  // Root auth gate: while logged out, the ONLY surface is the
  // WelcomePage (rendered below) — no tab
  // pages, no tab bar, no call/chat overlays. There is no guest
  // entry: a logged-out visitor can only get in by registering or
  // logging in. Logged-in users never see this branch.
  // Only an EXPLICIT logged_out === true counts as logged out: a
  // failed settings request (isError) is not a logout, and the
  // error branch below owns that state.
  const loggedOut = settings.data?.settings.logged_out === true;
  const friendAccount = loggedOut ? "" : settings.data?.settings.account_id ?? "";
  const friendRequests = useFriendRequests(friendAccount);
  const seenRequests = useRef<{ account: string; incoming: number; accepted: Set<number> } | null>(null);

  // ---- UI language (中越双语 + 跟随系统): once settings load,
  // seed the localStorage preference from the server's stored
  // ui_language (see i18n.ts), resolve it — "system" follows
  // navigator.language — and publish it as the module-level
  // current language that t() reads. useUiLang subscribes this
  // root component, and with no memo anywhere in the tree a
  // language change re-renders everything. The settings page's
  // language picker writes the same preference (and syncs zh/vi
  // to the server; "system" is never sent — updateSettings only
  // accepts zh/vi).
  useUiLang();
  const serverUiLang = settings.data?.settings.ui_language;
  useEffect(() => {
    setCurrentUiLang(resolveUiLang(getUiLangPref() ?? "system"));
  }, []);
  useEffect(() => {
    if (!serverUiLang) return;
    const pref = getUiLangPref() ?? seedUiLangPref(serverUiLang);
    setCurrentUiLang(resolveUiLang(pref));
  }, [serverUiLang]);
  // The phone's own language changed while the app is open: only
  // matters while the preference is "system" (read fresh from
  // storage — the settings page may have changed it since this
  // component mounted).
  useEffect(() => {
    const onLangChange = () => {
      if (getUiLangPref() === "system") {
        setCurrentUiLang(resolveUiLang("system"));
      }
    };
    window.addEventListener("languagechange", onLangChange);
    return () => window.removeEventListener("languagechange", onLangChange);
  }, []);

  const systemDark = useSystemDark();
  const online = useOnline();

  const themePref = settings.data?.settings.theme ?? "system";
  const effectiveTheme =
    themePref === "system" ? (systemDark ? "dark" : "light") : themePref;

  useEffect(() => {
    if (!toast) return;
    // A milestone stays long enough to be noticed and screenshotted;
    // a plain toast is gone before it can nag.
    const t = setTimeout(() => setToast(null), toast.milestone ? 4200 : 2200);
    return () => clearTimeout(t);
  }, [toast]);

  // Toast tone: success and failure must not wear the same face.
  // Failure notices (deletes that didn't land, copies the clipboard
  // refused, opens that failed) pass tone "error" and render the
  // red alert glyph; everything else keeps the green check.
  const notify = (msg: string, tone: "ok" | "error" = "ok") =>
    setToast({ msg, key: Date.now(), tone });

  useEffect(() => {
    if (!friendAccount || !friendRequests.data) return;
    const inbox = friendRequests.data;
    const incoming = Math.max(0, ...inbox.incoming.map((r) => r.id));
    const accepted = new Set(inbox.outgoing.filter((r) => r.status === "accepted").map((r) => r.id));
    const previous = seenRequests.current?.account === friendAccount ? seenRequests.current : null;
    seenRequests.current = { account: friendAccount, incoming: Math.max(incoming, previous?.incoming ?? 0), accepted };
    if (previous && [...accepted].some((id) => !previous.accepted.has(id))) {
      void qc.invalidateQueries({ queryKey: ["contacts"] });
    }
    if (incoming && (!previous || incoming > previous.incoming)) {
      notify(t("收到新的好友申请，去联系人查看"));
    }
  }, [friendAccount, friendRequests.data, qc]);

  // Aha moment (07): a first that only happens once — first
  // connected call, first successful translation, first contact.
  // Same toast slot as notify (never stacked, never a modal), with
  // the milestone treatment: sparkle glyph, one soft halo, a
  // gentle double-tap haptic, and a longer stay. Callers gate it
  // through ahaClaim so it can only ever fire once per kind.
  const celebrate = (msg: string) => {
    vibrate([12, 50, 12]);
    setToast({ msg, key: Date.now(), tone: "ok", milestone: true });
  };

  // State change worth a word: when the connection comes back,
  // say so once, quietly — the offline strip vanishing on its own
  // is easy to miss, and the user may be waiting to retry.
  const wasOffline = useRef(false);
  useEffect(() => {
    if (!online) {
      wasOffline.current = true;
      return;
    }
    if (wasOffline.current) {
      wasOffline.current = false;
      notify(t("网络已恢复"));
    }
  }, [online]);

  // ---- Incoming calls: poll the signal table while the app is
  // open and not already in a call. Gated by the 来电提醒 switch
  // (设置 → 高级设置 → 通知）. This reaches an OPEN app only — waking a
  // closed app needs push on a server, not connected yet, and the
  // incoming screen + settings both say so. Signals this session
  // created as the caller are skipped, so my own outgoing call can
  // never ring my own screen.
  const incomingQuery = useQuery({
    queryKey: ["incoming-call"],
    queryFn: () => api.pollIncomingCall({ session_token: getSessionToken() }),
    enabled:
      !loggedOut &&
      !settings.isError &&
      !incoming &&
      !waiting &&
      settings.data?.settings.notify_calls !== false,
    refetchInterval: 3000,
  });
  // Signals this session has already answered (accepted or
  // declined, on the full-screen incoming screen or the waiting
  // banner). Answering is fire-and-forget: the poll query
  // re-enables the moment the incoming screen closes and can
  // refetch BEFORE the respondCall write lands, seeing the signal
  // still "ringing" and re-raising the screen for a call that was
  // just declined (or a waiting banner for the call just joined).
  // The handled set makes the answer final regardless of which
  // request wins the race.
  const handledSignalIds = useRef<Set<number>>(new Set());
  useEffect(() => {
    const c = incomingQuery.data?.call;
    if (!c || incoming || waiting) return;
    if (handledSignalIds.current.has(c.id)) return;
    const next = {
      signalId: c.id,
      contact: { id: c.contact_id, name: c.contact_name },
      kind: c.kind,
    };
    // In a call already: this is call waiting, banner only.
    if (call) setWaiting(next);
    else setIncoming(next);
  }, [incomingQuery.data, call, incoming, waiting]);

  // While the incoming screen rings, watch for the caller hanging
  // up (or the ring window expiring): dismiss with a plain note
  // instead of ringing at nobody.
  useEffect(() => {
    if (!incoming) return;
    const iv = window.setInterval(() => {
      void api
        .getSignal({ id: incoming.signalId })
        .then((res) => {
          if (res.status !== "ringing" && answeringSignalRef.current !== incoming.signalId) {
            setIncoming(null);
            notify(t(res.status === "accepted" || res.status === "active" ? "来电已在其他设备接听" : "来电已结束"));
          }
        })
        .catch(() => {});
    }, 2500);
    return () => window.clearInterval(iv);
    // notify is a stable setState wrapper here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming]);

  const answeringSignalRef = useRef<number | null>(null);
  const acceptSignal = (id: number) => {
    const args = { id, response: "accepted" as const, answer_key: crypto.randomUUID() };
    return api.respondCall(args).catch(() => api.respondCall(args));
  };
  const acceptIncoming = async () => {
    if (!incoming || answeringSignalRef.current != null) return;
    const inc = incoming;
    answeringSignalRef.current = inc.signalId;
    try {
      await acceptSignal(inc.signalId);
      handledSignalIds.current.add(inc.signalId);
      setIncoming(null);
      setCallDir("in");
      setCallOrigin(null);
      setCall({ contact: inc.contact, kind: inc.kind, signalId: inc.signalId });
    } catch (error) {
      notify(t(error instanceof Error ? error.message : "接听失败，请重试"));
    } finally {
      answeringSignalRef.current = null;
    }
  };

  // 忽略 (WeChat-style): the screen simply goes away. No response
  // is written, so the caller is NOT told "declined" — their ring
  // just expires into a missed call. The handled set keeps the
  // still-ringing signal from re-raising this screen.
  const ignoreIncoming = () => {
    if (!incoming || answeringSignalRef.current != null) return;
    handledSignalIds.current.add(incoming.signalId);
    setIncoming(null);
    vibrate(6);
  };

  const declineIncoming = async () => {
    if (!incoming || answeringSignalRef.current != null) return;
    const inc = incoming;
    answeringSignalRef.current = inc.signalId;
    try {
      await api.respondCall({ id: inc.signalId, response: "declined" });
    } catch (error) {
      notify(t(error instanceof Error ? error.message : "操作失败，请重试"));
      return;
    } finally {
      answeringSignalRef.current = null;
    }
    handledSignalIds.current.add(inc.signalId);
    setIncoming(null);
    vibrate(10);
    // A refused call still belongs in the log, as a missed one.
    void api
      .logCall({
        contact_id: inc.contact.id,
        contact_name: inc.contact.name,
        kind: inc.kind,
        direction: "missed",
        duration_sec: 0,
      })
      .then(() => qc.invalidateQueries({ queryKey: ["calls"] }))
      .catch(() => {});
  };

  // While the waiting banner is up, watch for the waiting caller
  // hanging up: clear the banner instead of offering a dead call.
  useEffect(() => {
    if (!waiting) return;
    const iv = window.setInterval(() => {
      void api
        .getSignal({ id: waiting.signalId })
        .then((res) => {
          if (res.status !== "ringing" && answeringSignalRef.current !== waiting.signalId) {
            setWaiting(null);
            notify(t(res.status === "accepted" || res.status === "active" ? "来电已在其他设备接听" : "来电已结束"));
          }
        })
        .catch(() => {});
    }, 2500);
    return () => window.clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);

  const acceptWaiting = async () => {
    if (!waiting || answeringSignalRef.current != null) return;
    const w = waiting;
    answeringSignalRef.current = w.signalId;
    try {
      await acceptSignal(w.signalId);
      handledSignalIds.current.add(w.signalId);
      setWaiting(null);
      setCallDir("in");
      setCallOrigin(null);
      setCall({ contact: w.contact, kind: w.kind, signalId: w.signalId });
    } catch (error) {
      notify(t(error instanceof Error ? error.message : "接听失败，请重试"));
    } finally {
      answeringSignalRef.current = null;
    }
  };

  const declineWaiting = async () => {
    if (!waiting || answeringSignalRef.current != null) return;
    const w = waiting;
    answeringSignalRef.current = w.signalId;
    try {
      await api.respondCall({ id: w.signalId, response: "declined" });
    } catch (error) {
      notify(t(error instanceof Error ? error.message : "操作失败，请重试"));
      return;
    } finally {
      answeringSignalRef.current = null;
    }
    handledSignalIds.current.add(w.signalId);
    setWaiting(null);
    vibrate(10);
    void api
      .logCall({
        contact_id: w.contact.id,
        contact_name: w.contact.name,
        kind: w.kind,
        direction: "missed",
        duration_sec: 0,
      })
      .then(() => qc.invalidateQueries({ queryKey: ["calls"] }))
      .catch(() => {});
  };

  // Unread badge for the chats tab: the conversations list is
  // already the source for the chats page; a slow poll keeps the
  // dock badge fresh while the app sits open.
  const convsQuery = useQuery({
    queryKey: ["conversations"],
    queryFn: () => api.listConversations({}),
    enabled: !loggedOut && !settings.isError,
    refetchInterval: 15000,
  });
  const unread = totalUnread(convsQuery.data?.conversations ?? []);

  // Pre-call self-check: every outgoing dial passes through here
  // first (contacts row, profile card, call picker, chat header
  // all funnel through startOutgoingCall). The check is advisory:
  // 开始通话 dials even with failures, and 跳过自检 dials at once.
  const [precall, setPrecall] = useState<{
    contact: { id: number | null; name: string };
    kind: "video" | "voice";
    origin?: MorphOrigin | null;
  } | null>(null);
  // Another surface asked for the add-by-ID sheet (manual-contact
  // intercept): the contacts tab opens it when this ticks.
  const [contactsOpenAdd, setContactsOpenAdd] = useState(0);

  const switchTab = (next: Tab) => {
    if (next === tab) return;
    vibrate(6);
    setTab(next);
  };

  const startOutgoingCall: Nav["startCall"] = (contact, kind, origin) => {
    if (loggedOut || incoming || call || precall) return;
    setPrecall({ contact, kind, origin });
  };

  const confirmPrecall = () => {
    if (!precall) return;
    const p = precall;
    setPrecall(null);
    setCallOrigin(p.origin ?? null);
    setCallDir("out");
    setCall({ contact: p.contact, kind: p.kind, signalId: null });
  };

  const nav: Nav = {
    openChat: (c, origin) => {
      setChatOrigin(origin ?? null);
      setChatConv(c);
    },
    startCall: startOutgoingCall,
    notify,
    celebrate,
    goContacts: () => switchTab("contacts"),
    openAssistant: (origin) => {
      setToolOrigin(origin ?? null);
      setTool("assistant");
    },
    openAddFriend: () => {
      setContactsOpenAdd((n) => n + 1);
      switchTab("contacts");
    },
  };

  return (
    <div
      data-theme={effectiveTheme}
      className="yl-liquid-ui h-[100dvh] w-full text-[var(--text)]"
      style={{ background: "var(--bg)" }}
    >
      <div className="relative mx-auto flex h-full w-full max-w-[430px] flex-col overflow-hidden sm:border-x sm:border-[var(--hairline)]">
        {/* The quiet ambient layer stays marked
            data-glisse-backdrop so Glisse glass (tab bar, sheets,
            toasts, call chrome) refracts THIS surface in Chromium
            instead of sitting flat over it. */}
        <div
          aria-hidden="true"
          data-glisse-backdrop=""
          className="absolute inset-0"
          style={{ background: "var(--yl-ambient, var(--ambient))" }}
        />
        {/* Call exclusivity: while a call is open the call screen
            is the ONLY surface mounted — tab pages, tab bar, push
            views, the assistant and the chat room all unmount, so
            nothing underneath can show through it or receive taps.
            Their state lives here in App (tab, chatConv, …), so
            hanging up restores exactly where the user left off. */}
        {tgPhase !== "done" ? (
          /* Telegram callback screen: the exchange is in flight
             (or failed) — nothing else is reachable until it
             settles. Failure lands back on the welcome page via
             the button, never on a half-signed-in state. */
          <main className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-8">
            {tgPhase === "working" ? (
              <>
                <span
                  aria-hidden="true"
                  className="h-9 w-9 animate-spin rounded-full border-[3px] border-[var(--border)] border-t-[#229ed9]"
                />
                <p className="mt-5 text-center text-base font-medium text-[var(--text)]">
                  {t("正在通过 Telegram 登录…")}
                </p>
                <p className="mt-1.5 text-center text-sm text-[var(--dim)]">
                  {t("正在验证授权，请稍候")}
                </p>
              </>
            ) : (
              <>
                <span className="text-[var(--red)]">{I.alert(36)}</span>
                <p className="mt-4 text-center text-base font-medium text-[var(--text)]">
                  {t("Telegram 登录失败")}
                </p>
                <p className="mt-1.5 text-center text-sm leading-relaxed text-[var(--dim)]">
                  {tgError}
                </p>
                <button
                  type="button"
                  onClick={() => setTgPhase("done")}
                  className="btn-ink lg-press mt-6 flex h-[48px] items-center justify-center rounded-full px-8 text-base font-semibold"
                >
                  {t("返回登录")}
                </button>
              </>
            )}
          </main>
        ) : settings.isPending ? (
          <ViewLoading />
        ) : settings.isError ? (
          /* Settings failed to load (offline / 500): this is NOT a
             logout. Reuse the settings page's own load-failed state
             (copy + 重新加载) so a signed-in user stays put instead
             of landing on the welcome page and fearing the account
             is gone. Only an explicit logged_out === true below
             shows WelcomePage. */
          <main className="relative min-h-0 flex-1 overflow-hidden">
            <DeferredView>
              <SettingsPage
                settings={undefined}
                loading={false}
                loadError
                onRetry={() => void settings.refetch()}
                onOpenDesign={() => setPushView("design")}
                onOpenAbout={() => setPushView("about")}
                notify={notify}
              />
            </DeferredView>
          </main>
        ) : loggedOut ? (
          <main className="relative min-h-0 flex-1 overflow-hidden">
            <DeferredView><WelcomePage notify={notify} /></DeferredView>
          </main>
        ) : call ? (
          <CallScreen
            key={call.signalId ?? `out-${call.contact.id}-${call.kind}`}
            onEndedNotice={notify}
            contact={call.contact}
            kind={call.kind}
            settings={settings.data?.settings}
            origin={callOrigin}
            direction={callDir}
            signalId={call.signalId}
            onClose={() => setCall(null)}
            onFirstCall={() => celebrate(t("第一通跨语言通话，完成了"))}
          />
        ) : incoming ? (
          <IncomingCallScreen
            contact={incoming.contact}
            kind={incoming.kind}
            onAccept={acceptIncoming}
            onDecline={declineIncoming}
            onIgnore={ignoreIncoming}
          />
        ) : (
          <>
        {/* Offline banner — in-flow strip so it never covers page titles */}
        {!online ? (
          <div className="pt-safe relative shrink-0">
            <p className="flex items-center justify-center gap-1.5 bg-[var(--red)]/10 px-4 py-2 text-center text-sm font-medium text-[var(--red)]">
              {I.alert(15)} {t("当前离线，翻译与保存不可用")}
            </p>
          </div>
        ) : null}

        <main className="relative min-h-0 flex-1 overflow-hidden">
          {/* All four tab pages stay mounted; inactive ones hide
              with display:none, so scroll position, list state and
              search focus survive a tab switch instead of resetting
              on every remount (the old key={tab} unmounted them). */}
          <div className="h-full" style={tab === "contacts" ? undefined : { display: "none" }}>
            <ContactsPage nav={nav} friendRequests={friendRequests} openAddSignal={contactsOpenAdd} />
          </div>
          <div className="h-full" style={tab === "calls" ? undefined : { display: "none" }}>
            <CallsPage nav={nav} />
          </div>
          <div className="h-full" style={tab === "chats" ? undefined : { display: "none" }}>
            <ChatsPage nav={nav} />
          </div>
          <div className="h-full" style={tab === "settings" ? undefined : { display: "none" }}>
            <DeferredView>
              <SettingsPage
                settings={settings.data?.settings}
                loading={settings.isPending}
                loadError={settings.isError}
                onRetry={() => void settings.refetch()}
                onOpenDesign={() => setPushView("design")}
                onOpenAbout={() => setPushView("about")}
                notify={notify}
              />
            </DeferredView>
          </div>
        </main>

        {/* Liquid Dock: existing tabs, spacing and safe area. */}
        <nav
          aria-label={t("主导航")}
          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-[21px] pb-safe"
        >
          <div
            className="vt-tabbar pointer-events-auto mx-auto mb-[21px] flex max-w-[380px] justify-center"
          >
            <LiquidDock
              items={TABS.map((tabDef) => ({
                value: tabDef.id,
                label: t(tabDef.label),
                icon:
                  tabDef.id === "chats" && unread.has ? (
                    <span className="relative inline-flex">
                      {tabDef.icon(23)}
                      {unread.count > 0 ? (
                        <span className="absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--red)] px-1 text-[10px] font-bold text-white tabular-nums">
                          {unread.count > 99 ? "99+" : unread.count}
                        </span>
                      ) : (
                        <span aria-label={t("有未读消息")} className="absolute -top-0.5 -right-1 h-2.5 w-2.5 rounded-full bg-[var(--red)]" />
                      )}
                    </span>
                  ) : (
                    tabDef.icon(23)
                  ),
              }))}
              value={tab}
              onValueChange={switchTab}
            />
          </div>
        </nav>

        {/* Push views */}
        {pushView === "design" ? (
          <DeferredView overlay><DesignSystemPage onBack={() => setPushView(null)} /></DeferredView>
        ) : null}
        {pushView === "about" ? (
          <DeferredView overlay><AboutPage onBack={() => setPushView(null)} /></DeferredView>
        ) : null}

        {/* Full-screen tool: AI 助手 */}
        {tool === "assistant" ? (
          <DeferredView overlay>
            <AssistantPage onBack={() => setTool(null)} notify={notify} origin={toolOrigin} />
          </DeferredView>
        ) : null}

        {/* Chat room */}
        {chatConv ? (
          <DeferredView overlay>
            <ChatRoom
              conversation={chatConv}
              settings={settings.data?.settings}
              origin={chatOrigin}
              onBack={() => {
                const id = chatConv.id;
                setChatConv(null);
                // Re-mark from a fresh list so messages that
                // arrived while reading count as read, then refresh
                // the dock badge.
                void refreshConversationReadMark(id).then(() =>
                  qc.invalidateQueries({ queryKey: ["conversations"] }),
                );
              }}
              onCall={(kind, origin) =>
                startOutgoingCall({ id: chatConv.contact_id, name: chatConv.contact_name }, kind, origin)
              }
              onGoAddFriend={() => {
                setChatConv(null);
                nav.openAddFriend();
              }}
              notify={notify}
              celebrate={celebrate}
            />
          </DeferredView>
        ) : null}

        {/* Pre-call self-check overlay: every outgoing dial stops
            here first; 开始通话 dials, 跳过自检 dials at once. */}
        {precall ? (
          <>
            <PreCallCheck
              contactName={precall.contact.name}
              kind={precall.kind}
              onConfirm={confirmPrecall}
              onCancel={() => setPrecall(null)}
            />
            <div className="pt-safe pointer-events-none absolute inset-x-0 top-0 z-50 flex justify-center">
              <button
                type="button"
                onClick={confirmPrecall}
                className="pointer-events-auto mt-2 rounded-full bg-black/55 px-4 py-2 text-sm font-medium text-white backdrop-blur-md"
              >
                {t("跳过自检，直接拨打")}
              </button>
            </div>
          </>
        ) : null}

          </>
        )}

        {/* Call-waiting banner: a second call ringing while this
            one is live. Sits above the call screen; 接听 switches
            calls, 忽略 declines without touching the live call. */}
        {waiting && call ? (
          <div className="pt-safe absolute inset-x-0 top-0 z-50 flex justify-center px-4">
            <Glass variant="regular" className="glisse-surface vt-pop mt-2 flex w-full max-w-[380px] items-center gap-3 rounded-full py-2 pr-2 pl-4">
              <span className="vt-blink h-2 w-2 shrink-0 rounded-full bg-[var(--green)]" />
              <p className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text)]">
                {t("{contact_name} 来电 · {kind}", {
                  contact_name: waiting.contact.name,
                  kind: t(waiting.kind === "video" ? "视频" : "语音"),
                })}
              </p>
              <button
                type="button"
                onClick={declineWaiting}
                className="lg-press flex min-h-[40px] shrink-0 items-center rounded-full bg-[var(--red)] px-4 text-sm font-medium text-white"
              >
                {t("忽略")}
              </button>
              <button
                type="button"
                onClick={acceptWaiting}
                className="lg-press flex min-h-[40px] shrink-0 items-center rounded-full bg-[var(--green)] px-4 text-sm font-medium text-white"
              >
                {t("接听")}
              </button>
            </Glass>
          </div>
        ) : null}

        {/* Toast — plain notices pop in small; a milestone (first
            call / translation / contact, once ever) takes the
            .vt-aha treatment instead: a slower rise, one halo ring
            breathing out behind the pill, the sparkle settling in.
            Same slot, same glass — never a modal, never stacked. */}
        <span role="status" aria-atomic="true" className="sr-only">{toast?.msg ?? ""}</span>
        {toast ? (
          <div key={toast.key} aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-28 z-[60] flex justify-center px-6">
            {toast.milestone ? (
              <div className="vt-aha-in relative">
                <span
                  aria-hidden="true"
                  className="vt-aha-halo absolute inset-0 rounded-full border border-[var(--accent)]"
                />
                <Glass variant="regular" className="glisse-surface relative flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium text-[var(--text)]">
                  <span className="vt-aha-twinkle text-[var(--accent)]">{I.sparkle(15)}</span>
                  {toast.msg}
                </Glass>
              </div>
            ) : (
              <Glass variant="regular" className="glisse-surface vt-pop flex items-center gap-1.5 rounded-full px-4 py-2 text-sm font-medium text-[var(--text)]">
                {toast.tone === "error" ? (
                  <span className="text-[var(--red)]">{I.alert(15)}</span>
                ) : (
                  <span className="text-[var(--green)]">{I.check(15)}</span>
                )}
                {toast.msg}
              </Glass>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
