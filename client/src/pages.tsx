import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "./fields.generated" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { getSessionToken } from "./session";
import { t } from "./i18n";
import { ahaClaim } from "./aha";
import { FriendRequestsSheet, friendRequestsKey, type useFriendRequests } from "./friend-requests";
import {
Avatar,
ConfirmSheet,
EmptyState,
ErrorState,
I,
PrimaryButton,
Sheet,
SheetErrorState,
SkeletonBareRows,
SkeletonCards,
SkeletonRows,
copyText,
fmtDayTime,
fmtDuration,
fmtListTime,
useFlipList,
vibrate,
type CallRow,
type Contact,
type Conversation,
type MorphOrigin,
} from "./ui";

const FIELDS = actionFields<typeof Actions>();

export type AvatarOrigin = MorphOrigin;

export interface Nav {
  openChat: (c: Conversation, origin?: MorphOrigin) => void;
  startCall: (
    contact: { id: number | null; name: string },
    kind: "video" | "voice",
    origin?: MorphOrigin,
  ) => void;
  notify: (msg: string, tone?: "ok" | "error") => void;
  celebrate: (msg: string) => void;
  goContacts: () => void;
  openAssistant: (origin?: MorphOrigin) => void;
  /* Jump to the contacts tab and open the add-by-ID sheet — the
     way out for a manual (non-friend) contact. */
  openAddFriend: () => void;
}

/* A hand-typed contact has no verified YueLiao ID: no friend
   relation, so messages never arrive and calls fail server-side.
   Callers check this BEFORE opening a chat room or dialling. */
export function isManualContact(c: Pick<Contact, "yueliao_id">): boolean {
  return !c.yueliao_id;
}
/* Shared intercept: tell the user why, and send them to the
   add-by-ID sheet. Returns true when the action must stop. */
export function guardManualContact(nav: Nav, c: Contact | undefined): boolean {
  if (!c || !isManualContact(c)) return false;
  nav.notify(t("对方还不是越聊好友，先用越聊 ID 添加"), "error");
  nav.openAddFriend();
  return true;
}

/* ---- Local unread watermark ------------------------------------
   The server keeps no per-conversation read position for incoming
   messages (markConversationRead only sends the peer a receipt),
   so "unread" is tracked on this device: the last message time
   and total count this device has seen in each conversation.
   A conversation whose last message is from the other side and
   newer than the watermark is unread; the count is the growth
   since the watermark when one exists, otherwise just a dot
   (the true count is unknown — old history is not "unread"). */
const READ_KEY = "yl-conv-read-v1";
type ReadMarks = Record<string, { at: string; count: number }>;
function readMarks(): ReadMarks {
  try {
    return (JSON.parse(localStorage.getItem(READ_KEY) ?? "{}") ?? {}) as ReadMarks;
  } catch {
    return {};
  }
}
export function getConversationUnread(c: Pick<Conversation, "id" | "last_at" | "last_sender" | "message_count">): {
  count: number;
  has: boolean;
} {
  if (c.last_sender !== "them" || !c.last_at) return { count: 0, has: false };
  const mark = readMarks()[String(c.id)];
  if (!mark) return { count: 0, has: true };
  if (mark.at >= c.last_at) return { count: 0, has: false };
  return { count: Math.max(1, c.message_count - mark.count), has: true };
}
export function totalUnread(
  convs: Pick<Conversation, "id" | "last_at" | "last_sender" | "message_count">[],
): { count: number; has: boolean } {
  let count = 0;
  let has = false;
  for (const c of convs) {
    const u = getConversationUnread(c);
    count += u.count;
    has = has || u.has;
  }
  return { count, has };
}
export function markConversationRead(id: number, lastAt: string | null, count: number): void {
  if (!lastAt) return;
  try {
    const marks = readMarks();
    const prev = marks[String(id)];
    if (prev && prev.at >= lastAt && prev.count >= count) return;
    marks[String(id)] = { at: lastAt, count };
    localStorage.setItem(READ_KEY, JSON.stringify(marks));
  } catch {
    /* best-effort: unread state is local-only */
  }
}
/* Re-mark from a fresh server list (used when a chat room closes,
   so messages that arrived while reading are counted as read). */
export async function refreshConversationReadMark(id: number): Promise<void> {
  try {
    const res = await api.listConversations({});
    const c = res.conversations.find((x) => x.id === id);
    if (c) markConversationRead(c.id, c.last_at, c.message_count);
  } catch {
    /* keep the in-room mark */
  }
}

export function rectOrigin(el: Element | null | undefined): MorphOrigin | undefined {
  if (!el) return undefined;
  const r = el.getBoundingClientRect();
  return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, size: r.width };
}

function PageHeader({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <header className="pt-safe shrink-0">
      <div className="vt-navbar flex items-end justify-between px-4 pt-4 pb-3">
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">{title}</h1>
        <div className="flex items-center gap-2 pb-1">{children}</div>
      </div>
    </header>
  );
}

function HeaderIconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        vibrate(6);
        onClick();
      }}
      className="lg-press vt-hit vt-card flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--accent)]"
    >
      {children}
    </button>
  );
}

/* ================= Contacts ================= */

function ContactFormSheet({
  open,
  initial,
  onClose,
  onAddById,
  notify,
  celebrate,
}: {
  open: boolean;
  initial: Contact | null;
  onClose: () => void;
  // Create mode only: jump to the add-friend-by-ID sheet. A
  // hand-typed entry is a local address-book record, not a friend
  // relation — the hint at the top of the form says so and this
  // is the way out of the dead end.
  onAddById?: () => void;
  notify: (m: string, tone?: "ok" | "error") => void;
  celebrate: (m: string) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [shown, setShown] = useState(false);

  // Sync form fields when the sheet opens for a (possibly different) contact.
  if (open && !shown) {
    setShown(true);
    setName(initial?.name ?? "");
    setPhone(initial?.phone ?? "");
    setNote(initial?.note ?? "");
    setError("");
  }
  if (!open && shown) setShown(false);

  const save = useMutation({
    mutationFn: async () =>
      initial
        ? await api.updateContact({ id: initial.id, name: name.trim(), phone: phone.trim(), note: note.trim() })
        : await api.addContact({ name: name.trim(), phone: phone.trim(), note: note.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["contacts"] });
      onClose();
      if (initial) {
        notify(t("联系人已更新"));
        return;
      }
      // Aha (07): the FIRST contact ever is a milestone, judged
      // from the real list — exactly one contact after this add.
      // It replaces the plain notice instead of stacking on it;
      // every later add keeps the plain one.
      void api
        .listContacts({})
        .then((r) => {
          if (r.contacts.length === 1 && ahaClaim("contact")) {
            celebrate(t("第一位联系人 — 点名字就能拨打双语电话"));
          } else {
            notify(t("联系人已添加"));
          }
        })
        .catch(() => notify(t("联系人已添加")));
    },
    onError: (e) => setError(e instanceof Error ? e.message : t("保存失败：没有存上，请检查网络后重试")),
  });

  // Fields are wells sunk into the sheet's ground (Tactile): no
  // border, focus deepens the fill and draws the ring (.vt-well).
  const inputCls =
    "vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]";

  return (
    <Sheet open={open} onClose={onClose} title={initial ? t("编辑联系人") : t("新建联系人")}>
      <div className="flex flex-col gap-3 pb-4">
        {!initial && onAddById ? (
          <div className="rounded-2xl bg-[var(--surface-2)] px-4 py-3">
            <p className="text-sm leading-relaxed text-[var(--dim)]">
              {t("这只是把姓名电话记进通讯录，没有验证对方的越聊账号；要真正加上好友，请用对方的越聊 ID 添加。")}
            </p>
            <button
              type="button"
              onClick={onAddById}
              className="lg-press mt-2 text-sm font-semibold text-[var(--accent)]"
            >
              {t("用对方的 ID 添加好友")}
            </button>
          </div>
        ) : null}
        <div>
          <label htmlFor="contact-name" className="mb-1.5 block text-sm text-[var(--dim)]">
            {t("姓名 *")}
          </label>
          <input
            id="contact-name"
            {...FIELDS.addContact.name}
            className={inputCls}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("例如：Nguyen Van An / 阿安")}
            autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="contact-phone" className="mb-1.5 block text-sm text-[var(--dim)]">
            {t("电话（选填）")}
          </label>
          <input
            id="contact-phone"
            {...FIELDS.addContact.phone}
            className={inputCls}
            value={phone}
            inputMode="tel"
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+84 …"
            autoComplete="off"
          />
        </div>
        <div>
          <label htmlFor="contact-note" className="mb-1.5 block text-sm text-[var(--dim)]">
            {t("备注（选填）")}
          </label>
          <input
            id="contact-note"
            {...FIELDS.addContact.note}
            className={inputCls}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("例如：河内工厂 · 采购负责人")}
            autoComplete="off"
          />
        </div>
        {error ? (
          <p role="alert" className="text-sm text-[var(--red)]">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          disabled={save.isPending}
          onClick={() => {
            if (!name.trim()) {
              setError(t("请填写姓名"));
              return;
            }
            setError("");
            save.mutate();
          }}
          className="btn-gloss lg-press mt-1 w-full rounded-2xl py-3.5 text-base font-medium disabled:opacity-50"
        >
          {save.isPending ? t("保存中…") : t("保存联系人")}
        </button>
      </div>
    </Sheet>
  );
}

