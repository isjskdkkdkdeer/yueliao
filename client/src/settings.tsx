import { AuthPanel, CodeField, EMAIL_OK, useEmailCode } from "./email-auth";
import { TelegramAlerts } from "./TelegramAlerts";
import { PrivacyPage } from "./legal";
import { PushHeader, Section, SubPage } from "./settings-layout";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { actionFields } from "./fields.generated" with { type: "macro" };
import { fileToBase64 } from "./rpc";
import type { Actions } from "../../server/src/actions";
import { api } from "./api";
import { mapAuthError } from "./authErrors";
import {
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
  useSwipeBack,
  type AppSettings,
} from "./ui";
import { TranslationHistorySheet } from "./pages";
import { NetworkDiagnostics } from "./netdiag";
import { clearSessionToken, getSessionToken, setSessionToken } from "./session";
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
  caption_final_only: false,
  notify_messages: true,
  notify_calls: true,
  show_online: true,
  read_receipts: false,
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
            {s.show_online ? t("状态展示已开启") : t("状态展示已隐藏")}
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
      <MoreSettings sub={t("资料卡状态标签")}>
        <Section title={t("状态")}>
          <Row
            icon={I.user(17)}
            tint="#34c759"
            label={t("资料卡状态标签")}
            sub={t("显示本人的资料状态标签，不代表实时在线。")}
            control={
              <Toggle
                ariaLabel={t("资料卡状态标签")}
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
   code-based entries are not shown at all (mail_configured=false
   hides them) instead of showing a dead entry with an error. */

function errText(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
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
  /* Change-email needs a verification code: with no mail service
     the entry is not shown at all (same rule as the auth panel). */
  const mailStatus = useQuery({
    queryKey: ["mail-status"],
    queryFn: () => api.getMailStatus({}),
  });
  const mailConfigured = mailStatus.data?.configured !== false;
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
      {hasAccount && <TelegramAlerts language={s.ui_language} />}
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
              last={!hasAccount || !mailConfigured}
            />
            {hasAccount && mailConfigured ? (
              <Row
                icon={I.mail(17)}
                tint="#34c759"
                label={t("修改邮箱")}
                sub={t("向新邮箱发验证码，验证通过才换")}
                chevron
                onClick={() => setChangeEmailOpen(true)}
                last
              />
            ) : !hasAccount ? (
              <div className="flex gap-2.5 px-4 py-3">
                <button
                  type="button"
                  onClick={() => setAuthOpen(true)}
                  className="btn-gloss lg-press flex-1 rounded-2xl py-3 text-base font-semibold"
                >
                  {t("注册 / 登录")}
                </button>
              </div>
            ) : null}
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

const trChannelName = (c: string) =>
  c === "mt3" ? "MT3" : c === "openrouter" ? "OpenRouter" : c === "gemini" ? "Gemini" : c === "none" ? t("无") : c === "glm" ? t("已停用的旧通道") : t("未配置");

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
  const geminiConfigured = tr.data?.gemini_configured === true;
  const mt3Configured = tr.data?.mt3_configured === true;
  const orConfigured = tr.data?.openrouter_configured === true;
  // Gemini 只在 MT3 和 OpenRouter 都没配时才会被路由用到。
  const geminiStandby = (mt3Configured || orConfigured) && geminiConfigured;
  const chanStateTr = (configured: boolean, healthy: boolean) =>
    tr.isPending ? "…" : !configured ? t("未配置") : healthy ? t("已配置 · 正常") : t("已配置 · 探测未通");
  const fmtChars = (n: number) => t("{n} 字符", { n: n.toLocaleString("zh-CN") });
  const trSwitches = tr.data?.recent_switches ?? [];
  /* Footnotes name only the channels that are actually configured —
     an unconfigured channel is never described, and a section with
     no configured channel says so in one honest line. */
  const trConfiguredNames = [
    mt3Configured ? "MT3" : null,
    orConfigured ? "OpenRouter" : null,
    geminiConfigured ? "Gemini" : null,
  ].filter((n): n is string => n !== null);
  const trFootnote = trConfiguredNames.length > 0
    ? t("翻译按 {channels} 的顺序自动路由，前一个通道失败时切到下一个，不自动切收费模型。", { channels: trConfiguredNames.join(" → ") })
    : t("暂无可用的翻译通道。");
  const sttFootnote = dgConfigured && gqConfigured
    ? t("Deepgram 用于优先识别，Groq Whisper 为备用。未配置时可在支持的浏览器上使用内置识别。云服务的额度、费率和可用性以实际配置为准。")
    : dgConfigured || gqConfigured
      ? t("{provider} 用于识别。未配置时可在支持的浏览器上使用内置识别。云服务的额度、费率和可用性以实际配置为准。", { provider: dgConfigured ? "Deepgram" : "Groq Whisper" })
      : t("未配置云端识别，在支持的浏览器上使用内置识别。");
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
        footnote={trFootnote}
      >
        <Row
          icon={I.languages(17)}
          tint="#34c759"
          label="MT3"
          sub={t("本地路由 · 中越互译")}
          value={tr.data?.mt3_error ? t(tr.data.mt3_error) : chanStateTr(mt3Configured, tr.data?.mt3_healthy === true)}
        />
        <Row
          icon={I.languages(17)}
          tint="#7057db"
          label="OpenRouter"
          sub={t("免费模型 · 中越互译")}
          value={tr.data?.openrouter_error ? t(tr.data.openrouter_error) : mt3Configured && orConfigured ? t("已配置 · 未启用") : chanStateTr(
            orConfigured, tr.data?.openrouter_healthy === true)}
        />
        <Row
          icon={I.languages(17)}
          tint="#0088ff"
          label="Gemini"
          sub={t("Google · 中越互译")}
          value={geminiStandby ? t("已配置 · 未启用") : chanStateTr(geminiConfigured, tr.data?.gemini_healthy === true)}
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
          last={trConfiguredNames.length === 0}
        />
        {mt3Configured ? (
          <Row
            icon={I.clock(17)}
            tint="#ff9500"
            label={t("本月用量 · MT3")}
            sub={t("此处统计已翻译原文字符，不消耗云服务额度。")}
            value={fmtChars(tr.data?.mt3_month_chars ?? 0)}
            last={!orConfigured && !geminiConfigured}
          />
        ) : null}
        {orConfigured ? (
          <Row
            icon={I.clock(17)}
            tint="#ff9500"
            label={t("本月用量 · OpenRouter")}
            sub={t("此处统计已翻译原文字符，不是免费请求额度。")}
            value={fmtChars(tr.data?.openrouter_month_chars ?? 0)}
            last={!geminiConfigured}
          />
        ) : null}
        {geminiConfigured ? (
          <Row
            icon={I.clock(17)}
            tint="#ff9500"
            label={t("本月用量 · Gemini")}
            sub={t("Gemini 已翻译原文")}
            value={fmtChars(tr.data?.gemini_month_chars ?? 0)}
            last
          />
        ) : null}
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
        footnote={sttFootnote}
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
                  : t("内置识别")
          }
        />
        {dgConfigured ? (
          <Row
            icon={I.clock(17)}
            tint="#ff9500"
            label={t("本月用量 · Deepgram")}
            sub={t("Deepgram 已转写音频")}
            value={fmtUsage(stt.data?.deepgram_month_seconds ?? 0)}
          />
        ) : null}
        {gqConfigured ? (
          <Row
            icon={I.clock(17)}
            tint="#ff9500"
            label={t("本月用量 · Groq")}
            sub={t("Groq 已转写音频")}
            value={fmtUsage(stt.data?.groq_month_seconds ?? 0)}
          />
        ) : null}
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

/* Service status uses recorded application usage, not account quotas, prices
   or a guessed provider balance. */
function UsageBlock({
  label,
  value,
  detail,
  last,
}: {
  label: string;
  value: string;
  detail: string;
  last?: boolean;
}) {
  return (
    <div>
      <div className="px-4 py-3">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 flex-1 truncate text-base text-[var(--text)]">{label}</p>
          <p className="shrink-0 text-base tabular-nums text-[var(--dim)]">{value}</p>
        </div>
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
  /* Footnotes name only the channels that are actually configured —
     an unconfigured channel is never described. Usage blocks for an
     unconfigured channel are not rendered at all. */
  const svcTrNames = d
    ? [
        d.translation.mt3_configured ? "MT3" : null,
        d.translation.openrouter_configured ? "OpenRouter" : null,
        d.translation.gemini_configured ? "Gemini" : null,
      ].filter((n): n is string => n !== null)
    : [];
  const svcTrFootnote = svcTrNames.length > 0
    ? t("翻译按 {channels} 的顺序自动路由，前一个通道失败时切到下一个，不自动切收费模型。", { channels: svcTrNames.join(" → ") })
    : t("暂无可用的翻译通道。");
  const svcSttFootnote = !d ? "" : d.stt.deepgram_configured && d.stt.groq_configured
    ? t("Deepgram 为主，Groq Whisper 为备用。这里显示本应用记录的用量，不代表供应商账单、额度或余额。")
    : d.stt.deepgram_configured || d.stt.groq_configured
      ? t("{provider} 用于识别。这里显示本应用记录的用量，不代表供应商账单、额度或余额。", { provider: d.stt.deepgram_configured ? "Deepgram" : "Groq Whisper" })
      : t("未配置云端识别。这里显示本应用记录的用量，不代表供应商账单、额度或余额。");
  const fmtSec = (sec: number) =>
    sec >= 3600
      ? t("{hours} 小时", { hours: (sec / 3600).toFixed(1) })
      : sec >= 60
        ? t("{m} 分 {s} 秒", { m: Math.floor(sec / 60), s: Math.round(sec % 60) })
        : t("{sec} 秒", { sec: Math.round(sec * 10) / 10 });
  const fmtChars = (n: number) => t("{n} 字符", { n: n.toLocaleString("zh-CN") });
  const sttName = (p: string) => (p === "groq" ? "Groq Whisper" : "Deepgram Nova-3");
  const fmtSwitchTime = (iso: string) =>
    new Date(iso).toLocaleString("zh-CN", { hour12: false });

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
            footnote={svcSttFootnote}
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
                    : t("内置识别")
              }
              last
            />
          </Section>

          {(d.stt.deepgram_configured || d.stt.groq_configured) ? (
            <Section title={t("识别用量（本月）")}>
              {d.stt.deepgram_configured ? (
                <UsageBlock
                  label="Deepgram"
                  value={t("{duration} · {calls} 次", { duration: fmtSec(d.stt.deepgram_month_seconds), calls: d.stt.deepgram_month_calls })}
                  detail={t("实际费率和余额请在 Deepgram 控制台查看。")}
                  last={!d.stt.groq_configured}
                />
              ) : null}
              {d.stt.groq_configured ? (
                <UsageBlock
                  label="Groq Whisper"
                  value={t("{duration} · {calls} 次", { duration: fmtSec(d.stt.groq_month_seconds), calls: d.stt.groq_month_calls })}
                  detail={t("实际额度请在 Groq 控制台查看。")}
                  last
                />
              ) : null}
            </Section>
          ) : null}

          <Section
            title={t("文字翻译")}
            footnote={svcTrFootnote}
          >
            <Row
              icon={I.languages(17)}
              tint="#34c759"
              label="MT3"
              sub={t("本地路由 · 中越互译")}
              value={d.translation.mt3_error ? t(d.translation.mt3_error) :
                chanState(d.translation.mt3_configured, d.translation.mt3_healthy)}
            />
            <Row
              icon={I.languages(17)}
              tint="#7057db"
              label="OpenRouter"
              sub={t("免费模型 · 中越互译")}
              value={d.translation.openrouter_error ? t(d.translation.openrouter_error) :
                d.translation.mt3_configured && d.translation.openrouter_configured ? t("已配置 · 未启用") : chanState(d.translation.openrouter_configured, d.translation.openrouter_healthy)}
            />
            <Row
              icon={I.languages(17)}
              tint="#0088ff"
              label="Gemini"
              sub={t("Google · 中越互译")}
              value={(d.translation.mt3_configured || d.translation.openrouter_configured) && d.translation.gemini_configured ? t("已配置 · 未启用") : chanState(d.translation.gemini_configured, d.translation.gemini_healthy)}
            />
            <Row
              icon={I.activity(17)}
              tint="#34c759"
              label={t("当前通道")}
              sub={t("自动路由现在走的通道")}
              value={trChannelName(d.translation.active_channel)}
              last
            />
          </Section>

          {(d.translation.mt3_configured || d.translation.openrouter_configured || d.translation.gemini_configured) ? (
            <Section title={t("翻译用量（本月）")}>
              {d.translation.mt3_configured ? (
                <UsageBlock
                  label="MT3"
                  value={fmtChars(d.translation.mt3_month_chars ?? 0)}
                  detail={t("此处统计已翻译原文字符，不消耗云服务额度。")}
                  last={!d.translation.openrouter_configured && !d.translation.gemini_configured}
                />
              ) : null}
              {d.translation.openrouter_configured ? (
                <UsageBlock
                  label="OpenRouter"
                  value={fmtChars(d.translation.openrouter_month_chars ?? 0)}
                  detail={t("此处统计已翻译原文字符，不是免费请求额度。")}
                  last={!d.translation.gemini_configured}
                />
              ) : null}
              {d.translation.gemini_configured ? (
                <UsageBlock
                  label="Gemini"
                  value={fmtChars(d.translation.gemini_month_chars)}
                  detail={t("实际费用与额度以 Google 账户为准。")}
                  last
                />
              ) : null}
            </Section>
          ) : null}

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
                  label={`${trChannelName(sw.from_channel)} → ${trChannelName(sw.to_channel)}`}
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

  /* Is Telegram push bound for this account? The message switch
     only does anything when it is: the server can only push to a
     bound Telegram chat. null = unknown (alerts unconfigured or
     the status call failed) — fail open and leave the switch live
     rather than greying it out on a guess. */
  const [tgBound, setTgBound] = useState<boolean | null>(null);
  useEffect(() => {
    let dead = false;
    const token = getSessionToken();
    void fetch("/api/telegram-alerts", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify({ op: "status" }),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!dead && d && typeof d.enabled === "boolean") setTgBound(d.enabled);
      })
      .catch(() => {});
    return () => {
      dead = true;
    };
  }, []);

  const clearAll = useMutation({
    mutationFn: () => api.clearAllData({}),
    onSuccess: () => {
      qc.invalidateQueries();
      setConfirmClear(false);
      notify(t("当前账号的数据已清除"));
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
      <MoreSettings label={t("诊断工具")} sub={t("口音测试、渠道日志、网络诊断与服务状态：给排障用的技术工具，日常使用不需要打开。")}>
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
            sub={t("检测浏览器到通话服务的 HTTP 可达性与耗时")}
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
      </MoreSettings>

      <Section
        title={t("通知")}
        footnote={t("来电提醒仅在应用打开时生效。新消息通知通过 Telegram 推送：打开上方开关后，有新消息时会收到 Telegram 提醒。")}
      >
        <Row
          icon={I.bell(17)}
          tint="#ff3b30"
          label={t("新消息通知")}
          sub={
            tgBound === false
              ? t("绑定 Telegram 后可用")
              : t("有新消息时发 Telegram 提醒")
          }
          control={
            tgBound === false ? (
              <span aria-disabled="true" className="pointer-events-none opacity-40">
                <Toggle
                  ariaLabel={t("新消息通知")}
                  on={s.notify_messages}
                  onChange={(v) => update({ notify_messages: v })}
                />
              </span>
            ) : (
              <Toggle
                ariaLabel={t("新消息通知")}
                on={s.notify_messages}
                onChange={(v) => update({ notify_messages: v })}
              />
            )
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

      <Section title={t("隐私")} footnote={t("显示偏好仅作用于当前账号。主动开启回执后，已读状态会发给消息发送者。")}>
        <Row
          icon={I.lock(17)}
          tint="#8e8e93"
          label={t("资料卡状态标签")}
          sub={t("显示本人的资料状态标签，不代表实时在线。")}
          control={
            <Toggle
              ariaLabel={t("资料卡状态标签")}
              on={s.show_online}
              onChange={(v) => update({ show_online: v })}
            />
          }
        />
        <Row
          icon={I.checks(17)}
          tint="#34aadc"
          label={t("发送已读回执")}
          sub={t("默认关闭。开启后，你在聊天中读到新消息时，对方会看到已读。")}
          control={
            <Toggle
              ariaLabel={t("发送已读回执")}
              on={s.read_receipts}
              onChange={(v) => update({ read_receipts: v })}
            />
          }
          last
        />
      </Section>

      <Section title={t("数据统计")} footnote={t("本页显示当前账号的联系人、消息和最近通话。")}>
        <Row
          icon={I.database(17)}
          tint="#34aadc"
          label={t("账户数据")}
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
        <Row label={t("清除当前账号的数据")} danger onClick={() => setConfirmClear(true)} last />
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
        title={t("清除当前账号的数据？")}
        message={t("此操作删除当前账号的联系人、聊天副本、通话记录、翻译历史、个人词库和反馈，不会清空对方的副本。设置和登录状态会保留。此操作无法撤销。")}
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
    a: "有可用的翻译通道时，会为原文生成译文；未配置或翻译失败时可以保留原文。你也可以关闭自动翻译，需要时单独翻译。",
  },
  {
    q: "视频通话能真的打给对方吗？",
    a: "通话服务就绪后，拨打并由对方接听，双方媒体连通才算接通。如果未就绪或连接失败，请查看通话页面的具体提示。",
  },
  {
    q: "聊天消息会发到对方手机上吗？",
    a: "对方用 Telegram 登录过，就会收到一条 Telegram 消息推送，点开可以回到聊天；没用 Telegram 登录的，需要在应用里查看会话。",
  },
  {
    q: "我的数据存在哪里？",
    a: "账号与记录由部署方的服务器保存。使用云端翻译、语音识别或视频通话时，配置的服务可能处理对应数据；详情见隐私说明。",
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
      notify(t("反馈已保存到服务器"));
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
        footnote={t("反馈会发送并保存在应用服务器，仅用于处理你的问题；当前没有在线客服或自动回复，不会用它联系你之外的用途。")}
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
                  {t("{time} · 已保存在服务器", { time: fmtDayTime(f.created_at) })}
                </p>
                {i < arr.length - 1 ? <div className="vt-hairline mt-3" /> : null}
              </div>
            ))
          ) : (
            <p className="px-4 py-3 text-base text-[var(--dim)]">{t("还没有提交过反馈")}</p>
          )}
        </Section>

        <Section title={t("版本")} footnote={t("未接入在线更新查询。")}>
          <Row
            icon={I.sparkle(17)}
            tint="#0088ff"
            label={t("版本号")}
            value="1.0"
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
            {t("可通过「意见反馈」提交问题。反馈保存在应用服务器；当前没有在线客服或自动回复。")}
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

      <Section footnote={t("真实音视频需要配置通话服务；聊天消息通过 Telegram 推送给已绑定 Telegram 的好友。")}>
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

  // Loading / failure states: until the settings query answers,
  // the page must not silently render the fallback defaults (they
  // made the saved theme flash and hid outages). A skeleton stands
  // in while loading; a failure gets its own state with a retry.
  if (!settings && loading) {
    return (
      <div className="flex h-full flex-col" aria-busy="true" aria-label={t("设置加载中")}>
        <header className="pt-safe shrink-0">
          <div className="vt-navbar px-4 pt-4 pb-3">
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
          <div className="vt-navbar px-4 pt-4 pb-3">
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

  return (
    <div className="flex h-full flex-col">
      <header className="pt-safe shrink-0">
        <div className="vt-navbar px-4 pt-4 pb-3">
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
              {s.show_online ? t("状态展示已开启") : t("状态展示已隐藏")}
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

export function DesignSystemPage({ onBack }: { onBack: () => void }) {
  const [demoOn, setDemoOn] = useState(true);
  const [demoSeg, setDemoSeg] = useState<"a" | "b">("a");
  const swipe = useSwipeBack(onBack);
  return (
    <div className="vt-push-in absolute inset-0 z-30 flex flex-col" style={{ background: "var(--yl-ambient, var(--ambient))" }} {...swipe}>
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
  const swipe = useSwipeBack(onBack);
  return (
    <div className="vt-push-in absolute inset-0 z-30 flex flex-col" style={{ background: "var(--yl-ambient, var(--ambient))" }} {...swipe}>
      <PushHeader title={t("关于与能力说明")} onBack={onBack} />
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10">
        <p className="vt-read pt-5 text-base text-[var(--text)]">
          {t("越聊为中越跨境沟通设计：服务在越南设厂、经商、务工的中文使用者，与越南伙伴的日常协调、订单与交付沟通。")}
        </p>

        <h2 className="pt-7 pb-2 text-sm font-semibold text-[var(--dim)]">{t("已经实现的能力")}</h2>
        <div className="vt-card rounded-[20px] bg-[var(--surface)] px-4 py-2">
          {[
            [t("AI 中越翻译"), t("有可用通道时，可将聊天与字幕在中文、越南语间翻译；通道不可用时保留原文。")],
            [t("双语聊天记录"), t("可查看、复制和管理有权限的双语记录。")],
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
            [t("消息推送"), t("系统消息推送暂未接入，请打开应用查看消息。")],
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
