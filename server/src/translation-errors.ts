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

export const ZAI_ERRORS = {
  auth: "Z.AI 国际版密钥未获授权",
  rate: "Z.AI 免费额度或速率已达上限",
  noModel: "Z.AI 免费模型暂不可用",
  timeout: "Z.AI 翻译超时",
  network: "Z.AI 暂时无法连接",
  failed: "Z.AI 暂时无法翻译",
} as const;

export const SELFHOST_ERRORS = {
  notConfigured: "自建翻译未配置",
  unavailable: "自建翻译服务暂不可用",
  timeout: "自建翻译超时",
  network: "自建翻译暂时无法连接",
  failed: "自建翻译暂时无法翻译",
} as const;
