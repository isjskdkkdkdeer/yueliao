import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "./fields.generated" with { type: "macro" };
import { fileToBase64 } from "./rpc";
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { mapAuthError } from "./authErrors";
import {
  getCurrentUiLang,
  getUiLangPref,
  resolveUiLang,
  seedUiLangPref,
  setCurrentUiLang,
  setUiLangPref,
  t,
  type UiLangPref,
} from "./i18n";
import { MIC_AUDIO_CONSTRAINTS } from "./mic";
import QRCode from "react-qr-code";
import {
  Avatar,
  ConfirmSheet,
  EmptyState,
  I,
  LoadErrorRow,
  PrimaryButton,
  Segmented,
  Sheet,
  SkeletonLines,
  Toggle,
  copyText,
  fmtDayTime,
  morphTitleOrigin,
  reducedMotion,
  useSwipeBack,
  type AppSettings,
} from "./ui";
import { TranslationHistorySheet } from "./pages";
import { NetworkDiagnostics } from "./netdiag";
import { startTelegramLogin, telegramRedirectUri } from "./telegram";
import { clearSessionToken, getSessionToken, setSessionToken } from "./session";
/* The welcome hero icon: the user's own uploaded app-icon artwork
   (YL letters + speech bubble on a pastel squircle), used as-is —
   never redrawn or recoloured. The JPEG carries black matte
   corners outside its squircle, so the hero clips it with an
   iOS-style rounded crop (see the logged-out branch below). */
import ylAppIcon from "./assets/yl-app-icon.jpg";

const FIELDS = actionFields<typeof Actions>();

type SettingsPatch = Parameters<typeof api.updateSettings>[0];
type UpdateFn = (
  patch: SettingsPatch,
  opts?: { onSuccess?: () => void },
) => void;

const FALLBACK_SETTINGS: AppSettings = {
  profile_name: "我",
  gender: "hidden",
  region: "",
  email: "",
  account_id: "",
  signature: "",
  theme: "light",
  subtitle_size: "standard",
  auto_translate: true,
  notify_messages: true,
  notify_calls: true,
  show_online: true,
  read_receipts: true,
  two_factor: false,
  ui_language: "zh",
  default_from: "zh",
  default_to: "vi",
  no_translate_lang: "none",
  logged_out: false,
  account_email: "",
  account_provider: "none",
  telegram_username: "",
  profile_picture: "",
  livekit_api_secret_set: false,
  livekit_configured: false,
};

/* Profile avatar: the Telegram picture (taken from the verified
   ID token at first authorization) when the account has one,
   otherwise the initial-letter avatar. The picture is a remote
   Telegram CDN URL — if it fails to load the letter avatar takes
   over, so a dead link never leaves a blank circle. */
