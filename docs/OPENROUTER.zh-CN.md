# OpenRouter 免费文字翻译

1. 在当前发布目录的服务器 `.env` 加 `OPENROUTER_API_KEY`。不要把值放到 GitHub、网页前端或者截图。
2. 可选 `OPENROUTER_MODEL=google/gemma-4-26b-a4b-it:free`（默认）。仅接受 `:free` 模型或 `openrouter/free`。重启后在「设置 → 高级设置 → 诊断工具 → 服务状态」看 OpenRouter。
3. 聊天翻译和通话字幕共用 OpenRouter。通话中仍实时展示识别原文，到一句话结束才请求译文，避免单句多次消耗免费额度。部署端只向 OpenRouter 发送待译文字和用于翻译的提示，不发送音视频。
4. 配置 OpenRouter 后，不自动转去付费模型、Gemini 或 GLM。若免费模型耗尽、不可用或鉴权失败，保留原文，诊断显示对应原因。未配置 OpenRouter 时原来的翻译路由不变。
5. AI 助手及通话总结保持原先的独立 Gemini 配置。账号、信令、数据库迁移和数据路径不变。
