# OpenRouter 免费文字翻译

1. 在当前发布目录的服务器 `.env` 加 `OPENROUTER_API_KEY`。不要把值放到 GitHub、网页前端或者截图。
2. 可选 `OPENROUTER_MODEL=google/gemma-4-26b-a4b-it:free`（默认）。仅接受 `:free` 模型或 `openrouter/free`。重启后在「设置 → 高级设置 → 诊断工具 → 服务状态」看 OpenRouter。
3. 聊天翻译和通话字幕共用 OpenRouter。通话中仍实时展示识别原文，到一句话结束才请求译文，避免单句多次消耗免费额度。部署端只向 OpenRouter 发送待译文字和用于翻译的提示，不发送音视频。
4. 翻译按 MT3 → OpenRouter → Gemini 的顺序自动路由，前一个通道失败时切到下一个。OpenRouter 返回 429 时进入短暂冷却，冷却期间跳过 OpenRouter。MT3 是本地路由（`YUELIAO_MT3_URL`，例如 http://127.0.0.1:8002），无密钥、无额度。
5. AI 助手及通话总结保持原先的独立 Gemini 配置。账号、信令、数据库迁移和数据路径不变。