function ProfileAvatar({
  s,
  size,
  fontSize,
}: {
  s: AppSettings;
  size: number;
  fontSize: number;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  if (s.profile_picture && !imgFailed) {
    return (
      <img
        src={s.profile_picture}
        alt=""
        width={size}
        height={size}
        onError={() => setImgFailed(true)}
        className="shrink-0 rounded-full object-cover select-none"
        style={{ width: size, height: size }}
        draggable={false}
      />
    );
  }
  return <Avatar name={s.profile_name} size={size} fontSize={fontSize} />;
}

function Section({
  title,
  footnote,
  tight,
  plain,
  children,
}: {
  title?: string;
  footnote?: string;
  /** Tighter top gap — used by the settings home list only, so the
      whole list fits one screen; sub-pages keep the roomier rhythm. */
  tight?: boolean;
  /** No card, no title, no margins: the children render flat.
      Used when the section's content lives inside a sheet, whose
      own padding and title already frame it. */
  plain?: boolean;
  children: React.ReactNode;
}) {
  if (plain) return <>{children}</>;
  return (
    <section className={tight ? "mt-4" : "mt-7"}>
      {title ? (
        <h2 className="px-4 pb-2 text-sm font-semibold text-[var(--dim)]">{title}</h2>
      ) : null}
      <div className="vt-card mx-4 overflow-hidden rounded-[20px] bg-[var(--surface)]">{children}</div>
      {footnote ? (
        <p className="px-4 pt-2 text-sm leading-relaxed text-[var(--faint)]">{footnote}</p>
      ) : null}
    </section>
  );
}

/* Telegram-style settings row: a small coloured icon tile, the label,
   then the right side — a value, a switch, or a chevron. Rows breathe
   at Telegram's rhythm (~52px) and dividers start after the icon tile,
   not at the card edge. */
function Row({
  icon,
  tint,
  label,
  sub,
  value,
  chevron,
  control,
  onClick,
  danger,
  last,
  tight,
}: {
  icon?: React.ReactNode;
  tint?: string;
  label: string;
  sub?: string;
  value?: string;
  chevron?: boolean;
  control?: React.ReactNode;
  onClick?: () => void;
  danger?: boolean;
  last?: boolean;
  /** Shorter row padding — settings home list only (see Section). */
  tight?: boolean;
}) {
  const inner = (
    <>
      {icon ? (
        <span
          aria-hidden="true"
          className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] text-white"
          style={tint ? { backgroundColor: tint } : undefined}
        >
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-base ${danger ? "text-[var(--red)]" : "text-[var(--text)]"}`}>
          {label}
        </span>
        {sub ? <span className="block truncate text-sm text-[var(--dim)]">{sub}</span> : null}
      </span>
      {value ? (
        <span className="max-w-[58%] min-w-0 truncate text-right text-base tabular-nums text-[var(--dim)]">{value}</span>
      ) : null}
      {control}
      {chevron ? <span className="shrink-0 text-[var(--faint)]">{I.chevR(17)}</span> : null}
    </>
  );
  return (
    <div>
      {onClick ? (
        <button
          type="button"
          onClick={(e) => {
            // Title flight (pattern a): remember where this row's
            // label sits so the push page's header title can fly
            // from exactly there; the list title shrinks into the
            // back label on the page that follows.
            const r = e.currentTarget.getBoundingClientRect();
            morphTitleOrigin.current = {
              label,
              cx: r.left + r.width / 2,
              cy: r.top + r.height / 2,
            };
            onClick();
          }}
          className={`flex w-full items-center gap-3 px-4 ${tight ? "py-2" : "py-3"} text-left active:bg-[var(--surface-2)]`}
        >
          {inner}
        </button>
      ) : (
        <div className={`flex w-full items-center gap-3 px-4 ${tight ? "py-2" : "py-3"}`}>{inner}</div>
      )}
      {!last ? <div className={`vt-hairline ${icon ? "ml-[58px]" : "ml-4"}`} /> : null}
    </div>
  );
}

/* Progressive disclosure (02 做减法）: low-frequency items live behind
   one extra tap in a collapsed "更多设置" / "高级设置" group instead of
   occupying the page by default. Nothing is removed — the group header
   is a plain settings row (icon tile + label + rotating chevron, same
   pattern as the FAQ accordion) and expanding it renders the exact
   same sections, rows and controls as before, fully functional. */
function MoreSettings({
  label = t("更多设置"),
  sub,
  children,
}: {
  label?: string;
  sub?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Section>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-[var(--surface-2)]"
        >
          <span
            aria-hidden="true"
            className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] bg-[#8e8e93] text-white"
          >
            {I.more(17)}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-base text-[var(--text)]">{label}</span>
            {sub ? (
              <span className="block truncate text-sm text-[var(--dim)]">{sub}</span>
            ) : null}
          </span>
          <span
            className="shrink-0 text-[var(--faint)] transition-transform duration-200"
            style={{ transform: open ? "rotate(180deg)" : undefined }}
          >
            {I.chevD(17)}
          </span>
        </button>
      </Section>
      {open ? children : null}
    </>
  );
}

/* Second-level page shell: slides in from the right over the settings
   menu, with the shared push header (back button + centred title). */
function SubPage({
  title,
  backLabel,
  onBack,
  children,
}: {
  title: string;
  backLabel: string;
  onBack: () => void;
  children: React.ReactNode;
}) {
  const swipe = useSwipeBack(onBack);
  // Scrolling condenses the header title into the top bar (pattern a,
  // second half): past a short scroll the centred title settles
  // smaller and dimmer while the bar stays put.
  const [scrolled, setScrolled] = useState(false);
  return (
    <div
      className="vt-push-in absolute inset-0 z-30 flex flex-col"
      style={{ background: "var(--ambient)" }}
      {...swipe}
    >
      <PushHeader title={title} backLabel={backLabel} onBack={onBack} condensed={scrolled} />
      <div
        className="min-h-0 flex-1 overflow-y-auto pb-12"
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 36)}
      >
        {children}
      </div>
    </div>
  );
}

/* ---------------- 个人资料 ---------------- */

type Gender = AppSettings["gender"];
const GENDER_LABEL: Record<Gender, string> = {
  male: "男",
  female: "女",
  hidden: "不显示",
};

type ProfileEditField = "name" | "gender" | "region" | "email" | "signature";
const EDIT_TITLES: Record<ProfileEditField, string> = {
  name: "编辑名字",
  gender: "编辑性别",
  region: "编辑地区",
  email: "编辑邮箱",
  signature: "编辑签名",
};

function ProfilePage({
  s,
  update,
  notify,
  onBack,
  onGoSecurity,
}: {
  s: AppSettings;
  update: UpdateFn;
  notify: (m: string, tone?: "ok" | "error") => void;
  onBack: () => void;
  /* When an account is bound, the 邮箱 row goes straight to the
     账号安全 page (where the verified email change lives) instead
     of only pointing there with a toast. */
  onGoSecurity: () => void;
}) {
  const [editField, setEditField] = useState<ProfileEditField | null>(null);
  const [draft, setDraft] = useState("");
  const [genderDraft, setGenderDraft] = useState<Gender>("hidden");
  const [fieldError, setFieldError] = useState("");
  const [qrOpen, setQrOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  const openEdit = (field: ProfileEditField) => {
    setFieldError("");
    if (field === "name") setDraft(s.profile_name);
    if (field === "region") setDraft(s.region);
    if (field === "email") setDraft(s.email);
    if (field === "signature") setDraft(s.signature);
    if (field === "gender") setGenderDraft(s.gender);
    setEditField(field);
  };

  const copyId = async () => {
    if (!s.account_id) return;
    const ok = await copyText(s.account_id);
    if (ok) {
      setCopied(true);
      notify(t("ID 已复制"));
    } else {
      notify(t("复制失败，请长按 ID 手动复制"), "error");
    }
  };

  const saveEdit = () => {
    if (!editField) return;
    const done = () => {
      setEditField(null);
      notify(t("资料已更新"));
    };
    if (editField === "gender") {
      update({ gender: genderDraft }, { onSuccess: done });
      return;
    }
    const v = draft.trim();
    if (editField === "name") {
      if (!v) {
        setFieldError(t("名字不能为空"));
        return;
      }
      update({ profile_name: v }, { onSuccess: done });
    } else if (editField === "region") {
      update({ region: v }, { onSuccess: done });
    } else if (editField === "email") {
      if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
        setFieldError(t("邮箱格式不正确"));
        return;
      }
      update({ email: v }, { onSuccess: done });
    } else if (editField === "signature") {
      update({ signature: v }, { onSuccess: done });
    }
  };

  const unset = t("未设置");

  return (
    <SubPage title={t("个人资料")} backLabel={t("返回设置")} onBack={onBack}>
      {/* Generous top spacing: the hero card must clear the title bar
          with room to spare so the 88px avatar always renders whole
          inside the card, never clipped by the header or the scroll
          container's top edge. */}
      <div className="mx-4 mt-6">
        <div className="vt-card flex w-full flex-col items-center rounded-[24px] px-4 pt-8 pb-6">
          <ProfileAvatar s={s} size={88} fontSize={36} />
          <span className="mt-3 max-w-full truncate text-xl font-semibold text-[var(--text)]">
            {s.profile_name}
          </span>
          {s.signature ? (
            <span className="mt-0.5 max-w-full truncate text-sm text-[var(--dim)]">{s.signature}</span>
          ) : null}
          <span
            className={`mt-1 flex items-center gap-1.5 text-sm font-medium ${
              s.show_online ? "text-[var(--green)]" : "text-[var(--faint)]"
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-2 w-2 rounded-full ${s.show_online ? "bg-[var(--green)]" : "bg-[var(--faint)]"}`}
            />
            {s.show_online ? t("在线") : t("离线")}
          </span>
        </div>
      </div>

      {/* Field order fixed by the user: 名字、性别、地区、邮箱、ID、二维码、签名（手机号已按用户要求整体移除，账号只留邮箱） */}
      <Section title={t("资料")} footnote={t("ID 是唯一账号，生成后不可修改。邮箱是登录账号的凭证，要更换请到「设置 → 账号安全」通过验证码修改。")}>
        <Row label={t("名字")} value={s.profile_name} chevron onClick={() => openEdit("name")} />
        <Row label={t("性别")} value={t(GENDER_LABEL[s.gender])} chevron onClick={() => openEdit("gender")} />
        <Row
          label={t("地区")}
          value={s.region ? s.region : unset}
          chevron
          onClick={() => openEdit("region")}
        />
        <Row
          label={t("邮箱")}
          value={s.email ? s.email : unset}
          chevron
          onClick={() => (s.account_email ? onGoSecurity() : openEdit("email"))}
        />
        <Row
          label="ID"
          value={s.account_id}
          control={
            <button
              type="button"
              aria-label={t("复制 ID")}
              onClick={copyId}
              className={`vt-hit flex h-8 w-8 shrink-0 items-center justify-center rounded-full active:bg-[var(--surface-3)] ${
                copied ? "text-[var(--green)]" : "text-[var(--accent)]"
              }`}
            >
              {copied ? I.check(17) : I.copy(17)}
            </button>
          }
        />
        <Row
          label={t("二维码")}
          control={
            s.account_id ? (
              <span aria-hidden="true" className="shrink-0 rounded-md bg-white p-1">
                <QRCode value={s.account_id} size={30} style={{ height: 30, width: 30 }} />
              </span>
            ) : undefined
          }
          chevron
          onClick={() => setQrOpen(true)}
        />
        <Row
          label={t("签名")}
          value={s.signature ? s.signature : unset}
          chevron
          onClick={() => openEdit("signature")}
          last
        />
      </Section>

      {/* 在线状态 is a display preference, not identity data — it
          drops behind 更多设置 so the identity fields own the page. */}
      <MoreSettings sub={t("在线状态显示")}>
        <Section title={t("状态")}>
          <Row
            icon={I.user(17)}
            tint="#34c759"
            label={t("在线状态")}
            sub={t("资料卡上显示「在线」")}
            control={
              <Toggle
                ariaLabel={t("在线状态")}
                on={s.show_online}
                onChange={(v) => update({ show_online: v })}
              />
            }
            last
          />
        </Section>
      </MoreSettings>

      {/* Per-field editor */}
      <Sheet
        open={editField !== null}
        onClose={() => setEditField(null)}
        title={editField ? t(EDIT_TITLES[editField]) : undefined}
      >
        <div className="pb-4">
          {editField === "gender" ? (
            <div role="radiogroup" aria-label={t("性别")} className="overflow-hidden rounded-2xl bg-[var(--surface-2)]">
              {(Object.keys(GENDER_LABEL) as Gender[]).map((g, i, arr) => (
                <div key={g}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={genderDraft === g}
                    onClick={() => setGenderDraft(g)}
                    className="flex w-full items-center px-4 py-3 text-left active:bg-[var(--surface-2)]"
                  >
                    <span className="flex-1 text-base text-[var(--text)]">{t(GENDER_LABEL[g])}</span>
                    {genderDraft === g ? (
                      <span className="text-[var(--accent)]">{I.check(18)}</span>
                    ) : null}
                  </button>
                  {i < arr.length - 1 ? <div className="vt-hairline ml-4" /> : null}
                </div>
              ))}
            </div>
          ) : editField === "name" ? (
            <>
              <label htmlFor="profile-name" className="mb-1.5 block text-sm text-[var(--dim)]">
                {t("显示名字")}
              </label>
              <input
                id="profile-name"
                {...FIELDS.updateSettings.profile_name}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
                placeholder={t("例如：小陈")}
                autoComplete="off"
              />
            </>
          ) : editField === "region" ? (
            <>
              <label htmlFor="profile-region" className="mb-1.5 block text-sm text-[var(--dim)]">
                {t("地区")}
              </label>
              <input
                id="profile-region"
                {...FIELDS.updateSettings.region}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
                placeholder={t("例如：广东 深圳")}
                autoComplete="off"
              />
            </>
          ) : editField === "email" ? (
            <>
              <label htmlFor="profile-email" className="mb-1.5 block text-sm text-[var(--dim)]">
                {t("邮箱")}
              </label>
              <input
                id="profile-email"
                {...FIELDS.updateSettings.email}
                type="email"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
                placeholder={t("例如：name@example.com")}
                autoComplete="email"
              />
            </>
          ) : editField === "signature" ? (
            <>
              <label htmlFor="profile-signature" className="mb-1.5 block text-sm text-[var(--dim)]">
                {t("个性签名")}
              </label>
              <textarea
                id="profile-signature"
                {...FIELDS.updateSettings.signature}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={3}
                className="vt-well w-full resize-none rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
                placeholder={t("写一句介绍自己的话…")}
              />
            </>
          ) : null}
          {fieldError ? (
            <p role="alert" className="pt-2 text-sm text-[var(--red)]">
              {fieldError}
            </p>
          ) : null}
          {/* Explicit cancel + save: the sheet sits above every app
              layer (tab bar included), so both actions stay visible
              and tappable with the safe area respected. */}
          <div className="mt-4 flex gap-2.5 pb-2">
            <button
              type="button"
              onClick={() => setEditField(null)}
              className="lg-press rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] px-6 py-3.5 text-base font-semibold text-[var(--text)] shadow-[0_1px_2px_rgba(23,33,43,0.12)]"
              style={{ borderWidth: "0.5px" }}
            >
              {t("取消")}
            </button>
            <button
              type="button"
              onClick={saveEdit}
              className="btn-gloss lg-press flex-1 rounded-2xl py-3.5 text-base font-semibold"
            >
              {t("保存修改")}
            </button>
          </div>
        </div>
      </Sheet>

      {/* Enlarged QR: generated from the ID itself, ID printed below */}
      <Sheet open={qrOpen} onClose={() => setQrOpen(false)} title={t("我的二维码")}>
        <div className="flex flex-col items-center pb-4">
          <Avatar name={s.profile_name} size={52} fontSize={22} />
          <p className="mt-2 text-base font-semibold text-[var(--text)]">{s.profile_name}</p>
          {s.account_id ? (
            <div className="mt-4 rounded-[20px] bg-white p-4 shadow-[0_1px_2px_rgba(23,33,43,0.14)]">
              <QRCode value={s.account_id} size={208} style={{ height: 208, width: 208 }} />
            </div>
          ) : null}
          <p className="mt-3 text-base font-medium text-[var(--text)]">{s.account_id}</p>
          <p className="mt-1 px-6 text-center text-sm leading-relaxed text-[var(--dim)]">
            {t("扫码内容就是这个 ID，对方扫码即可按 ID 找到你。")}
          </p>
          <button
            type="button"
            onClick={copyId}
            className="btn-gloss lg-press mt-4 w-full rounded-2xl py-3.5 text-base font-semibold"
          >
            {t("复制 ID")}
          </button>
        </div>
      </Sheet>
    </SubPage>
  );
}

/* ---------------- 账号（邮箱 + 验证码） ----------------
   Real accounts: registration, login (password OR emailed code)
   and email change are all proven by a 6-digit code the server
   mails through Resend. When the server has no mail key, the
   server says so (mail_configured=false) and the forms below
   show 邮件服务未配置 instead of pretending a code is coming. */

const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function errText(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

/* One code sender per purpose: owns the code input value, the
   60-second resend countdown (the server enforces the same
   cooldown) and the send result line. Failures never clear the
   form: the email and the typed code stay exactly as entered so
   the user retries in place. */
function useEmailCode(purpose: "register" | "login" | "change") {
  const [code, setCode] = useState("");
  const [countdown, setCountdown] = useState(0);
  const [notice, setNotice] = useState("");
  const [unconfigured, setUnconfigured] = useState(false);
  /* Remaining guesses for the outstanding code (the server allows
     5 per code): reset on every successful send, burned one at a
     time by a wrong-code submit through noteWrongCode(). The
     submit handler reads it so a wrong-code error can say how
     many tries are left. */
  const attemptsLeftRef = useRef(5);
  useEffect(() => {
    if (countdown <= 0) return;
    const t = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [countdown]);
  const sendMutation = useMutation({
    mutationFn: async (email: string) =>
      await api.sendEmailCode({
        email,
        purpose,
        session_token: getSessionToken(),
      }),
    onSuccess: (res) => {
      if (!res.mail_configured) {
        setUnconfigured(true);
        setNotice("");
        return;
      }
      setUnconfigured(false);
      attemptsLeftRef.current = 5;
      setNotice(
        t(
          "验证码已发送到邮箱，10 分钟内有效。没收到？请检查垃圾邮件文件夹，并确认邮箱地址无误。",
        ),
      );
      setCountdown(60);
    },
    onError: (e) => {
      const mapped = mapAuthError(e);
      /* A cooldown error carries the server's own wait: feed it
         into the countdown so the resend button shows the same
         number instead of a stale 60. */
      if (mapped.kind === "cooldown" && mapped.seconds) {
        setCountdown(mapped.seconds);
      }
      if (mapped.kind === "unknown") {
        /* Network drop or anything unrecognised while sending:
           the send-specific fallback, not the generic line. */
        setNotice(t("验证码发送失败：邮件没有发出，请确认邮箱地址后重试"));
      } else {
        setNotice(mapped.message);
      }
    },
  });
  const send = (emailRaw: string) => {
    const v = emailRaw.trim();
    if (!EMAIL_OK.test(v)) {
      setNotice(t("请先填写正确的邮箱"));
      return;
    }
    setNotice("");
    sendMutation.mutate(v);
  };
  /* Burns one of the 5 guesses and returns how many are left. */
  const noteWrongCode = () => {
    attemptsLeftRef.current = Math.max(0, attemptsLeftRef.current - 1);
    return attemptsLeftRef.current;
  };
  return {
    code,
    setCode,
    countdown,
    notice,
    unconfigured,
    send,
    sending: sendMutation.isPending,
    noteWrongCode,
  };
}

type CodeTools = ReturnType<typeof useEmailCode>;

function CodeField({
  id,
  tools,
  email,
  fieldProps,
  welcome = false,
  outerClassName,
}: {
  id: string;
  tools: CodeTools;
  email: string;
  fieldProps: Record<string, unknown>;
  /* Welcome page only: margin on the field wrapper (the 10px
     inter-field gap where no label holds the spacing). */
  outerClassName?: string;
  /* Welcome (logged-out) page: no field label — the code input
     carries its key icon and the send button sits INSIDE the
     input's right edge (like the reference's 获取验证码), so the
     field costs exactly one 48px row. Everywhere else the field
     renders exactly as before. */
  welcome?: boolean;
}) {
  const sendLabel =
    tools.countdown > 0
      ? t("{countdown} 秒后重发", { countdown: tools.countdown })
      : tools.sending
        ? t("发送中…")
        : t("发送验证码");
  if (welcome) {
    return (
      <>
        <div className={`relative ${outerClassName ?? ""}`}>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[var(--faint)]"
          >
            {I.key(20)}
          </span>
          <input
            id={id}
            {...fieldProps}
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label={t("邮箱验证码")}
            value={tools.code}
            onChange={(e) => tools.setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
            className="vt-well h-12 w-full rounded-2xl pr-[8.5rem] pl-11 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
            placeholder={t("6 位验证码")}
          />
          <button
            type="button"
            disabled={tools.sending || tools.countdown > 0}
            onClick={() => tools.send(email)}
            className="lg-press absolute top-1/2 right-2 max-w-[7.75rem] -translate-y-1/2 truncate rounded-full px-2 py-1.5 text-[13px] font-medium whitespace-nowrap text-[var(--accent)] disabled:opacity-40"
          >
            {sendLabel}
          </button>
        </div>
        {tools.unconfigured ? (
          <p role="alert" className="pt-2 text-sm text-[var(--red)]">
            {t("邮件服务未配置，验证码暂时发不出去。请稍后再试，或联系客服。")}
          </p>
        ) : tools.notice ? (
          <p className="pt-2 text-sm text-[var(--dim)]">{tools.notice}</p>
        ) : null}
      </>
    );
  }
  return (
    <>
      <label htmlFor={id} className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
        {t("邮箱验证码")}
      </label>
      <div className="flex gap-2.5">
        <input
          id={id}
          {...fieldProps}
          inputMode="numeric"
          autoComplete="one-time-code"
          value={tools.code}
          onChange={(e) => tools.setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          className="vt-well min-w-0 flex-1 rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
          placeholder={t("6 位验证码")}
        />
        <button
          type="button"
          disabled={tools.sending || tools.countdown > 0}
          onClick={() => tools.send(email)}
          className="lg-press shrink-0 rounded-xl bg-[var(--surface-2)] px-4 py-2.5 text-base font-medium text-[var(--accent)] disabled:opacity-40"
        >
          {sendLabel}
        </button>
      </div>
      {tools.unconfigured ? (
        <p role="alert" className="pt-2 text-sm text-[var(--red)]">
          {t("邮件服务未配置，验证码暂时发不出去。请稍后再试，或联系客服。")}
        </p>
      ) : tools.notice ? (
        <p className="pt-2 text-sm text-[var(--dim)]">{tools.notice}</p>
      ) : null}
    </>
  );
}

/* Auth text field with a leading AI Canvas Line icon inside the well
   (welcome page only). The icon is decorative; the input keeps its
   field props, placeholder and behaviour — only the chrome changes.
   Outside the welcome page the plain well input renders as before. */
function AuthField({
  welcome,
  icon,
  outerClassName,
  ...inputProps
}: {
  welcome: boolean;
  icon: React.ReactNode;
  /* Welcome page only: margin on the icon-well wrapper (the
     10px inter-field gap, since welcome fields carry no labels
     to hold the spacing). Ignored outside the welcome page. */
  outerClassName?: string;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  if (!welcome) {
    return (
      <input
        {...inputProps}
        className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
      />
    );
  }
  return (
    <div className={`relative ${outerClassName ?? ""}`}>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-[var(--faint)]"
      >
        {icon}
      </span>
      <input
        {...inputProps}
        className="vt-well h-12 w-full rounded-2xl pr-3.5 pl-11 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
      />
    </div>
  );
}

/* Login / register panel. Login is email + password OR email +
   code (both real, user's choice); registration is email + code
   + a password for later password logins. On success the server
   returns the fresh settings and the panel's owner just closes —
   the settings query already carries the signed-in state. */
export function AuthPanel({
  notify,
  embedded = false,
  welcome = false,
  onOpenTerms,
}: {
  notify: (m: string, tone?: "ok" | "error") => void;
  /* Inside the 账号安全 sheet the panel must not wear its page
     chrome: the Section card + mx-4 would compound with the
     sheet's own px-5 into a double inset and a card inside the
     drawer. Embedded renders the same form flat, ruled by the
     sheet's padding alone. */
  embedded?: boolean;
  /* Logged-out welcome page: no Section card, no 登录/注册 title
     (a link under the card switches between the two forms),
     fields carry their leading icons. State, mutations and
     validation are shared — only the chrome differs. */
  welcome?: boolean;
  /* Welcome page only: opens the in-app 用户协议 / 隐私政策
     pages from the terms checkbox. The settings card and the
     账号安全 sheet never show the checkbox, so they never pass
     this. */
  onOpenTerms?: (which: "terms" | "privacy") => void;
}) {
  const qc = useQueryClient();
  const mailStatus = useQuery({
    queryKey: ["mail-status"],
    queryFn: () => api.getMailStatus({}),
  });
  // The logged-out welcome page opens on the register form (the
  // user's 首页注册 request); the settings card and the 账号安全
  // sheet keep opening on login.
  const [tab, setTab] = useState<"login" | "register">(
    welcome ? "register" : "login",
  );
  const [method, setMethod] = useState<"password" | "code">("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  /* Welcome register form only: the terms checkbox. Registration
     must not submit until it is ticked (submitRegister guards on
     it); the settings card and the sheet never render it. */
  const [agreed, setAgreed] = useState(false);
  const loginCode = useEmailCode("login");
  const registerCode = useEmailCode("register");
  /* Telegram login: the config query only ever returns the
     public client ID plus a configured flag — the secret stays
     on the server. When the server has no bot credentials the
     button still renders, and tapping it explains the situation
     instead of starting a flow that cannot finish. */
  const tgConfig = useQuery({
    queryKey: ["telegram-config"],
    queryFn: () => api.getTelegramAuthConfig({}),
  });
  const startTelegram = async () => {
    setError("");
    const cfg = tgConfig.data;
    if (!cfg?.configured || !cfg.client_id) {
      setError(t("Telegram 登录暂未配置，请稍后再试"));
      return;
    }
    /* Pre-flight: Telegram only processes logins whose
       redirect_uri was pre-registered in @BotFather (Login
       Widget → Allowed URLs); without that registration its
       authorize page is a plain-text dead end ("redirect_uri
       required") with no way back. The server probe replays the
       authorize request and reports that exact refusal, so the
       warning can name the missing step — and the exact callback
       URL to register — right here. The probe fails open: any
       doubt and the flow proceeds exactly as before. */
    try {
      const check = await api.checkTelegramLoginReady({
        redirect_uri: telegramRedirectUri(),
      });
      if (check.configured && !check.ready) {
        if (check.problem === "redirect_uri_not_registered") {
          setError(
            t(
              "Telegram 登录还没开通：回调地址没有在 @BotFather 登记。请打开 @BotFather → 这个机器人 → Login Widget → Allowed URLs，添加：{redirect_uri}",
              { redirect_uri: telegramRedirectUri() },
            ),
          );
        } else {
          setError(t("Telegram 登录暂未配置，请稍后再试"));
        }
        return;
      }
    } catch {
      /* Probe unreachable — proceed with the redirect as before. */
    }
    try {
      await startTelegramLogin(cfg.client_id);
    } catch {
      setError(t("无法打开 Telegram 授权页，请检查网络后重试"));
    }
  };
  const telegramBlock = (
    <>
      <div className="mt-5 flex items-center gap-3" aria-hidden="true">
        <span className="h-px flex-1 bg-[var(--hairline)]" />
        <span className="text-[13px] text-[var(--faint)]">{t("或")}</span>
        <span className="h-px flex-1 bg-[var(--hairline)]" />
      </div>
      <button
        type="button"
        onClick={() => void startTelegram()}
        className="lg-press mt-4 flex h-[50px] w-full items-center justify-center gap-2 rounded-full bg-[#229ed9] text-base font-semibold text-white disabled:opacity-50"
      >
        <span aria-hidden="true" className="-ml-0.5 flex">{I.send(19)}</span>
        {t("使用 Telegram 登录")}
      </button>
      <p className="pt-2.5 text-center text-[13px] leading-relaxed text-[var(--faint)]">
        {t("首次授权会自动注册，之后直接登录")}
      </p>
    </>
  );

  const applySession = (
    res: { settings: AppSettings; session_token?: string },
    msg: string,
  ) => {
    // Keep this device's session token: it is what makes this
    // phone's login its own, separate from any other phone's.
    if (res.session_token) setSessionToken(res.session_token);
    qc.setQueryData(["settings"], { settings: res.settings });
    notify(msg);
  };
  /* Submit failures go through the bilingual mapper, never the raw
     server string: in Vietnamese mode a Chinese-only error is no
     better than no message. The form state (email, code, password)
     is left exactly as entered — the user retries in place. */
  const fail = (e: unknown) => setError(mapAuthError(e).message);
  /* Code submits burn one of the 5 guesses on a wrong code, so the
     error can say how many tries are left. Other failures (expired,
     too many attempts, already registered) map as-is. */
  const failWithCode = (tools: CodeTools) => (e: unknown) => {
    const mapped = mapAuthError(e);
    if (mapped.kind === "wrongCode") {
      setError(
        mapAuthError(e, { attemptsLeft: tools.noteWrongCode() }).message,
      );
    } else {
      setError(mapped.message);
    }
  };

  const loginPwMutation = useMutation({
    mutationFn: async () =>
      await api.loginWithPassword({ email: email.trim(), password }),
    onSuccess: (res) => applySession(res, t("已登录")),
    onError: fail,
  });
  const loginCodeMutation = useMutation({
    mutationFn: async () =>
      await api.loginWithCode({ email: email.trim(), code: loginCode.code }),
    onSuccess: (res) => applySession(res, t("已登录")),
    onError: failWithCode(loginCode),
  });
  const registerMutation = useMutation({
    mutationFn: async () =>
      await api.registerAccount({
        email: email.trim(),
        code: registerCode.code,
        password,
      }),
    onSuccess: (res) => applySession(res, t("注册成功，已登录")),
    onError: failWithCode(registerCode),
  });

  const checkEmail = (): boolean => {
    if (!EMAIL_OK.test(email.trim())) {
      setError(t("邮箱格式不正确"));
      return false;
    }
    return true;
  };
  const submitLogin = () => {
    setError("");
    if (!checkEmail()) return;
    if (method === "password") {
      if (!password) {
        setError(t("请输入密码"));
        return;
      }
      loginPwMutation.mutate();
    } else {
      if (!/^\d{6}$/.test(loginCode.code)) {
        setError(t("请输入 6 位验证码"));
        return;
      }
      loginCodeMutation.mutate();
    }
  };
  const submitRegister = () => {
    setError("");
    /* The terms checkbox gates registration on the welcome page:
       the button stays tappable so the user gets a clear hint
       instead of a dead button. */
    if (welcome && !agreed) {
      setError(t("请先阅读并同意用户协议与隐私政策"));
      return;
    }
    if (!checkEmail()) return;
    if (!/^\d{6}$/.test(registerCode.code)) {
      setError(t("请输入 6 位验证码"));
      return;
    }
    if (password.length < 6) {
      setError(t("密码至少 6 位"));
      return;
    }
    registerMutation.mutate();
  };

  const busy =
    loginPwMutation.isPending ||
    loginCodeMutation.isPending ||
    registerMutation.isPending;

  /* The one primary button: on the welcome page it is the flat
     near-black ink button (#17171D) as a big pill; the settings
     card and the embedded sheet keep the app's gloss primary. */
  const primaryBtn = welcome
    ? "btn-ink lg-press mt-3 flex h-[50px] w-full items-center justify-center rounded-full text-base font-semibold disabled:opacity-50"
    : "btn-gloss lg-press mt-4 w-full rounded-2xl py-3.5 text-base font-semibold disabled:opacity-50";

  /* The form body is written once and shared by the welcome page,
     the settings card and the embedded sheet — only the wrapper
     differs, so the three surfaces can never drift apart. */
  const mailBanner =
    mailStatus.data && !mailStatus.data.configured ? (
      <div
        className={
          welcome
            ? "mb-3 flex gap-2.5 px-5"
            : `vt-card flex gap-2.5 rounded-[20px] px-4 py-3 ${
                embedded ? "mb-4" : "mx-4 mt-4"
              }`
        }
      >
        <span className="mt-0.5 shrink-0 text-[var(--orange)]">{I.alert(18)}</span>
        <p
          className={
            welcome
              ? "text-[13px] leading-snug text-[var(--dim)]"
              : "text-sm leading-relaxed text-[var(--dim)]"
          }
        >
          {t("邮件服务未配置，验证码暂时发不出去。请稍后再试，或联系客服。")}
        </p>
      </div>
    ) : null;

  const formBody = (
    <>
      {/* On the welcome page the link under the card switches
          login / register, so there is no segmented switcher
          here; the settings card and the sheet keep it. */}
      {welcome ? null : (
        <Segmented
          ariaLabel={t("登录或注册")}
          value={tab}
          onChange={(v) => {
            setTab(v);
            setError("");
          }}
          options={[
            { value: "login", label: t("登录") },
            { value: "register", label: t("注册") },
          ]}
        />
      )}
      {/* Welcome page: no per-field labels — the placeholder and
          the in-well icon name the field, like the reference. The
          settings card and the sheet keep their labels (and the
          label's mt-4 is the card's top spacing there). */}
      {welcome ? null : (
        <label htmlFor="auth-email" className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
          {t("邮箱")}
        </label>
      )}
      <AuthField
        welcome={welcome}
        icon={I.mail(20)}
        id="auth-email"
        aria-label={t("邮箱")}
        {...FIELDS.registerAccount.email}
        type="email"
        autoComplete="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        placeholder="name@example.com"
      />

      {tab === "login" ? (
        <>
          <div className={welcome ? "mt-2.5" : "mt-4"}>
            <Segmented
              ariaLabel={t("登录方式")}
              value={method}
              onChange={(v) => {
                setMethod(v);
                setError("");
              }}
              options={[
                { value: "password", label: t("密码登录") },
                { value: "code", label: t("验证码登录") },
              ]}
            />
          </div>
          {method === "password" ? (
            <>
              {welcome ? null : (
                <label htmlFor="auth-password" className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
                  {t("密码")}
                </label>
              )}
              <AuthField
                welcome={welcome}
                icon={I.lock(20)}
                id="auth-password"
                aria-label={t("密码")}
                outerClassName={welcome ? "mt-2.5" : undefined}
                {...FIELDS.loginWithPassword.password}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("注册时设置的密码")}
              />
            </>
          ) : (
            <CodeField
              id="auth-login-code"
              tools={loginCode}
              email={email}
              fieldProps={FIELDS.loginWithCode.code}
              welcome={welcome}
            />
          )}
          {error ? (
            <p role="alert" className="pt-2 text-sm text-[var(--red)]">{error}</p>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={submitLogin}
            className={primaryBtn}
          >
            {t("登录")}
          </button>
        </>
      ) : (
        <>
          <CodeField
            id="auth-register-code"
            tools={registerCode}
            email={email}
            fieldProps={FIELDS.registerAccount.code}
            welcome={welcome}
            outerClassName={welcome ? "mt-2.5" : undefined}
          />
          {welcome ? null : (
            <label htmlFor="auth-new-password" className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
              {t("设置密码")}
            </label>
          )}
          <AuthField
            welcome={welcome}
            icon={I.lock(20)}
            id="auth-new-password"
            aria-label={t("设置密码")}
            outerClassName={welcome ? "mt-2.5" : undefined}
            {...FIELDS.registerAccount.password}
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t("至少 6 位，之后可用密码登录")}
          />
          {/* The welcome page's terms checkbox is NOT in the
              card: it renders small at the very bottom of the
              page, under the login/register switch link (see the
              welcome wrapper below). The settings card and the
              sheet never showed it. */}
          {error ? (
            <p role="alert" className="pt-2 text-sm text-[var(--red)]">{error}</p>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={submitRegister}
            className={primaryBtn}
          >
            {welcome ? (
              <>
                {t("注册并进入越聊")} <span aria-hidden="true">→</span>
              </>
            ) : (
              t("注册并登录")
            )}
          </button>
          {welcome ? null : (
            <p className="pt-3 text-sm leading-relaxed text-[var(--faint)]">
              {t("注册要用邮箱验证码确认这个邮箱是你的；密码只存哈希，验证码 10 分钟内有效。")}
            </p>
          )}
        </>
      )}
      {telegramBlock}
    </>
  );

  /* Welcome page: the form sits in ONE soft white rounded card
     on the pearl ambient (compact 16px padding, fine border,
     faint shadow — .vt-card carries the border/shadow); a centred
     link 14px under the card switches between the register and
     login forms, and the small terms checkbox line sits 10px
     under that (register form only — it gates registration in
     submitRegister, exactly as before). */
  if (welcome) {
    return (
      <div className="vt-fade-in">
        {mailBanner}
        <div className="mx-5">
          <div className="vt-card rounded-[28px] p-4">{formBody}</div>
        </div>
        <div className="px-6 pt-3.5 text-center">
          <button
            type="button"
            onClick={() => {
              setTab(tab === "register" ? "login" : "register");
              setError("");
            }}
            className="lg-press text-[15px] leading-[22px] font-medium text-[var(--accent)]"
          >
            {tab === "register" ? t("已有账号？立即登录") : t("还没有账号？去注册")}
          </button>
        </div>
        {tab === "register" ? (
          <div className="flex items-start justify-center gap-2 px-8 pt-2.5">
            <input
              id="auth-agree"
              type="checkbox"
              checked={agreed}
              onChange={(e) => {
                setAgreed(e.target.checked);
                if (e.target.checked) setError("");
              }}
              aria-label={t("我已阅读并同意用户协议与隐私政策")}
              className="mt-[1px] h-4 w-4 shrink-0 accent-[#17171d]"
            />
            <span className="text-[12.5px] leading-[20px] text-[var(--dim)]">
              {/* The two document names are buttons opening the
                  real in-app pages; the surrounding words are
                  labels for the same checkbox, so tapping the
                  text ticks it while tapping a document name
                  opens that page (the buttons sit outside any
                  label, so they never toggle the box by
                  accident). Explicit spaces between the parts:
                  JSX drops the line breaks, and Vietnamese
                  needs the spaces ("với Điều khoản sử dụng và
                  …"); in Chinese the spaces simply set the two
                  links apart. */}
              <label htmlFor="auth-agree" className="cursor-pointer">
                {t("我已阅读并同意")}
              </label>{" "}
              <button
                type="button"
                onClick={() => onOpenTerms?.("terms")}
                className="font-medium text-[var(--accent)]"
              >
                {t("用户协议")}
              </button>{" "}
              <label htmlFor="auth-agree" className="cursor-pointer">
                {t("与")}
              </label>{" "}
              <button
                type="button"
                onClick={() => onOpenTerms?.("privacy")}
                className="font-medium text-[var(--accent)]"
              >
                {t("隐私政策")}
              </button>
            </span>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div>
      {mailBanner}
      <Section plain={embedded} title={tab === "login" ? t("登录") : t("注册")}>
        <div className={embedded ? "py-1" : "px-4 py-3"}>{formBody}</div>
      </Section>
    </div>
  );
}

/* Change-email sheet: the code goes to the NEW address, and the
   server only moves the account after the code checks out. */
function ChangeEmailSheet({
  open,
  onClose,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  notify: (m: string, tone?: "ok" | "error") => void;
}) {
  const qc = useQueryClient();
  const [newEmail, setNewEmail] = useState("");
  const [error, setError] = useState("");
  const tools = useEmailCode("change");
  const mutation = useMutation({
    mutationFn: async () =>
      await api.changeAccountEmail({
        new_email: newEmail.trim(),
        code: tools.code,
        session_token: getSessionToken(),
      }),
    onSuccess: (res) => {
      if (res.session_token) setSessionToken(res.session_token);
      qc.setQueryData(["settings"], { settings: res.settings });
      notify(t("登录邮箱已修改"));
      onClose();
    },
    onError: (e) => {
      const mapped = mapAuthError(e);
      if (mapped.kind === "wrongCode") {
        setError(
          mapAuthError(e, { attemptsLeft: tools.noteWrongCode() }).message,
        );
      } else if (mapped.kind === "unknown") {
        setError(t("修改失败：没有保存成功，请检查网络后重试"));
      } else {
        setError(mapped.message);
      }
    },
  });
  const submit = () => {
    setError("");
    if (!EMAIL_OK.test(newEmail.trim())) {
      setError(t("邮箱格式不正确"));
      return;
    }
    if (!/^\d{6}$/.test(tools.code)) {
      setError(t("请输入 6 位验证码"));
      return;
    }
    mutation.mutate();
  };
  return (
    <Sheet open={open} onClose={onClose} title={t("修改登录邮箱")}>
      <div className="pb-4">
        <label htmlFor="change-email" className="mb-1.5 block text-sm text-[var(--dim)]">
          {t("新邮箱")}
        </label>
        <input
          id="change-email"
          {...FIELDS.changeAccountEmail.new_email}
          type="email"
          autoComplete="email"
          value={newEmail}
          onChange={(e) => setNewEmail(e.target.value)}
          className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
          placeholder="name@example.com"
        />
        <CodeField
          id="change-email-code"
          tools={tools}
          email={newEmail}
          fieldProps={FIELDS.changeAccountEmail.code}
        />
        {error ? (
          <p role="alert" className="pt-2 text-sm text-[var(--red)]">{error}</p>
        ) : null}
        <div className="mt-4 flex gap-2.5 pb-2">
          <button
            type="button"
            onClick={onClose}
            className="lg-press rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] px-6 py-3.5 text-base font-semibold text-[var(--text)] shadow-[0_1px_2px_rgba(23,33,43,0.12)]"
            style={{ borderWidth: "0.5px" }}
          >
            {t("取消")}
          </button>
          <button
            type="button"
            disabled={mutation.isPending}
            onClick={submit}
            className="btn-gloss lg-press flex-1 rounded-2xl py-3.5 text-base font-semibold disabled:opacity-50"
          >
            {t("验证并修改")}
          </button>
        </div>
        <p className="text-sm leading-relaxed text-[var(--faint)]">
          {t("验证码会发到新邮箱，验证通过才会换；换完用新邮箱登录，资料和记录不变。")}
        </p>
      </div>
    </Sheet>
  );
}

/* ---------------- 账号安全 ---------------- */

function SecurityPage({
  s,
  update,
  notify,
  onBack,
}: {
  s: AppSettings;
  update: UpdateFn;
  notify: (m: string, tone?: "ok" | "error") => void;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const [authOpen, setAuthOpen] = useState(false);
  const [changeEmailOpen, setChangeEmailOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [pwError, setPwError] = useState("");
  void update;

  const pwMutation = useMutation({
    mutationFn: async () =>
      await api.changePassword({
        current_password: curPw,
        new_password: newPw,
        session_token: getSessionToken(),
      }),
    onSuccess: (res) => {
      qc.setQueryData(["settings"], res);
      setPwOpen(false);
      notify(t("密码已修改"));
    },
    onError: (e) => setPwError(errText(e, t("修改失败：没有保存成功，请检查网络后重试"))),
  });

  const openPw = () => {
    setCurPw("");
    setNewPw("");
    setConfirmPw("");
    setPwError("");
    setPwOpen(true);
  };

  const hasAccount = s.account_provider !== "none";
  const isTelegram = s.account_provider === "telegram";
  /* Account deletion: two sequential confirmations (the second
     spells out exactly what is lost), then the server deletes
     the account and its related data and closes the session —
     the returned settings are the logged-out ones, so the app
     falls back to the welcome page on its own. */
  const [deleteStep, setDeleteStep] = useState<0 | 1 | 2>(0);
  const deleteMutation = useMutation({
    mutationFn: async () =>
      await api.deleteAccount({ session_token: getSessionToken() }),
    onSuccess: (res) => {
      clearSessionToken();
      qc.setQueryData(["settings"], res);
      setDeleteStep(0);
      notify(t("账号已注销"));
    },
    onError: () => {
      setDeleteStep(0);
      notify(t("注销失败，请检查网络后重试"), "error");
    },
  });

  return (
    <SubPage title={t("账号安全")} backLabel={t("返回设置")} onBack={onBack}>
      <Section
        title={t("账号")}
        footnote={
          isTelegram
            ? t("当前账号通过 Telegram 登录：授权由 Telegram 完成，越聊不保存你的 Telegram 密码。")
            : t("账号只用邮箱：注册、登录和改邮箱都用邮箱验证码确认，密码只保存哈希。")
        }
      >
        {isTelegram ? (
          <Row
            icon={I.send(17)}
            tint="#229ed9"
            label={t("登录方式")}
            value={
              s.telegram_username
                ? `Telegram @${s.telegram_username}`
                : "Telegram"
            }
            last
          />
        ) : (
          <>
            <Row
              icon={I.user(17)}
              tint="#65aadd"
              label={t("登录邮箱")}
              value={hasAccount ? s.account_email : t("未注册")}
              last={!hasAccount}
            />
            {hasAccount ? (
              <Row
                icon={I.mail(17)}
                tint="#34c759"
                label={t("修改邮箱")}
                sub={t("向新邮箱发验证码，验证通过才换")}
                chevron
                onClick={() => setChangeEmailOpen(true)}
                last
              />
            ) : (
              <div className="flex gap-2.5 px-4 py-3">
                <button
                  type="button"
                  onClick={() => setAuthOpen(true)}
                  className="btn-gloss lg-press flex-1 rounded-2xl py-3 text-base font-semibold"
                >
                  {t("注册 / 登录")}
                </button>
              </div>
            )}
          </>
        )}
      </Section>

      {/* 修改密码 and the device list are occasional, not daily —
          they drop behind 更多设置； the account itself (login email,
          change email, register/login) stays on the surface. The
          password section only exists for email accounts — a
          Telegram account has no password to change. */}
      <MoreSettings sub={isTelegram ? t("登录设备") : t("修改密码、登录设备")}>
        {isTelegram ? null : (
          <Section title={t("密码")}>
            <Row
              icon={I.lock(17)}
              tint="#ff9500"
              label={t("修改密码")}
              sub={hasAccount ? t("用当前密码验证后设置新密码") : t("先注册或登录账号")}
              chevron
              onClick={() => (hasAccount ? openPw() : setAuthOpen(true))}
              last
            />
          </Section>
        )}

        <Section title={t("登录设备")} footnote={t("设备列表为本地记录，目前只有这台设备，没有其他设备的登录记录。")}>
          <Row
            icon={I.user(17)}
            tint="#8e8e93"
            label={t("本机 · 当前设备")}
            sub={t("此浏览器 · 刚刚活跃")}
            value={t("当前")}
            last
          />
        </Section>
      </MoreSettings>

      {hasAccount ? (
        <Section title={t("注销账号")}>
          <Row
            icon={I.trash(17)}
            tint="#ff3b30"
            label={t("注销账号")}
            sub={t("删除账号及相关数据，无法恢复")}
            danger
            chevron
            onClick={() => setDeleteStep(1)}
            last
          />
        </Section>
      ) : null}

      <Sheet open={authOpen} onClose={() => setAuthOpen(false)} title={t("账号")}>
        <div className="pb-4">
          <AuthPanel notify={notify} embedded />
        </div>
      </Sheet>

      <ChangeEmailSheet
        open={changeEmailOpen}
        onClose={() => setChangeEmailOpen(false)}
        notify={notify}
      />

      <Sheet open={pwOpen} onClose={() => setPwOpen(false)} title={t("修改密码")}>
        <div className="pb-4">
          <label htmlFor="pw-current" className="mb-1.5 block text-sm text-[var(--dim)]">
            {t("当前密码")}
          </label>
          <input
            id="pw-current"
            {...FIELDS.changePassword.current_password}
            type="password"
            value={curPw}
            onChange={(e) => setCurPw(e.target.value)}
            className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
            placeholder={t("输入当前密码")}
            autoComplete="current-password"
          />
          <label htmlFor="pw-new" className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
            {t("新密码")}
          </label>
          <input
            id="pw-new"
            {...FIELDS.changePassword.new_password}
            type="password"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
            placeholder={t("至少 6 位")}
            autoComplete="new-password"
          />
          <label htmlFor="pw-confirm" className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
            {t("确认新密码")}
          </label>
          <input
            id="pw-confirm"
            type="password"
            value={confirmPw}
            onChange={(e) => setConfirmPw(e.target.value)}
            className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
            placeholder={t("再次输入新密码")}
            autoComplete="new-password"
          />
          {pwError ? (
            <p role="alert" className="pt-2 text-sm text-[var(--red)]">
              {pwError}
            </p>
          ) : null}
          <div className="mt-4 flex gap-2.5 pb-2">
            <button
              type="button"
              onClick={() => setPwOpen(false)}
              className="lg-press rounded-2xl border border-[var(--card-border)] bg-[var(--surface)] px-6 py-3.5 text-base font-semibold text-[var(--text)] shadow-[0_1px_2px_rgba(23,33,43,0.12)]"
              style={{ borderWidth: "0.5px" }}
            >
              {t("取消")}
            </button>
            <button
              type="button"
              disabled={pwMutation.isPending}
              onClick={() => {
                if (newPw.length < 6) {
                  setPwError(t("新密码至少 6 位"));
                  return;
                }
                if (newPw !== confirmPw) {
                  setPwError(t("两次输入的新密码不一致"));
                  return;
                }
                setPwError("");
                pwMutation.mutate();
              }}
              className="btn-gloss lg-press flex-1 rounded-2xl py-3.5 text-base font-semibold disabled:opacity-50"
            >
              {t("保存新密码")}
            </button>
          </div>
        </div>
      </Sheet>

      <ConfirmSheet
        open={deleteStep === 1}
        title={t("注销账号？")}
        message={t("注销后，你的越聊号会被删除，好友将无法再通过越聊号找到你。这个操作无法恢复。")}
        confirmLabel={t("继续注销")}
        onClose={() => setDeleteStep(0)}
        onConfirm={() => setDeleteStep(2)}
      />
      <ConfirmSheet
        open={deleteStep === 2}
        title={t("确认注销账号")}
        message={t("账号及相关数据将被永久删除，并立即退出登录。本机的聊天与通话记录会保留，与退出登录时一样。")}
        confirmLabel={t("注销并删除")}
        onClose={() => setDeleteStep(0)}
        onConfirm={() => deleteMutation.mutate()}
      />
    </SubPage>
  );
}

/* ---------------- 翻译 ---------------- */

function TranslateSettingsPage({
  s,
  update,
  notify,
  onBack,
  onOpenGlossary,
  onOpenAccent,
}: {
  s: AppSettings;
  update: UpdateFn;
  notify: (m: string, tone?: "ok" | "error") => void;
  onBack: () => void;
  onOpenGlossary: () => void;
  onOpenAccent: () => void;
}) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const stt = useQuery({
    queryKey: ["stt-status"],
    queryFn: () => api.getSttStatus({}),
  });
  const dgConfigured = stt.data?.deepgram_configured === true;
  const gqConfigured = stt.data?.groq_configured === true;
  const fmtUsage = (sec: number) =>
    sec >= 60
      ? t("{m} 分 {s} 秒", { m: Math.floor(sec / 60), s: Math.round(sec % 60) })
      : t("{sec} 秒", { sec: Math.round(sec) });
  const chanState = (configured: boolean, healthy: boolean) =>
    stt.isPending ? "…" : !configured ? t("未配置") : healthy ? t("已配置 · 正常") : t("已配置 · 探测未通");
  const providerName = (p: string) =>
    p === "groq" ? "Groq Whisper" : "Deepgram Nova-3";
  const switches = stt.data?.recent_switches ?? [];
  const tr = useQuery({
    queryKey: ["translation-status"],
    queryFn: () => api.getTranslationStatus({}),
  });
  const glmConfigured = tr.data?.glm_configured === true;
  const gptConfigured = tr.data?.gpt_configured === true;
  const chanStateTr = (configured: boolean, healthy: boolean) =>
    tr.isPending ? "…" : !configured ? t("未配置") : healthy ? t("已配置 · 正常") : t("已配置 · 探测未通");
  const fmtChars = (n: number) => t("{n} 字符", { n: n.toLocaleString("zh-CN") });
  const trChannelName = (c: string) =>
    c === "glm" ? "GLM-4-Flash" : c === "gpt" ? "GPT" : t("应用内置引擎");
  const trSwitches = tr.data?.recent_switches ?? [];
  const other = (l: "zh" | "vi"): "zh" | "vi" => (l === "zh" ? "vi" : "zh");

  const setFrom = (v: "zh" | "vi") => {
    if (v === s.default_to) update({ default_from: v, default_to: other(v) });
    else update({ default_from: v });
  };
  const setTo = (v: "zh" | "vi") => {
    if (v === s.default_from) update({ default_to: v, default_from: other(v) });
    else update({ default_to: v });
  };

  return (
    <SubPage title={t("翻译和字幕")} backLabel={t("返回设置")} onBack={onBack}>
      <Section title={t("翻译")}>
        <Row
          icon={I.languages(17)}
          tint="#34c759"
          label={t("消息自动翻译")}
          sub={t("发送后自动附上译文")}
          control={
            <Toggle
              ariaLabel={t("消息自动翻译")}
              on={s.auto_translate}
              onChange={(v) => update({ auto_translate: v })}
            />
          }
          last
        />
      </Section>

      <Section
        title={t("商贸词库")}
        footnote={t("词库里的译法优先于通用翻译：内置中越商贸词，也可以加你自己的产品名、公司名。聊天和通话字幕的翻译都会先命中词库。")}
      >
        <Row
          icon={I.book(17)}
          tint="#0088ff"
          label={t("我的词库")}
          sub={t("内置商贸词 + 我的术语")}
          chevron
          onClick={onOpenGlossary}
          last
        />
      </Section>

      <Section
        title={t("文字翻译")}
        footnote={t("聊天、通话字幕、翻译历史都走同一套翻译通道：GLM-4-Flash 为主通道（有智谱直连密钥走直连，否则走 OpenRouter 上的 GLM 免费模型），GPT 为第二通道（OpenRouter 免费模型）——主通道调用失败（网络 / 鉴权 / 额度 / 服务错误）时自动切换，恢复后自动切回，每次切换都记入下方记录。两条通道的密钥都只在服务端配置；都未配置时由应用内置引擎翻译（本应用一直以来的方式）。词库译法在 GLM / GPT 通道上优先命中。本月用量按原文字符数分通道真实累计。")}
      >
        <Row
          icon={I.languages(17)}
          tint="#0088ff"
          label="GLM-4-Flash"
          sub={
            tr.data?.glm_route === "direct"
              ? t("主通道 · 直连智谱")
              : tr.data?.glm_route === "openrouter"
                ? t("主通道 · 经 OpenRouter 免费模型")
                : t("主通道 · 中越互译")
          }
          value={chanStateTr(glmConfigured, tr.data?.glm_healthy === true)}
        />
        <Row
          icon={I.languages(17)}
          tint="#34c759"
          label="GPT"
          sub={t("第二通道 · OpenRouter 免费模型")}
          value={chanStateTr(gptConfigured, tr.data?.gpt_healthy === true)}
        />
        <Row
          icon={I.activity(17)}
          tint="#34c759"
          label={t("当前通道")}
          sub={t("自动路由现在走的通道")}
          value={
            tr.isPending
              ? "…"
              : tr.data
                ? trChannelName(tr.data.active_channel)
                : t("读取失败")
          }
        />
        <Row
          icon={I.clock(17)}
          tint="#ff9500"
          label={t("本月用量 · GLM")}
          sub={glmConfigured ? t("GLM 已翻译原文") : t("未配置，暂无用量")}
          value={glmConfigured ? fmtChars(tr.data?.glm_month_chars ?? 0) : t("0 字符")}
        />
        <Row
          icon={I.clock(17)}
          tint="#ff9500"
          label={t("本月用量 · GPT")}
          sub={gptConfigured ? t("GPT 已翻译原文") : t("未配置，暂无用量")}
          value={gptConfigured ? fmtChars(tr.data?.gpt_month_chars ?? 0) : t("0 字符")}
        />
        <Row
          icon={I.clock(17)}
          tint="#ff9500"
          label={t("本月用量 · 内置引擎")}
          sub={t("内置引擎已翻译原文（单独记账，不占任何通道的免费额度）")}
          value={fmtChars(tr.data?.inference_month_chars ?? 0)}
          last
        />
      </Section>

      <Section
        title={t("翻译通道切换记录")}
        footnote={t("翻译主备通道每次自动切换都写一条：时间、从哪条切到哪条、切换原因（失败通道返回的真实错误）。没有切换过就是空的。")}
      >
        {trSwitches.length === 0 ? (
          <div className="px-4 py-3">
            <p className="text-base text-[var(--dim)]">{t("暂无切换记录")}</p>
          </div>
        ) : (
          trSwitches.map((sw, i) => (
            <Row
              key={`${sw.at}-${i}`}
              icon={I.flip(17)}
              tint="#ff9500"
              label={`${trChannelName(sw.from_channel)} → ${trChannelName(sw.to_channel)}`}
              sub={`${new Date(sw.at).toLocaleString("zh-CN", { hour12: false })} · ${sw.reason}`}
              last={i === trSwitches.length - 1}
            />
          ))
        )}
      </Section>

      <Section
        title={t("语音识别")}
        footnote={t("通话字幕的语音识别通道：Deepgram 为主通道，Groq Whisper 为备用——主通道调用失败（网络 / 鉴权 / 额度 / 服务错误）时自动切换，恢复后自动切回，每次切换都记入下方记录。两条通道的密钥都只在服务端配置；都未配置时回退到浏览器自带识别，通话页会照实标注当前通道。本月用量按各通道每次返回的音频时长分别真实累计（Groq 免费档：每小时 7200 秒音频、每天 2000 次）。")}
      >
        <Row
          icon={I.mic(17)}
          tint="#0088ff"
          label="Deepgram Nova-3"
          sub={t("主通道 · 通话实时识别 · 中文 / 越南语")}
          value={chanState(dgConfigured, stt.data?.deepgram_healthy === true)}
        />
        <Row
          icon={I.mic(17)}
          tint="#8e8e93"
          label="Groq Whisper"
          sub={t("备用通道 · Whisper Large V3 Turbo · 主通道故障时自动接管")}
          value={chanState(gqConfigured, stt.data?.groq_healthy === true)}
        />
        <Row
          icon={I.activity(17)}
          tint="#34c759"
          label={t("当前通道")}
          sub={t("自动路由现在走的通道")}
          value={
            stt.isPending
              ? "…"
              : stt.data?.active_provider === "deepgram"
                ? "Deepgram"
                : stt.data?.active_provider === "groq"
                  ? t("Groq（已切换）")
                  : t("无（未配置）")
          }
        />
        <Row
          icon={I.clock(17)}
          tint="#ff9500"
          label={t("本月用量 · Deepgram")}
          sub={dgConfigured ? t("Deepgram 已转写音频") : t("未配置，暂无用量")}
          value={dgConfigured ? fmtUsage(stt.data?.deepgram_month_seconds ?? 0) : t("0 秒")}
        />
        <Row
          icon={I.clock(17)}
          tint="#ff9500"
          label={t("本月用量 · Groq")}
          sub={gqConfigured ? t("Groq 已转写音频（免费档每小时 7200 秒、每天 2000 次）") : t("未配置，暂无用量")}
          value={gqConfigured ? fmtUsage(stt.data?.groq_month_seconds ?? 0) : t("0 秒")}
        />
        <Row
          icon={I.activity(17)}
          tint="#34c759"
          label={t("口音识别测试")}
          sub={t("录音或上传样本，对照各通道结果")}
          chevron
          onClick={onOpenAccent}
          last
        />
      </Section>

      <Section
        title={t("译声（语音合成）")}
        footnote={t("通话里的译声用手机自带的系统语音，在各自手机上本地合成：我的中文译成越南语后，在对方手机上用越南语系统语音读出；对方的越南语译成中文后，在本机用中文系统语音读给我听。不经过任何服务器合成、不需要配置、不占任何额度，也没有用量计数。通话屏的「译声」开关默认关闭，打开后才读；本机没有对应语言的系统语音时，开关显示不可用、打不开，也不会有任何声音冒充。")}
      >
        <Row
          icon={I.volume(17)}
          tint="#0088ff"
          label={t("系统语音（本地合成）")}
          sub={t("手机自带语音 · 中文 / 越南语")}
          value={t("无需配置")}
          last
        />
      </Section>

      <Section
        title={t("通道切换记录")}
        footnote={t("主备通道每次自动切换都写一条：时间、从哪条切到哪条、切换原因（失败通道返回的真实错误）。没有切换过就是空的。")}
      >
        {switches.length === 0 ? (
          <div className="px-4 py-3">
            <p className="text-base text-[var(--dim)]">{t("暂无切换记录")}</p>
          </div>
        ) : (
          switches.map((sw, i) => (
            <Row
              key={`${sw.at}-${i}`}
              icon={I.flip(17)}
              tint="#ff9500"
              label={`${providerName(sw.from_provider)} → ${providerName(sw.to_provider)}`}
              sub={`${new Date(sw.at).toLocaleString("zh-CN", { hour12: false })} · ${sw.reason}`}
              last={i === switches.length - 1}
            />
          ))
        )}
      </Section>

      <Section
        title={t("不翻译的语言")}
        footnote={t("设为越南语后，对方发来的越南语消息不再自动附中文译文（聊天页顶部的整聊翻译也会跳过）；设为中文则反之。")}
      >
        <div className="px-4 py-3">
          <Segmented
            ariaLabel={t("不翻译的语言")}
            value={s.no_translate_lang}
            onChange={(v) => update({ no_translate_lang: v })}
            options={[
              { value: "none", label: t("不设置") },
              { value: "zh", label: t("中文") },
              { value: "vi", label: t("越南语") },
            ]}
          />
        </div>
      </Section>

      {/* The one daily decision — auto-translate on/off — stays on
          the surface above. Direction defaults, subtitle size and
          history are set-once / look-up-later details: they drop
          behind 更多设置， one extra tap, unchanged controls. */}
      <MoreSettings sub={t("默认方向、字幕字号、翻译历史")}>
        <Section
          title={t("默认翻译方向")}
          footnote={t("聊天方向按发送方固定：我发中文、对方发越南语。这里设置的是通话字幕工具打开时的默认方向。")}
        >
          <div className="px-4 py-3">
            <p className="pb-2 text-base text-[var(--text)]">{t("源语言")}</p>
            <Segmented
              ariaLabel={t("源语言")}
              value={s.default_from}
              onChange={setFrom}
              options={[
                { value: "zh", label: t("中文") },
                { value: "vi", label: "Tiếng Việt" },
              ]}
            />
            <p className="pt-4 pb-2 text-base text-[var(--text)]">{t("目标语言")}</p>
            <Segmented
              ariaLabel={t("目标语言")}
              value={s.default_to}
              onChange={setTo}
              options={[
                { value: "zh", label: t("中文") },
                { value: "vi", label: "Tiếng Việt" },
              ]}
            />
          </div>
        </Section>

        <Section title={t("字幕")}>
          <div className="px-4 py-3">
            <p className="pb-2 text-base text-[var(--text)]">{t("通话字幕字号")}</p>
            <Segmented
              ariaLabel={t("通话字幕字号")}
              value={s.subtitle_size}
              onChange={(v) => update({ subtitle_size: v })}
              options={[
                { value: "small", label: t("小") },
                { value: "standard", label: t("标准") },
                { value: "large", label: t("大") },
              ]}
            />
          </div>
        </Section>

        <Section>
          <Row
            icon={I.clock(17)}
            tint="#ff9500"
            label={t("翻译历史")}
            chevron
            onClick={() => setHistoryOpen(true)}
            last
          />
        </Section>
      </MoreSettings>

      <TranslationHistorySheet open={historyOpen} onClose={() => setHistoryOpen(false)} notify={notify} />
    </SubPage>
  );
}

/* ---------------- 口音识别测试 ----------------
   The test path for voice chain tasks 03/04: record a sample
   here or upload one, and the server runs it through BOTH STT
   channels (Deepgram primary, Groq backup) in parallel so the
   two transcripts can be compared side by side. Each run names
   its channel explicitly, so neither result is a failover
   product of the other. A channel with no server key shows
   未配置. The region （南部/中部/北部） is a label the tester
   attaches to their own sample — recognition runs on the
   selected language only. Real accent samples must come from
   real speakers: this page ships no samples, reports no
   accuracy figure, and marks accent performance 未验证 until
   a person has actually run real samples through it. */

type AccentResult = {
  configured: boolean;
  ok: boolean;
  transcript: string;
  duration_sec: number;
  error: string;
  lang: "zh" | "vi";
  region: string;
};

function AccentChannelResult({
  name,
  configured,
  result,
}: {
  name: string;
  configured: boolean;
  result: AccentResult | null;
}) {
  return (
    <>
      <p className="text-base font-medium text-[var(--text)]">{name}</p>
      {!configured && !result ? (
        <p className="pt-1 text-sm leading-relaxed text-[var(--dim)]">
          {t("未配置：服务端还没有这条通道的密钥，样本送出也不会产生识别结果。")}
        </p>
      ) : result ? (
        !result.configured ? (
          <p className="pt-1 text-sm leading-relaxed text-[var(--dim)]">{t("未配置")}</p>
        ) : !result.ok ? (
          <p className="pt-1 text-sm leading-relaxed text-[var(--red)]">
            {t("识别失败：{error}", { error: result.error || t("请稍后重试") })}
          </p>
        ) : (
          <>
            <p className="pt-1 text-base leading-relaxed text-[var(--text)]">
              {result.transcript || t("（没有识别出文字）")}
            </p>
            <p className="pt-1 text-sm text-[var(--dim)]">
              {t("样本时长 {duration} 秒（{name} 返回）· 标注：{lang} · {region}", { duration: result.duration_sec.toFixed(1), name, lang: result.lang === "vi" ? t("越南语") : t("中文"), region: t(result.region) })}
            </p>
          </>
        )
      ) : (
        <p className="pt-1 text-sm leading-relaxed text-[var(--dim)]">
          {t("还没有样本结果：先录一段或上传一个样本。")}
        </p>
      )}
    </>
  );
}

function AccentTestPage({
  notify,
  onBack,
  backLabel,
}: {
  notify: (m: string, tone?: "ok" | "error") => void;
  onBack: () => void;
  /* Opened from 翻译和字幕 (default) or from 高级设置 — the back
     label follows the page it came from. */
  backLabel?: string;
}) {
  const [lang, setLang] = useState<"zh" | "vi">("vi");
  const [region, setRegion] = useState("南部");
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sampleName, setSampleName] = useState("");
  const [dgResult, setDgResult] = useState<AccentResult | null>(null);
  const [gqResult, setGqResult] = useState<AccentResult | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stt = useQuery({
    queryKey: ["stt-status"],
    queryFn: () => api.getSttStatus({}),
  });
  const dgConfigured = stt.data?.deepgram_configured === true;
  const gqConfigured = stt.data?.groq_configured === true;
  const regionOptions =
    lang === "vi" ? ["南部", "中部", "北部"] : ["普通话"];

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  const runSample = async (blob: Blob, name: string) => {
    if (blob.size > 8 * 1024 * 1024) {
      notify(t("样本太大（上限 8MB），请录短一些或压缩后重试"), "error");
      return;
    }
    setBusy(true);
    setSampleName(name);
    setDgResult(null);
    setGqResult(null);
    try {
      const { dataBase64 } = await fileToBase64(blob);
      // The same sample goes to both channels in parallel, each
      // named explicitly — the comparison shows each channel's
      // own transcript, never a failover substitute.
      const base = {
        audio_base64: dataBase64,
        content_type: blob.type || "audio/webm",
        language: lang,
        purpose: "accent_test" as const,
      };
      const [dg, gq] = await Promise.all([
        api.transcribeSpeech({ ...base, channel: "deepgram" }),
        api.transcribeSpeech({ ...base, channel: "groq" }),
      ]);
      setDgResult({ ...dg, lang, region });
      setGqResult({ ...gq, lang, region });
    } catch {
      notify(t("识别请求失败：样本没有送出，请检查网络后重试"), "error");
    } finally {
      setBusy(false);
    }
  };

  const toggleRecord = async () => {
    if (recording) {
      recRef.current?.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: MIC_AUDIO_CONSTRAINTS,
      });
      streamRef.current = stream;
      chunksRef.current = [];
      const rec = new MediaRecorder(stream);
      recRef.current = rec;
      rec.ondataavailable = (e) => {
        if (e.data.size) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        streamRef.current?.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setRecording(false);
        const blob = new Blob(chunksRef.current, {
          type: rec.mimeType || "audio/webm",
        });
        if (blob.size) void runSample(blob, t("现场录音"));
      };
      rec.start();
      setRecording(true);
    } catch {
      notify(t("麦克风不可用：请允许麦克风权限后重试"), "error");
    }
  };

  return (
    <SubPage title={t("口音识别测试")} backLabel={backLabel ?? t("返回翻译")} onBack={onBack}>
      <Section
        title={t("样本")}
        footnote={t("地区只是你给样本的标注（方便对照南 / 中 / 北口音），识别按所选语言进行。录音走与通话相同的麦克风处理（回声消除、降噪、自动增益）。")}
      >
        <div className="px-4 py-3">
          <p className="pb-2 text-base text-[var(--text)]">{t("样本语言")}</p>
          <Segmented
            ariaLabel={t("样本语言")}
            value={lang}
            onChange={(v) => {
              setLang(v);
              setRegion(v === "vi" ? "南部" : "普通话");
            }}
            options={[
              { value: "vi", label: "Tiếng Việt" },
              { value: "zh", label: t("中文") },
            ]}
          />
          <p className="pt-4 pb-2 text-base text-[var(--text)]">{t("口音地区（标注）")}</p>
          <Segmented
            ariaLabel={t("口音地区")}
            value={region}
            onChange={setRegion}
            options={regionOptions.map((r) => ({ value: r, label: t(r) }))}
          />
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void toggleRecord()}
              className="lg-press flex-1 rounded-2xl bg-[var(--surface-2)] py-3 text-base font-semibold text-[var(--text)] disabled:opacity-50"
              style={
                recording
                  ? { backgroundColor: "var(--red)", color: "#fff" }
                  : undefined
              }
            >
              {recording ? t("停止录音") : t("开始录音")}
            </button>
            <button
              type="button"
              disabled={busy || recording}
              onClick={() => fileRef.current?.click()}
              className="btn-gloss lg-press flex-1 rounded-2xl py-3 text-base font-semibold disabled:opacity-50"
            >
              {t("上传样本")}
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="audio/*"
            aria-label={t("上传语音样本")}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void runSample(f, f.name);
            }}
          />
          {recording ? (
            <p className="pt-3 text-sm text-[var(--red)]">{t("录音中…说完点「停止录音」，样本会送服务端识别。")}</p>
          ) : null}
          {busy ? (
            <p className="pt-3 text-sm text-[var(--dim)]">{t("识别中…正在把「{sampleName}」送到已配置的通道。", { sampleName })}</p>
          ) : null}
        </div>
      </Section>

      <Section
        title={t("识别结果对照")}
        footnote={t("同一样本同时送两条通道并排对照；任一通道未在服务端配置密钥就显示「未配置」。真实口音样本需要真人录制或上传提供；没有样本跑过之前，口音识别效果一律标注「未验证」。本页不生成样本、不编造识别准确率。")}
      >
        <div className="px-4 py-3">
          <AccentChannelResult
            name="Deepgram Nova-3"
            configured={dgConfigured}
            result={dgResult}
          />
          <div className="vt-hairline my-3" />
          <AccentChannelResult
            name="Groq Whisper"
            configured={gqConfigured}
            result={gqResult}
          />
          <div className="vt-hairline my-3" />
          <p className="text-sm leading-relaxed text-[var(--faint)]">
            {t("口音识别效果：未验证（等待真人南 / 中 / 北口音样本实测）")}
          </p>
        </div>
      </Section>
    </SubPage>
  );
}

/* ---------------- 我的词库 ----------------
   Built-in trade terms ship with the app (read-only reference);
   the user's own pairs are real rows they can add and delete.
   Every translation prompt includes these pairs, so a glossary
   rendering wins over the model's generic one. Corrections saved
   from chat bubbles and call captions also land here. */

function GlossaryPage({
  notify,
  onBack,
}: {
  notify: (m: string, tone?: "ok" | "error") => void;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const glossary = useQuery({
    queryKey: ["glossary"],
    queryFn: () => api.listGlossary({}),
  });
  const [zh, setZh] = useState("");
  const [vi, setVi] = useState("");
  const [formError, setFormError] = useState("");

  const add = useMutation({
    mutationFn: async () => await api.addGlossaryTerm({ zh: zh.trim(), vi: vi.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["glossary"] });
      setZh("");
      setVi("");
      setFormError("");
      notify(t("已加入词库，之后的翻译会优先用这个译法"));
    },
    onError: () => notify(t("保存失败：词条没有存下，请检查网络后重试"), "error"),
  });
  const del = useMutation({
    mutationFn: async (id: number) => await api.deleteGlossaryTerm({ id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["glossary"] }),
    onError: () => notify(t("删除失败：词条还在，请检查网络后重试"), "error"),
  });

  const terms = glossary.data?.terms ?? [];
  const mine = terms.filter((t) => !t.builtin);
  const builtin = terms.filter((t) => t.builtin);

  return (
    <SubPage title={t("我的词库")} backLabel={t("返回翻译")} onBack={onBack}>
      <Section
        title={t("添加我的术语")}
        footnote={t("比如自家产品名、公司名、行业黑话——加上之后，聊天和通话字幕翻译到这个词时会用你给的译法。")}
      >
        <div className="px-4 py-3">
          <label htmlFor="glossary-zh" className="mb-1.5 block text-sm text-[var(--dim)]">
            {t("中文词")}
          </label>
          <input
            id="glossary-zh"
            {...FIELDS.addGlossaryTerm.zh}
            value={zh}
            onChange={(e) => setZh(e.target.value)}
            className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
            placeholder={t("例如：珍珠棉")}
            autoComplete="off"
          />
          <label htmlFor="glossary-vi" className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
            {t("越南语译法")}
          </label>
          <input
            id="glossary-vi"
            {...FIELDS.addGlossaryTerm.vi}
            value={vi}
            onChange={(e) => setVi(e.target.value)}
            className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
            placeholder={t("例如：xốp ngọc trai")}
            autoComplete="off"
          />
          {formError ? (
            <p role="alert" className="pt-2 text-sm text-[var(--red)]">{formError}</p>
          ) : null}
          <button
            type="button"
            disabled={add.isPending}
            onClick={() => {
              if (!zh.trim() || !vi.trim()) {
                setFormError(t("中文词和越南语译法都要填"));
                return;
              }
              add.mutate();
            }}
            className="btn-gloss lg-press mt-4 w-full rounded-2xl py-3.5 text-base font-semibold disabled:opacity-50"
          >
            {t("加入词库")}
          </button>
        </div>
      </Section>

      <Section title={t("我的术语（{count}）", { count: mine.length })}>
        {glossary.isPending ? (
          <SkeletonLines />
        ) : glossary.isError ? (
          <LoadErrorRow
            message={t("词库加载失败：词条还在，只是暂时读不到，请检查网络后重试。")}
            onRetry={() => void glossary.refetch()}
          />
        ) : mine.length === 0 ? (
          <p className="px-4 py-3 text-base leading-relaxed text-[var(--dim)]">
            {t("还没有自己的术语。在上面添加，或在聊天 / 通话字幕里纠正译文时选择存入词库。")}
          </p>
        ) : (
          mine.map((term, i) => (
            <div key={term.id}>
              <div className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-base text-[var(--text)]">{term.zh}</span>
                  <span className="block truncate text-sm text-[var(--dim)]">{term.vi}</span>
                </span>
                <button
                  type="button"
                  aria-label={t("删除词条 {term}", { term: term.zh })}
                  onClick={() => del.mutate(term.id)}
                  className="vt-hit flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--red)] active:bg-[var(--surface-3)]"
                >
                  {I.trash(17)}
                </button>
              </div>
              {i < mine.length - 1 ? <div className="vt-hairline ml-4" /> : null}
            </div>
          ))
        )}
      </Section>

      <Section title={t("内置商贸词（{count}）", { count: builtin.length })} footnote={t("内置词随 App 提供，不能删除；添加同名中文词即可覆盖它的译法。")}>
        {glossary.isPending ? (
          <SkeletonLines />
        ) : glossary.isError ? (
          <p className="px-4 py-3 text-sm text-[var(--dim)]">{t("暂时读不到，点上方「重试」再试。")}</p>
        ) : null}
        {builtin.map((term, i) => (
          <div key={term.id}>
            <div className="px-4 py-3">
              <p className="text-base text-[var(--text)]">{term.zh}</p>
              <p className="text-sm text-[var(--dim)]">{term.vi}</p>
            </div>
            {i < builtin.length - 1 ? <div className="vt-hairline ml-4" /> : null}
          </div>
        ))}
      </Section>
    </SubPage>
  );
}

/* ---------------- 网络诊断 ---------------- */

function NetworkDiagPage({ onBack, backLabel }: { onBack: () => void; backLabel?: string }) {
  return (
    <SubPage title={t("网络诊断")} backLabel={backLabel ?? t("返回高级设置")} onBack={onBack}>
      <Section
        title={t("弱网诊断")}
        footnote={t("延迟、丢包都由这台设备真实探测通话服务器得到；网页无法直接读取代理开关，代理状态是根据可达性推断的，报告里会注明。")}
      >
        <div className="px-4 py-3">
          <NetworkDiagnostics />
        </div>
      </Section>
      <Section title={t("常见处理办法")}>
        <div className="px-4 py-3">
          <ul className="vt-read list-disc pl-5 text-sm text-[var(--dim)]">
            <li>{t("先关代理 / VPN——通话请求最常死在这里，还没到服务器就被拦下。")}</li>
            <li>{t("换 Wi-Fi 或切到 4G/5G，再点「重新检测」对比延迟。")}</li>
            <li>{t("把诊断报告复制给管理员：里面有服务器地址、延迟和失败率，足够定位问题在哪一段。")}</li>
          </ul>
        </div>
      </Section>
    </SubPage>
  );
}

/* ---------------- 服务状态（容灾总览，语音链路第 10 项） ----------------
   One page over the unified getServiceStatus action: every
   channel's configured / healthy state, the channel each router
   is using now, both failover switch logs, and this month's real
   usage against each free quota. All numbers come from the
   server's usage tables — nothing here is estimated except the
   Deepgram dollar figure, which is labelled as an estimate with
   its rate range (the key cannot read the real balance; the page
   says so and points at the Deepgram console). */

function QuotaBar({ used, total, label }: { used: number; total: number; label: string }) {
  const pct = total > 0 ? Math.min(100, Math.max(0, (used / total) * 100)) : 0;
  return (
    <div
      className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-2)]"
      role="img"
      aria-label={t("{label}：已用 {pct}%", { label, pct: pct.toFixed(1) })}
    >
      <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${pct}%` }} />
    </div>
  );
}

function UsageBlock({
  label,
  value,
  detail,
  used,
  total,
  last,
}: {
  label: string;
  value: string;
  detail: string;
  used?: number;
  total?: number;
  last?: boolean;
}) {
  return (
    <div>
      <div className="px-4 py-3">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 flex-1 truncate text-base text-[var(--text)]">{label}</p>
          <p className="shrink-0 text-base tabular-nums text-[var(--dim)]">{value}</p>
        </div>
        {used !== undefined && total !== undefined ? (
          <div className="pt-2">
            <QuotaBar used={used} total={total} label={label} />
          </div>
        ) : null}
        <p className="pt-1.5 text-sm leading-relaxed text-[var(--dim)]">{detail}</p>
      </div>
      {!last ? <div className="vt-hairline ml-4" /> : null}
    </div>
  );
}

function ServiceStatusPage({ onBack, backLabel }: { onBack: () => void; backLabel?: string }) {
  const svc = useQuery({
    queryKey: ["service-status"],
    queryFn: () => api.getServiceStatus({}),
  });
  const d = svc.data;
  const chanState = (configured: boolean, healthy: boolean) =>
    !configured ? t("未配置") : healthy ? t("已配置 · 正常") : t("已配置 · 探测未通");
  const fmtSec = (sec: number) =>
    sec >= 3600
      ? t("{hours} 小时", { hours: (sec / 3600).toFixed(1) })
      : sec >= 60
        ? t("{m} 分 {s} 秒", { m: Math.floor(sec / 60), s: Math.round(sec % 60) })
        : t("{sec} 秒", { sec: Math.round(sec * 10) / 10 });
  const fmtChars = (n: number) => t("{n} 字符", { n: n.toLocaleString("zh-CN") });
  const sttName = (p: string) => (p === "groq" ? "Groq Whisper" : "Deepgram Nova-3");
  const trName = (c: string) =>
    c === "glm" ? "GLM-4-Flash" : c === "gpt" ? "GPT" : t("应用内置引擎");
  const fmtSwitchTime = (iso: string) =>
    new Date(iso).toLocaleString("zh-CN", { hour12: false });

  // Free-quota yardsticks (verified figures, shown with their
  // basis on the page): Groq's free tier is rate-based (7200
  // audio seconds/hour, 2000 requests/day — no monthly bucket,
  // so no quota bar for it). Deepgram is a one-time $200 credit
  // priced per minute, so its usage is shown as seconds + an
  // estimated cost range, never as a fake balance. TTS has no
  // yardstick at all: it is the device's system speech synthesis,
  // local and free.
  const dgMinutes = (d?.stt.deepgram_month_seconds ?? 0) / 60;
  const dgCostLo = dgMinutes * 0.0048;
  const dgCostHi = dgMinutes * 0.0058;

  return (
    <SubPage title={t("服务状态")} backLabel={backLabel ?? t("返回高级设置")} onBack={onBack}>
      {svc.isPending ? (
        <Section title={t("服务状态")}>
          <SkeletonLines />
        </Section>
      ) : svc.isError || !d ? (
        <Section title={t("服务状态")}>
          <LoadErrorRow
            message={t("服务状态读取失败")}
            onRetry={() => void svc.refetch()}
          />
        </Section>
      ) : (
        <>
          <Section
            title={t("语音识别")}
            footnote={t("通话字幕的识别通道：Deepgram 为主，Groq Whisper 为备用，主通道失败自动切换、恢复后自动切回。Deepgram 是 $200 一次性额度（Nova-3 约 $0.0048–0.0058 / 分钟），这把密钥读不到余额，下面的费用只是按本月秒数估算，真实余额请看 Deepgram 控制台。Groq 免费档按速率计：每小时 7200 秒音频、每天 2000 次。")}
          >
            <Row
              icon={I.mic(17)}
              tint="#0088ff"
              label="Deepgram Nova-3"
              sub={t("主通道 · 通话实时识别")}
              value={chanState(d.stt.deepgram_configured, d.stt.deepgram_healthy)}
            />
            <Row
              icon={I.mic(17)}
              tint="#8e8e93"
              label="Groq Whisper"
              sub={t("备用通道 · 主通道故障时自动接管")}
              value={chanState(d.stt.groq_configured, d.stt.groq_healthy)}
            />
            <Row
              icon={I.activity(17)}
              tint="#34c759"
              label={t("当前通道")}
              sub={t("自动路由现在走的通道")}
              value={
                d.stt.active_provider === "deepgram"
                  ? "Deepgram"
                  : d.stt.active_provider === "groq"
                    ? t("Groq（已切换）")
                    : t("无（未配置）")
              }
              last
            />
          </Section>

          <Section title={t("识别用量（本月）")}>
            <UsageBlock
              label="Deepgram"
              value={
                d.stt.deepgram_configured
                  ? t("{duration} · {calls} 次", { duration: fmtSec(d.stt.deepgram_month_seconds), calls: d.stt.deepgram_month_calls })
                  : t("0 秒 · 0 次")
              }
              detail={
                d.stt.deepgram_configured
                  ? t("估算费用约 ${costLo}–${costHi}（按 $0.0048–0.0058 / 分钟），出自 $200 一次性额度；余额请看 Deepgram 控制台。", { costLo: dgCostLo.toFixed(2), costHi: dgCostHi.toFixed(2) })
                  : t("未配置，暂无用量。")
              }
              used={d.stt.deepgram_configured ? dgCostHi : undefined}
              total={d.stt.deepgram_configured ? 200 : undefined}
            />
            <UsageBlock
              label="Groq Whisper"
              value={
                d.stt.groq_configured
                  ? t("{duration} · {calls} 次", { duration: fmtSec(d.stt.groq_month_seconds), calls: d.stt.groq_month_calls })
                  : t("0 秒 · 0 次")
              }
              detail={
                d.stt.groq_configured
                  ? t("免费档按速率计（每小时 7200 秒音频、每天 2000 次），没有月额度桶；上面是本月真实累计。")
                  : t("未配置，暂无用量。")
              }
              last
            />
          </Section>

          <Section
            title={t("文字翻译")}
            footnote={t("GLM-4-Flash 为主通道、GPT 为第二通道（都走免费路线，$0）；都未配置时由应用内置引擎翻译，内置引擎不占任何通道的免费额度。")}
          >
            <Row
              icon={I.languages(17)}
              tint="#0088ff"
              label="GLM-4-Flash"
              sub={
                d.translation.glm_route === "direct"
                  ? t("主通道 · 直连智谱")
                  : d.translation.glm_route === "openrouter"
                    ? t("主通道 · 经 OpenRouter 免费模型")
                    : t("主通道 · 中越互译")
              }
              value={chanState(d.translation.glm_configured, d.translation.glm_healthy)}
            />
            <Row
              icon={I.languages(17)}
              tint="#34c759"
              label="GPT"
              sub={t("第二通道 · OpenRouter 免费模型")}
              value={chanState(d.translation.gpt_configured, d.translation.gpt_healthy)}
            />
            <Row
              icon={I.activity(17)}
              tint="#34c759"
              label={t("当前通道")}
              sub={t("自动路由现在走的通道")}
              value={trName(d.translation.active_channel)}
              last
            />
          </Section>

          <Section title={t("翻译用量（本月）")}>
            <UsageBlock
              label="GLM-4-Flash"
              value={fmtChars(d.translation.glm_month_chars)}
              detail={t("智谱 GLM-4-Flash 免费（$0），无月度字符额度。")}
            />
            <UsageBlock
              label="GPT"
              value={fmtChars(d.translation.gpt_month_chars)}
              detail={t("OpenRouter 免费模型（$0），无月度字符额度。")}
            />
            <UsageBlock
              label={t("应用内置引擎")}
              value={fmtChars(d.translation.inference_month_chars)}
              detail={t("单独记账，不占任何通道的免费额度。")}
              last
            />
          </Section>

          <Section
            title={t("译声（语音合成）")}
            footnote={t("译声用手机自带的系统语音，在各自手机上本地合成，不经过服务器、不占任何额度，也没有用量计数。本机没有对应语言的系统语音时，通话屏的「译声」开关会显示不可用。")}
          >
            <Row
              icon={I.volume(17)}
              tint="#0088ff"
              label={t("系统语音（本地合成）")}
              sub={t("手机自带语音 · 中文 / 越南语")}
              value={t("无需配置")}
              last
            />
          </Section>

          <Section
            title={t("识别通道切换记录")}
            footnote={t("语音识别主备通道每次自动切换都写一条：时间、方向、切换原因（失败通道返回的真实错误）。没有切换过就是空的。")}
          >
            {d.stt.recent_switches.length === 0 ? (
              <div className="px-4 py-3">
                <p className="text-base text-[var(--dim)]">{t("暂无切换记录")}</p>
              </div>
            ) : (
              d.stt.recent_switches.map((sw, i) => (
                <Row
                  key={`${sw.at}-${i}`}
                  icon={I.flip(17)}
                  tint="#ff9500"
                  label={`${sttName(sw.from_provider)} → ${sttName(sw.to_provider)}`}
                  sub={`${fmtSwitchTime(sw.at)} · ${sw.reason}`}
                  last={i === d.stt.recent_switches.length - 1}
                />
              ))
            )}
          </Section>

          <Section
            title={t("翻译通道切换记录")}
            footnote={t("翻译通道每次自动切换都写一条，口径同上。")}
          >
            {d.translation.recent_switches.length === 0 ? (
              <div className="px-4 py-3">
                <p className="text-base text-[var(--dim)]">{t("暂无切换记录")}</p>
              </div>
            ) : (
              d.translation.recent_switches.map((sw, i) => (
                <Row
                  key={`${sw.at}-${i}`}
                  icon={I.flip(17)}
                  tint="#ff9500"
                  label={`${trName(sw.from_channel)} → ${trName(sw.to_channel)}`}
                  sub={`${fmtSwitchTime(sw.at)} · ${sw.reason}`}
                  last={i === d.translation.recent_switches.length - 1}
                />
              ))
            )}
          </Section>
        </>
      )}
    </SubPage>
  );
}

/* ---------------- 界面语言 ----------------
   Promoted to the first level (v79): the three-way UI language
   preference and the appearance mode, lifted out of the old 通用
   page (deleted — every one of its contents now lives here or in
   高级设置）. Language and appearance sit together because both
   are "how the app looks", not diagnostics. Logic is unchanged
   from the old 通用 page: the preference lives in localStorage,
   zh/vi also sync to the server, 跟随系统 never leaves the
   device. */

function LanguagePage({
  s,
  update,
  onBack,
}: {
  s: AppSettings;
  update: UpdateFn;
  onBack: () => void;
}) {
  const [langPref, setLangPref] = useState<UiLangPref>(
    () => getUiLangPref() ?? seedUiLangPref(s.ui_language),
  );
  const changeLangPref = (v: UiLangPref) => {
    setLangPref(v);
    setUiLangPref(v);
    setCurrentUiLang(resolveUiLang(v));
    if (v === "zh" || v === "vi") update({ ui_language: v });
  };

  return (
    <SubPage title={t("界面语言")} backLabel={t("返回设置")} onBack={onBack}>
      <Section title={t("语言")}>
        <div className="px-4 py-3">
          <p className="pb-2 text-base text-[var(--text)]">{t("界面语言")}</p>
          <Segmented
            ariaLabel={t("界面语言")}
            value={langPref}
            onChange={changeLangPref}
            options={[
              { value: "system", label: t("跟随系统") },
              { value: "zh", label: t("简体中文") },
              { value: "vi", label: "Tiếng Việt" },
            ]}
          />
        </div>
      </Section>

      <Section title={t("外观")}>
        {/* Label-above-control, the same pattern as 语言 above:
            the segmented control itself shows the current mode. */}
        <div className="px-4 py-3">
          <p className="pb-2 text-base text-[var(--text)]">{t("外观模式")}</p>
          <Segmented
            ariaLabel={t("外观模式")}
            value={s.theme}
            onChange={(v) => update({ theme: v })}
            options={[
              { value: "system", label: t("跟随系统") },
              { value: "light", label: t("浅色") },
              { value: "dark", label: t("深色") },
              { value: "night", label: t("夜色") },
            ]}
          />
        </div>
      </Section>
    </SubPage>
  );
}

/* ---------------- 高级设置 ----------------
   First-level home for the technical tools (v79): everything
   diagnostic or destructive that used to hide under 通用, plus
   the accent test that used to live under 翻译. Nothing is
   removed — 口音测试 / 渠道日志 / 网络诊断 / 服务状态 are the
   same pages, one level deeper; 通知 / 隐私 / 数据统计 /
   数据与存储 are the same sections and controls moved here
   from the old 通用 page. */

function AdvancedPage({
  s,
  update,
  notify,
  onBack,
  onOpenAccent,
  onOpenChannelLogs,
  onOpenNetDiag,
  onOpenServiceStatus,
}: {
  s: AppSettings;
  update: UpdateFn;
  notify: (m: string, tone?: "ok" | "error") => void;
  onBack: () => void;
  onOpenAccent: () => void;
  onOpenChannelLogs: () => void;
  onOpenNetDiag: () => void;
  onOpenServiceStatus: () => void;
}) {
  const qc = useQueryClient();
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmClearTrans, setConfirmClearTrans] = useState(false);

  const clearAll = useMutation({
    mutationFn: () => api.clearAllData({}),
    onSuccess: () => {
      qc.invalidateQueries();
      setConfirmClear(false);
      notify(t("全部数据已清除"));
    },
    onError: () => notify(t("清除失败：数据还在，请检查网络后重试"), "error"),
  });

  const clearTrans = useMutation({
    mutationFn: () => api.clearTranslations({}),
    onSuccess: () => {
      qc.invalidateQueries();
      setConfirmClearTrans(false);
      notify(t("翻译历史已清空"));
    },
    onError: () => notify(t("清空失败：记录还在，请检查网络后重试"), "error"),
  });

  // Real local record counts for the 数据统计 group.
  const counts = useQuery({
    queryKey: ["settings-counts"],
    queryFn: async () => {
      const [c, v, l] = await Promise.all([
        api.listContacts({ session_token: getSessionToken() }),
        api.listConversations({}),
        api.listCalls({}),
      ]);
      return {
        contacts: c.contacts.length,
        messages: v.conversations.reduce((n, x) => n + x.message_count, 0),
        calls: l.calls.length,
      };
    },
  });

  return (
    <SubPage title={t("高级设置")} backLabel={t("返回设置")} onBack={onBack}>
      <Section
        title={t("诊断工具")}
        footnote={t("口音测试、渠道日志、网络诊断与服务状态：给排障用的技术工具，日常使用不需要打开。")}
      >
        <Row
          icon={I.mic(17)}
          tint="#0088ff"
          label={t("口音识别测试")}
          sub={t("录音或上传样本，对照各通道结果")}
          chevron
          onClick={onOpenAccent}
        />
        <Row
          icon={I.activity(17)}
          tint="#ff9500"
          label={t("渠道日志")}
          sub={t("语音识别与翻译通道的切换记录")}
          chevron
          onClick={onOpenChannelLogs}
        />
        <Row
          icon={I.wifi(17)}
          tint="#34c759"
          label={t("网络诊断")}
          sub={t("测到通话服务器的延迟与丢包")}
          chevron
          onClick={onOpenNetDiag}
        />
        <Row
          icon={I.activity(17)}
          tint="#34c759"
          label={t("服务状态")}
          sub={t("通道状态、本月用量与切换记录")}
          chevron
          onClick={onOpenServiceStatus}
          last
        />
      </Section>

      <Section
        title={t("通知")}
        footnote={t("来电提醒打开时，App 打开期间对方来电会全屏响铃；App 未打开时的真推送需服务器支持，等部署到服务器后接入。消息推送同样尚未接入，开关先保存为本机偏好，接入后按此生效。")}
      >
        <Row
          icon={I.bell(17)}
          tint="#ff3b30"
          label={t("新消息通知")}
          control={
            <Toggle
              ariaLabel={t("新消息通知")}
              on={s.notify_messages}
              onChange={(v) => update({ notify_messages: v })}
            />
          }
        />
        <Row
          icon={I.phone(17)}
          tint="#ff9500"
          label={t("来电提醒")}
          control={
            <Toggle
              ariaLabel={t("来电提醒")}
              on={s.notify_calls}
              onChange={(v) => update({ notify_calls: v })}
            />
          }
          last
        />
      </Section>

      <Section title={t("隐私")} footnote={t("仅影响本应用内的显示方式。")}>
        <Row
          icon={I.lock(17)}
          tint="#8e8e93"
          label={t("在线状态")}
          sub={t("资料卡上显示「在线」")}
          control={
            <Toggle
              ariaLabel={t("在线状态")}
              on={s.show_online}
              onChange={(v) => update({ show_online: v })}
            />
          }
        />
        <Row
          icon={I.checks(17)}
          tint="#34aadc"
          label={t("已读回执")}
          sub={t("自己消息旁的双勾标记")}
          control={
            <Toggle
              ariaLabel={t("已读回执")}
              on={s.read_receipts}
              onChange={(v) => update({ read_receipts: v })}
            />
          }
          last
        />
      </Section>

      <Section title={t("数据统计")}>
        <Row
          icon={I.database(17)}
          tint="#34aadc"
          label={t("本地数据")}
          sub={
            counts.isError
              ? t("统计加载失败，点此重试")
              : counts.data
                ? t("{contacts} 联系人 · {messages} 消息 · {calls} 通话", { contacts: counts.data.contacts, messages: counts.data.messages, calls: counts.data.calls })
                : t("统计中…")
          }
          onClick={counts.isError ? () => void counts.refetch() : undefined}
          last
        />
      </Section>

      <Section title={t("数据与存储")}>
        <Row
          icon={I.trash(17)}
          tint="#ff9500"
          label={t("清空翻译历史")}
          onClick={() => setConfirmClearTrans(true)}
        />
        <Row label={t("清除全部数据")} danger onClick={() => setConfirmClear(true)} last />
      </Section>

      <ConfirmSheet
        open={confirmClearTrans}
        title={t("清空翻译历史？")}
        message={t("翻译历史记录会被删除，无法撤销。聊天消息不受影响。")}
        confirmLabel={t("清空历史")}
        onClose={() => setConfirmClearTrans(false)}
        onConfirm={() => clearTrans.mutate()}
      />

      <ConfirmSheet
        open={confirmClear}
        title={t("清除全部数据？")}
        message={t("联系人、聊天、通话记录、翻译历史与反馈都会被删除，无法撤销。设置会保留。")}
        confirmLabel={t("全部清除")}
        onClose={() => setConfirmClear(false)}
        onConfirm={() => clearAll.mutate()}
      />
    </SubPage>
  );
}

