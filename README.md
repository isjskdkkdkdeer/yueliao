# 越聊 · YueLiao

面向中文和越南语用户的聊天、语音/视频通话及同传字幕应用。这个仓库是可独立部署的 React + Vite 前端、Node.js + Express 后端和 SQLite 数据库，不需要原托管平台的运行环境。

- **服务器升级：** [部署、验收与回滚](docs/DEPLOY.zh-CN.md)
- **本次改动：** [v18 审计修复版说明](docs/RELEASE-v18-AUDIT.zh-CN.md)
- **本地验证：** [VERIFY.md](VERIFY.md)
- **配置参考：** [.env.example](.env.example)，不要提交实际配置或密钥。

## 本地启动

需要 Node.js 22 或以上和 npm。根目录不使用 npm workspaces；前后端分别用各自提交的锁文件。本地门禁（check:fields、typecheck、build、test:upgrade、node --test、test:smoke）必须用 Node 22 跑——与 CI（.github/workflows/check.yml）同一个大版本；Node 24 上通过的测试在 Node 22 上可能因事件循环行为差异而挂起被取消。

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

- 同源网页通过 `POST /actions` 发送 `{action,args,actionCallId}`，通常返回 `{data}` 或 `{error,code,requestId}`。部署时同域代理前端和 /actions，不另开放跨域 RPC。
- 浏览器会话使用 HttpOnly Cookie。自建 API 客户端如需返回 JSON bearer token，仅非浏览器的登录请求可明确发送 `X-YueLiao-Token-Transport: bearer`，之后用 `Authorization: Bearer …`，且不带浏览器 Cookie。
- `GET /api/health` 在数据库迁移验证成功、服务已启动后返回版本、构建标识及 clientBuilt。它不是供应商的健康检查。
- `DB_PATH` 建议绝对路径，生产数据放在持久卷，不随发布替换。生产（Nodaroo 启动器）用 `/home/container/data/yueliao.db`，首次切换时启动器把旧发布树内的库复制过去（复制，不移动、不删除旧文件）；本地默认是 `server/data/yueliao.db`。迁移历史分歧会阻止启动；不要改数据库或 journal 伪造通过。
- 服务器启动器（Nodaroo 根目录 `index.js`，不在本仓库内）：每次部署先把数据库与 `.env` 备份到发布树外的带时间戳目录并校验可读；构建在临时目录进行，健康检查通过后才切换新版，构建或健康检查失败自动回滚到上一版；MT3 预检失败不再整站停机——无 MT3 时以云端通道模式启动并在后台重试接回，仅当所有翻译通道都不可用时才拒绝启动；经 Cloudflare Tunnel 接入时 `TRUST_PROXY_HOPS=1`。
- 历史上不能确定归属的旧联系人、消息等数据不得自动归给最后登录的账号。升级前备份，有归属问题走独立人工恢复流程。

## 维护

```bash
npm run generate:fields      # 改动动作请求 schema 之后
npm run check:fields         # 只校对，不写文件
npm run typecheck
npm run build
```

`client/src` 是前端；`server/src` 是后端；`drizzle/` 是 SQLite 前向迁移与 journal。保留旧迁移和两个锁文件。评审设计和演进历史见 [DATA-PLAN](DATA-PLAN.md)，不要把历史决策当作当前部署参数。
