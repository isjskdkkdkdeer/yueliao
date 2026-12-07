import { getCurrentUiLang, t, useUiLang } from "./i18n";
import { SubPage } from "./settings-layout";

/* Privacy + terms, bilingual in-file: each string carries its own
   zh/vi pair and renders in the current UI language, so the
   documents never depend on dictionary keys that can drift from
   the text. Facts below follow the code, not aspirations:
   deleteAccount deletes the account's records immediately in one
   batch (server/src/actions.ts), so no backup retention period is
   promised; call/friend-request alerts send only a fixed reminder
   phrase, no message text (server/src/telegram-alerts.ts), while
   chat message push includes the sender, the original and the
   translation, each truncated to 200 chars
   (server/src/telegram-push.ts), only when notify_messages is on
   and Telegram is linked. */

const OPERATOR_ZH = "越聊（个人开发者）";
const OPERATOR_VI = "YueLiao (nhà phát triển cá nhân)";
const CONTACT_EMAIL = "jameswilson199079@gmail.com";
const EFFECTIVE_DATE = "2026-12-07";
const DOC_VERSION = "2.0.0";

/* Pick the pair in the current UI language. Callers subscribe
   with useUiLang() so a language switch re-renders the page. */
function L(zh: string, vi: string): string {
  return getCurrentUiLang() === "vi" ? vi : zh;
}

function MetaCard() {
  const rows: { k: string; v: string }[] = [
    { k: L("运营主体", "Đơn vị vận hành"), v: L(OPERATOR_ZH, OPERATOR_VI) },
    { k: L("联系邮箱", "Email liên hệ"), v: CONTACT_EMAIL },
    { k: L("生效日期", "Ngày có hiệu lực"), v: EFFECTIVE_DATE },
    { k: L("版本", "Phiên bản"), v: DOC_VERSION },
  ];
  return (
    <div className="vt-card mx-4 mt-4 rounded-[20px] bg-[var(--surface)] px-4 py-3.5">
      {rows.map((r) => (
        <p key={r.k} className="flex items-baseline justify-between gap-4 py-1 text-base">
          <span className="shrink-0 text-[var(--dim)]">{r.k}</span>
          <span className="min-w-0 truncate text-right text-[var(--text)]">{r.v}</span>
        </p>
      ))}
    </div>
  );
}

type Block = { t: string; d: string };