/* ---------------- 渠道日志 ----------------
   New first-class page (v79): the two failover switch logs that
   used to live only as sections inside 翻译 and 服务状态, now
   side by side under 高级设置. Same queries, same rows, same
   wording — the source pages keep their own copies too, so the
   logs are reachable from both places. */

function ChannelLogsPage({ onBack }: { onBack: () => void }) {
  const stt = useQuery({
    queryKey: ["stt-status"],
    queryFn: () => api.getSttStatus({}),
  });
  const tr = useQuery({
    queryKey: ["translation-status"],
    queryFn: () => api.getTranslationStatus({}),
  });
  const switches = stt.data?.recent_switches ?? [];
  const trSwitches = tr.data?.recent_switches ?? [];
  const providerName = (p: string) =>
    p === "groq" ? "Groq Whisper" : "Deepgram Nova-3";
  const trChannelName = (c: string) =>
    c === "glm" ? "GLM-4-Flash" : c === "gpt" ? "GPT" : t("应用内置引擎");

  return (
    <SubPage title={t("渠道日志")} backLabel={t("返回高级设置")} onBack={onBack}>
      <Section
        title={t("翻译通道切换记录")}
        footnote={t("翻译主备通道每次自动切换都写一条：时间、从哪条切到哪条、切换原因（失败通道返回的真实错误）。没有切换过就是空的。")}
      >
        {trSwitches.length === 0 ? (
          <div className="px-4 py-3">
            <p className="text-base text-[var(--dim)]">{t("暂无切换记录")}</p>
          </div>
        ) : (
          trSwitches.map((sw, i) => (
            <Row
              key={`${sw.at}-${i}`}
              icon={I.flip(17)}
              tint="#ff9500"
              label={`${trChannelName(sw.from_channel)} → ${trChannelName(sw.to_channel)}`}
              sub={`${new Date(sw.at).toLocaleString("zh-CN", { hour12: false })} · ${sw.reason}`}
              last={i === trSwitches.length - 1}
            />
          ))
        )}
      </Section>

      <Section
        title={t("识别通道切换记录")}
        footnote={t("语音识别主备通道每次自动切换都写一条：时间、方向、切换原因（失败通道返回的真实错误）。没有切换过就是空的。")}
      >
        {switches.length === 0 ? (
          <div className="px-4 py-3">
            <p className="text-base text-[var(--dim)]">{t("暂无切换记录")}</p>
          </div>
        ) : (
          switches.map((sw, i) => (
            <Row
              key={`${sw.at}-${i}`}
              icon={I.flip(17)}
              tint="#ff9500"
              label={`${providerName(sw.from_provider)} → ${providerName(sw.to_provider)}`}
              sub={`${new Date(sw.at).toLocaleString("zh-CN", { hour12: false })} · ${sw.reason}`}
              last={i === switches.length - 1}
            />
          ))
        )}
      </Section>
    </SubPage>
  );
}


