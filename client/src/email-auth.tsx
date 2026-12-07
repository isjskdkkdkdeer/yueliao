import { actionFields } from "./fields.generated" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import ylBrand from "./assets/yueliao-brand.jpg";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { mapAuthError } from "./authErrors";
import { t } from "./i18n";
import { getSessionToken, setSessionToken } from "./session";
import { decideTelegramLoginEntry, isTelegramMiniAppLoginTimeout, isTelegramWebApp, loginWithTelegramMiniApp, readTelegramMiniAppInitData, startTelegramLogin, telegramRedirectUri } from "./telegram";
import { I, Segmented, type AppSettings } from "./ui";
import { Section } from "./settings-layout";

const FIELDS = actionFields<typeof Actions>();

export const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* One code sender per purpose: owns the code input value, the
   60-second resend countdown (the server enforces the same
   cooldown) and the send result line. Failures never clear the
   form: the email and the typed code stay exactly as entered so
   the user retries in place. */
export function useEmailCode(purpose: "register" | "login" | "change") {
  const qc = useQueryClient();
  const [code, setCode] = useState("");
  const [countdown, setCountdown] = useState(0);
  const [notice, setNotice] = useState("");
  const [sentTo, setSentTo] = useState("");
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
    onSuccess: (res, address) => {
      if (!res.mail_configured) {
        /* Mail turned out unconfigured (a stale mail-status): tell
           the shared cache so every code entry hides itself — the
           code flow is dead, it is not shown with an error. */
        qc.setQueryData(["mail-status"], { configured: false });
        setNotice("");
        return;
      }
      attemptsLeftRef.current = 5;
      setSentTo(address.toLowerCase());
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
    sentTo,
    send,
    sending: sendMutation.isPending,
    noteWrongCode,
  };
}

type CodeTools = ReturnType<typeof useEmailCode>;

