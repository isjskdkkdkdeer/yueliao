# 验证说明

本文是当前发布包的复验方法。旧托管版的实验记录在 [历史验证笔记](docs/VERIFY-historical.md)，不算本版本已验证结果。

## 本地构建与契约检查

```bash
npm run install:all
npm run check:fields
npm run typecheck
npm run build
npm run test:upgrade            # 历史 v18 数据库迁移验证
```

## 新空库与最小集成验证

冒烟脚本会自动启动回环服务器和独立临时数据库，不接受 URL 参数。先构建，再用以下命令复验。不要在含真实第三方密钥的目录运行发布验证。

```bash
npm run test:smoke
node --test tests/call-lifecycle.mjs tests/provider-and-network.test.mjs
```

部署后可独立访问 `/api/health`，预期带 `ok:true` 及 `clientBuilt:true`。健康页不证明第三方服务或真机音视频可用。

## 正式上线前人工验收

- 用当前生产数据库的**离线备份副本**验证前向迁移；迁移历史不符时不要修改 SQL 或 journal，先查明旧版本来源。
- A、B、C 三个不同测试账号：资料和聊天不串号；A 向 B 发起语音和视频，只有 B 响铃；接听、单端挂断、拒接与断线重连，两个界面一致；确认 C 无法看到两者通话。
- 真实 iPhone/Android 分别切 Wi-Fi/蜂窝，测试浏览器媒体权限、音视频实际流向、双语字幕及更正。不要将健康检查、API 测试或本地构建当成真机媒体验收。
- 真实 Telegram 回调、邮箱、翻译、转写及预算使用独立测试配置验证。日志不得记用户凭证、正文和音频。