/* ---------------- 帮助反馈 ---------------- */

const FAQS: { q: string; a: string }[] = [
  {
    q: "译文是怎么生成的？",
    a: "每条消息的译文都由 AI 实时生成并和原文一起保存，不是预置的假数据。关闭「翻译和字幕 → 消息自动翻译」后，消息只保存原文，需要时再单独翻译。",
  },
  {
    q: "视频通话能真的打给对方吗？",
    a: "通话服务由管理员在服务端统一配置，用户不需要在 App 里填任何密钥。服务就绪后拨打即走真实音视频；你和对方要在同一联系人上拨打才会进同一个房间，对方没进房时会显示「等待对方加入」。服务未就绪时仍是本地演示，通话页顶部会明确标注「通话服务未就绪，请联系管理员配置」。",
  },
  {
    q: "聊天消息会发到对方手机上吗？",
    a: "不会。消息推送尚未接入，聊天记录只保存在本应用中，用来练习和整理双语沟通内容。",
  },
  {
    q: "我的数据存在哪里？",
    a: "联系人、聊天、通话记录、翻译历史和设置都保存在本应用的数据里，不会同步到其他设备。在「高级设置 → 数据与存储」里可以随时清除全部数据。",
  },
];

function HelpPage({
  notify,
  onBack,
}: {
  notify: (m: string, tone?: "ok" | "error") => void;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const [supportOpen, setSupportOpen] = useState(false);
  const [content, setContent] = useState("");
  const [contact, setContact] = useState("");
  const [contentError, setContentError] = useState("");
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!checking) return;
    const t = setTimeout(() => {
      setChecking(false);
      setChecked(true);
    }, 900);
    return () => clearTimeout(t);
  }, [checking]);

  const feedback = useQuery({
    queryKey: ["feedback"],
    queryFn: () => api.listFeedback({}),
  });

  const submit = useMutation({
    mutationFn: async () =>
      await api.submitFeedback({ content: content.trim(), contact: contact.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["feedback"] });
      setContent("");
      setContact("");
      setContentError("");
      notify(t("反馈已保存到本机"));
    },
    onError: () => notify(t("反馈保存失败：内容还在输入框里，请检查网络后重试"), "error"),
  });

  return (
    <SubPage title={t("帮助反馈")} backLabel={t("返回设置")} onBack={onBack}>
      <Section title={t("常见问题")}>
        {FAQS.map((f, i) => (
          <div key={f.q}>
            <button
              type="button"
              aria-expanded={openFaq === i}
              onClick={() => setOpenFaq(openFaq === i ? null : i)}
              className="flex w-full items-center gap-3 px-4 py-3 text-left active:bg-[var(--surface-2)]"
            >
              <span className="min-w-0 flex-1 text-base text-[var(--text)]">{t(f.q)}</span>
              <span
                className="shrink-0 text-[var(--faint)] transition-transform duration-200"
                style={{ transform: openFaq === i ? "rotate(180deg)" : undefined }}
              >
                {I.chevD(17)}
              </span>
            </button>
            {openFaq === i ? (
              <p className="vt-read px-4 pb-3.5 text-sm text-[var(--dim)]">{t(f.a)}</p>
            ) : null}
            {i < FAQS.length - 1 ? <div className="vt-hairline ml-4" /> : null}
          </div>
        ))}
      </Section>

      <Section
        title={t("意见反馈")}
        footnote={t("反馈保存在本机应用内，客服通道接入后会同步发送。目前不会发送到任何服务器。")}
      >
        <div className="px-4 py-3">
          <label htmlFor="feedback-content" className="mb-1.5 block text-sm text-[var(--dim)]">
            {t("反馈内容")}
          </label>
          <textarea
            id="feedback-content"
            {...FIELDS.submitFeedback.content}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={4}
            className="vt-well w-full resize-none rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
            placeholder={t("说说遇到的问题或想要的功能…")}
          />
          {contentError ? (
            <p role="alert" className="pt-2 text-sm text-[var(--red)]">
              {contentError}
            </p>
          ) : null}
          <label htmlFor="feedback-contact" className="mt-4 mb-1.5 block text-sm text-[var(--dim)]">
            {t("联系方式（选填）")}
          </label>
          <input
            id="feedback-contact"
            {...FIELDS.submitFeedback.contact}
            value={contact}
            onChange={(e) => setContact(e.target.value)}
            className="vt-well w-full rounded-xl px-3.5 py-2.5 text-base text-[var(--text)] placeholder:text-[var(--faint)]"
            placeholder={t("邮箱，方便回复你")}
            autoComplete="off"
          />
          <button
            type="button"
            disabled={submit.isPending}
            onClick={() => {
              if (!content.trim()) {
                setContentError(t("先写下反馈内容再提交"));
                return;
              }
              submit.mutate();
            }}
            className="btn-gloss lg-press mt-4 w-full rounded-2xl py-3.5 text-base font-semibold disabled:opacity-50"
          >
            {t("提交反馈")}
          </button>
        </div>
      </Section>

      {/* FAQ and the feedback form are this page's whole job and
          stay on the surface. 联系客服 (a not-yet-connected channel
          that routes back to the form), the saved-feedback list and
          the local version check are occasional — one extra tap. */}
      <MoreSettings sub={t("联系客服、我的反馈、版本检查")}>
        <Section title={t("支持")}>
          <Row
            icon={I.chat(17)}
            tint="#34aadc"
            label={t("联系客服")}
            chevron
            onClick={() => setSupportOpen(true)}
            last
          />
        </Section>

        <Section title={t("我的反馈")}>
          {feedback.isPending ? (
            <SkeletonLines />
          ) : feedback.isError ? (
            <LoadErrorRow
              message={t("反馈记录加载失败：记录还在，只是暂时读不到，请检查网络后重试。")}
              onRetry={() => void feedback.refetch()}
            />
          ) : feedback.data && feedback.data.feedback.length > 0 ? (
            feedback.data.feedback.map((f, i, arr) => (
              <div key={f.id} className="px-4 py-3">
                <p className="text-base leading-relaxed text-[var(--text)]">{f.content}</p>
                <p className="pt-1 text-sm text-[var(--faint)]">
                  {t("{time} · 已保存在本机", { time: fmtDayTime(f.created_at) })}
                </p>
                {i < arr.length - 1 ? <div className="vt-hairline mt-3" /> : null}
              </div>
            ))
          ) : (
            <p className="px-4 py-3 text-base text-[var(--dim)]">{t("还没有提交过反馈")}</p>
          )}
        </Section>

        <Section title={t("版本")} footnote={t("未接入更新服务器，版本检查为本地演示。")}>
          <Row
            icon={I.sparkle(17)}
            tint="#0088ff"
            label={t("版本检查")}
            value={checking ? t("检查中…") : checked ? t("已是最新") : "1.0"}
            onClick={() => {
              if (!checking) setChecking(true);
            }}
            last
          />
        </Section>
      </MoreSettings>

      <p className="px-5 pt-6 text-center text-xs text-[var(--faint)]">
        {t("没找到答案？回到本页上方「意见反馈」写下问题即可。")}
      </p>

      <Sheet open={supportOpen} onClose={() => setSupportOpen(false)} title={t("联系客服")}>
        <div className="pb-4">
          <p className="text-base leading-relaxed text-[var(--text)]">
            {t("在线客服通道尚未接入。")}
          </p>
          <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
            {t("目前请在本页下方的「意见反馈」里留言，反馈会保存在本机；客服通道接入后会同步发送，并按你留下的联系方式回复。")}
          </p>
          <button
            type="button"
            onClick={() => setSupportOpen(false)}
            className="btn-gloss lg-press mt-4 w-full rounded-2xl py-3.5 text-base font-semibold"
          >
            {t("去写反馈")}
          </button>
        </div>
      </Sheet>
    </SubPage>
  );
}

