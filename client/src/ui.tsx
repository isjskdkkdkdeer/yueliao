import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Glass, Switch as GlisseSwitch } from "glisse";
import type { ApiResponse } from "./api";
import type { api } from "./api";
import { getCurrentUiLang, t } from "./i18n";

export type Contact = ApiResponse<typeof api, "listContacts">["contacts"][number];
export type Conversation =
  ApiResponse<typeof api, "listConversations">["conversations"][number];
export type Message = ApiResponse<typeof api, "listMessages">["messages"][number];
export type CallRow = ApiResponse<typeof api, "listCalls">["calls"][number];
export type AppSettings = ApiResponse<typeof api, "getSettings">["settings"];

/* ---------------- icons: AI Canvas Line (aicanvas.me) ----------------
   Every icon in the app comes from the AI Canvas Line set installed
   under ./icons (each file keeps its AI Canvas notice line, as the
   license requires; the About page credits AI Canvas). One stroke
   width app-wide: the set reads --aic-icon-stroke, pinned to 1.8 in
   theme.css to match the app's established fine-line weight. The
   `I` call signature (size in px) is unchanged for every caller. */

import { Users } from "./icons/users";
import { Phone } from "./icons/phone";
import { Video } from "./icons/video";
import { VideoOff } from "./icons/video-off";
import { MessageCircle } from "./icons/message-circle";
import { Gear } from "./icons/gear";
import { Plus } from "./icons/plus";
import { Search } from "./icons/search";
import { X } from "./icons/x";
import { ChevronRight } from "./icons/chevron-right";
import { ChevronLeft } from "./icons/chevron-left";
import { ChevronDown } from "./icons/chevron-down";
import { Mic } from "./icons/mic";
import { MicOff } from "./icons/mic-off";
import { RefreshCcw } from "./icons/refresh-ccw";
import { VolumeHigh } from "./icons/volume-high";
import { Send } from "./icons/send";
import { Languages } from "./icons/languages";
import { Captions } from "./icons/captions";
import { Copy } from "./icons/copy";
import { TrayArrowUp } from "./icons/tray-arrow-up";
import { Check } from "./icons/check";
import { CheckCheck } from "./icons/check-check";
import { Trash } from "./icons/trash";
import { Pen } from "./icons/pen";
import { Clock } from "./icons/clock";
import { Globe } from "./icons/globe";
import { ArrowUpRight } from "./icons/arrow-up-right";
import { ArrowDownLeft } from "./icons/arrow-down-left";
import { TriangleAlert } from "./icons/triangle-alert";
import { Sparkle } from "./icons/sparkle";
import { Bell } from "./icons/bell";
import { BellOff } from "./icons/bell-off";
import { Lock } from "./icons/lock";
import { Key } from "./icons/key";
import { Database } from "./icons/database";
import { Moon } from "./icons/moon";
import { Info } from "./icons/info";
import { User } from "./icons/user";
import { ShieldCheck } from "./icons/shield-check";
import { CircleQuestion } from "./icons/circle-question";
import { LogOut } from "./icons/log-out";
import { Mail } from "./icons/mail";
import { MapPin } from "./icons/map-pin";
import { QrCode } from "./icons/qr-code";
import { PictureInPicture } from "./icons/picture-in-picture";
import { Ellipsis } from "./icons/ellipsis";
import { Wifi } from "./icons/wifi";
import { Activity } from "./icons/activity";
import { Download } from "./icons/download";
import { Book } from "./icons/book";
import { LockOpen } from "./icons/lock-open";