export function CodeField({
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
        {tools.notice ? (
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
      {tools.notice ? (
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
  /* Mail off: no verification mail can be sent, so the code-based
     entries (code login, email registration) are not shown at all —
     a dead entry with an error is worse than no entry. Password
     login and Telegram login keep working. */
  const mailOff = mailStatus.data?.configured === false;
  const effectiveTab = mailOff ? "login" : tab;
  const effectiveMethod = mailOff ? "password" : method;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  /* Welcome register form only: the terms checkbox. Registration
     must not submit until it is ticked (submitRegister guards on
     it); the settings card and the sheet never render it. */
  const [agreed, setAgreed] = useState(false);
  const loginCode = useEmailCode("login");
  const registerCode = useEmailCode("register");
  const [hasExistingCode, setHasExistingCode] = useState(false);
  const emailKey = email.trim().toLowerCase();
  const showRegisterDetails = !welcome || hasExistingCode ||
    (Boolean(emailKey) && registerCode.sentTo === emailKey);
  const updateAuthEmail = (value: string) => {
    if (welcome && effectiveTab === "register" && value.trim().toLowerCase() !== emailKey) {
      setHasExistingCode(false);
      registerCode.setCode("");
      setError("");
    }
    setEmail(value);
  };
  /* Telegram login: the config query only ever returns the
     public client ID plus a configured flag — the secret stays
     on the server. When the server has no bot credentials the
     button still renders, and tapping it explains the situation
     instead of starting a flow that cannot finish. */
  const tgConfig = useQuery({
    queryKey: ["telegram-config"],
    queryFn: () => api.getTelegramAuthConfig({}),
  });
  /* Telegram login in flight (Mini App exchange only — the OIDC
     path navigates away, so it needs no busy state). While it
     runs the button is disabled; on timeout or failure it
     becomes tappable again so the user can retry. */
  const [telegramBusy, setTelegramBusy] = useState(false);
  const startTelegram = async () => {
    if (telegramBusy) return;
    setError("");
    /* Mini App first: inside Telegram, initData is already signed
       for this user — no OIDC redirect. Inside Telegram WITHOUT
       initData (the app was opened from a link in Telegram's
       in-app browser, not from the bot menu) the OIDC authorize
       page cannot complete in that WebView — it just spins — so
       the tap stops here with wording that names the right way
       in, and never opens the authorize page. Outside Telegram
       there is no initData and no WebApp bridge, and the OIDC
       flow below runs exactly as before. */
    const entry = decideTelegramLoginEntry(
      readTelegramMiniAppInitData(),
      isTelegramWebApp(),
    );
    if (entry.kind === "blocked-no-init-data") {
      setError(t("请从 Telegram 机器人菜单打开越聊小程序，不要直接点链接进入"));
      return;
    }
    if (entry.kind === "mini-app") {
      setTelegramBusy(true);
      try {
        const res = await loginWithTelegramMiniApp(entry.initData);
        applySession(res, t("已通过 Telegram 登录"));
      } catch (e) {
        if (isTelegramMiniAppLoginTimeout(e)) {
          setError(t("登录超时，请检查网络后重试"));
        } else {
          setError(mapAuthError(e).message);
        }
      } finally {
        setTelegramBusy(false);
      }
      return;
    }
    const cfg = tgConfig.data;
    if (!cfg?.configured || !cfg.client_id) {
      setError(t("Telegram 登录暂未配置，请稍后再试"));
      return;
    }
    /* Pre-flight: probe whether Telegram accepts this deployment's
       redirect_uri before sending the user to the authorize page,
       so a refused login fails here with wording instead of on a
       dead-end authorize page with no way back. The probe fails
       open: any doubt and the flow proceeds exactly as before. */
    try {
      const check = await api.checkTelegramLoginReady({
        redirect_uri: telegramRedirectUri(),
      });
      if (check.configured && !check.ready) {
        setError(t("Telegram 登录暂未配置，请稍后再试"));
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
        disabled={telegramBusy}
        onClick={() => void startTelegram()}
        className={welcome ? "yl-signup-telegram lg-press mt-3 disabled:opacity-50" : "lg-press mt-4 flex h-[50px] w-full items-center justify-center gap-2 rounded-full bg-[#229ed9] text-base font-semibold text-white disabled:opacity-50"}
      >
        <span aria-hidden="true" className="-ml-0.5 flex">{I.send(19)}</span>
        {telegramBusy ? t("正在通过 Telegram 登录…") : t("使用 Telegram 登录")}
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
    if (effectiveMethod === "password") {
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
    ? "yl-signup-primary lg-press mt-3"
    : "btn-gloss lg-press mt-4 w-full rounded-2xl py-3.5 text-base font-semibold disabled:opacity-50";

  /* The form body is written once and shared by the welcome page,
     the settings card and the embedded sheet — only the wrapper
     differs, so the three surfaces can never drift apart. */
  const formBody = (
    <>
      {/* On the welcome page the link under the card switches
          login / register, so there is no segmented switcher
          here; the settings card and the sheet keep it. With
          mail off there is only the login tab, so no switcher
          is shown at all. */}
      {welcome || mailOff ? null : (
        <Segmented
          ariaLabel={t("登录或注册")}
          value={effectiveTab}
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
        onChange={(e) => updateAuthEmail(e.target.value)}
        placeholder="name@example.com"
      />

      {effectiveTab === "login" ? (
        <>
          {mailOff ? null : (
            <div className={welcome ? "mt-2.5" : "mt-4"}>
              <Segmented
                ariaLabel={t("登录方式")}
                value={effectiveMethod}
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
          )}
          {effectiveMethod === "password" ? (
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
      ) : !showRegisterDetails ? (
        <>
          {registerCode.notice ? (
            <p className="yl-signup-status" role="status">{registerCode.notice}</p>
          ) : null}
          <button
            type="button"
            className={primaryBtn}
            disabled={registerCode.sending || registerCode.countdown > 0}
            onClick={() => registerCode.send(email)}
          >
            {registerCode.sending ? t("发送中…") : registerCode.countdown > 0
              ? t("{countdown} 秒后重发", { countdown: registerCode.countdown })
              : t("发送验证码")}
          </button>
          <button type="button" className="yl-signup-code-link" onClick={() => {
            if (checkEmail()) { setError(""); setHasExistingCode(true); }
          }}>
            {t("我已有验证码")}
          </button>
          {error ? <p role="alert" className="pt-2 text-sm text-[var(--red)]">{error}</p> : null}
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
        {welcome ? (
          <div className="yl-signup-terms">
            <input
              id="auth-agree"
              type="checkbox"
              checked={agreed}
              onChange={(e) => {
                setAgreed(e.target.checked);
                if (e.target.checked) setError("");
              }}
              aria-label={t("我已阅读并同意用户协议与隐私政策")}
              className="mt-0.5 h-[18px] w-[18px] shrink-0 accent-[#125ac9]"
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
          {error ? (
            <p role="alert" className="pt-2 text-sm text-[var(--red)]">{error}</p>
          ) : null}
          <button type="button" disabled={busy} onClick={submitRegister} className={primaryBtn}>
            {welcome ? t("验证并创建账号") : t("注册并登录")}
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
      <div className="yl-signup-shell vt-fade-in">
        <header className="yl-signup-hero">
          <div className="yl-signup-brand">
            <img src={ylBrand} alt="越聊 · Cầu Nối" draggable={false} />
          </div>
          <h1>{t(effectiveTab === "register" ? "创建账号" : "登录越聊")}</h1>
          <p>{t("中越语音、视频通话实时翻译")}</p>
        </header>
        <div className="yl-signup-card">{formBody}</div>
        {mailOff ? null : (
          <div className="px-6 pt-3.5 text-center">
            <button
              type="button"
              onClick={() => {
                setTab(effectiveTab === "register" ? "login" : "register");
                setError("");
              }}
              className="lg-press text-[15px] leading-[22px] font-medium text-[var(--accent)]"
            >
              {effectiveTab === "register" ? t("已有账号？立即登录") : t("还没有账号？去注册")}
            </button>
          </div>
        )}

      </div>
    );
  }

  return (
    <div>
      <Section plain={embedded} title={effectiveTab === "login" ? t("登录") : t("注册")}>
        <div className={embedded ? "py-1" : "px-4 py-3"}>{formBody}</div>
      </Section>
    </div>
  );
}
