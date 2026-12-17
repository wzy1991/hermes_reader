/**
 * 供应商注册表。新增供应商只需在 PROVIDERS 里追加一项。
 * 支持 OpenAI 兼容协议与 Anthropic (Claude) 兼容协议。
 * 端点/模型名来自各家官方文档（2026-10），都允许在设置里覆盖与通过 API 动态获取。
 */
export type ProviderId = 'kimi' | 'minimax' | 'agnes'

export type ApiProtocol = 'openai' | 'anthropic'

export interface ProviderPreset {
  label: string
  baseUrl: string
  models: string[]
  protocol?: ApiProtocol
  hint?: string
}

export interface ProviderDef {
  id: ProviderId
  label: string
  /** 同一家的不同计费通道（如 Kimi 按量 / Coding Plan） */
  presets: ProviderPreset[]
  keyUrl: string
  /** 是否提供 embedding 接口；false 时走全局兜底 embedding */
  embedding: boolean
}

export const PROVIDERS: Record<ProviderId, ProviderDef> = {
  kimi: {
    id: 'kimi',
    label: 'Kimi',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    embedding: false,
    presets: [
      {
        label: '按量付费 (OpenAI 协议)',
        baseUrl: 'https://api.moonshot.cn/v1',
        protocol: 'openai',
        models: ['kimi-k2.6', 'kimi-k3', 'kimi-k2.7-code'],
      },
      {
        label: 'Kimi Coding Plan (Claude 协议)',
        baseUrl: 'https://api.kimi.com/coding/v1',
        protocol: 'anthropic',
        models: ['kimi-for-coding', 'kimi-k3', 'kimi-k2.7-code'],
        hint: 'Kimi Coding Plan 采用 Claude 兼容协议（Anthropic Messages API）。Key 在 kimi.com 会员页获取。',
      },
    ],
  },
  minimax: {
    id: 'minimax',
    label: 'MiniMax',
    keyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    embedding: false,
    presets: [
      {
        label: '国内节点',
        baseUrl: 'https://api.minimaxi.com/v1',
        protocol: 'openai',
        models: ['MiniMax-Text-01', 'MiniMax-M3', 'MiniMax-M2.5', 'abab6.5s-chat'],
      },
      {
        label: '海外节点',
        baseUrl: 'https://api.minimax.io/v1',
        protocol: 'openai',
        models: ['MiniMax-Text-01', 'MiniMax-M3', 'MiniMax-M2.5'],
      },
    ],
  },
  agnes: {
    id: 'agnes',
    label: 'Agnes',
    keyUrl: 'https://platform.agnes-ai.com/',
    embedding: false,
    presets: [
      {
        label: '标准',
        baseUrl: 'https://apihub.agnes-ai.com/v1',
        protocol: 'openai',
        models: ['agnes-2.5-flash', 'agnes-3.0-flash', 'agnes-1.5-flash'],
      },
    ],
  },
}

export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[]

/** 兜底 embedding 预设 */
export const EMBEDDING_PRESETS = [
  { label: '硅基流动 · BGE-M3', baseUrl: 'https://api.siliconflow.cn/v1', model: 'BAAI/bge-m3', keyUrl: 'https://cloud.siliconflow.cn/account/ak' },
  { label: '阿里云百炼 · text-embedding-v4', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'text-embedding-v4', keyUrl: 'https://bailian.console.aliyun.com/' },
  { label: 'MiniMax · embo-01', baseUrl: 'https://api.minimaxi.com/v1', model: 'embo-01', keyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key' },
]