/* ---------------- 关于 ---------------- */

function AboutSettingsPage({
  onBack,
  onOpenDesign,
  onOpenAbout,
  onOpenPrivacy,
  onOpenHelp,
}: {
  onBack: () => void;
  onOpenDesign: () => void;
  onOpenAbout: () => void;
  onOpenPrivacy: () => void;
  onOpenHelp: () => void;
}) {
  return (
    <SubPage title={t("关于")} backLabel={t("返回设置")} onBack={onBack}>
      <div className="mx-4 mt-4">
        <div className="vt-card flex w-full flex-col items-center rounded-[24px] px-4 pt-6 pb-5">
          <span className="flex h-[72px] w-[72px] items-center justify-center rounded-[20px] bg-[var(--accent)] text-white">
            {I.languages(36)}
          </span>
          <span className="mt-3 text-xl font-semibold text-[var(--text)]">{t("越聊 · 中越通话翻译")}</span>
          <span className="mt-0.5 text-base text-[var(--dim)]">{t("版本 1.0")}</span>
        </div>
      </div>

      <Section footnote={t("远端音视频已接入 LiveKit Cloud（凭证由管理员在服务端配置，服务未就绪时为本地演示）；消息推送尚未接入，详情见能力说明。")}>
        <Row label={t("版本号")} value="1.0" />
        <Row
          icon={I.info(17)}
          tint="#0088ff"
          label={t("能力说明")}
          sub={t("已实现与演示模式的边界")}
          chevron
          onClick={onOpenAbout}
        />
        <Row
          icon={I.lock(17)}
          tint="#8e8e93"
          label={t("隐私条款")}
          chevron
          onClick={onOpenPrivacy}
        />
        <Row
          icon={I.help(17)}
          tint="#ff9500"
          label={t("意见反馈")}
          sub={t("遇到问题或想要新功能，去这里留言")}
          chevron
          onClick={onOpenHelp}
          last
        />
      </Section>

      {/* 设计规范 is a reference document for the design system,
          not something an everyday user opens — it drops behind
          更多设置； still one tap away, page itself unchanged. */}
      <MoreSettings sub={t("设计规范")}>
        <Section>
          <Row
            icon={I.sparkle(17)}
            tint="#0088ff"
            label={t("设计规范")}
            value="Liquid Glass"
            chevron
            onClick={onOpenDesign}
            last
          />
        </Section>
      </MoreSettings>

      {/* Closing block: version, icon credit and the next step —
          a page ends with somewhere to go, not blank space. */}
      <div className="px-4 pt-6 pb-2 text-center">
        <p className="text-xs text-[var(--faint)]">{t("越聊 · 中越通话翻译 1.0")}</p>
        <p className="pt-1 text-xs text-[var(--faint)]">
          {t("图标：AI Canvas Line 图标集（aicanvas.me）")}
        </p>
        <button
          type="button"
          onClick={onOpenHelp}
          className="lg-press mt-3 text-sm font-medium text-[var(--accent)]"
        >
          {t("去写反馈")}
        </button>
      </div>
    </SubPage>
  );
}