function DocBody({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((b) => (
        <section key={b.t} className="mt-7">
          <h2 className="px-4 pb-2 text-sm font-semibold text-[var(--dim)]">{b.t}</h2>
          <div className="vt-card mx-4 rounded-[20px] bg-[var(--surface)] px-4 py-3.5">
            <p className="vt-read text-base text-[var(--text)]">{b.d}</p>
          </div>
        </section>
      ))}
      <p className="pt-6 text-center text-xs text-[var(--faint)]">
        {L(`越聊 · 中越通话翻译 ${DOC_VERSION}`, `YueLiao · Dịch cuộc gọi Trung–Việt ${DOC_VERSION}`)}
      </p>
    </>
  );
}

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
  useUiLang();
  const blocks: Block[] = [
    {
      t: L("我们收集哪些数据", "Chúng tôi thu thập dữ liệu nào"),
      d: L(
        "账号资料：邮箱或 Telegram 账号标识、越聊 ID、昵称与头像；联系人：你保存的姓名、电话与备注；聊天：消息原文与译文；通话：通话记录、字幕与翻译历史；你创建的个人词库；你提交的反馈内容与联系方式；设置偏好：界面语言、主题、通知与回执开关。语言偏好等少量设置保存在你的设备或浏览器本地。",
        "Thông tin tài khoản: email hoặc định danh tài khoản Telegram, ID YueLiao, tên hiển thị và ảnh đại diện; Danh bạ: tên, số điện thoại và ghi chú bạn đã lưu; Trò chuyện: tin nhắn gốc và bản dịch; Cuộc gọi: nhật ký cuộc gọi, phụ đề và lịch sử dịch; Từ điển cá nhân bạn tạo; Nội dung phản hồi và thông tin liên hệ bạn gửi; Tùy chọn cài đặt: ngôn ngữ giao diện, giao diện, công tắc thông báo và xác nhận đã đọc. Một số ít cài đặt như ngôn ngữ được lưu ngay trên thiết bị hoặc trình duyệt của bạn.",
      ),
    },
    {
      t: L("数据保存在哪里、保存多久", "Dữ liệu lưu ở đâu và trong bao lâu"),
      d: L(
        "账号数据保存在应用服务器上。注销账号时立即删除你的账号数据，包括联系人、聊天副本、通话记录、翻译历史、个人词库、反馈、账号设置与登录会话，删除后服务器不再保留这些数据；对方设备上的副本不受影响。在聊天或通话记录里删除一条记录，只删你自己这一侧的副本，不会删对方的副本。",
        "Dữ liệu tài khoản được lưu trên máy chủ ứng dụng. Khi xóa tài khoản, dữ liệu của bạn sẽ bị xóa ngay lập tức, gồm danh bạ, bản sao hội thoại, nhật ký cuộc gọi, lịch sử dịch, từ điển cá nhân, phản hồi, cài đặt tài khoản và phiên đăng nhập; sau khi xóa, máy chủ không còn giữ các dữ liệu này. Bản sao trên thiết bị của đối phương không bị ảnh hưởng. Xóa một mục trong trò chuyện hoặc nhật ký cuộc gọi chỉ xóa bản sao phía bạn, không xóa bản sao phía đối phương.",
      ),
    },
    {
      t: L("翻译与语音识别", "Dịch và nhận dạng giọng nói"),
      d: L(
        "启用翻译时，待翻译的文字会发给当前使用的翻译服务：MT3 本地翻译服务、OpenRouter 或 Gemini。使用云端语音识别时，麦克风音频片段会发给 Deepgram 或 Groq；使用浏览器内置识别时，音频按浏览器供应商的方式处理。通话字幕与翻译历史可能保存在服务器上，用于你在应用内查看。",
        "Khi bật dịch, văn bản cần dịch được gửi tới dịch vụ dịch đang dùng: dịch vụ dịch nội bộ MT3, OpenRouter hoặc Gemini. Khi dùng nhận dạng giọng nói trên đám mây, đoạn âm thanh từ mic được gửi tới Deepgram hoặc Groq; khi dùng nhận dạng tích hợp của trình duyệt, âm thanh được xử lý theo cách của nhà cung cấp trình duyệt. Phụ đề cuộc gọi và lịch sử dịch có thể được lưu trên máy chủ để bạn xem lại trong ứng dụng.",
      ),
    },
    {
      t: L("通话、权限与录音", "Cuộc gọi, quyền và ghi âm"),
      d: L(
        "通话的音视频经 LiveKit 服务在双方之间传输。麦克风和摄像头由你在设备或浏览器中授权，可在通话中随时关闭；本地预览本身不会向对方发送画面。我们不会在通话之外录音：麦克风只在通话与语音识别进行时采集音频。",
        "Âm thanh và video của cuộc gọi được truyền giữa hai bên qua dịch vụ LiveKit. Mic và camera do bạn cấp quyền trên thiết bị hoặc trình duyệt, có thể tắt bất cứ lúc nào trong cuộc gọi; bản xem trước trên máy không gửi hình ảnh cho đối phương. Chúng tôi không ghi âm ngoài cuộc gọi: mic chỉ thu âm khi đang gọi hoặc đang nhận dạng giọng nói.",
      ),
    },
    {
      t: L("登录、邮件与消息推送", "Đăng nhập, email và thông báo đẩy"),
      d: L(
        "使用邮件验证码时，邮件服务商会收到你的收件地址和发送所需信息；密码和邮件验证码以哈希形式保存。选择 Telegram 登录时，Telegram 会验证授权，应用接收账号标识及授权范围内的资料，不保存你的 Telegram 密码。开启 Telegram 提醒后：来电与好友申请只推送一条固定提醒，不含聊天原文；新消息推送包含发件人、消息原文与译文（各截取前 200 字），只在你开启“新消息通知”并绑定 Telegram 时发送。",
        "Khi dùng mã xác minh qua email, nhà cung cấp email nhận địa chỉ email của bạn và thông tin cần để gửi; mật khẩu và mã xác minh được lưu dưới dạng băm. Khi đăng nhập bằng Telegram, Telegram xác thực quyền và ứng dụng nhận định danh tài khoản cùng thông tin trong phạm vi được cấp, không lưu mật khẩu Telegram của bạn. Khi bật thông báo Telegram: nhắc về cuộc gọi đến và lời mời kết bạn chỉ là nhắc nhở cố định, không kèm nội dung trò chuyện; thông báo tin nhắn mới gồm người gửi, tin nhắn gốc và bản dịch (mỗi phần lấy tối đa 200 ký tự), chỉ gửi khi bạn đã bật “Thông báo tin nhắn mới” và liên kết Telegram.",
      ),
    },
    {
      t: L("你的权利", "Quyền của bạn"),
      d: L(
        "你可以访问、更正、删除自己的数据，也可以撤回同意：更正昵称与个人资料，去「设置 → 个人资料」；删除某条聊天或通话记录，在对应列表里删除；关闭自动翻译、已读回执或消息通知，去「设置」里拨动相应开关；注销账号并立即删除全部账号数据，去「设置 → 注销账号」。需要其他数据帮助（例如导出或删除指定记录），请发邮件到 jameswilson199079@gmail.com 说明你的越聊 ID，我们会按你的请求处理。",
        "Bạn có thể truy cập, chỉnh sửa, xóa dữ liệu của mình và rút lại sự đồng ý: sửa tên hiển thị và hồ sơ trong “Cài đặt → Hồ sơ cá nhân”; xóa một cuộc trò chuyện hoặc cuộc gọi trong danh sách tương ứng; tắt tự động dịch, xác nhận đã đọc hoặc thông báo tin nhắn trong “Cài đặt”; xóa tài khoản và toàn bộ dữ liệu ngay lập tức trong “Cài đặt → Xóa tài khoản”. Nếu cần hỗ trợ khác về dữ liệu (ví dụ xuất hoặc xóa một mục cụ thể), hãy gửi email tới jameswilson199079@gmail.com kèm ID YueLiao của bạn, chúng tôi sẽ xử lý theo yêu cầu.",
      ),
    },
    {
      t: L("第三方服务清单", "Danh sách dịch vụ bên thứ ba"),
      d: L(
        "LiveKit：传输通话音视频。Deepgram 与 Groq：云端语音识别，处理麦克风音频片段。OpenRouter 与 Gemini：翻译与 AI 助手，处理待翻译的文字与助手提问。MT3：本地翻译服务，处理待翻译的文字。Telegram Bot：消息推送。来电与好友申请只发固定提醒，不含聊天原文；新消息推送包含发件人、消息原文与译文（各截取前 200 字）。邮件服务商：发送登录验证码，收到你的收件地址。各服务只收到完成该功能所必需的数据。",
        "LiveKit: truyền âm thanh và video cuộc gọi. Deepgram và Groq: nhận dạng giọng nói trên đám mây, xử lý đoạn âm thanh từ mic. OpenRouter và Gemini: dịch và trợ lý AI, xử lý văn bản cần dịch và câu hỏi gửi trợ lý. MT3: dịch vụ dịch nội bộ, xử lý văn bản cần dịch. Telegram Bot: thông báo đẩy. Nhắc về cuộc gọi đến và lời mời kết bạn chỉ là nhắc nhở cố định, không kèm nội dung trò chuyện; thông báo tin nhắn mới gồm người gửi, tin nhắn gốc và bản dịch (mỗi phần lấy tối đa 200 ký tự). Nhà cung cấp email: gửi mã xác minh đăng nhập, nhận địa chỉ email của bạn. Mỗi dịch vụ chỉ nhận dữ liệu cần thiết để thực hiện chức năng đó.",
      ),
    },
    {
      t: L("本说明的更新", "Cập nhật thông báo này"),
      d: L(
        "功能或合作服务变化时，我们会更新本说明并同步更新生效日期与版本号；继续使用越聊即表示你接受更新后的说明。旧版本不另外保留。",
        "Khi tính năng hoặc dịch vụ hợp tác thay đổi, chúng tôi sẽ cập nhật thông báo này cùng ngày có hiệu lực và số phiên bản; tiếp tục dùng YueLiao nghĩa là bạn chấp nhận bản cập nhật. Phiên bản cũ không được lưu riêng.",
      ),
    },
  ];
  return (
    <SubPage
      title={title ?? t("隐私条款")}
      backLabel={backLabel ?? t("返回关于")}
      onBack={onBack}
    >
      <p className="vt-read px-4 pt-5 text-sm text-[var(--dim)]">
        {L(
          "本说明介绍越聊各项功能的数据处理。实际使用的服务以当前部署的配置为准。",
          "Thông báo này mô tả cách YueLiao xử lý dữ liệu cho từng tính năng. Dịch vụ thực tế dùng theo cấu hình triển khai hiện tại.",
        )}
      </p>
      <MetaCard />
      <DocBody blocks={blocks} />
    </SubPage>
  );
}

