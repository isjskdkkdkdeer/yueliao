/* Verification-code failure feedback (v78): the server's auth
   errors are Chinese-only strings from server/src/actions.ts
   (verifyEmailCode / sendEmailCode / registerAccount /
   loginWithCode / changeAccountEmail). Shown raw they stay
   Chinese in Vietnamese mode and say nothing about what to do
   next — so every known failure is mapped here to a bilingual
   message that names the next step.

   Matching is by substring, not equality: the action client
   sometimes prefixes the server text ("action <name> error: …"),
   and the cooldown message carries a varying second count.
   Anything unrecognised falls back to the generic retry line and
   kind "unknown", so the caller can substitute its own
   flow-specific fallback (e.g. the send-failure line). */

import { t } from "./i18n";

export type AuthErrorKind =
  | "alreadyRegistered"
  | "notRegistered"
  | "emailTaken"
  | "sameEmail"
  | "badEmail"
  | "badCodeFormat"
  | "cooldown"
  | "sendFailed"
  | "wrongCode"
  | "expired"
  | "tooManyAttempts"
  | "noCode"
  | "badPassword"
  | "telegramNotConfigured"
  | "telegramExpired"
  | "telegramInvalid"
  | "unknown";

export interface MappedAuthError {
  kind: AuthErrorKind;
  /* Cooldown only: the seconds the server says to wait. The
     caller feeds this into the resend countdown so the button
     shows the same number. */
  seconds?: number;
  message: string;
}

/* The raw server text inside an action error, with the action
   client's "action <name> error: " prefix stripped when present. */
function rawMessage(e: unknown): string {
  const m =
    e instanceof Error
      ? e.message
      : typeof e === "string"
        ? e
        : "";
  return m.replace(/^action \S+ error: /, "");
}

export function mapAuthError(
  e: unknown,
  opts?: { attemptsLeft?: number },
): MappedAuthError {
  const msg = rawMessage(e);
  if (msg.includes("该邮箱已注册，请直接登录")) {
    return {
      kind: "alreadyRegistered",
      message: t("该邮箱已注册，请直接登录。"),
    };
  }
  if (msg.includes("该邮箱尚未注册，请先注册")) {
    return {
      kind: "notRegistered",
      message: t("该邮箱尚未注册，请先注册。"),
    };
  }
  if (msg.includes("该邮箱已被其他账号注册")) {
    return {
      kind: "emailTaken",
      message: t("该邮箱已被其他账号注册，请换一个邮箱。"),
    };
  }
  if (msg.includes("新邮箱与当前邮箱相同")) {
    return {
      kind: "sameEmail",
      message: t("新邮箱与当前邮箱相同，请换一个邮箱。"),
    };
  }
  if (msg.includes("邮箱格式不正确")) {
    return { kind: "badEmail", message: t("邮箱格式不正确") };
  }
  if (msg.includes("验证码是 6 位数字")) {
    return { kind: "badCodeFormat", message: t("请输入 6 位验证码") };
  }
  const cooldown = msg.match(/验证码发送太频繁，请\s*(\d+)\s*秒后再试/);
  if (cooldown) {
    const seconds = Number(cooldown[1]);
    return {
      kind: "cooldown",
      seconds,
      message: t("验证码发送太频繁，请 {seconds} 秒后再试", { seconds }),
    };
  }
  if (msg.includes("验证码发送失败，请稍后重试")) {
    return {
      kind: "sendFailed",
      message: t(
        "验证码发送失败，请稍后重试。确认邮箱地址无误后，再点一次「发送验证码」。",
      ),
    };
  }
  if (msg.includes("验证码已过期，请重新获取")) {
    return {
      kind: "expired",
      message: t("验证码已过期，请重新获取验证码。"),
    };
  }
  if (msg.includes("验证码错误次数过多，请重新获取")) {
    return {
      kind: "tooManyAttempts",
      message: t("验证码错误次数过多，请重新获取验证码。"),
    };
  }
  if (msg.includes("验证码不正确")) {
    const left = opts?.attemptsLeft;
    return {
      kind: "wrongCode",
      message:
        left !== undefined && left > 0
          ? t("验证码不正确，请重新输入，还可再试 {left} 次。", { left })
          : t("验证码不正确，请重新输入。"),
    };
  }
  if (msg.includes("请先获取验证码")) {
    return {
      kind: "noCode",
      message: t("请先点「发送验证码」获取验证码。"),
    };
  }
  if (msg.includes("邮箱或密码不正确")) {
    return {
      kind: "badPassword",
      message: t("邮箱或密码不正确，请检查后重试。"),
    };
  }
  if (msg.includes("Telegram 登录未配置")) {
    return {
      kind: "telegramNotConfigured",
      message: t("Telegram 登录暂未配置，请稍后再试"),
    };
  }
  if (msg.includes("Telegram 授权已失效") || msg.includes("Telegram 登录已过期")) {
    return {
      kind: "telegramExpired",
      message: t("Telegram 授权已失效，请重新登录。"),
    };
  }
  if (
    msg.includes("Telegram 登录校验失败") ||
    msg.includes("Telegram 登录凭证无效")
  ) {
    return {
      kind: "telegramInvalid",
      message: t("Telegram 登录校验失败，请重新登录"),
    };
  }
  if (msg.includes("Telegram 登录失败")) {
    return {
      kind: "unknown",
      message: t("Telegram 登录失败，请检查网络后重试"),
    };
  }
  return {
    kind: "unknown",
    message: t("操作失败：没有完成，请检查网络后重试"),
  };
}