export const I = {
  contacts: (s = 24) => <Users size={s} />,
  phone: (s = 24) => <Phone size={s} />,
  /* Hang-up: the set's phone glyph turned mouthpiece-down, the
     universal end-call orientation. */
  phoneDown: (s = 24) => (
    <Phone size={s} style={{ transform: "rotate(135deg)" }} />
  ),
  video: (s = 24) => <Video size={s} />,
  videoOff: (s = 24) => <VideoOff size={s} />,
  chat: (s = 24) => <MessageCircle size={s} />,
  gear: (s = 24) => <Gear size={s} />,
  plus: (s = 24) => <Plus size={s} />,
  search: (s = 24) => <Search size={s} />,
  x: (s = 24) => <X size={s} />,
  chevR: (s = 24) => <ChevronRight size={s} />,
  chevL: (s = 24) => <ChevronLeft size={s} />,
  mic: (s = 24) => <Mic size={s} />,
  micOff: (s = 24) => <MicOff size={s} />,
  /* Camera flip: the set's circular-arrow glyph, as the old
     hand-drawn flip icon also drew it. */
  flip: (s = 24) => <RefreshCcw size={s} />,
  volume: (s = 24) => <VolumeHigh size={s} />,
  send: (s = 24) => <Send size={s} />,
  languages: (s = 24) => <Languages size={s} />,
  captions: (s = 24) => <Captions size={s} />,
  copy: (s = 24) => <Copy size={s} />,
  share: (s = 24) => <TrayArrowUp size={s} />,
  check: (s = 24) => <Check size={s} />,
  checks: (s = 24) => <CheckCheck size={s} />,
  chevD: (s = 24) => <ChevronDown size={s} />,
  trash: (s = 24) => <Trash size={s} />,
  pencil: (s = 24) => <Pen size={s} />,
  clock: (s = 24) => <Clock size={s} />,
  globe: (s = 24) => <Globe size={s} />,
  callOut: (s = 24) => <ArrowUpRight size={s} />,
  callIn: (s = 24) => <ArrowDownLeft size={s} />,
  alert: (s = 24) => <TriangleAlert size={s} />,
  sparkle: (s = 24) => <Sparkle size={s} />,
  bell: (s = 24) => <Bell size={s} />,
  bellOff: (s = 24) => <BellOff size={s} />,
  lock: (s = 24) => <Lock size={s} />,
  key: (s = 24) => <Key size={s} />,
  database: (s = 24) => <Database size={s} />,
  moon: (s = 24) => <Moon size={s} />,
  info: (s = 24) => <Info size={s} />,
  user: (s = 24) => <User size={s} />,
  shield: (s = 24) => <ShieldCheck size={s} />,
  help: (s = 24) => <CircleQuestion size={s} />,
  logout: (s = 24) => <LogOut size={s} />,
  mail: (s = 24) => <Mail size={s} />,
  pin: (s = 24) => <MapPin size={s} />,
  qr: (s = 24) => <QrCode size={s} />,
  pip: (s = 24) => <PictureInPicture size={s} />,
  more: (s = 24) => <Ellipsis size={s} />,
  wifi: (s = 24) => <Wifi size={s} />,
  activity: (s = 24) => <Activity size={s} />,
  download: (s = 24) => <Download size={s} />,
  book: (s = 24) => <Book size={s} />,
  lockOpen: (s = 24) => <LockOpen size={s} />,
};

/* ---------------- helpers ---------------- */

/* Telegram's avatar palette: warm red, orange, violet, green, cyan,
   blue, pink — flat fills behind a white initial. */
const AVATAR_COLORS = [
  "#E17076", "#F2A24C", "#A695E7", "#7BC862", "#6EC9CB",
  "#65AADD", "#EE7AAE",
];

export function avatarColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length] ?? "#65AADD";
}

export function Avatar({
  name,
  size = 48,
  fontSize,
}: {
  name: string;
  size?: number;
  fontSize?: number;
}) {
  const initial = (name.trim().charAt(0) || "?").toUpperCase();
  return (
    <div
      aria-hidden="true"
      className="flex shrink-0 items-center justify-center rounded-full font-medium text-white select-none"
      style={{
        width: size,
        height: size,
        backgroundColor: avatarColor(name),
        fontSize: fontSize ?? Math.round(size * 0.42),
        /* Crafted depth on the flat identity colour: a hairline
           inner ring, a whisper of top light and a shaded foot —
           shadows only, the fill stays one flat colour. */
        boxShadow:
          "inset 0 0 0 0.5px rgba(0,0,0,0.08), inset 0 6px 10px -6px rgba(255,255,255,0.28), inset 0 -8px 12px -8px rgba(0,0,0,0.22)",
      }}
    >
      {initial}
    </div>
  );
}

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
/* Vietnamese weekday names carry their own prefix (Thứ hai …
   Thứ bảy; Sunday is Chủ nhật), so the vi rendering is just
   "{weekday} {hm}" — never "Thứ Chủ nhật". */
const VI_WEEKDAYS = [
  "Chủ nhật", "Thứ hai", "Thứ ba", "Thứ tư", "Thứ năm", "Thứ sáu", "Thứ bảy",
];

