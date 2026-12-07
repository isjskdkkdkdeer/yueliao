import { t } from "./i18n";
import { SubPage } from "./settings-layout";

/* The privacy text is shared: from 关于 it is titled 隐私条款
   and returns there; from the welcome page's terms checkbox it
   is titled 隐私政策 and returns to the welcome page. */
export function PrivacyPage({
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
      t: "数据与保存",
      d: "在自建部署中，账号、联系人、会话、通话记录、字幕和翻译历史等由部署方的服务器保存。设备或浏览器也可能保存语言偏好等本地设置。数据保存期限和备份安排以部署方公布的政策为准。",
    },
    {
      t: "翻译与语音识别",
      d: "启用云端翻译时，待翻译的文字会发给所配置的翻译服务（例如 OpenRouter、Z.AI 国际版或 Gemini）。使用云端语音识别时，麦克风音频片段会发给所配置的识别服务（例如 Deepgram 或 Groq）；使用浏览器内置识别时，音频按浏览器供应商的方式处理。最终通话字幕可能保存在服务器上。",
    },
    {
      t: "登录与邮件",
      d: "使用邮件验证码时，邮件服务商（例如 Resend）会收到收件地址和发送所需信息。选择 Telegram 登录时，Telegram 会验证授权，应用接收账号标识及授权范围内的资料。密码和邮件验证码以哈希形式保存。",
    },
    {
      t: "你如何控制数据",
      d: "在应用中可管理自己有权限的记录。删除自己视图中的记录不代表删除对方的副本或部署方的备份；保存期限及数据请求请向部署方确认。",
    },
    {
      t: "媒体与设备权限",
      d: "远程通话的音视频经部署方配置的 LiveKit 服务传输。麦克风和摄像头由你在设备或浏览器中授权，可在通话中关闭；本地预览本身不会向对方发送画面。",
    },
  ];
  return (
    <SubPage
      title={title ?? t("隐私条款")}
      backLabel={backLabel ?? t("返回关于")}
      onBack={onBack}
    >
      <p className="vt-read px-4 pt-5 text-sm text-[var(--dim)]">
        {t("本说明介绍越聊各项功能的数据处理。实际使用的服务以当前部署的配置为准。")}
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
export function TermsPage({ onBack }: { onBack: () => void }) {
  const blocks: { t: string; d: string }[] = [
    {
      t: "越聊是什么",
      d: "越聊是一款中越视频通话翻译应用：帮你和越南朋友打电话、发消息时，把中文和越南语实时翻译成对方的语言。",
    },
    {
      t: "账号与邮箱",
      d: "可使用部署方开通的邮箱或 Telegram 登录。邮箱验证码用于验证地址归属；Telegram 登录由 Telegram 授权。请只使用你有权管理的账号。",
    },
    {
      t: "通话与翻译",
      d: "通话的音视频经服务端配置的 LiveKit Cloud 项目在双方之间传输；字幕翻译由 AI 引擎生成。翻译可能出错，重要内容请以对方原话为准。",
    },
    {
      t: "你的内容归你",
      d: "账号和内容按本应用的隐私说明处理。你可以管理自己有权限的记录；共享内容的其他副本或备份不一定会随之删除。",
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