/* ---------- Contact profile, WeChat-style transition ----------
   Tapping a contact does not push a new page: the backdrop dims and
   blurs, the avatar flies from its exact spot in the list up to hero
   size (a FLIP transform measured from the tapped row), and the glass
   profile card springs up from the bottom. Closing reverses all of
   it — the avatar shrinks back onto its list position while the card
   slides away. */

function ContactProfile({
  contact,
  origin,
  onClose,
  onMessage,
  onCall,
  onEdit,
  onDelete,
}: {
  contact: Contact;
  origin: AvatarOrigin | null;
  onClose: () => void;
  onMessage: () => void;
  onCall: (kind: "video" | "voice", origin?: AvatarOrigin) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const heroRef = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<"init" | "from" | "open">("init");
  const [from, setFrom] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  // Pull-down close (pattern e): the card and hero follow the finger
  // 1:1 and shrink slightly; releasing past a threshold — or on a
  // downward flick — sends the avatar back along its entry path.
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [grabbed, setGrabbed] = useState(false);
  const dragRef = useRef<{ y: number; lastY: number; lastT: number; vy: number } | null>(null);
  const reduced = useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  // FLIP: measure the hero avatar's resting spot, start it shrunk onto
  // the tapped list avatar, then let the spring transition carry it home.
  useLayoutEffect(() => {
    const hero = heroRef.current;
    if (origin && hero && !reduced) {
      const r = hero.getBoundingClientRect();
      const dx = origin.cx - (r.left + r.width / 2);
      const dy = origin.cy - (r.top + r.height / 2);
      const s = Math.min(Math.max(origin.size / r.width, 0.2), 1);
      setFrom(`translate(${dx}px, ${dy}px) scale(${s})`);
      setPhase("from");
      const raf = requestAnimationFrame(() =>
        requestAnimationFrame(() => setPhase("open")),
      );
      return () => cancelAnimationFrame(raf);
    }
    setPhase("open");
    // Runs once on mount: origin is the tap that opened the profile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exitThen = (fn?: () => void) => {
    if (closing) return;
    vibrate(6);
    setClosing(true);
    // Unmount only after the avatar's return flight (340ms closing
    // transition below) has fully landed on its list position.
    window.setTimeout(
      () => {
        onClose();
        fn?.();
      },
      reduced ? 0 : 360,
    );
  };

  const cardDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    dragRef.current = { y: e.clientY, lastY: e.clientY, lastT: performance.now(), vy: 0 };
    setDragging(true);
    setGrabbed(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const cardMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const now = performance.now();
    const dt = Math.max(1, now - d.lastT);
    d.vy = (e.clientY - d.lastY) / dt;
    d.lastY = e.clientY;
    d.lastT = now;
    setDragY(Math.max(0, e.clientY - d.y));
  };
  const cardUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    if (dragY > 90 || (d !== null && d.vy > 0.5 && dragY > 24)) {
      exitThen();
    }
    setDragY(0);
  };

  const heroTransform =
    dragY > 0
      ? `translate(0px, ${dragY * 0.55}px) scale(${1 - Math.min(dragY / 600, 1) * 0.18})`
      : closing || phase !== "open"
        ? (from ?? undefined)
        : "translate(0px, 0px) scale(1)";

  return (
    <div
      className="absolute inset-0 z-40"
      role="dialog"
      aria-modal="true"
      aria-label={t("{contact_name} 的个人资料", { contact_name: contact.name })}
    >
      <button
        type="button"
        aria-label={t("关闭个人资料")}
        onClick={() => exitThen()}
        className={`absolute inset-0 h-full w-full cursor-default bg-black/40 backdrop-blur-[6px] ${
          closing ? "vt-scrim-out" : grabbed ? "" : "vt-scrim-in"
        }`}
        style={
          dragY > 0
            ? { opacity: Math.max(0, 1 - dragY / 380) }
            : undefined
        }
      />
      {/* The overlay layer paints above the floating tab bar (in-tab
          overlays join the root stacking context), so the card sits
          at the natural bottom edge with safe-area room instead of
          floating up to clear the bar. */}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-end px-3 pb-8">
        {/* Hero avatar — flies between the list row and this spot */}
        <div
          className="pointer-events-auto relative z-10 -mb-11"
          style={{
            transform: heroTransform,
            opacity: phase === "init" ? 0 : 1,
            transition: reduced
              ? undefined
              : dragging
                ? "none"
                : closing
                  ? "transform 340ms cubic-bezier(0.5, 0, 0.8, 0.4), opacity 200ms ease"
                  : "transform 480ms cubic-bezier(0.32, 1.3, 0.36, 1), opacity 200ms ease",
          }}
        >
          <div
            ref={heroRef}
            className="rounded-full shadow-[0_10px_28px_rgba(20,18,24,0.35)] ring-4 ring-white/60"
          >
            <Avatar name={contact.name} size={92} fontSize={38} />
          </div>
        </div>

        {/* Profile card, springing up from the bottom. Content layer:
            solid pearl card (HIG — glass is functional layer only);
            the action tiles inside it are solid too, no glass on glass. */}
        <div
          onPointerDown={cardDown}
          onPointerMove={cardMove}
          onPointerUp={cardUp}
          onPointerCancel={cardUp}
          className={`vt-card pointer-events-auto w-full rounded-[28px] px-5 pt-14 pb-5 ${
            closing ? "vt-profile-card-out" : grabbed ? "" : "vt-profile-card-in"
          }`}
          style={{
            transform:
              dragY > 0
                ? `translateY(${dragY}px) scale(${1 - Math.min(dragY / 500, 1) * 0.1})`
                : undefined,
            transition: dragging
              ? "none"
              : "transform 0.38s cubic-bezier(0.32, 0.72, 0, 1)",
          }}
        >
          <button
            type="button"
            aria-label={t("关闭")}
            onClick={() => exitThen()}
            className="vt-hit absolute top-3 right-3 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--surface-3)]/70 text-[var(--dim)]"
          >
            {I.x(15)}
          </button>

          <div className="flex flex-col items-center text-center">
            <h2 className="text-xl font-semibold text-[var(--text)]">{contact.name}</h2>
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              {[contact.note, contact.phone].filter(Boolean).join(" · ") || t("越南联系人")}
            </p>
          </div>

          <dl className="mt-4">
            <div className="flex items-baseline justify-between gap-4 py-2">
              <dt className="shrink-0 text-sm text-[var(--dim)]">{t("电话")}</dt>
              <dd className="truncate text-base text-[var(--text)]">
                {contact.phone || t("未填写")}
              </dd>
            </div>
            <div className="vt-hairline" />
            <div className="flex items-baseline justify-between gap-4 py-2">
              <dt className="shrink-0 text-sm text-[var(--dim)]">{t("备注")}</dt>
              <dd className="truncate text-base text-[var(--text)]">
                {contact.note || t("未填写")}
              </dd>
            </div>
          </dl>

          <div className="mt-3 grid grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => exitThen(onMessage)}
              className="lg-press flex flex-col items-center gap-1.5 rounded-[8px] glass-chip py-3.5 text-[var(--accent)]"
            >
              {I.chat(24)}
              <span className="text-sm font-medium text-[var(--text)]">{t("发消息")}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const o = rectOrigin(heroRef.current);
                exitThen(() => onCall("video", o));
              }}
              className="lg-press flex flex-col items-center gap-1.5 rounded-[8px] glass-chip py-3.5 text-[var(--accent)]"
            >
              {I.video(24)}
              <span className="text-sm font-medium text-[var(--text)]">{t("视频通话")}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                const o = rectOrigin(heroRef.current);
                exitThen(() => onCall("voice", o));
              }}
              className="lg-press flex flex-col items-center gap-1.5 rounded-[8px] glass-chip py-3.5 text-[var(--accent)]"
            >
              {I.phone(24)}
              <span className="text-sm font-medium text-[var(--text)]">{t("语音通话")}</span>
            </button>
          </div>

          <div className="mt-3 overflow-hidden rounded-[8px] bg-[var(--surface-2)]">
            <button
              type="button"
              onClick={() => exitThen(onEdit)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--text)] active:bg-[var(--surface-3)]"
            >
              <span className="text-[var(--dim)]">{I.pencil(19)}</span> {t("编辑联系人")}
            </button>
            <div className="ml-[47px] vt-hairline" />
            <button
              type="button"
              onClick={onDelete}
              className="flex w-full items-center gap-3 px-4 py-3 text-left text-base text-[var(--red)] active:bg-[var(--surface-3)]"
            >
              <span>{I.trash(19)}</span> {t("删除联系人")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Friends by YueLiao ID ----------
   The friend model needs no room link or QR-to-join: once both
   sides are contacts, dialling the contact lands in the same room.
   The link that makes it real is the verified YueLiao ID (9
   digits, the same one on my profile / QR code; IDs shared before
   the numeric switch still carry the old VT prefix and are
   accepted too — see submitAddFriend). Two sheets carry it:
   - AddFriendSheet — what the contacts page's + button and the
     empty-state CTA open. Adding by ID leads; sharing my own ID
     and the manual name/phone form are one tap away inside it.
   - InviteSheet — the share button's sheet: sharing my ID leads,
     with the same add-by-ID form below it.
   A hand-typed contact (ContactFormSheet) is only a local
   address-book entry — no verified ID, no friend relation — and
   the sheets now say so instead of letting the manual form pass
   for adding a friend (it was the + button's only destination,
   which is why adding a friend felt disconnected). */
function AddFriendByIdForm({
  notify,
  onAdded,
  submitPrimary,
}: {
  notify: (m: string, tone?: "ok" | "error") => void;
  onAdded: () => void;
  submitPrimary?: boolean;
}) {
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.getSettings({ session_token: getSessionToken() }),
  });
  const myId = settings.data?.settings.account_id ?? "";

  const [friendId, setFriendId] = useState("");
  const [friendName, setFriendName] = useState("");
  const [addError, setAddError] = useState("");
  const addFriend = useMutation({
    mutationFn: async () =>
      await api.sendFriendRequest({
        yueliao_id: friendId.trim().toUpperCase(),
        name: friendName.trim(),
        session_token: getSessionToken(),
      }),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: friendRequestsKey });
      if (res.status !== "sent") {
        setAddError(t({
          already_pending: "已发过申请，请等待对方同意",
          incoming_pending: "对方也申请加你，请到「好友申请」处理",
          already_friends: "你们已经是好友",
          try_later: "暂不能重复申请，请稍后再试",
        }[res.status]));
        return;
      }
      onAdded();
      notify(t("好友申请已发送，等待对方同意"));
    },
    onError: (e) => {
      // The server's own refusal wording shows as-is; a transport
      // failure (no Chinese message to show) falls back to the
      // network wording.
      const raw = e instanceof Error ? e.message.replace(/^action sendFriendRequest error: /, "") : "";
      setAddError(
        /[一-鿿]/.test(raw) ? t(raw) : t("添加失败，请检查网络后重试"),
      );
    },
  });
  const submitAddFriend = () => {
    // Pure 9-digit IDs are the current form; an old VT-prefixed
    // ID (shared before the switch) is normalized by stripping
    // the prefix, here and again on the server.
    const raw = friendId.trim().toUpperCase().replace(/\s+/g, "");
    const id = raw.startsWith("VT") ? raw.slice(2) : raw;
    if (!/^\d{9}$/.test(id)) {
      setAddError(t("越聊 ID 格式不对：应为 9 位数字"));
      return;
    }
    if (myId && id === myId) {
      setAddError(t("这是你自己的 ID，请输入对方的 ID"));
      return;
    }
    if (!friendName.trim()) {
      setAddError(t("请填写对方的名字"));
      return;
    }
    setAddError("");
    addFriend.mutate();
  };

  return (
    <div>
      <p className="text-base font-medium text-[var(--text)]">{t("用对方的 ID 添加好友")}</p>
      <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">
        {t("输入对方的越聊 ID 发送申请，对方同意后才会成为好友。")}
      </p>
      <label className="mt-3 block">
        <span className="mb-1.5 block text-sm font-medium text-[var(--dim)]">{t("对方的越聊 ID")}</span>
        <input
          {...FIELDS.sendFriendRequest.yueliao_id}
          aria-label={t("对方的越聊 ID")}
          value={friendId}
          onChange={(e) => setFriendId(e.target.value)}
          placeholder={t("9 位数字")}
          autoCapitalize="characters"
          autoCorrect="off"
          className="vt-well min-h-[44px] w-full rounded-2xl px-3.5 text-base text-[var(--text)] tabular-nums outline-none placeholder:text-[var(--faint)]"
        />
      </label>
      <label className="mt-3 block">
        <span className="mb-1.5 block text-sm font-medium text-[var(--dim)]">{t("对方的名字")}</span>
        <input
          {...FIELDS.sendFriendRequest.name}
          aria-label={t("对方的名字")}
          value={friendName}
          onChange={(e) => setFriendName(e.target.value)}
          placeholder={t("例如：阮文安")}
          className="vt-well min-h-[44px] w-full rounded-2xl px-3.5 text-base text-[var(--text)] outline-none placeholder:text-[var(--faint)]"
        />
      </label>
      {addError ? (
        <p role="alert" className="mt-2 text-sm text-[var(--red)]">
          {addError}
        </p>
      ) : null}
      <button
        type="button"
        onClick={submitAddFriend}
        disabled={addFriend.isPending}
        className={
          submitPrimary
            ? "btn-gloss lg-press mt-3 flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-base font-medium disabled:opacity-50"
            : "lg-press mt-3 flex w-full items-center justify-center gap-2 rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] py-3.5 text-base font-semibold text-[var(--accent)] disabled:opacity-50"
        }
        style={submitPrimary ? undefined : { borderWidth: "0.5px" }}
      >
        {addFriend.isPending ? t("发送中…") : t("发送好友申请")}
      </button>
    </div>
  );
}