/* ---------------- 用户协议 ---------------- */

/* Opened from the welcome page's terms checkbox. Real, short
   terms that describe what the app actually does today — same
   shape as PrivacyPage, so the two documents read as a pair. */
export function TermsPage({ onBack }: { onBack: () => void }) {
  useUiLang();
  const blocks: Block[] = [
    {
      t: L("越聊是什么", "YueLiao là gì"),
      d: L(
        "越聊是一款中越视频通话翻译应用：帮你和越南朋友打电话、发消息时，把中文和越南语实时翻译成对方的语言。通话字幕与聊天译文由 AI 生成，翻译可能出错，重要内容请以对方原话为准。",
        "YueLiao là ứng dụng gọi video Trung–Việt có dịch trực tiếp: giúp bạn gọi điện và nhắn tin với bạn bè Việt Nam, dịch tiếng Trung và tiếng Việt sang ngôn ngữ của đối phương theo thời gian thực. Phụ đề cuộc gọi và bản dịch trò chuyện do AI tạo ra, có thể sai; nội dung quan trọng hãy đối chiếu với lời gốc của đối phương.",
      ),
    },
    {
      t: L("账号与登录", "Tài khoản và đăng nhập"),
      d: L(
        "可使用邮箱验证码或 Telegram 登录。邮箱验证码用于验证地址归属；Telegram 登录由 Telegram 授权。请只使用你有权管理的账号，不要与他人共用账号，也不要冒用他人身份。你的越聊 ID 是加好友的唯一凭证，请只发给认识的人。",
        "Bạn có thể đăng nhập bằng mã xác minh email hoặc Telegram. Mã xác minh dùng để xác nhận quyền sở hữu địa chỉ email; đăng nhập Telegram do Telegram cấp quyền. Chỉ sử dụng tài khoản bạn được phép quản lý, không chia sẻ tài khoản với người khác và không mạo danh người khác. ID YueLiao là thông tin duy nhất để kết bạn, chỉ gửi cho người bạn quen biết.",
      ),
    },
    {
      t: L("通话与翻译", "Cuộc gọi và dịch"),
      d: L(
        "通话的音视频经 LiveKit 服务在双方之间传输；字幕翻译由 MT3、OpenRouter 或 Gemini 生成。翻译可能出错，重要内容请以对方原话为准。通话需要对方接听；对方未接听、拒接或未打开应用时，你会看到未接听提示。",
        "Âm thanh và video cuộc gọi được truyền giữa hai bên qua dịch vụ LiveKit; phụ đề được dịch bởi MT3, OpenRouter hoặc Gemini. Bản dịch có thể sai, nội dung quan trọng hãy đối chiếu với lời gốc của đối phương. Cuộc gọi cần đối phương nghe máy; nếu họ không nghe, từ chối hoặc chưa mở ứng dụng, bạn sẽ thấy thông báo không có người nghe.",
      ),
    },
    {
      t: L("你的内容归你", "Nội dung của bạn thuộc về bạn"),
      d: L(
        "你发出的消息、字幕与个人词库归你所有，按隐私说明处理。你可以管理自己有权限的记录；在聊天或通话记录里删除，只删你自己这一侧的副本，不会删对方的副本。注销账号会立即删除你的全部账号数据，对方设备上的副本不受影响。",
        "Tin nhắn, phụ đề và từ điển cá nhân bạn tạo thuộc về bạn và được xử lý theo thông báo quyền riêng tư. Bạn có thể quản lý các mục mình có quyền truy cập; xóa trong trò chuyện hoặc nhật ký cuộc gọi chỉ xóa bản sao phía bạn, không xóa bản sao phía đối phương. Xóa tài khoản sẽ xóa ngay toàn bộ dữ liệu tài khoản của bạn, bản sao trên thiết bị đối phương không bị ảnh hưởng.",
      ),
    },
    {
      t: L("合理使用", "Sử dụng hợp lý"),
      d: L(
        "请不要用越聊发送违法、骚扰或欺诈内容；违规账号可能被限制使用。服务按现状提供：免费额度与第三方服务的可用性可能变化，翻译与识别服务偶尔不可用时请稍后再试。",
        "Không dùng YueLiao để gửi nội dung vi phạm pháp luật, quấy rối hoặc lừa đảo; tài khoản vi phạm có thể bị hạn chế. Dịch vụ được cung cấp theo hiện trạng: hạn mức miễn phí và mức sẵn có của dịch vụ bên thứ ba có thể thay đổi, khi dịch vụ dịch hoặc nhận dạng tạm thời không dùng được, hãy thử lại sau.",
      ),
    },
    {
      t: L("联系我们", "Liên hệ chúng tôi"),
      d: L(
        "使用中遇到问题，或想行使隐私说明里的权利（访问、更正、删除数据），请发邮件到 jameswilson199079@gmail.com，并说明你的越聊 ID。当前没有在线客服；通过应用内「意见反馈」提交的问题会保存在应用服务器，仅用于处理你的问题。",
        "Nếu gặp sự cố khi sử dụng, hoặc muốn thực hiện quyền trong thông báo quyền riêng tư (truy cập, chỉnh sửa, xóa dữ liệu), hãy gửi email tới jameswilson199079@gmail.com kèm ID YueLiao của bạn. Hiện không có hỗ trợ trực tuyến; câu hỏi gửi qua “Góp ý phản hồi” trong ứng dụng được lưu trên máy chủ ứng dụng, chỉ dùng để xử lý vấn đề của bạn.",
      ),
    },
  ];
  return (
    <SubPage title={t("用户协议")} backLabel={t("返回")} onBack={onBack}>
      <p className="vt-read px-4 pt-5 text-sm text-[var(--dim)]">
        {L(
          "欢迎使用越聊。请在使用前阅读以下条款；注册即表示你同意这些条款。",
          "Chào mừng bạn đến với YueLiao. Hãy đọc các điều khoản sau trước khi sử dụng; đăng ký nghĩa là bạn đồng ý với các điều khoản này.",
        )}
      </p>
      <MetaCard />
      <DocBody blocks={blocks} />
    </SubPage>
  );
}