/* The privacy text is shared: from 关于 it is titled 隐私条款
   and returns there; from the welcome page's terms checkbox it
   is titled 隐私政策 and returns to the welcome page. */
function PrivacyPage({
  onBack,
  title,
  backLabel,
}: {
  onBack: () => void;
  title?: string;
  backLabel?: string;
}) {
  const blocks: { t: string; d: string }[] = [
    {
      t: "数据保存在哪里",
      d: "联系人、聊天记录、通话记录、翻译历史、意见反馈和设置都保存在本应用的数据中，不会同步到其他设备，也不会上传到任何第三方服务器。",
    },
    {
      t: "翻译如何处理文本",
      d: "你发送的消息和在通话字幕里输入的句子会交给 AI 翻译引擎生成中越译文，译文与原文一起保存在本应用中。关闭自动翻译后，消息只保存原文。",
    },
    {
      t: "尚未接入的服务",
      d: "账号是真实的邮箱账号：注册、登录与改邮箱都用邮箱验证码确认（邮件经 Resend 发送，验证码只存哈希、10 分钟有效），密码只存哈希。消息推送、在线客服未接入；远端音视频通过管理员在服务端配置的 LiveKit Cloud 项目传输（凭证只保存在服务端，Secret 不下发前端），服务未就绪时不传输。",
    },
    {
      t: "你如何控制数据",
      d: "每条联系人、会话、通话记录和翻译历史都可以单独删除；在「高级设置 → 数据与存储」里可以一键清除全部数据，清除后无法恢复。",
    },
    {
      t: "摄像头",
      d: "通话服务未就绪时，视频通话只有本地预览，画面不离开本机；服务就绪后，音视频会经服务端配置的 LiveKit Cloud 项目在通话双方之间传输。你可以在通话界面随时关闭摄像头。",
    },
  ];
  return (
    <SubPage
      title={title ?? t("隐私条款")}
      backLabel={backLabel ?? t("返回关于")}
      onBack={onBack}
    >
      <p className="vt-read px-4 pt-5 text-sm text-[var(--dim)]">
        {t("本条款说明越聊 1.0 当前版本实际的数据处理方式，与应用内已实现的功能一致；未接入的能力不会收集数据。")}
      </p>
      {blocks.map((b) => (
        <section key={b.t} className="mt-7">
          <h2 className="px-4 pb-2 text-sm font-semibold text-[var(--dim)]">{t(b.t)}</h2>
          <div className="vt-card mx-4 rounded-[20px] bg-[var(--surface)] px-4 py-3.5">
            <p className="vt-read text-base text-[var(--text)]">{t(b.d)}</p>
          </div>
        </section>
      ))}
      <p className="pt-6 text-center text-xs text-[var(--faint)]">{t("越聊 · 中越通话翻译 1.0")}</p>
    </SubPage>
  );
}