/* My own YueLiao ID, to hand to the other side: copy puts just
   the ID on the clipboard; 分享 goes through the system share
   sheet with the full invite text, falling back to copying that
   text when the browser has no share sheet. No download URL is
   included — none exists yet, and inventing one would be fake. */
function MyInviteBlock({
  notify,
}: {
  notify: (m: string, tone?: "ok" | "error") => void;
}) {
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: () => api.getSettings({ session_token: getSessionToken() }),
  });
  const myId = settings.data?.settings.account_id ?? "";
  const inviteText = t("我在用「越聊」和越南伙伴打带中越双语字幕的视频通话。装好越聊后，用我的越聊 ID 加我为好友：{myId}。加好后点我的名字就能直接拨打，通话里说话自动出双语字幕。", { myId });

  const copyId = async () => {
    if (!myId) return;
    if (await copyText(myId)) notify(t("越聊 ID 已复制"));
    else notify(t("复制失败，请长按 ID 手动复制"), "error");
  };

  const shareInvite = async () => {
    if (!myId) return;
    if (typeof navigator !== "undefined" && navigator.share) {
      try {
        await navigator.share({ title: t("邀请你用越聊"), text: inviteText });
      } catch {
        // User dismissed the share sheet — nothing to report.
      }
      return;
    }
    if (await copyText(inviteText)) {
      notify(t("邀请文案已复制，粘贴发送给对方吧"));
    } else {
      notify(t("分享失败，请复制 ID 发送给对方"), "error");
    }
  };

  if (settings.isError) {
    return (
      <div className="rounded-2xl bg-[var(--surface-2)] px-4 py-3.5">
        <p className="text-base text-[var(--text)]">{t("越聊 ID 加载失败")}</p>
        <p className="mt-0.5 text-sm text-[var(--dim)]">{t("请检查网络后重试。")}</p>
        <button
          type="button"
          onClick={() => void settings.refetch()}
          className="mt-2.5 rounded-full glass-chip px-4 py-2 text-sm font-medium text-[var(--accent)]"
        >
          {t("重新加载")}
        </button>
      </div>
    );
  }
  return (
    <>
      <div className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3.5">
        <span className="min-w-0">
          <span className="block text-sm text-[var(--dim)]">{t("我的越聊 ID")}</span>
          <span className="block truncate text-xl font-semibold tracking-wide text-[var(--text)] tabular-nums">
            {myId || t("加载中…")}
          </span>
        </span>
        <button
          type="button"
          onClick={copyId}
          disabled={!myId}
          className="lg-press flex shrink-0 items-center gap-1.5 rounded-full glass-chip px-3.5 py-2 text-sm font-medium text-[var(--accent)] disabled:opacity-50"
        >
          {I.copy(16)} {t("复制 ID")}
        </button>
      </div>
      <button
        type="button"
        onClick={shareInvite}
        disabled={!myId}
        className="btn-gloss lg-press flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-base font-medium disabled:opacity-50"
      >
        {I.share(18)} {t("分享给好友")}
      </button>
      <p className="text-sm leading-relaxed text-[var(--faint)]">
        {t("对方还没装越聊也没关系：把 ID 连同邀请一起发过去，对方装好后加你即可。")}
      </p>
    </>
  );
}

