// Safe, static text shared between the private provider transports and public error mapping.
export const OPENROUTER_ERRORS = {
  auth: "OpenRouter 密钥未获授权",
  credits: "OpenRouter 项目余额或免费用量受限",
  rate: "OpenRouter 免费额度或速率已达上限",
  noModel: "OpenRouter 免费模型暂不可用",
  paidModel: "OpenRouter 仅允许免费模型",
  timeout: "OpenRouter 翻译超时",
  network: "OpenRouter 暂时无法连接",
  failed: "OpenRouter 暂时无法翻译",
} as const;

export const MT3_ERRORS = {
  notConfigured: "MT3 未配置",
  unavailable: "MT3 翻译暂时不可用",
  timeout: "MT3 翻译超时",
  network: "MT3 暂时无法连接",
  failed: "MT3 暂时无法翻译",
} as const;