/* ---------------- 用户协议 ---------------- */

/* Opened from the welcome page's terms checkbox. Real, short
   terms that describe what the app actually does today — same
   shape as PrivacyPage, so the two documents read as a pair. */
function TermsPage({ onBack }: { onBack: () => void }) {
  const blocks: { t: string; d: string }[] = [
    {
      t: "越聊是什么",
      d: "越聊是一款中越视频通话翻译应用：帮你和越南朋友打电话、发消息时，把中文和越南语实时翻译成对方的语言。",
    },
    {
      t: "账号与邮箱",
      d: "注册需要一个真实邮箱：验证码发到你的邮箱确认这个邮箱是你的；密码只存哈希，服务器也看不到你的明文密码。退出登录后，用同一个邮箱重新登录即可继续使用。",
    },
    {
      t: "通话与翻译",
      d: "通话的音视频经服务端配置的 LiveKit Cloud 项目在双方之间传输；字幕翻译由 AI 引擎生成。翻译可能出错，重要内容请以对方原话为准。",
    },
    {
      t: "你的内容归你",
      d: "你的联系人、聊天记录和通话记录保存在本机和应用数据中；你可以随时单独删除，也可以在高级设置 → 数据与存储里一键清除。",
    },
    {
      t: "合理使用",
      d: "请不要用越聊发送违法、骚扰或欺诈内容；违规账号可能被限制使用。服务按现状提供，免费额度与第三方服务的可用性可能变化。",
    },
  ];
  return (
    <SubPage title={t("用户协议")} backLabel={t("返回")} onBack={onBack}>
      <p className="vt-read px-4 pt-5 text-sm text-[var(--dim)]">
        {t("欢迎使用越聊。请在使用前阅读以下条款；注册即表示你同意这些条款。")}
      </p>
      {blocks.map((b) => (
        <section key={b.t} className="mt-7">
          <h2 className="px-4 pb-2 text-sm font-semibold text-[var(--dim)]">{t(b.t)}</h2>
          <div className="vt-card mx-4 rounded-[20px] bg-[var(--surface)] px-4 py-3.5">
            <p className="vt-read text-base text-[var(--text)]">{t(b.d)}</p>
          </div>
        </section>
      ))}
      <p className="pt-6 text-center text-xs text-[var(--faint)]">{t("越聊 · 中越通话翻译 1.0")}</p>
    </SubPage>
  );
}

/* ---------------- 设置主页 ---------------- */

type SettingsView =
  | "profile"
  | "security"
  | "translate"
  | "language"
  | "advanced"
  | "channellogs"
  | "help"
  | "about"
  | "privacy"
  | "terms"
  | "glossary"
  | "accent"
  | "netdiag"
  | "service"
  | null;