function InviteSheet({
  open,
  onClose,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  notify: (m: string, tone?: "ok" | "error") => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={t("邀请好友")}>
      <div className="flex flex-col gap-3 pb-4">
        <p className="text-base leading-relaxed text-[var(--text)]">
          {t("把你的越聊 ID 发给对方。成为好友后，一方拨打、另一方接听，每通电话有独立房间，不用发房间链接。")}
        </p>
        <MyInviteBlock notify={notify} />
        <div className="vt-hairline" />
        <AddFriendByIdForm notify={notify} onAdded={onClose} />
      </div>
    </Sheet>
  );
}

/* The contacts page's primary add entry (the + button and the
   empty-state CTA): adding a friend by YueLiao ID leads, because
   that is the only path that creates a real, two-sided friend
   relation. The reverse direction (share my ID so the other side
   adds me) and the manual name/phone entry stay inside the same
   sheet, one tap away, each labelled for what it actually does. */
function AddFriendSheet({
  open,
  onClose,
  notify,
  onShareMine,
  onManualNew,
}: {
  open: boolean;
  onClose: () => void;
  notify: (m: string, tone?: "ok" | "error") => void;
  onShareMine: () => void;
  onManualNew: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title={t("添加好友")}>
      <div className="flex flex-col gap-3 pb-4">
        <AddFriendByIdForm notify={notify} onAdded={onClose} submitPrimary />
        <div className="vt-hairline" />
        <div>
          <p className="text-base font-medium text-[var(--text)]">{t("让对方加你")}</p>
          <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">
            {t("把你的越聊 ID 发给对方，对方可以用它向你发送好友申请。")}
          </p>
          <button
            type="button"
            onClick={onShareMine}
            className="lg-press mt-3 flex w-full items-center justify-center gap-2 rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] py-3.5 text-base font-semibold text-[var(--accent)]"
            style={{ borderWidth: "0.5px" }}
          >
            {I.share(18)} {t("分享我的越聊 ID")}
          </button>
        </div>
        <div className="vt-hairline" />
        <button
          type="button"
          onClick={onManualNew}
          className="lg-press flex w-full items-center gap-3 rounded-2xl bg-[var(--surface-2)] px-4 py-3.5 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-base font-medium text-[var(--text)]">{t("手动新建联系人")}</span>
            <span className="block text-sm text-[var(--dim)]">{t("没有对方的越聊 ID 时用，只是记一个姓名电话")}</span>
          </span>
          <span className="shrink-0 text-[var(--faint)]">{I.chevR(18)}</span>
        </button>
      </div>
    </Sheet>
  );
}

const useContacts = () => useQuery({ queryKey: ["contacts"], queryFn: () => api.listContacts({ session_token: getSessionToken() }) });