function pad(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function fmtListTime(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return hm;
  const yest = new Date(now);
  yest.setDate(now.getDate() - 1);
  if (
    d.getFullYear() === yest.getFullYear() &&
    d.getMonth() === yest.getMonth() &&
    d.getDate() === yest.getDate()
  )
    return t("昨天 {hm}", { hm });
  const diffDays = Math.floor(
    (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) /
      86400000,
  );
  if (diffDays < 7)
    return getCurrentUiLang() === "vi"
      ? `${VI_WEEKDAYS[d.getDay()]} ${hm}`
      : `周${WEEKDAYS[d.getDay()]} ${hm}`;
  if (d.getFullYear() === now.getFullYear())
    return t("{month}月{day}日", { month: d.getMonth() + 1, day: d.getDate() });
  return t("{year}年{month}月{day}日", {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
  });
}

export function fmtDayTime(iso: string): string {
  const d = new Date(iso);
  return t("{month}月{day}日 {time}", {
    month: d.getMonth() + 1,
    day: d.getDate(),
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  });
}

export function fmtClock(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${pad(m)}:${pad(s)}`;
}

export function fmtDuration(sec: number): string {
  if (sec <= 0) return t("未接通");
  if (sec < 60) return t("{sec} 秒", { sec });
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? t("{m} 分 {s} 秒", { m, s }) : t("{m} 分钟", { m });
}

/* ---------------- continuous-transition plumbing ----------------
   Zachary Zhang patterns 2–10 share these helpers: a morph origin
   (the on-screen centre + size of the element a new surface grows
   out of), a reduced-motion probe, a FLIP list hook (pattern j:
   every row travels from its old rect to its new one on transform
   only), and the title-flight store that hands a tapped settings
   row's position to the push page that follows it (pattern a). */

export interface MorphOrigin {
  cx: number;
  cy: number;
  size: number;
}

export function reducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export const morphTitleOrigin: {
  current: { label: string; cx: number; cy: number } | null;
} = { current: null };

const FLIP_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

export function useFlipList<T extends HTMLElement>(idsKey: string) {
  const ref = useRef<T | null>(null);
  const prev = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const next = new Map<string, DOMRect>();
    const reduced = reducedMotion();
    let enterIdx = 0;
    root
      .querySelectorAll<HTMLElement>("[data-flip-id]")
      .forEach((el) => {
        const id = el.dataset.flipId;
        if (!id) return;
        const r = el.getBoundingClientRect();
        next.set(id, r);
        const p = prev.current.get(id);
        if (reduced) return;
        if (p) {
          const dx = p.left - r.left;
          const dy = p.top - r.top;
          if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
            // A row change (dy plus a big horizontal jump) must not
            // cut diagonally: dip opacity mid-flight instead.
            const wraps = dy !== 0 && Math.abs(dx) > 30;
            el.animate(
              wraps
                ? [
                    { transform: `translate(${dx}px, ${dy}px)`, opacity: "1" },
                    { opacity: "0.3", offset: 0.45 },
                    { transform: "translate(0px, 0px)", opacity: "1" },
                  ]
                : [
                    { transform: `translate(${dx}px, ${dy}px)` },
                    { transform: "translate(0px, 0px)" },
                  ],
              { duration: 380, easing: FLIP_EASE },
            );
          }
        } else if (prev.current.size > 0) {
          // New row: rises in, staggered 25ms per entering row.
          el.animate(
            [
              { opacity: "0", transform: "translateY(14px)" },
              { opacity: "1", transform: "translateY(0px)" },
            ],
            {
              duration: 320,
              easing: FLIP_EASE,
              delay: enterIdx * 25,
              fill: "backwards",
            },
          );
          enterIdx += 1;
        }
      });
    prev.current = next;
  }, [idsKey]);
  return ref;
}

const activeDialogs: HTMLElement[] = [];
const TAB_TARGETS =
  'a[href], button, input, select, textarea, iframe, summary, [contenteditable="true"], [tabindex]';

function useModalKeyboard(open: boolean, close: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  useLayoutEffect(() => {
    closeRef.current = close;
  }, [close]);
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!open || !dialog) return;
    const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    activeDialogs.push(dialog);
    const isTop = () => activeDialogs.at(-1) === dialog;
    const focusDialog = () => dialog.focus({ preventScroll: true });
    // Avoid auto-opening a mobile keyboard when a form sheet opens.
    if (!dialog.contains(document.activeElement)) focusDialog();

    const containFocus = (event: FocusEvent) => {
      if (isTop() && event.target instanceof Node && !dialog.contains(event.target)) {
        focusDialog();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!isTop() || event.defaultPrevented) return;
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        if (!event.repeat) closeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const tabs = Array.from(dialog.querySelectorAll<HTMLElement>(TAB_TARGETS)).filter((el) =>
        el.tabIndex >= 0 &&
        !el.matches(":disabled") &&
        !el.closest('[hidden], [inert], [aria-hidden="true"]') &&
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility === "visible",
      );
      const first = tabs[0];
      const last = tabs.at(-1);
      const current = document.activeElement;
      const inside = tabs.some((el) => el === current);
      if (!first || !last) {
        event.preventDefault();
        focusDialog();
      } else if (!inside || (event.shiftKey ? current === first : current === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("focusin", containFocus);
    return () => {
      const wasTop = isTop();
      const index = activeDialogs.lastIndexOf(dialog);
      if (index !== -1) activeDialogs.splice(index, 1);
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("focusin", containFocus);
      if (!wasTop) return;
      const nextDialog = activeDialogs.at(-1);
      if (restore?.isConnected && (!nextDialog || nextDialog.contains(restore))) {
        restore.focus({ preventScroll: true });
      } else {
        nextDialog?.focus({ preventScroll: true });
      }
    };
  }, [open]);
  return dialogRef;
}

/* Long-press menu (pattern f): grows out of the pressed element's
   corner — the caller passes the element's rect relative to the
   overlay root; the menu is placed above the element when there is
   room, below otherwise, with its transform origin on the corner
   nearest the element. Items carry .vt-menu-item + inline 25ms
   stagger delays. Closing reverses the growth before unmount. */
export function AnchoredMenu({
  anchor,
  label,
  onClose,
  children,
}: {
  anchor: { x: number; y: number; w: number; h: number };
  label: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const close = () => {
    if (closeTimer.current !== undefined) return;
    setClosing(true);
    closeTimer.current = window.setTimeout(onClose, reducedMotion() ? 0 : 190);
  };
  const dialogRef = useModalKeyboard(true, close);
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);
  const MENU_W = 232;
  const cx = anchor.x + anchor.w / 2;
  const left = Math.max(8, cx - MENU_W / 2);
  const above = anchor.y > 280;
  const originX = Math.min(Math.max(cx - left, 12), MENU_W - 12);
  return (
    <div ref={dialogRef} tabIndex={-1} className="absolute inset-0 z-50" role="dialog" aria-modal="true" aria-label={label}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={close}
        className={`absolute inset-0 h-full w-full cursor-default bg-black/35 ${
          closing ? "vt-scrim-out" : "vt-scrim-in"
        }`}
      />
      <div
        className="absolute"
        style={{
          left,
          width: MENU_W,
          top: above ? anchor.y - 10 : anchor.y + anchor.h + 10,
          transform: above ? "translateY(-100%)" : undefined,
        }}
      >
        <div
          className={`vt-card overflow-hidden rounded-[20px] bg-[var(--surface)] py-1.5 ${
            closing ? "vt-menu-out" : "vt-menu-in"
          }`}
          style={{ transformOrigin: `${originX}px ${above ? "100%" : "0%"}` }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export function vibrate(pattern: number | number[] = 10) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* haptics are best-effort */
  }
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/* Keep an in-app swipe separate from Safari's outer edge. Only
   pushed views use this hook. It never writes browser history,
   changes account state or starts on an interactive control. */
export function useSwipeBack(onBack: () => void) {
  type Gesture = {
    root: HTMLElement;
    id: number; x: number; y: number; width: number;
    tracking: boolean; remove: () => void;
  };
  const gesture = useRef<Gesture | null>(null);
  const settling = useRef<{ root: HTMLElement; frame: number; timer?: number } | null>(null);
  const clearPosition = (root: HTMLElement) => {
    root.style.removeProperty("translate");
    delete root.dataset.ylSwipePhase;
  };
  const takeGesture = () => {
    const active = gesture.current;
    gesture.current = null;
    active?.remove();
    return active;
  };
  const finish = (leave: boolean, active = takeGesture()) => {
    if (!active?.tracking) return;
    const { root, width } = active;
    const back = () => { if (leave) { vibrate(6); onBack(); } };
    if (reducedMotion()) { clearPosition(root); back(); return; }
    if (leave) root.dataset.ylSwipePhase = "exit";
    else root.dataset.ylSwipePhase = "return";
    const motion = { root, frame: 0, timer: undefined as number | undefined };
    settling.current = motion;
    motion.frame = window.requestAnimationFrame(() => {
      root.style.translate = leave ? `${width}px 0` : "0px 0";
      motion.timer = window.setTimeout(() => {
        settling.current = null;
        if (!leave) clearPosition(root);
        back();
      }, leave ? 185 : 215);
    });
  };
  useEffect(() => () => {
    const active = gesture.current;
    gesture.current = null;
    active?.remove();
    if (active) {
      active.root.style.removeProperty("translate");
      delete active.root.dataset.ylSwipePhase;
    }
    const motion = settling.current;
    if (motion) {
      window.cancelAnimationFrame(motion.frame);
      window.clearTimeout(motion.timer);
      motion.root.style.removeProperty("translate");
      delete motion.root.dataset.ylSwipePhase;
    }
    settling.current = null;
  }, []);

  return {
    "data-yl-swipe-back": "",
    onTouchStart: (event: React.TouchEvent<HTMLElement>) => {
      if (settling.current) return;
      if (gesture.current) { finish(false); return; }
      const root = event.currentTarget;
      const target = event.target;
      if (!(target instanceof Element) || target.closest("[data-yl-swipe-back]") !== root ||
          target.closest("button,a,input,textarea,select,[contenteditable],[role=slider],[role=dialog],[data-no-swipe]") ||
          event.touches.length !== 1) return;
      const first = event.touches[0];
      if (!first) return;
      const bounds = root.getBoundingClientRect();
      const startX = first.clientX - bounds.left;
      // Reserve the physical outer edge for the browser. Use the left third
      // of the actual page, including when it is inset on a wider display.
      if (first.clientX < 24 || startX < 0 || startX > bounds.width / 3) return;

      const move = (e: TouchEvent) => {
        const state = gesture.current;
        const finger = e.touches[0];
        if (!state || !finger || e.touches.length !== 1 || finger.identifier !== state.id) {
          finish(false);
          return;
        }
        const dx = finger.clientX - state.x;
        const dy = Math.abs(finger.clientY - state.y);
        if (!state.tracking && ((dy > 10 && dy >= dx) || dx < -8)) {
          takeGesture();
          return;
        }
        if (!state.tracking && dx > 10 && dx > dy * 1.7) {
          state.tracking = true;
          if (!reducedMotion()) root.dataset.ylSwipePhase = "drag";
        }
        if (!state.tracking) return;
        if (e.cancelable) e.preventDefault();
        if (root.dataset.ylSwipePhase === "drag") {
          root.style.translate = `${Math.min(state.width, Math.max(0, dx - 10))}px 0`;
        }
      };
      gesture.current = { root, id: first.identifier, x: first.clientX, y: first.clientY, width: bounds.width,
        tracking: false, remove: () => root.removeEventListener("touchmove", move) };
      // Only a deliberate horizontal drag suppresses native scrolling.
      root.addEventListener("touchmove", move, { passive: false });
    },
    onTouchEnd: (event: React.TouchEvent<HTMLElement>) => {
      const active = takeGesture();
      if (!active) return;
      const finger = Array.from(event.changedTouches).find((t) => t.identifier === active.id);
      const dx = finger ? finger.clientX - active.x : 0;
      const dy = finger ? Math.abs(finger.clientY - active.y) : Infinity;
      const leave = !!finger && event.touches.length === 0 && dx >= Math.max(80, active.width * .23) && dx >= dy * 1.7;
      finish(leave, active);
    },
    onTouchCancel: () => finish(false),
  };
}

/* ---------------- primitives ---------------- */

export function Sheet({
  open,
  onClose,
  title,
  ariaLabel,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  ariaLabel?: string;
  children: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ y: number; lastY: number; lastT: number; vy: number; h: number } | null>(null);
  const movedRef = useRef(false);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [touched, setTouched] = useState(false);
  // Drag-close (pattern e): on release the sheet slides the rest of
  // the way at the release velocity's direction instead of vanishing.
  const [exitY, setExitY] = useState<number | null>(null);

  // Every fresh open starts settled, with the entrance animation armed.
  useEffect(() => {
    if (open) {
      setDragY(0);
      setDragging(false);
      setTouched(false);
      setExitY(null);
      dragRef.current = null;
    }
  }, [open ]);

  const closeTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = undefined;
  }, [open]);

  /* Bottom drawer (Tactile): the grab handle is a raised tactile pill
     with a 44pt hit area; dragging it (or tapping it) closes the
     sheet — past min(64px, 15% of its height) or on a downward flick
     it dismisses, otherwise it springs back. */
  const animatedClose = () => {
    if (closeTimer.current !== undefined) return;
    setTouched(true);
    const h = panelRef.current?.offsetHeight ?? 400;
    setExitY(h + 48);
    closeTimer.current = window.setTimeout(onClose, reducedMotion() ? 0 : 340);
  };
  const dialogRef = useModalKeyboard(open, animatedClose);

  if (!open) return null;

  const grabDown = (e: React.PointerEvent) => {
    dragRef.current = {
      y: e.clientY,
      lastY: e.clientY,
      lastT: performance.now(),
      vy: 0,
      h: panelRef.current?.offsetHeight ?? 400,
    };
    movedRef.current = false;
    setDragging(true);
    setTouched(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const grabMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const now = performance.now();
    const dt = Math.max(1, now - d.lastT);
    d.vy = (e.clientY - d.lastY) / dt;
    d.lastY = e.clientY;
    d.lastT = now;
    const dy = Math.max(0, e.clientY - d.y);
    if (dy > 4) movedRef.current = true;
    setDragY(dy);
  };
  const grabUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    setDragging(false);
    const h = panelRef.current?.offsetHeight ?? 400;
    // Release decides by velocity first: a downward flick closes from
    // anywhere, an upward flick reopens, otherwise the nearest end
    // (past ~15% of the sheet's height) wins.
    if (d !== null && d.vy > 0.5 && dragY > 16) {
      animatedClose();
    } else if (d !== null && d.vy < -0.4) {
      setDragY(0);
    } else if (dragY > Math.min(64, h * 0.15)) {
      animatedClose();
    }
    setDragY(0);
  };
  const grabClick = () => {
    // A tap on the handle closes; a click that ends a drag does not.
    if (!movedRef.current) animatedClose();
  };

  // While dragging, the sheet shrinks towards 0.82 at full travel
  // and the scrim thins in proportion — both transform/opacity only.
  const dragH = dragRef.current?.h ?? panelRef.current?.offsetHeight ?? 400;
  const dragScale =
    dragY > 0 ? 1 - Math.min(dragY / Math.max(dragH, 1), 1) * 0.18 : 1;
  const scrimOpacity =
    exitY !== null
      ? 0
      : dragY > 0
        ? Math.max(0, 1 - dragY / (Math.max(dragH, 1) * 0.9))
        : undefined;

  return (
    <div ref={dialogRef} tabIndex={-1} className="absolute inset-0 z-50" role="dialog" aria-modal="true" aria-label={title ?? ariaLabel ?? t("面板")}>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className={`${touched ? "" : "vt-fade-in"} absolute inset-0 h-full w-full cursor-default bg-black/40`}
        style={{
          opacity: scrimOpacity,
          transition: dragging ? "none" : "opacity 0.3s ease-out",
        }}
        onClick={animatedClose}
      />
      {/* Sheet panel = Glisse Glass (regular): the drawer floats
          over the dimmed page and refracts it in Chromium, frost +
          rim light elsewhere. Drag geometry, radius and padding are
          the sheet's own, unchanged. */}
      <Glass
        ref={panelRef}
        variant="regular"
        className={`vt-dialog glisse-surface absolute inset-x-0 bottom-0 max-h-[86%] overflow-y-auto rounded-t-[28px] px-5 pt-1 pb-safe ${
          touched ? "" : "vt-sheet-up"
        }`}
        style={{
          transform:
            exitY !== null
              ? `translateY(${exitY}px)`
              : dragY
                ? `translateY(${dragY}px) scale(${dragScale})`
                : undefined,
          transformOrigin: "50% 100%",
          transition: dragging
            ? "none"
            : reducedMotion() ? "none" : "transform 0.34s cubic-bezier(0.32, 0.72, 0, 1)",
        }}
      >
        <button
          type="button"
          aria-label={t("下拉或点按关闭面板")}
          onClick={(event) => event.detail === 0 ? animatedClose() : grabClick()}
          onPointerDown={grabDown}
          onPointerMove={grabMove}
          onPointerUp={grabUp}
          onPointerCancel={grabUp}
          className="mx-auto flex h-9 w-full cursor-grab touch-none items-start justify-center pt-2 active:cursor-grabbing"
        >
          <span aria-hidden="true" className="vt-grab block h-[5px] w-9 rounded-full" />
        </button>
        {title ? (
          <h2
            onPointerDown={grabDown}
            onPointerMove={grabMove}
            onPointerUp={grabUp}
            onPointerCancel={grabUp}
            className="mb-3 cursor-grab touch-none text-center text-lg font-semibold text-[var(--text)] active:cursor-grabbing"
          >
            {title}
          </h2>
        ) : null}
        {children}
      </Glass>
    </div>
  );
}

export function ConfirmSheet({
  open,
  title,
  message,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message?: string;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} ariaLabel={title}>
      <div className="pb-4">
        <h2 className="text-center text-lg font-semibold text-[var(--text)]">{title}</h2>
        {message ? (
          <p className="mt-1.5 text-center text-sm leading-relaxed text-[var(--dim)]">{message}</p>
        ) : null}
        <button
          type="button"
          className="lg-press mt-5 w-full rounded-2xl bg-[var(--red)] py-3 text-base font-semibold text-white shadow-[0_1px_2px_rgba(120,10,0,0.3)]"
          onClick={() => {
            vibrate(12);
            onConfirm();
          }}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className="lg-press mt-2.5 w-full rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] py-3 text-base font-semibold text-[var(--text)] shadow-[0_1px_2px_rgba(23,33,43,0.12)]"
          style={{ borderWidth: "0.5px" }}
          onClick={onClose}
        >
          {t("取消")}
        </button>
      </div>
    </Sheet>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
  vibrateOnChange = true,
}: {
  options: { value: T; label: string; lang?: string }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  className?: string;
  vibrateOnChange?: boolean;
}) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  const change = (v: T) => {
    if (vibrateOnChange) vibrate(6);
    onChange(v);
  };
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`yl-segment-track relative flex rounded-full p-1 ${className}`}
      onKeyDown={(e) => {
        const current = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'));
        const from = current.indexOf(e.target as HTMLButtonElement);
        const offset = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 :
          e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (from < 0 || (!offset && e.key !== "Home" && e.key !== "End")) return;
        const next = e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 :
          (from + offset + options.length) % options.length;
        e.preventDefault();
        current[next]?.focus();
        const option = options[next];
        if (option && next !== from) change(option.value);
      }}
    >
      <span
        aria-hidden="true"
        className="yl-segment-marker absolute top-1 bottom-1 rounded-full"
        style={{
          left: 4,
          width: `calc((100% - 8px) / ${options.length})`,
          transform: `translateX(${idx * 100}%)`,
        }}
      />
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          lang={o.lang}
          aria-checked={o.value === value}
          tabIndex={idx === i ? 0 : -1}
          onClick={() => change(o.value)}
          className="yl-segment-option relative z-10 min-w-0 flex-1 rounded-full px-1 text-sm"
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  on,
  onChange,
  ariaLabel,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  ariaLabel: string;
}) {
  /* Glisse Switch: the knob lifts into a lens and refracts its
     track, as iOS 26's does. Same controlled contract as before —
     every settings switch in the app renders through here. */
  return (
    <GlisseSwitch
      checked={on}
      aria-label={ariaLabel}
      onCheckedChange={(v) => {
        vibrate(6);
        onChange(v);
      }}
    />
  );
}

export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon: ReactNode;
  title: string;
  hint: string;
  action?: ReactNode;
}) {
  return (
    <div className="vt-fade-in px-4 pt-6">
      {/* Pastel panel from the reference image (gradient + dot grid);
          the icon tile is a solid warm-sand fill — content layer,
          no glass (HIG layering). */}
      <div className="vt-pastel-panel flex flex-col items-center rounded-[28px] px-8 py-10 text-center shadow-[var(--card-shadow)]">
        <div className="vt-card tint-sand flex h-[72px] w-[72px] items-center justify-center rounded-[22px] text-[var(--accent)]">
          {icon}
        </div>
        <h2 className="mt-5 text-xl font-semibold text-[var(--text)]">{title}</h2>
        <p className="mt-1.5 text-sm leading-relaxed text-[var(--pastel-ink-dim)]">{hint}</p>
        {action ? <div className="mt-5">{action}</div> : null}
      </div>
    </div>
  );
}

export function SkeletonRows({ count = 5 }: { count?: number }) {
  return (
    <div className="px-4 pt-2" aria-label={t("加载中")}>
      {/* The skeleton wears the same card the loaded list will:
          rows floating bare on the ambient read as a different
          surface than the card that replaces them. */}
      <div className="vt-card overflow-hidden rounded-[20px] bg-[var(--surface)] px-4 py-1.5">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i}>
            <div className="flex items-center gap-3 py-3">
              <div className="vt-skeleton h-12 w-12 rounded-full" />
              <div className="flex-1">
                <div className="vt-skeleton h-4 w-2/5 rounded-md" />
                <div className="vt-skeleton mt-2 h-3 w-3/5 rounded-md" />
              </div>
            </div>
            {/* The loaded lists separate rows with a hairline at
                exactly this indent (16 + 48 + 12); without it the
                skeleton read as one blank block and the dividers
                popped in when the data landed. */}
            {i < count - 1 ? <div className="ml-[76px] vt-hairline" /> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  // Raw action errors can be English implementation detail ("Failed
  // to fetch", a stack-flavoured message). The interface never shows
  // those as-is: a message carrying any non-ASCII text is interface
  // copy already (a Chinese source string, or its Vietnamese
  // translation via t()) and is shown; a pure-ASCII message is
  // transport detail and the generic retry wording takes its place.
  const shown = /[^\x00-\x7F]/.test(message) ? message : t("请检查网络后重试");
  return (
    <div className="flex flex-col items-center px-8 pt-20 text-center">
      <div className="vt-card flex h-[72px] w-[72px] items-center justify-center rounded-[22px] bg-[var(--surface)] text-[var(--red)]">
        {I.alert(34)}
      </div>
      <h2 className="mt-5 text-xl font-semibold text-[var(--text)]">{t("加载失败")}</h2>
      <p className="mt-1.5 text-sm text-[var(--dim)]">{shown}</p>
      <button
        type="button"
        onClick={onRetry}
        className="btn-gloss lg-press mt-5 rounded-full px-6 py-2.5 text-base font-semibold"
      >
        {t("重新加载")}
      </button>
    </div>
  );
}

/* Bare skeleton rows for sheets and pickers, where the loaded
   list is NOT card-wrapped (contact pickers): avatar disc + two
   lines at the loaded rows' exact rhythm, so the sheet does not
   jump when data lands. */
export function SkeletonBareRows({ count = 4 }: { count?: number }) {
  return (
    <div aria-label={t("加载中")}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 py-2.5">
          <div className="vt-skeleton h-[42px] w-[42px] shrink-0 rounded-full" />
          <div className="min-w-0 flex-1">
            <div className="vt-skeleton h-4 w-2/5 rounded-md" />
            <div className="vt-skeleton mt-2 h-3 w-3/5 rounded-md" />
          </div>
        </div>
      ))}
    </div>
  );
}

/* Two-line skeleton for a settings section whose rows are text
   pairs (glossary terms, saved feedback): same footprint as one
   loaded row, so the section card keeps its height while loading. */
export function SkeletonLines() {
  return (
    <div className="px-4 py-3" aria-label={t("加载中")}>
      <div className="vt-skeleton h-4 w-2/5 rounded-md" />
      <div className="vt-skeleton mt-2 h-3 w-3/5 rounded-md" />
    </div>
  );
}

/* Card-shaped skeletons for card lists (translation history):
   each block matches a loaded card's two text lines + meta row. */
export function SkeletonCards({ count = 3 }: { count?: number }) {
  return (
    <div className="flex flex-col gap-2.5" aria-label={t("加载中")}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="rounded-2xl bg-[var(--surface-2)] px-3.5 py-3">
          <div className="vt-skeleton h-4 w-3/5 rounded-md" />
          <div className="vt-skeleton mt-2 h-4 w-4/5 rounded-md" />
          <div className="vt-skeleton mt-2.5 h-3 w-2/5 rounded-md" />
        </div>
      ))}
    </div>
  );
}

/* Centred load-failure state for sheets: what failed, why it is
   not the user's data disappearing, and the one next step. Same
   Chinese-message guard as ErrorState. */
export function SheetErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const shown = /[^\x00-\x7F]/.test(message) ? message : t("请检查网络后重试");
  return (
    <div className="py-6 text-center">
      <p className="flex items-center justify-center gap-1.5 text-sm text-[var(--dim)]">
        <span className="text-[var(--red)]">{I.alert(15)}</span>
        {shown}
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="glass-chip lg-press mt-3 rounded-full px-4 py-2 text-sm font-medium text-[var(--accent)]"
      >
        {t("重试")}
      </button>
    </div>
  );
}

/* Compact load-failure row for settings sections: sits where the
   rows would, so a failed section reads as failed — never as
   "empty" — with its retry right there. */
export function LoadErrorRow({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  const shown = /[^\x00-\x7F]/.test(message) ? message : t("请检查网络后重试");
  return (
    <div className="flex items-center gap-2.5 px-4 py-3">
      <span className="shrink-0 text-[var(--red)]">{I.alert(17)}</span>
      <span className="min-w-0 flex-1 text-sm text-[var(--dim)]">{shown}</span>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 text-sm font-medium text-[var(--accent)]"
      >
        {t("重试")}
      </button>
    </div>
  );
}

export function PrimaryButton({
  children,
  onClick,
  disabled,
  ariaLabel,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        vibrate(8);
        onClick();
      }}
      className="btn-gloss lg-press inline-flex items-center gap-1.5 rounded-full px-6 py-3 text-base font-semibold disabled:opacity-40"
    >
      {children}
    </button>
  );
}