export function SettingsPage({
  settings,
  loading,
  loadError,
  onRetry,
  onOpenDesign,
  onOpenAbout,
  notify,
}: {
  settings: AppSettings | undefined;
  loading?: boolean;
  loadError?: boolean;
  onRetry?: () => void;
  onOpenDesign: () => void;
  onOpenAbout: () => void;
  notify: (m: string, tone?: "ok" | "error") => void;
}) {
  const qc = useQueryClient();
  const [view, setView] = useState<SettingsView>(null);
  /* 口音测试 opens from two places (翻译和字幕 and 高级设置）:
     remember which one so its back label returns there. */
  const [accentReturn, setAccentReturn] = useState<"translate" | "advanced">("translate");
  const [confirmLogout, setConfirmLogout] = useState(false);
  /* Welcome page language menu (top-right selector): open state
     only — the preference itself lives in localStorage (see
     i18n.ts) and a change re-renders the whole tree from the
     root, so no local copy of the preference is kept here. */
  const [langMenuOpen, setLangMenuOpen] = useState(false);

  const updateMutation = useMutation({
    // Every settings write carries this device's session token:
    // profile edits land on this device's account, and 退出登录
    // ends only this device's session.
    mutationFn: async (patch: SettingsPatch) =>
      await api.updateSettings({ ...patch, session_token: getSessionToken() }),
    onSuccess: (res) => {
      qc.setQueryData(["settings"], res);
    },
    onError: () => notify(t("设置保存失败：刚才的更改没有存下，请检查网络后重试"), "error"),
  });

  const update: UpdateFn = (patch, opts) =>
    updateMutation.mutate(patch, opts ? { onSuccess: opts.onSuccess } : undefined);

  /* Welcome page language selector: the same three-way
     preference as 设置 → 界面语言 (see LanguagePage's
     changeLangPref) — localStorage first, zh/vi also synced to
     the server, 跟随系统 never sent (updateSettings accepts
     zh/vi only). */
  const changeLangPref = (v: UiLangPref) => {
    setUiLangPref(v);
    setCurrentUiLang(resolveUiLang(v));
    if (v === "zh" || v === "vi") update({ ui_language: v });
    setLangMenuOpen(false);
  };

  // Loading / failure states: until the settings query answers,
  // the page must not silently render the fallback defaults (they
  // made the saved theme flash and hid outages). A skeleton stands
  // in while loading; a failure gets its own state with a retry.
  if (!settings && loading) {
    return (
      <div className="flex h-full flex-col" aria-busy="true" aria-label={t("设置加载中")}>
        <header className="pt-safe shrink-0">
          <div className="px-4 pt-4 pb-3">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">{t("设置")}</h1>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto pb-32">
          <div className="mx-4 mt-3">
            <div className="vt-card flex w-full flex-col items-center rounded-[24px] px-4 pt-8 pb-6">
              <div className="h-[88px] w-[88px] animate-pulse rounded-full bg-[var(--surface-3)]" />
              <div className="mt-4 h-5 w-32 animate-pulse rounded-full bg-[var(--surface-3)]" />
              <div className="mt-2 h-4 w-24 animate-pulse rounded-full bg-[var(--surface-3)]" />
            </div>
          </div>
          <div className="mx-4 mt-6 flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="vt-card h-14 animate-pulse rounded-[20px]" />
            ))}
          </div>
          <p className="pt-6 text-center text-sm text-[var(--dim)]">{t("加载中…")}</p>
        </div>
      </div>
    );
  }
  if (!settings && loadError) {
    return (
      <div className="flex h-full flex-col">
        <header className="pt-safe shrink-0">
          <div className="px-4 pt-4 pb-3">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">{t("设置")}</h1>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto pb-32">
          <EmptyState
            icon={I.alert(34)}
            title={t("设置加载失败")}
            hint={t("没能读取保存的设置，请检查网络后重试。你的联系人、聊天和记录不受影响。")}
            action={<PrimaryButton onClick={() => onRetry?.()}>{t("重新加载")}</PrimaryButton>}
          />
        </div>
      </div>
    );
  }

  const s: AppSettings = settings ?? FALLBACK_SETTINGS;

  if (s.logged_out) {
    /* Language selector state: the stored three-way preference
       (null = never set yet, behaves as 跟随系统). Read fresh on
       every render — a language change re-renders the whole tree
       from the root, so this is never stale. */
    const langPref: UiLangPref = getUiLangPref() ?? "system";
    return (
      <div className="flex h-full flex-col">
        {/* The welcome view IS the whole screen: fixed height,
            flex column. The compact budget (top bar, 56px icon,
            one card, switch link, terms line, 16px bottom)
            totals ~530px, so at normal phone heights the content
            fits one screen exactly — scrollHeight equals the
            viewport height and nothing scrolls. The container
            still allows vertical scrolling for the two cases
            where the VISIBLE area shrinks below the content:
            the software keyboard opening over a small phone
            (the focused field and the 注册 button must stay
            reachable, never clipped), and the tallest combo
            (Vietnamese + mail-unconfigured banner) on a 667px
            screen. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-4">
          {/* Language selector, top-right: a small plain-text
              button (中文⌄ / Tiếng Việt⌄), no glass pill — the
              minimal top bar of the welcome page. The menu it
              opens carries the same three options as
              设置 → 界面语言, and switching re-renders
              the whole UI in that language. */}
          <div className="pt-safe flex justify-end px-5 pt-3">
            <div className="relative">
              <button
                type="button"
                aria-label={t("选择语言")}
                aria-expanded={langMenuOpen}
                onClick={() => setLangMenuOpen((o) => !o)}
                className="lg-press flex min-h-[36px] items-center gap-1 px-2 text-[15px] font-medium text-[var(--text)]"
              >
                {getCurrentUiLang() === "vi" ? "Tiếng Việt" : t("中文")}
                <span aria-hidden="true" className="text-[var(--dim)]">
                  {I.chevD(13)}
                </span>
              </button>
              {langMenuOpen ? (
                <>
                  <button
                    type="button"
                    aria-hidden="true"
                    tabIndex={-1}
                    onClick={() => setLangMenuOpen(false)}
                    className="fixed inset-0 z-40 cursor-default"
                  />
                  <div className="vt-card absolute top-[calc(100%+8px)] right-0 z-50 w-48 rounded-[20px] py-1.5">
                    {(
                      [
                        { value: "system", label: t("跟随系统") },
                        { value: "zh", label: t("简体中文") },
                        { value: "vi", label: "Tiếng Việt" },
                      ] as { value: UiLangPref; label: string }[]
                    ).map((o) => (
                      <button
                        key={o.value}
                        type="button"
                        onClick={() => changeLangPref(o.value)}
                        className="lg-press flex w-full items-center justify-between px-4 py-2.5 text-left text-base text-[var(--text)]"
                      >
                        {o.label}
                        {langPref === o.value ? (
                          <span className="text-[var(--accent)]">{I.check(18)}</span>
                        ) : null}
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          </div>
          {/* Welcome hero: the user's own app-icon artwork at
              56px, a 28px bold title and the grey positioning
              line, flat on the pearl ambient — no card, no glass
              on the content layer, no decoration, and no
              logged-out notice (the local data simply stays; the
              page does not announce it). The artwork is a
              squircle baked into a square JPEG with black matte
              corners: a 14px (≈25%) rounded crop hides the matte,
              and the image sits a touch enlarged (scale 1.08) so
              the squircle's fuller corners never peek black
              slivers past the circular clip. The file itself is
              used byte-for-byte, unredrawn and unrecoloured. */}
          <div className="vt-fade-in px-5 pt-3 text-center">
            <div
              aria-hidden="true"
              className="mx-auto h-14 w-14 overflow-hidden rounded-[14px] shadow-[0_10px_24px_rgba(35,40,60,0.18)] ring-1 ring-black/5"
            >
              <img
                src={ylAppIcon}
                alt=""
                className="h-full w-full scale-[1.08] object-cover"
                draggable={false}
              />
            </div>
            <h1 className="mt-3.5 text-[28px] leading-9 font-bold tracking-tight text-[var(--text)]">
              {t("欢迎来到越聊")}
            </h1>
            <p className="mt-1.5 text-[15px] leading-[22px] text-[var(--dim)]">{t("中越通话实时翻译")}</p>
          </div>
          <div className="pt-[18px]">
            <AuthPanel
              notify={notify}
              welcome
              onOpenTerms={(w) => setView(w)}
            />
          </div>
        </div>
        {view === "terms" ? <TermsPage onBack={() => setView(null)} /> : null}
        {view === "privacy" ? (
          <PrivacyPage
            title={t("隐私政策")}
            backLabel={t("返回")}
            onBack={() => setView(null)}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="pt-safe shrink-0">
        <div className="px-4 pt-4 pb-3">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">{t("设置")}</h1>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto pb-32">
        {/* Profile card, Telegram-style: big avatar, name, phone /
            account line and presence, centred on a solid pearl card
            over the pastel ambient (content layer — no glass).
            Tapping opens 个人资料. */}
        <div className="mx-4 mt-2">
          <button
            type="button"
            aria-label={t("打开个人资料")}
            onClick={() => setView("profile")}
            className="vt-card lg-press flex w-full flex-col items-center rounded-[24px] px-4 pt-4 pb-3.5"
          >
            <ProfileAvatar s={s} size={60} fontSize={25} />
            <span className="mt-2 max-w-full truncate text-lg font-semibold text-[var(--text)]">
              {s.profile_name}
            </span>
            <span className="max-w-full truncate text-sm text-[var(--dim)]">
              {t("越聊号：{accountId}", { accountId: s.account_id })}
            </span>
            <span
              className={`mt-0.5 flex items-center gap-1.5 text-sm font-medium ${
                s.show_online ? "text-[var(--green)]" : "text-[var(--faint)]"
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${s.show_online ? "bg-[var(--green)]" : "bg-[var(--faint)]"}`}
              />
              {s.show_online ? t("在线") : t("离线")}
            </span>
          </button>
        </div>

        <Section tight>
          <Row
            tight
            icon={I.user(17)}
            tint="#65aadd"
            label={t("个人资料")}
            chevron
            onClick={() => setView("profile")}
          />
          <Row
            tight
            icon={I.shield(17)}
            tint="#ff9500"
            label={t("账号安全")}
            chevron
            onClick={() => setView("security")}
          />
          <Row
            tight
            icon={I.globe(17)}
            tint="#0088ff"
            label={t("界面语言")}
            chevron
            onClick={() => setView("language")}
          />
          <Row
            tight
            icon={I.languages(17)}
            tint="#34c759"
            label={t("翻译和字幕")}
            chevron
            onClick={() => setView("translate")}
            last
          />
        </Section>

        <Section tight>
          <Row
            tight
            icon={I.gear(17)}
            tint="#8e8e93"
            label={t("高级设置")}
            chevron
            onClick={() => setView("advanced")}
          />
          <Row
            tight
            icon={I.help(17)}
            tint="#34aadc"
            label={t("帮助反馈")}
            chevron
            onClick={() => setView("help")}
          />
          <Row
            tight
            icon={I.info(17)}
            tint="#0088ff"
            label={t("关于")}
            value="1.0"
            chevron
            onClick={() => setView("about")}
            last
          />
        </Section>

        <Section tight>
          <Row
            tight
            icon={I.logout(17)}
            tint="#ff3b30"
            label={t("退出登录")}
            danger
            onClick={() => setConfirmLogout(true)}
            last
          />
        </Section>
      </div>

      {view === "profile" ? (
        <ProfilePage
          s={s}
          update={update}
          notify={notify}
          onBack={() => setView(null)}
          onGoSecurity={() => setView("security")}
        />
      ) : null}
      {view === "security" ? (
        <SecurityPage s={s} update={update} notify={notify} onBack={() => setView(null)} />
      ) : null}
      {view === "translate" ? (
        <TranslateSettingsPage
          s={s}
          update={update}
          notify={notify}
          onBack={() => setView(null)}
          onOpenGlossary={() => setView("glossary")}
          onOpenAccent={() => {
            setAccentReturn("translate");
            setView("accent");
          }}
        />
      ) : null}
      {view === "accent" ? (
        <AccentTestPage
          notify={notify}
          onBack={() => setView(accentReturn)}
          backLabel={accentReturn === "advanced" ? t("返回高级设置") : undefined}
        />
      ) : null}
      {view === "glossary" ? (
        <GlossaryPage notify={notify} onBack={() => setView("translate")} />
      ) : null}
      {view === "language" ? (
        <LanguagePage s={s} update={update} onBack={() => setView(null)} />
      ) : null}
      {view === "advanced" ? (
        <AdvancedPage
          s={s}
          update={update}
          notify={notify}
          onBack={() => setView(null)}
          onOpenAccent={() => {
            setAccentReturn("advanced");
            setView("accent");
          }}
          onOpenChannelLogs={() => setView("channellogs")}
          onOpenNetDiag={() => setView("netdiag")}
          onOpenServiceStatus={() => setView("service")}
        />
      ) : null}
      {view === "channellogs" ? (
        <ChannelLogsPage onBack={() => setView("advanced")} />
      ) : null}
      {view === "netdiag" ? (
        <NetworkDiagPage onBack={() => setView("advanced")} />
      ) : null}
      {view === "service" ? (
        <ServiceStatusPage onBack={() => setView("advanced")} />
      ) : null}
      {view === "help" ? <HelpPage notify={notify} onBack={() => setView(null)} /> : null}
      {view === "about" ? (
        <AboutSettingsPage
          onBack={() => setView(null)}
          onOpenDesign={onOpenDesign}
          onOpenAbout={onOpenAbout}
          onOpenPrivacy={() => setView("privacy")}
          onOpenHelp={() => setView("help")}
        />
      ) : null}
      {view === "privacy" ? <PrivacyPage onBack={() => setView("about")} /> : null}

      <ConfirmSheet
        open={confirmLogout}
        title={t("退出登录？")}
        message={t("退出后设置页会回到登录提示；联系人、聊天与通话记录都保存在本机，不会被删除。")}
        confirmLabel={t("退出登录")}
        onClose={() => setConfirmLogout(false)}
        onConfirm={() =>
          update(
            { logged_out: true },
            {
              onSuccess: () => {
                // This device forgets its session token; other
                // devices signed in as other accounts keep theirs.
                clearSessionToken();
                setConfirmLogout(false);
                setView(null);
                notify(t("已退出登录"));
              },
            },
          )
        }
      />
    </div>
  );
}

/* ---------------- push views ---------------- */

function PushHeader({
  title,
  onBack,
  backLabel = t("返回设置"),
  condensed,
}: {
  title: string;
  onBack: () => void;
  backLabel?: string;
  condensed?: boolean;
}) {
  const titleRef = useRef<HTMLSpanElement>(null);
  // Title flight: if the tap that opened this page was recorded by
  // the settings Row, the header title starts at that row's exact
  // centre (slightly enlarged, like the row label it was) and flies
  // home on the expand curve; the parent page's name rides in as the
  // back label beside the chevron.
  useLayoutEffect(() => {
    const origin = morphTitleOrigin.current;
    morphTitleOrigin.current = null;
    const el = titleRef.current;
    if (!origin || !el || origin.label !== title || reducedMotion()) return;
    const r = el.getBoundingClientRect();
    const dy = origin.cy - (r.top + r.height / 2);
    if (Math.abs(dy) < 4) return;
    const anim = el.animate(
      [
        { transform: `translateY(${dy}px) scale(1.12)`, opacity: "0.35" },
        { transform: "translateY(0px) scale(1)", opacity: "1" },
      ],
      { duration: 540, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
    );
    return () => anim.cancel();
    // Runs once on mount: the origin is the tap that opened the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const backText = backLabel.replace(/^返回/, "") || t("返回");
  return (
    <header className="pt-safe shrink-0">
      <div
        className="vt-navbar relative flex items-center gap-1 px-2 pb-2"
        style={{ background: "var(--navbar)", backdropFilter: "blur(24px) saturate(160%) brightness(1.05)", WebkitBackdropFilter: "blur(24px) saturate(160%) brightness(1.05)" }}
      >
        <button
          type="button"
          aria-label={backLabel}
          onClick={onBack}
          className="vt-hit relative z-10 flex h-10 items-center gap-0.5 rounded-full pr-2 pl-1 text-[var(--accent)] active:bg-[var(--surface-3)]"
        >
          {I.chevL(24)}
          <span className="vt-backlabel-in text-base">{backText}</span>
        </button>
        <h1 className="pointer-events-none absolute inset-0 flex items-center justify-center text-base font-semibold text-[var(--text)]">
          <span
            ref={titleRef}
            className="transition-[transform,opacity] duration-300"
            style={
              condensed
                ? { transform: "scale(0.9)", opacity: 0.75 }
                : undefined
            }
          >
            {title}
          </span>
        </h1>
        <span className="ml-auto w-10" />
      </div>
      <div className="vt-hairline" />
    </header>
  );
}

export function DesignSystemPage({ onBack }: { onBack: () => void }) {
  const [demoOn, setDemoOn] = useState(true);
  const [demoSeg, setDemoSeg] = useState<"a" | "b">("a");
  return (
    <div className="vt-push-in absolute inset-0 z-30 flex flex-col" style={{ background: "var(--ambient)" }}>
      <PushHeader title={t("设计规范")} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10">
        <h2 className="pt-6 pb-2 text-sm font-semibold text-[var(--dim)]">{t("材质 · 玻璃与 Telegram 配色")}</h2>
        <div className="vt-card rounded-[24px] px-4 py-4">
          <p className="text-base font-semibold text-[var(--text)]">{t("珍珠虹彩 Mesh 底 + 白透玻璃，气泡保持实色")}</p>
          <h3 className="mt-3 text-sm font-semibold text-[var(--text)]">{t("底")}</h3>
          <p className="vt-read mt-1 text-sm text-[var(--dim)]">
            {t("默认外观是「浅色」：全局底是珍珠虹彩 Mesh Gradient——六个径向色块（浅粉 #FFDCE8、奶油黄 #FFEFC0、薄荷绿 #D8F7E6、冰川蓝 #CFE4FE、淡紫 #DDD9FC、中心青 #D3F4F6）各自带一圈更淡的漫反射光晕，在珍珠白底 #F4F1ED 上大半径羽化交融，没有任何线性渐变和颜色分界；顶部一层暖白环境光，中央一处珍珠白高光，表面再叠一层粉—绿—蓝虹彩色散光泽（白色柔化不超过 20%，不洗灰），点阵压到 2.5% 透明度、16px 间距。色块以 75 秒周期 ±16px 缓慢漂移，光泽层 90 秒同步流动；减弱动效时全部静止。视频通话等待态用同一套虹彩底，对方视频到达后背景即视频本身。")}
          </p>
          <h3 className="mt-3 text-sm font-semibold text-[var(--text)]">{t("玻璃")}</h3>
          <p className="vt-read mt-1 text-sm text-[var(--dim)]">
            {t("功能层玻璃统一配方：填充 rgba(255,255,255,.55–.68)、backdrop blur(24px) saturate(160%) brightness(1.05)、1px 柔和高光描边（外侧细白边 + 顶部内侧亮线 + 底部内阴影），圆角 20–24。浅色下减弱透明度开启时，玻璃回退为实色材质。触感按 Tactile 规则：层级靠明暗阶梯而非加粗放大，弹窗带抓手可下拉关闭；Taste 旋钮定为方差 7 · 运动 5 · 密度 4。")}
          </p>
          <h3 className="mt-3 text-sm font-semibold text-[var(--text)]">{t("文字与强调")}</h3>
          <p className="vt-read mt-1 text-sm text-[var(--dim)]">
            {t("文字 #000000 / 次级 #5F5F66（注脚 #68686E，均达 4.5:1 对比度）；强调蓝 #0088FF；聊天底 #E8ECEF，气泡保持实色可读（自方深蓝 #0B54D9——白字 6.4:1、译文浅蓝 5.0:1，对方白色）。七色淡彩只留小面积图标底。视频通话等待态的头像、名字与状态胶囊改深色文字保证可读。主要按钮是实色近黑：纯色底、顶部一道内高光、白字——按钮、卡片、控件一律不用渐变配色（只有全局珍珠虹彩底例外，那是识别本身）。卡片与玻璃的投影收紧为两段式：1px 接触影 + 一层短距离环境影，利落不糊。")}
          </p>
          <h3 className="mt-3 text-sm font-semibold text-[var(--text)]">{t("深色与夜色")}</h3>
          <p className="vt-read mt-1 text-sm text-[var(--dim)]">
            {t("「深色」与「夜色」只保留为可选外观，在 设置 → 界面语言 里切换，不做默认，两者各有自己的色板：深色按 Telegram 深色走——面 #232E3C、聊天底 #0E1621、文字 #E9EDF1 / 次级 #93A5B5、强调蓝 #0088FF、自方气泡 #0B54D9、对方气泡 #182533，底下是加深的虹彩 Mesh（底 #1A2431）；夜色是独立的丝绸冷灰蓝——#1E2A33 → #26343F 丝绸波纹底、卡片实色冷灰 #26343F、文字 #E8EEF2 / 次级 #A9B8C2、强调 #8BBDFF、自方气泡 #285B96、对方气泡 #2E3D47、状态色压低饱和，玻璃只在功能层（冷灰透光 rgba(230,238,244,.12)）。")}
          </p>
          <button
            type="button"
            onClick={() => setDemoOn((v) => !v)}
            className="btn-gloss lg-press mt-3 w-full rounded-[8px] py-3.5 text-base font-semibold"
          >
            {t("实色近黑主按钮 · 示例")}
          </button>
        </div>

        <h2 className="pt-7 pb-2 text-sm font-semibold text-[var(--dim)]">{t("色彩 · 图标底淡彩（小面积点缀）")}</h2>
        <div className="grid grid-cols-3 gap-2.5">
          {[
            { name: t("淡粉桃"), hex: "#FBE7DF", bg: "#FBE7DF", fg: "#1C1C1E" },
            { name: t("薄荷绿"), hex: "#E7F5EC", bg: "#E7F5EC", fg: "#1C1C1E" },
            { name: t("淡蓝紫"), hex: "#E8E7F8", bg: "#E8E7F8", fg: "#1C1C1E" },
          ].map((c) => (
            <div key={c.name} className="vt-card overflow-hidden rounded-2xl bg-[var(--surface)]">
              <div className="h-11" style={{ backgroundColor: c.bg }} />
              <div className="px-2.5 py-2">
                <p className="text-sm font-medium text-[var(--text)]">{c.name}</p>
                <p className="text-xs text-[var(--faint)]">{c.hex}</p>
              </div>
            </div>
          ))}
        </div>

        <h2 className="pt-7 pb-2 text-sm font-semibold text-[var(--dim)]">{t("色彩 · Telegram 配色")}</h2>
        <div className="grid grid-cols-3 gap-2.5">
          {[
            { name: t("强调蓝"), hex: "#0088FF", bg: "#0088FF", fg: "#fff" },
            { name: t("气泡蓝"), hex: "#0B54D9", bg: "#0B54D9", fg: "#fff" },
            { name: t("品牌蓝"), hex: "#0088CC", bg: "#0088CC", fg: "#fff" },
            { name: t("珍珠虹彩底"), hex: "#F4F1ED", bg: "#F4F1ED", fg: "#1C1C1E" },
            { name: t("聊天底"), hex: "#E8ECEF", bg: "#E8ECEF", fg: "#1C1C1E" },
            { name: t("次级文字"), hex: "#5F5F66", bg: "#5F5F66", fg: "#fff" },
            { name: t("深色背景"), hex: "#17212B", bg: "#17212B", fg: "#E9EDF1" },
            { name: t("深色表面"), hex: "#232E3C", bg: "#232E3C", fg: "#E9EDF1" },
            { name: t("深色聊天底"), hex: "#0E1621", bg: "#0E1621", fg: "#E9EDF1" },
            { name: t("对方气泡·深"), hex: "#182533", bg: "#182533", fg: "#E9EDF1" },
            { name: t("次级文字·深"), hex: "#93A5B5", bg: "#93A5B5", fg: "#17212B" },
            { name: t("夜色底"), hex: "#1E2A33", bg: "#1E2A33", fg: "#E8EEF2" },
            { name: t("夜色卡片"), hex: "#26343F", bg: "#26343F", fg: "#E8EEF2" },
            { name: t("夜色强调"), hex: "#8BBDFF", bg: "#8BBDFF", fg: "#10181E" },
          ].map((c) => (
            <div key={c.name} className="vt-card overflow-hidden rounded-2xl bg-[var(--surface)]">
              <div className="h-11" style={{ backgroundColor: c.bg }} />
              <div className="px-2.5 py-2">
                <p className="text-sm font-medium text-[var(--text)]">{c.name}</p>
                <p className="text-xs text-[var(--faint)]">{c.hex}</p>
              </div>
            </div>
          ))}
        </div>

        <h2 className="pt-7 pb-2 text-sm font-semibold text-[var(--dim)]">{t("字体 · 系统字体栈")}</h2>
        <div className="vt-card rounded-[20px] bg-[var(--surface)] px-4 py-3">
          <p className="text-2xl font-semibold text-[var(--text)]">{t("大标题 28 / 36 · Semibold")}</p>
          <p className="mt-1 text-xl font-semibold text-[var(--text)]">{t("标题 22 / 30 · Semibold")}</p>
          <p className="mt-1 text-base text-[var(--text)]">{t("正文 17 / 27 · 中文 PingFang / 越南语系统字体")}</p>
          <p className="mt-1 text-sm text-[var(--dim)]">{t("辅助 13 / 20 · 次要信息与时间")}</p>
          <p className="mt-1 text-xs text-[var(--faint)]">{t("注脚 12 / 16 · 状态与说明")}</p>
          <p className="vt-read mt-1 text-sm text-[var(--dim)]">{t("页面标题用 Apple 式大标题 28（联系人 / 通话 / 聊天 / 设置），推进页的导航栏标题回到 17–22；其余正文 17、辅助 13、注脚 12，全 App 就这五档。字重只用 Medium / Semibold；中文不加字距；计时与时间用等宽数字。行高按中文阅读节奏放宽：正文约 1.6 倍、辅助约 1.5 倍；长文（隐私条款、常见问题、说明段落）再放到 1.78，层次靠行高、字色与留白拉开，不靠分割线。中文标点按禁则处理，标点不落行首。")}</p>
        </div>

        <h2 className="pt-7 pb-2 text-sm font-semibold text-[var(--dim)]">{t("圆角与间距")}</h2>
        <div className="vt-card rounded-[20px] bg-[var(--surface)] px-4 py-3 text-base text-[var(--text)]">
          <p>{t("圆角：卡片 20–24 · 弹窗 28 · 大圆角用 iOS 连续圆角（superellipse）；嵌套逐处按内圆角 = 外圆角 − 间距算：设置图标块 8（卡片 20 − 行内距 12）、资料卡操作块与内嵌列表 8（卡片 28 − 内距 20）、规范示例按钮 8（卡片 24 − 内距 16）；分段与导航的药丸在全圆轨道内同心内嵌")}</p>
          <p className="mt-1">{t("描边：一律 0.5px 发丝线，不用 1px 粗边框；颜色只走一套中性色阶，彩色只留给内容与状态")}</p>
          <p className="mt-1">{t("间距：4 的倍数 · 页面边距 16–20 · 列表行高 ≥ 44")}</p>
          <p className="mt-1">{t("触控：命中区一律 ≥ 44px（视觉可更小，命中区补足）· 输入框 16px 防聚焦缩放")}</p>
          <p className="mt-1">{t("动效：150–300ms · cubic-bezier(.23,1,.32,1) · 只动 transform 与 opacity · 按压 scale 0.97 · 弹窗可下拉关闭")}</p>
        </div>

        <h2 className="pt-7 pb-2 text-sm font-semibold text-[var(--dim)]">{t("组件 · 可交互示例")}</h2>
        <div className="vt-card rounded-[20px] bg-[var(--surface)] px-4 py-3">
          <div className="flex items-center justify-between py-1">
            <span className="text-base text-[var(--text)]">{t("开关 Toggle")}</span>
            <Toggle ariaLabel={t("示例开关")} on={demoOn} onChange={setDemoOn} />
          </div>
          <div className="border-t border-[var(--hairline)] py-3">
            <Segmented
              ariaLabel={t("示例分段控件")}
              value={demoSeg}
              onChange={setDemoSeg}
              options={[
                { value: "a", label: t("中文") },
                { value: "b", label: "Tiếng Việt" },
              ]}
            />
          </div>
          <div className="border-t border-[var(--hairline)] py-3">
            <div className="flex justify-start pb-2">
              <div className="vt-bubble-them max-w-[80%] rounded-[20px] rounded-bl-md px-3.5 py-2.5">
                <p className="text-base text-[var(--text)]">Hàng đã gửi đi rồi.</p>
                <p className="mt-2 text-sm text-[var(--dim)]">货已经发出了。</p>
              </div>
            </div>
            <div className="flex justify-end">
              <div className="vt-bubble-me max-w-[80%] rounded-[20px] rounded-br-md px-3.5 py-2.5 text-white">
                <p className="text-base">好的，我明天确认收货。</p>
                <p className="mt-2 text-sm text-white/85">Được, ngày mai tôi xác nhận nhận hàng.</p>
              </div>
            </div>
            <p className="vt-read pt-2 text-sm text-[var(--dim)]">
              {t("双语气泡规范：对方气泡上行越南语原文、下行中文译文；我的气泡反之。聊天区是 Telegram 式纯色底（浅色 #E8ECEF、深色 #0E1621），日期为居中的灰色小字；对方气泡浅色为白色、深色为 #182533，靠细描边、轻阴影和组尾气泡的尾巴与底色区分，我的气泡是深蓝 #0B54D9，白字与译文都达到 4.5:1 对比度。")}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AboutPage({ onBack }: { onBack: () => void }) {
  return (
    <div className="vt-push-in absolute inset-0 z-30 flex flex-col" style={{ background: "var(--ambient)" }}>
      <PushHeader title={t("关于与能力说明")} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10">
        <p className="vt-read pt-5 text-base text-[var(--text)]">
          {t("越聊为中越跨境沟通设计：服务在越南设厂、经商、务工的中文使用者，与越南伙伴的日常协调、订单与交付沟通。")}
        </p>

        <h2 className="pt-7 pb-2 text-sm font-semibold text-[var(--dim)]">{t("已经实现的能力")}</h2>
        <div className="vt-card rounded-[20px] bg-[var(--surface)] px-4 py-2">
          {[
            [t("AI 中越翻译"), t("聊天消息、通话字幕的译文均由 AI 实时生成，不是预置假数据")],
            [t("双语聊天记录"), t("联系人、会话与消息保存在本应用中，可搜索、复制、删除")],
            [t("通话字幕"), t("通话中打开实时翻译后，说话自动生成双语字幕并同步给对方；也可打字输入任意一句话生成字幕")],
            [t("Deepgram Nova-3 识别（服务端配置）"), t("服务端配置密钥后，通话字幕改走 Deepgram Nova-3（音频经服务端中继，密钥不进前端），用量按 Deepgram 返回的音频时长真实记录；未配置时自动回退浏览器识别，通话页与设置页都照实标注")],
            [t("LiveKit 真通话（服务端配置）"), t("凭证由管理员在服务端配置，服务就绪后拨打走真实音视频；Token 由服务端签发，Secret 不进前端")],
            [t("本地摄像头预览"), t("视频通话界面会调用你的真实摄像头做本地预览")],
            [t("通话记录"), t("每次通话的时长与时间都会被真实记录")],
          ].map(([t, d], i, arr) => (
            <div key={t} className={`py-2.5 ${i < arr.length - 1 ? "border-b border-[var(--hairline)]" : ""}`}>
              <p className="flex items-center gap-2 text-base font-medium text-[var(--text)]">
                <span className="text-[var(--green)]">{I.check(16)}</span>
                {t}
              </p>
              <p className="pt-0.5 pl-6 text-sm text-[var(--dim)]">{d}</p>
            </div>
          ))}
        </div>

        <h2 className="pt-7 pb-2 text-sm font-semibold text-[var(--dim)]">{t("演示模式 · 尚未接入")}</h2>
        <div className="vt-card rounded-[20px] bg-[var(--surface)] px-4 py-2">
          {[
            [t("远端音视频 · 服务端配置 LiveKit"), t("已接入 LiveKit Cloud：凭证由管理员在服务端统一配置，服务就绪后即为真通话；未就绪时仍为本地演示，界面顶部有明确标注")],
            [t("实时语音字幕 · 依赖浏览器或服务端配置"), t("未配置 Deepgram 时字幕识别用浏览器自带的语音识别：支持的浏览器（Chrome 等）里说话即出字幕，不支持的浏览器只能打字生成字幕，通话页会明确提示")],
            [t("消息推送"), t("聊天为本机记录，不会把消息真正发送到对方手机")],
          ].map(([t, d], i, arr) => (
            <div key={t} className={`py-2.5 ${i < arr.length - 1 ? "border-b border-[var(--hairline)]" : ""}`}>
              <p className="flex items-center gap-2 text-base font-medium text-[var(--text)]">
                <span className="text-[var(--orange)]">{I.alert(16)}</span>
                {t}
              </p>
              <p className="pt-0.5 pl-6 text-sm text-[var(--dim)]">{d}</p>
            </div>
          ))}
        </div>

        <p className="pt-6 text-center text-xs text-[var(--faint)]">{t("越聊 · 中越通话翻译 1.0")}</p>
        <p className="pt-1 text-center text-xs text-[var(--faint)]">
          {t("图标：AI Canvas Line 图标集（aicanvas.me）")}
        </p>
        <p className="pt-3 text-center text-sm text-[var(--dim)]">
          {t("发现说明与实际不符？回到「设置 → 关于 → 意见反馈」告诉我们。")}
        </p>
      </div>
    </div>
  );
}