export function ContactsPage({ nav, friendRequests, openAddSignal }: { nav: Nav; friendRequests: ReturnType<typeof useFriendRequests>; openAddSignal?: number }) {
  const qc = useQueryClient();
  const contacts = useContacts();
  const [query, setQuery] = useState("");
  const [searchFocus, setSearchFocus] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [requestsOpen, setRequestsOpen] = useState(false);
  const [editing, setEditing] = useState<Contact | null>(null);
  const [active, setActive] = useState<Contact | null>(null);
  const [origin, setOrigin] = useState<AvatarOrigin | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Another surface (a chat room, a call log) asked for the
  // add-by-ID sheet: open it here on the contacts tab.
  useEffect(() => {
    if (openAddSignal) setAddOpen(true);
  }, [openAddSignal]);

  /* Manual contact (no verified YueLiao ID): messaging and
     calling are dead ends — intercept here, before the chat room
     or the dialler, and send the user to add-by-ID instead. */
  const guardManual = (c: Contact): boolean => guardManualContact(nav, c);

  const getOrCreate = useMutation({
    mutationFn: (contactId: number) => api.getOrCreateConversation({ contact_id: contactId }),
    onSuccess: (res, contactId) => {
      const contact = contacts.data?.contacts.find((c) => c.id === contactId);
      qc.invalidateQueries({ queryKey: ["conversations"] });
      setActive(null);
      nav.openChat(
        {
          id: res.id,
          contact_id: contactId,
          contact_name: contact?.name ?? "",
          contact_note: contact?.note ?? "",
          last_original: "",
          last_translation: "",
          last_sender: null,
          last_at: null,
          message_count: 0,
        },
        origin ?? undefined,
      );
    },
    onError: () => nav.notify(t("打开会话失败：会话暂时打不开，请检查网络后重试"), "error"),
  });

  const del = useMutation({
    mutationFn: (id: number) => api.deleteContact({ id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["contacts"] });
      qc.invalidateQueries({ queryKey: ["conversations"] });
      setConfirmDelete(false);
      setActive(null);
      nav.notify(t("联系人已删除"));
    },
    onError: () => nav.notify(t("删除失败：记录还在，请检查网络后重试"), "error"),
  });

  const filtered = useMemo(() => {
    const list = contacts.data?.contacts ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.note.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q),
    );
  }, [contacts.data, query]);
  const flipRef = useFlipList<HTMLUListElement>(filtered.map((c) => c.id).join(","));

  return (
    <div className="flex h-full flex-col">
      {/* Search travel (pattern h): focusing the field sends it up
          into the header's place — the title fades and yields, the
          field translates up, 取消 slides in; results FLIP below. */}
      <div
        className="vt-search-head"
        style={
          searchFocus
            ? { transform: "translateY(-10px) scale(0.96)", opacity: 0, pointerEvents: "none" }
            : undefined
        }
        aria-hidden={searchFocus || undefined}
      >
        <PageHeader title={t("联系人")}>
          <HeaderIconButton label={t("邀请好友")} onClick={() => setInviteOpen(true)}>
            {I.share(19)}
          </HeaderIconButton>
          <HeaderIconButton label={t("添加好友")} onClick={() => setAddOpen(true)}>
            {I.plus(20)}
          </HeaderIconButton>
        </PageHeader>
      </div>

      <div
        className="vt-search-field shrink-0 px-4 pb-2"
        style={searchFocus ? { transform: "translateY(-66px)" } : undefined}
      >
        <div className="flex items-center gap-2">
          <div className="vt-card flex flex-1 items-center gap-2 rounded-full bg-[var(--surface)] px-3.5 py-2 text-[var(--dim)]">
            {I.search(18)}
            <input
              aria-label={t("搜索联系人")}
              className="min-h-0 w-full bg-transparent text-base text-[var(--text)] outline-none placeholder:text-[var(--faint)]"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => setSearchFocus(true)}
              onBlur={() => {
                if (!query) setSearchFocus(false);
              }}
              placeholder={t("搜索姓名、备注或电话")}
            />
            {query ? (
              <button type="button" aria-label={t("清除搜索")} onClick={() => setQuery("")} className="vt-hit flex shrink-0 items-center justify-center text-[var(--faint)]">
                {I.x(16)}
              </button>
            ) : null}
          </div>
          {searchFocus ? (
            <button
              type="button"
              aria-label={t("取消搜索")}
              onClick={() => {
                setQuery("");
                setSearchFocus(false);
                (document.activeElement as HTMLElement | null)?.blur?.();
              }}
              className="vt-cancel-in shrink-0 text-base font-medium text-[var(--accent)]"
            >
              {t("取消")}
            </button>
          ) : null}
        </div>
      </div>

      <div
        className="vt-search-field min-h-0 flex-1 overflow-y-auto pb-32"
        style={searchFocus ? { transform: "translateY(-66px)" } : undefined}
      >
        {!searchFocus ? (
          <button type="button" onClick={() => setRequestsOpen(true)}
            className="vt-card mx-4 mb-2 flex min-h-[44px] w-[calc(100%-2rem)] items-center gap-2 rounded-2xl px-3.5 text-left text-sm font-medium">
            <span aria-hidden="true" className="text-[var(--accent)]">{I.bell(17)}</span>
            <span className="flex-1">{t("好友申请")}</span>
            {friendRequests.data?.pending_count ? <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 tabular-nums text-[var(--accent)]"
              aria-label={t("{count} 条待处理申请", { count: friendRequests.data.pending_count })}>{Math.min(99, friendRequests.data.pending_count)}{friendRequests.data.pending_count > 99 ? "+" : ""}</span> : null}
            <span aria-hidden="true">{I.chevR(15)}</span>
          </button>
        ) : null}
        {/* The list below carries no key switch on search focus:
            remounting it threw away the scroll position; the FLIP
            hook already animates rows between filtered places. */}
        {contacts.isPending ? (
          <SkeletonRows />
        ) : contacts.isError ? (
          <ErrorState
            message={contacts.error instanceof Error ? contacts.error.message : t("请检查网络后重试")}
            onRetry={() => contacts.refetch()}
          />
        ) : filtered.length === 0 ? (
          query ? (
            <EmptyState
              icon={I.search(32)}
              title={t("没有找到联系人")}
              hint={t("没有与“{query}”匹配的联系人，换个关键词试试。", { query })}
            />
          ) : (
            <EmptyState
              icon={I.contacts(34)}
              title={t("还没有联系人")}
              hint={t("添加你要沟通的越南伙伴，之后就能直接给他们发双语消息、打带字幕的视频通话。")}
              action={
                <PrimaryButton onClick={() => setAddOpen(true)}>
                  {I.plus(18)} {t("添加好友")}
                </PrimaryButton>
              }
            />
          )
        ) : (
          <ul
            ref={flipRef}
            className="vt-card mx-4 mt-2 overflow-hidden rounded-[20px] bg-[var(--surface)]"
          >
            {filtered.map((c, idx) => (
              <li key={c.id} data-flip-id={c.id}>
                <div className="flex items-center gap-1 px-4 py-3">
                  <button
                    type="button"
                    onClick={(e) => {
                      // Remember where this row's avatar sits on screen so
                      // the profile hero avatar can fly out of it (WeChat-style).
                      const av = e.currentTarget.querySelector("div");
                      if (av) {
                        const r = av.getBoundingClientRect();
                        setOrigin({
                          cx: r.left + r.width / 2,
                          cy: r.top + r.height / 2,
                          size: r.width,
                        });
                      } else {
                        setOrigin(null);
                      }
                      vibrate(6);
                      setActive(c);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    <Avatar name={c.name} size={46} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base font-medium text-[var(--text)]">{c.name}</span>
                      <span className="block truncate text-sm text-[var(--dim)]">
                        {c.note || c.phone || t("越南联系人")}
                      </span>
                    </span>
                  </button>
                  {/* Quick call actions live in the thumb zone at the
                      row's trailing edge — one tap, no profile detour */}
                  <button
                    type="button"
                    aria-label={t("给 {contact_name} 打语音电话", { contact_name: c.name })}
                    onClick={(e) => {
                      if (guardManual(c)) return;
                      vibrate(6);
                      nav.startCall({ id: c.id, name: c.name }, "voice", rectOrigin(e.currentTarget));
                    }}
                    className="lg-press vt-hit flex h-10 w-10 shrink-0 items-center justify-center rounded-full glass-chip text-[var(--accent)]"
                  >
                    {I.phone(19)}
                  </button>
                  <button
                    type="button"
                    aria-label={t("给 {contact_name} 打视频电话", { contact_name: c.name })}
                    onClick={(e) => {
                      if (guardManual(c)) return;
                      vibrate(6);
                      nav.startCall({ id: c.id, name: c.name }, "video", rectOrigin(e.currentTarget));
                    }}
                    className="lg-press vt-hit flex h-10 w-10 shrink-0 items-center justify-center rounded-full glass-chip text-[var(--accent)]"
                  >
                    {I.video(19)}
                  </button>
                </div>
                {idx < filtered.length - 1 ? (
                  <div className="ml-[74px] vt-hairline" />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {filtered.length > 0 && !contacts.isPending && !contacts.isError ? (
          <p className="pt-4 text-center text-xs text-[var(--faint)]">
            {query ? t("找到 {count} 位联系人", { count: filtered.length }) : t("共 {count} 位联系人", { count: filtered.length })}
          </p>
        ) : null}
      </div>

      {/* Contact profile — WeChat-style avatar flight + glass card */}
      {active ? (
        <ContactProfile
          contact={active}
          origin={origin}
          onClose={() => setActive(null)}
          onMessage={() => {
            if (active && guardManual(active)) {
              setActive(null);
              return;
            }
            if (active) getOrCreate.mutate(active.id);
          }}
          onCall={(kind, o) => {
            if (active && guardManual(active)) return;
            if (active) nav.startCall({ id: active.id, name: active.name }, kind, o ?? origin ?? undefined);
          }}
          onEdit={() => {
            setEditing(active);
            setFormOpen(true);
          }}
          onDelete={() => setConfirmDelete(true)}
        />
      ) : null}

      <ConfirmSheet
        open={confirmDelete}
        title={t("删除联系人“{contact_name}”？", { contact_name: active?.name ?? "" })}
        message={t("该联系人的全部聊天记录会一并删除，通话记录会保留。此操作无法撤销。")}
        confirmLabel={t("删除联系人")}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => active && del.mutate(active.id)}
      />

      <ContactFormSheet
        open={formOpen}
        initial={editing}
        onClose={() => setFormOpen(false)}
        onAddById={() => {
          setFormOpen(false);
          setAddOpen(true);
        }}
        notify={nav.notify}
        celebrate={nav.celebrate}
      />

      <AddFriendSheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        notify={nav.notify}
        onShareMine={() => {
          setAddOpen(false);
          setInviteOpen(true);
        }}
        onManualNew={() => {
          setAddOpen(false);
          setEditing(null);
          setFormOpen(true);
        }}
      />

      <InviteSheet open={inviteOpen} onClose={() => setInviteOpen(false)} notify={nav.notify} />
      <FriendRequestsSheet open={requestsOpen} close={() => setRequestsOpen(false)} requests={friendRequests} notify={nav.notify} />
    </div>
  );
}

/* ================= Calls ================= */

export function CallsPage({ nav }: { nav: Nav }) {
  const qc = useQueryClient();
  const calls = useQuery({ queryKey: ["calls"], queryFn: () => api.listCalls({}) });
  const contacts = useContacts();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  // Single-record delete gets the same confirmation every other
  // destructive action in the app has (contacts, conversations,
  // clear-all) — it was the one delete that fired on a bare tap.
  const [confirmCall, setConfirmCall] = useState<CallRow | null>(null);

  const del = useMutation({
    mutationFn: (id: number) => api.deleteCall({ id }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["calls"] });
      setConfirmCall(null);
    },
    onError: () => nav.notify(t("删除失败：记录还在，请检查网络后重试"), "error"),
  });
  const clear = useMutation({
    mutationFn: () => api.clearCalls({}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["calls"] });
      setConfirmClear(false);
      nav.notify(t("通话记录已清空"));
    },
    onError: () => nav.notify(t("清空失败：记录还在，请检查网络后重试"), "error"),
  });

  const rows = calls.data?.calls ?? [];
  const flipRef = useFlipList<HTMLUListElement>(rows.map((c) => c.id).join(","));

  return (
    <div className="flex h-full flex-col">
      <PageHeader title={t("通话")}>
        {rows.length > 0 ? (
          <button
            type="button"
            onClick={() => setConfirmClear(true)}
            className="vt-hit px-2 pb-0.5 text-base text-[var(--red)]"
          >
            {t("清空")}
          </button>
        ) : null}
      </PageHeader>

      <div className="min-h-0 flex-1 overflow-y-auto pb-32">
        <div className="px-4">
          <button
            type="button"
            onClick={() => {
              // Still loading is not "no contacts": sending the user
              // to the contacts tab with a wrong instruction on a
              // slow first load is a false dead end.
              if (contacts.isPending) {
                nav.notify(t("联系人加载中，请稍候"));
                return;
              }
              if ((contacts.data?.contacts.length ?? 0) === 0) {
                nav.notify(t("先添加一位联系人，再发起通话"));
                nav.goContacts();
                return;
              }
              setPickerOpen(true);
            }}
            className="lg-press vt-card flex w-full items-center gap-3.5 rounded-[24px] bg-[var(--surface)] px-4 py-4 text-left"
          >
            {/* The page's one primary action carries the black gloss
                treatment; colour is left to meaning (direction arrows,
                missed-call red), not to rank. The card opens the
                contact picker, where BOTH voice and video are
                offered per contact — so it is labelled 发起通话,
                not promised as video-only. */}
            <span className="btn-gloss flex h-11 w-11 items-center justify-center rounded-full">
              {I.video(22)}
            </span>
            <span className="flex-1">
              <span className="block text-base font-semibold text-[var(--text)]">{t("发起通话")}</span>
              <span className="block text-sm text-[var(--dim)]">{t("选择联系人后可打语音或视频 · 通话中可生成双语字幕")}</span>
            </span>
            <span className="text-[var(--faint)]">{I.chevR(18)}</span>
          </button>
        </div>

        {calls.isPending ? (
          <SkeletonRows />
        ) : calls.isError ? (
          <ErrorState
            message={calls.error instanceof Error ? calls.error.message : t("请检查网络后重试")}
            onRetry={() => calls.refetch()}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={I.phone(34)}
            title={t("暂无通话记录")}
            hint={t("你拨打或接听的每一通电话都会记在这里，包含时长与时间。")}
          />
        ) : (
          <>
            <h2 className="px-4 pt-6 pb-2 text-sm font-semibold text-[var(--dim)]">{t("最近通话")}</h2>
            <ul ref={flipRef} className="vt-card mx-4 overflow-hidden rounded-[20px] bg-[var(--surface)]">
              {rows.map((c, idx) => (
                <CallListRow
                  key={c.id}
                  call={c}
                  last={idx === rows.length - 1}
                  onRecall={(origin) => {
                    if (c.contact_id) {
                      if (guardManualContact(nav, contacts.data?.contacts.find((x) => x.id === c.contact_id))) return;
                      nav.startCall({ id: c.contact_id, name: c.contact_name }, c.kind, origin);
                    } else {
                      nav.notify(t("该联系人已删除，无法回拨"), "error");
                    }
                  }}
                  onDelete={() => setConfirmCall(c)}
                />
              ))}
            </ul>
            <p className="pt-4 text-center text-xs text-[var(--faint)]">{t("共 {count} 条通话记录", { count: rows.length })}</p>
          </>
        )}
      </div>

      <Sheet open={pickerOpen} onClose={() => setPickerOpen(false)} title={t("选择联系人")}>
        {contacts.isPending ? (
          <SkeletonBareRows />
        ) : contacts.isError ? (
          <SheetErrorState
            message={t("联系人加载失败：名单还在，只是暂时读不到，请检查网络后重试。")}
            onRetry={() => void contacts.refetch()}
          />
        ) : (contacts.data?.contacts.length ?? 0) === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--dim)]">
            {t("还没有联系人，先到「联系人」页添加一位再来拨打。")}
          </p>
        ) : (
        <ul className="pb-4">
          {(contacts.data?.contacts ?? []).map((c) => (
            <li key={c.id} className="flex items-center gap-3 py-2.5">
              {/* The name block is a button too (the chats picker's
                  rows are): tapping it starts a video call — this
                  page's primary action — while the two icon keys
                  stay for an explicit voice/video choice. A dead
                  row body beside live buttons read as broken. No
                  aria-label here: its accessible name comes from
                  its content (name + note, the contacts-row
                  pattern), so it never duplicates the video key's
                  label for the identical action. */}
              <button
                type="button"
                onClick={(e) => {
                  if (guardManualContact(nav, c)) return;
                  const o = rectOrigin(e.currentTarget.querySelector("div"));
                  setPickerOpen(false);
                  nav.startCall({ id: c.id, name: c.name }, "video", o);
                }}
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
              >
                <Avatar name={c.name} size={42} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-medium text-[var(--text)]">{c.name}</span>
                  <span className="block truncate text-sm text-[var(--dim)]">{c.note || c.phone || t("越南联系人")}</span>
                </span>
              </button>
              <button
                type="button"
                aria-label={t("给 {contact_name} 打语音电话", { contact_name: c.name })}
                onClick={(e) => {
                  if (guardManualContact(nav, c)) return;
                  const o = rectOrigin(e.currentTarget);
                  setPickerOpen(false);
                  nav.startCall({ id: c.id, name: c.name }, "voice", o);
                }}
                className="lg-press vt-hit flex h-10 w-10 items-center justify-center rounded-full glass-chip text-[var(--accent)]"
              >
                {I.phone(19)}
              </button>
              <button
                type="button"
                aria-label={t("给 {contact_name} 打视频电话", { contact_name: c.name })}
                onClick={(e) => {
                  if (guardManualContact(nav, c)) return;
                  const o = rectOrigin(e.currentTarget);
                  setPickerOpen(false);
                  nav.startCall({ id: c.id, name: c.name }, "video", o);
                }}
                className="lg-press vt-hit flex h-10 w-10 items-center justify-center rounded-full glass-chip text-[var(--accent)]"
              >
                {I.video(19)}
              </button>
            </li>
          ))}
        </ul>
        )}
      </Sheet>

      <ConfirmSheet
        open={confirmCall !== null}
        title={t("删除与“{contact_name}”的这条通话记录？", { contact_name: confirmCall?.contact_name ?? "" })}
        message={t("只删除这一条记录，无法撤销。")}
        confirmLabel={t("删除记录")}
        onClose={() => setConfirmCall(null)}
        onConfirm={() => {
          if (confirmCall) del.mutate(confirmCall.id);
        }}
      />

      <ConfirmSheet
        open={confirmClear}
        title={t("清空全部通话记录？")}
        message={t("此操作无法撤销。")}
        confirmLabel={t("清空记录")}
        onClose={() => setConfirmClear(false)}
        onConfirm={() => clear.mutate()}
      />
    </div>
  );
}

