# 越聊 · YueLiao

面向中文和越南语用户的聊天、语音/视频通话及同传字幕应用。这个仓库是可独立部署的 React + Vite 前端、Node.js + Express 后端和 SQLite 数据库，不需要原托管平台的运行环境。

- **服务器升级：** [部署、验收与回滚](docs/DEPLOY.zh-CN.md)
- **本次改动：** [v18 审计修复版说明](docs/RELEASE-v18-AUDIT.zh-CN.md)
- **本地验证：** [VERIFY.md](VERIFY.md)
- **配置参考：** [.env.example](.env.example)，不要提交实际配置或密钥。

## 本地启动

需要 Node.js 22 或以上和 npm。根目录不使用 npm workspaces；前后端分别用各自提交的锁文件。

```bash
npm run install:all
npm run build
npm start
```

打开 `http://localhost:3001`。要配置可选服务，先把 `.env.example` 复制为仓库根目录 `.env`，再填写所需要的服务器配置。开发时，在独立终端运行 `npm start`（修改后端后要重新构建），再运行 `npm run dev` 启动 Vite 代理。

## 服务与限制

| 功能 | 服务及需求 |
| --- | --- |
| 网页浏览、存储 | Node + SQLite。未配置第三方服务时，不代表所有功能都可用。 |
| 邮箱验证码 | Resend 和可用发件地址。 |
| Telegram 登录 | Telegram OIDC 客户端凭据，以及在 BotFather 中允许实际 HTTPS 回调地址。 |
| 语音/视频 | 同一 LiveKit 项目的 URL、API Key、API Secret。浏览器还需出站连通性及麦克风/摄像头权限。 |
| 云端文字翻译与 AI | OpenRouter 免费模型为主；配置 Z.AI 国际版后，在 OpenRouter 限流时切换至免费 GLM-4.7-Flash。未配置这两者时保留 Gemini。没有提供商时，离线短语库只覆盖有限常用语，不等于通用翻译。 |
| 云端语音转写 | Deepgram 主通道、Groq 备用；具体可用性以服务状态和设备实测为准。 |
| 后台来电 | 关闭网页、锁屏后不保证收到来电；网页在线来电、操作系统推送是不同能力。 |

## API 与数据

- 部署时前端和 `/actions` 使用同一个 HTTPS 域名；反代设置见[部署说明](docs/DEPLOY.zh-CN.md)。
- 生产 SQLite 必须独立于发布目录，升级前做一致快照；旧数据只能在有证据时分配给账号。
- 健康接口只能证明服务启动，不能替代邮件、翻译或双机验证。

## 维护

```bash
npm run generate:fields      # 改动动作请求 schema 之后
npm run check:fields         # 只校对，不写文件
npm run typecheck
npm run build
```

历史设计记录和旧托管版验证可从提交 `10b547a` 查看，不作为当前配置指南。