function CallListRow({
  call,
  last,
  onRecall,
  onDelete,
}: {
  call: CallRow;
  last: boolean;
  onRecall: (origin?: MorphOrigin) => void;
  onDelete: () => void;
}) {
  const dirLabel =
    call.direction === "out" ? t("呼出") : call.direction === "in" ? t("呼入") : t("未接");
  const kindLabel = call.kind === "video" ? t("视频通话") : t("语音通话");
  // An unanswered call's duration IS "未接通" (fmtDuration(0)) —
  // printing the direction word too （呼出 · 未接通 / 未接 · 未接通）
  // duplicates the same fact, and the doubled phrase is what
  // overflowed the narrow meta line and wrapped mid-word
  // (未 / 接通). One statement of the fact; the direction arrow
  // beside it still shows 呼出 / 呼入 / 未接.
  const meta =
    call.duration_sec <= 0
      ? t("{kindLabel} · 未接通", { kindLabel })
      : `${kindLabel} · ${dirLabel} · ${fmtDuration(call.duration_sec)}`;
  return (
    <li data-flip-id={call.id}>
      <div className="flex items-center gap-3 px-4 py-3">
        <button
          type="button"
          onClick={(e) => onRecall(rectOrigin(e.currentTarget.querySelector("div")))}
          aria-label={t("回拨 {contact_name}", { contact_name: call.contact_name })}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <Avatar name={call.contact_name || "?"} size={46} />
          <span className="min-w-0 flex-1">
            {/* The time lives on the NAME row only (the chats row's
                pattern): as a sibling of the whole text column it
                reserved its width across BOTH lines, squeezing the
                meta line below into wrapping / truncating even at
                390px. Inside the name row the meta line gets the
                column's full width. */}
            <span className="flex items-baseline justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className={`truncate text-base font-medium ${
                    call.direction === "missed" ? "text-[var(--red)]" : "text-[var(--text)]"
                  }`}
                >
                  {call.contact_name || t("未知联系人")}
                </span>
                {call.direction === "missed" ? (
                  <span className="shrink-0 rounded-full bg-[var(--red)] px-2 py-0.5 text-xs font-semibold text-white">
                    {t("未接来电")}
                  </span>
                ) : null}
              </span>
              <span className="shrink-0 text-sm tabular-nums text-[var(--faint)]">{fmtListTime(call.created_at)}</span>
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 text-sm tabular-nums text-[var(--dim)]">
              <span className={`shrink-0 ${call.direction === "out" ? "text-[var(--green)]" : "text-[var(--dim)]"}`}>
                {call.direction === "out" ? I.callOut(14) : I.callIn(14)}
              </span>
              <span className="min-w-0 truncate">{meta}</span>
            </span>
          </span>
        </button>
        <button
          type="button"
          aria-label={t("删除与 {contact_name} 的通话记录", { contact_name: call.contact_name })}
          onClick={onDelete}
          className="vt-hit flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[var(--faint)] active:bg-[var(--surface-2)]"
        >
          {I.trash(18)}
        </button>
      </div>
      {!last ? <div className="ml-[74px] vt-hairline" /> : null}
    </li>
  );
}

/* ================= Chats ================= */

export function TranslationHistorySheet({
  open,
  onClose,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  notify: (m: string, tone?: "ok" | "error") => void;
}) {
  const qc = useQueryClient();
  const history = useQuery({
    queryKey: ["translations"],
    queryFn: () => api.listTranslations({ limit: 30 }),
    enabled: open,
  });
  const clear = useMutation({
    mutationFn: () => api.clearTranslations({}),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["translations"] });
      setConfirmClear(false);
      notify(t("翻译历史已清空"));
    },
    onError: () => notify(t("清空失败：历史还在，请检查网络后重试"), "error"),
  });
  const [copiedId, setCopiedId] = useState<number | null>(null);
  // Clearing history is destructive and was the one clear action
  // without a confirmation (设置 → 高级设置 has one for the same data).
  const [confirmClear, setConfirmClear] = useState(false);
  const rows = history.data?.translations ?? [];

  return (
    <>
    <Sheet open={open} onClose={onClose} title={t("翻译历史")}>
      <div className="pb-4">
        {history.isPending ? (
          <SkeletonCards />
        ) : history.isError ? (
          <SheetErrorState
            message={t("翻译记录加载失败：记录还在，只是暂时读不到，请检查网络后重试。")}
            onRetry={() => void history.refetch()}
          />
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--dim)]">
            {t("还没有翻译记录。在聊天或通话中翻译的内容会出现在这里。")}
          </p>
        ) : (
          <>
            <ul className="flex flex-col gap-2.5">
              {rows.map((row) => (
                <li key={row.id} className="rounded-2xl bg-[var(--surface-2)] px-3.5 py-3">
                  <p className="text-base font-medium text-[var(--tr-orig)]">{row.source_text}</p>
                  <p className="mt-1 text-base text-[var(--tr-text)]">{row.translated_text}</p>
                  <div className="mt-1.5 flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-xs whitespace-nowrap text-[var(--faint)]">
                      {row.from_lang === "zh" ? t("中文 → 越南语") : t("越南语 → 中文")} · {fmtDayTime(row.created_at)}
                    </span>
                    <button
                      type="button"
                      aria-label={t("复制译文")}
                      onClick={async () => {
                        // The tick answers the tap at once; it only
                        // reverts if the clipboard actually refuses.
                        setCopiedId(row.id);
                        if (await copyText(row.translated_text)) {
                          setTimeout(() => setCopiedId(null), 1400);
                        } else {
                          setCopiedId(null);
                          notify(t("复制失败：剪贴板不可用，请长按译文手动复制"), "error");
                        }
                      }}
                      className="flex shrink-0 items-center gap-1 text-sm text-[var(--accent)]"
                    >
                      {copiedId === row.id ? I.check(15) : I.copy(15)}
                      {copiedId === row.id ? t("已复制") : t("复制")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            {rows.length >= 30 ? (
              <p className="mt-3 text-center text-xs text-[var(--faint)]">
                {t("仅显示最近 30 条翻译记录")}
              </p>
            ) : null}
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="mt-4 w-full py-2 text-center text-base text-[var(--red)]"
            >
              {t("清空翻译历史")}
            </button>
          </>
        )}
      </div>
    </Sheet>
    <ConfirmSheet
      open={confirmClear}
      title={t("清空全部翻译历史？")}
      message={t("聊天和通话里生成的翻译记录会被删除，无法撤销。聊天消息本身不受影响。")}
      confirmLabel={t("清空历史")}
      onClose={() => setConfirmClear(false)}
      onConfirm={() => clear.mutate()}
    />
    </>
  );
}

export function ChatsPage({ nav }: { nav: Nav }) {
  const qc = useQueryClient();
  const convs = useQuery({
    queryKey: ["conversations"],
    queryFn: () => api.listConversations({}),
  });
  const contacts = useContacts();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchFocus, setSearchFocus] = useState(false);
  // Manual contact tapped: explain + offer add-by-ID instead of
  // opening a room where nothing can be delivered.
  const [manualBlock, setManualBlock] = useState<{ name: string } | null>(null);

  const getOrCreate = useMutation({
    mutationFn: (contactId: number) => api.getOrCreateConversation({ contact_id: contactId }),
    onSuccess: (res, contactId) => {
      const contact = contacts.data?.contacts.find((c) => c.id === contactId);
      qc.invalidateQueries({ queryKey: ["conversations"] });
      setPickerOpen(false);
      nav.openChat({
        id: res.id,
        contact_id: contactId,
        contact_name: contact?.name ?? "",
        contact_note: contact?.note ?? "",
        last_original: "",
        last_translation: "",
        last_sender: null,
        last_at: null,
        message_count: 0,
      });
    },
    onError: () => nav.notify(t("打开会话失败：会话暂时打不开，请检查网络后重试"), "error"),
  });

  const rows = convs.data?.conversations ?? [];
  // Same search as the contacts page: filter by the contact's name
  // or by the latest message's text (original or translation — the
  // row preview shows one of the two depending on the sender).
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (c) =>
        c.contact_name.toLowerCase().includes(q) ||
        c.last_original.toLowerCase().includes(q) ||
        c.last_translation.toLowerCase().includes(q),
    );
  }, [rows, query]);
  const flipRef = useFlipList<HTMLUListElement>(filtered.map((c) => c.id).join(","));

  return (
    <div className="flex h-full flex-col">
      {/* Search travel, same as 联系人: focusing the field sends it
          up into the header's place — the title fades and yields,
          the field translates up, 取消 slides in; results FLIP. */}
      <div
        className="vt-search-head"
        style={
          searchFocus
            ? { transform: "translateY(-10px) scale(0.96)", opacity: 0, pointerEvents: "none" }
            : undefined
        }
        aria-hidden={searchFocus || undefined}
      >
      <PageHeader title={t("聊天")}>
        <HeaderIconButton label={t("翻译历史")} onClick={() => setHistoryOpen(true)}>
          {I.languages(19)}
        </HeaderIconButton>
        <HeaderIconButton
          label={t("新建聊天")}
          onClick={() => {
            if (contacts.isPending) {
              nav.notify(t("联系人加载中，请稍候"));
              return;
            }
            if ((contacts.data?.contacts.length ?? 0) === 0) {
              nav.notify(t("先添加一位联系人，再开始聊天"));
              nav.goContacts();
              return;
            }
            setPickerOpen(true);
          }}
        >
          {I.plus(20)}
        </HeaderIconButton>
      </PageHeader>
      </div>

      <div
        className="vt-search-field shrink-0 px-4 pb-2"
        style={searchFocus ? { transform: "translateY(-66px)" } : undefined}
      >
        <div className="flex items-center gap-2">
          <div className="vt-card flex flex-1 items-center gap-2 rounded-full bg-[var(--surface)] px-3.5 py-2 text-[var(--dim)]">
            {I.search(18)}
            <input
              aria-label={t("搜索聊天")}
              className="min-h-0 w-full bg-transparent text-base text-[var(--text)] outline-none placeholder:text-[var(--faint)]"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => setSearchFocus(true)}
              onBlur={() => {
                if (!query) setSearchFocus(false);
              }}
              placeholder={t("搜索联系人或聊天内容")}
            />
            {query ? (
              <button type="button" aria-label={t("清除搜索")} onClick={() => setQuery("")} className="vt-hit flex shrink-0 items-center justify-center text-[var(--faint)]">
                {I.x(16)}
              </button>
            ) : null}
          </div>
          {searchFocus ? (
            <button
              type="button"
              aria-label={t("取消搜索")}
              onClick={() => {
                setQuery("");
                setSearchFocus(false);
                (document.activeElement as HTMLElement | null)?.blur?.();
              }}
              className="vt-cancel-in shrink-0 text-base font-medium text-[var(--accent)]"
            >
              {t("取消")}
            </button>
          ) : null}
        </div>
      </div>

      <div
        className="vt-search-field min-h-0 flex-1 overflow-y-auto pb-32"
        style={searchFocus ? { transform: "translateY(-66px)" } : undefined}
      >
        {/* Tool entry: AI 助手 is a full-screen page of its own,
            reached from here — the bottom bar stays at the user's
            fixed four tabs. (The standalone 语音翻译 page was
            removed 2026-12-02; live voice translation lives in
            calls now.) Hidden while a search query is active: it
            is not a conversation, and sitting above the results
            (and above the 没有找到会话 state) it read as one. */}
        {!query ? (
        <div className="mx-4 mt-2">
          <button
            type="button"
            onClick={(e) => {
              vibrate(6);
              nav.openAssistant(rectOrigin(e.currentTarget));
            }}
            className="lg-press vt-card flex w-full items-center gap-3 rounded-[20px] bg-[var(--surface)] px-3.5 py-3.5 text-left"
          >
            <span className="tint-lavender flex h-10 w-10 shrink-0 items-center justify-center rounded-full glass-chip text-[var(--accent)]">
              {I.sparkle(20)}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-base font-medium text-[var(--text)]">{t("AI 助手")}</span>
              <span className="block truncate text-xs text-[var(--dim)]">{t("沟通问题随时问")}</span>
            </span>
          </button>
        </div>
        ) : null}

        {convs.isPending ? (
          <SkeletonRows />
        ) : convs.isError ? (
          <ErrorState
            message={convs.error instanceof Error ? convs.error.message : t("请检查网络后重试")}
            onRetry={() => convs.refetch()}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={I.chat(34)}
            title={t("还没有聊天")}
            hint={t("选一位联系人开始对话：你输入中文，译文会自动附在气泡下方；对方说的话粘贴进来即可看到中文。")}

            action={
              <PrimaryButton
                onClick={() => {
                  if (contacts.isPending) {
                    nav.notify(t("联系人加载中，请稍候"));
                    return;
                  }
                  if ((contacts.data?.contacts.length ?? 0) === 0) {
                    nav.notify(t("先添加一位联系人，再开始聊天"));
                    nav.goContacts();
                    return;
                  }
                  setPickerOpen(true);
                }}
              >
                {I.plus(18)} {t("新建聊天")}
              </PrimaryButton>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={I.search(32)}
            title={t("没有找到会话")}
            hint={t("没有与“{query}”匹配的会话，换个关键词试试。", { query })}
          />
        ) : (
          <ul ref={flipRef} className="vt-card mx-4 mt-2 overflow-hidden rounded-[20px] bg-[var(--surface)]">
            {filtered.map((c, idx) => {
              const unread = getConversationUnread(c);
              return (
              <li key={c.id} data-flip-id={c.id}>
                <button
                  type="button"
                  onClick={(e) => {
                    const contact = contacts.data?.contacts.find((x) => x.id === c.contact_id);
                    if (contact && isManualContact(contact)) {
                      setManualBlock({ name: c.contact_name });
                      return;
                    }
                    nav.openChat(c, rectOrigin(e.currentTarget.querySelector("div")));
                  }}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-[var(--surface-2)]"
                >
                  <Avatar name={c.contact_name} size={50} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-base font-medium text-[var(--text)]">
                        {c.contact_name}
                      </span>
                      {c.last_at ? (
                        <span className="shrink-0 text-sm tabular-nums text-[var(--faint)]">
                          {fmtListTime(c.last_at)}
                        </span>
                      ) : null}
                    </span>
                    <span className="mt-0.5 flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm text-[var(--dim)]">
                        {c.message_count === 0
                          ? t("点开开始对话")
                          : c.last_sender === "me"
                            ? c.last_translation || c.last_original
                            : c.last_original}
                      </span>
                      {unread.has ? (
                        unread.count > 0 ? (
                          <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--red)] px-1.5 text-xs font-semibold text-white tabular-nums">
                            {unread.count > 99 ? "99+" : unread.count}
                          </span>
                        ) : (
                          <span aria-label={t("有未读消息")} className="h-2.5 w-2.5 shrink-0 rounded-full bg-[var(--red)]" />
                        )
                      ) : null}
                    </span>
                  </span>
                </button>
                {idx < filtered.length - 1 ? (
                  <div className="ml-[78px] vt-hairline" />
                ) : null}
              </li>
              );
            })}
          </ul>
        )}
        {filtered.length > 0 && !convs.isPending && !convs.isError ? (
          <p className="pt-4 text-center text-xs text-[var(--faint)]">
            {query ? t("找到 {count} 个会话", { count: filtered.length }) : t("共 {count} 个会话", { count: filtered.length })}
          </p>
        ) : null}
      </div>

      <Sheet open={pickerOpen} onClose={() => setPickerOpen(false)} title={t("选择联系人")}>
        {contacts.isPending ? (
          <SkeletonBareRows />
        ) : contacts.isError ? (
          <SheetErrorState
            message={t("联系人加载失败：名单还在，只是暂时读不到，请检查网络后重试。")}
            onRetry={() => void contacts.refetch()}
          />
        ) : (contacts.data?.contacts.length ?? 0) === 0 ? (
          <p className="py-6 text-center text-sm text-[var(--dim)]">
            {t("还没有联系人，先到「联系人」页添加一位再来聊天。")}
          </p>
        ) : (
        <ul className="pb-4">
          {(contacts.data?.contacts ?? []).map((c) => (
            <li key={c.id}>
              <button
                type="button"
                disabled={getOrCreate.isPending}
                onClick={() => {
                  if (isManualContact(c)) {
                    setPickerOpen(false);
                    setManualBlock({ name: c.name });
                    return;
                  }
                  getOrCreate.mutate(c.id);
                }}
                className="flex w-full items-center gap-3 py-2.5 text-left"
              >
                <Avatar name={c.name} size={42} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base font-medium text-[var(--text)]">{c.name}</span>
                  <span className="block truncate text-sm text-[var(--dim)]">{c.note || c.phone || t("越南联系人")}</span>
                </span>
                <span className="text-[var(--faint)]">{I.chevR(18)}</span>
              </button>
            </li>
          ))}
        </ul>
        )}
      </Sheet>

      <TranslationHistorySheet open={historyOpen} onClose={() => setHistoryOpen(false)} notify={nav.notify} />

      {/* Manual contact: no friend relation exists, so the room
          would be a dead end — explain and offer add-by-ID. */}
      <Sheet open={manualBlock !== null} onClose={() => setManualBlock(null)} title={t("还不是越聊好友")}>
        <div className="pb-4">
          <p className="text-base leading-relaxed text-[var(--text)]">
            {t("“{name}”还不是越聊好友：手动记进通讯录的联系人收不到消息，也接不到电话。先用对方的越聊 ID 添加好友。", {
              name: manualBlock?.name ?? "",
            })}
          </p>
          <button
            type="button"
            onClick={() => {
              setManualBlock(null);
              nav.openAddFriend();
            }}
            className="btn-gloss lg-press mt-4 w-full rounded-2xl py-3.5 text-base font-semibold"
          >
            {t("用越聊 ID 添加好友")}
          </button>
          <button
            type="button"
            onClick={() => setManualBlock(null)}
            className="lg-press mt-2.5 w-full rounded-2xl bg-[var(--surface-2)] py-3.5 text-base font-semibold text-[var(--text)]"
          >
            {t("返回")}
          </button>
        </div>
      </Sheet>
    </div>
  );
}
