/**
 * AI 设置：每家供应商的 Key/通道/模型 + 当前供应商 + 兜底 embedding。
 * 持久化到 settings 表（本地 SQLite，不外发）；内存中用订阅模式供 React 读取。
 */
import { useSyncExternalStore } from 'react'
import { getSetting, setSetting } from '@/db/kv'
import { EMBEDDING_PRESETS, PROVIDER_IDS, PROVIDERS, type ApiProtocol, type ProviderId } from './providers'

export interface ProviderConfig {
  apiKey: string
  preset: number
  baseUrl: string
  model: string
  protocol?: ApiProtocol
  availableModels?: string[]
}

export interface EmbeddingConfig {
  baseUrl: string
  apiKey: string
  model: string
}

export interface AiSettings {
  active: ProviderId
  providers: Record<ProviderId, ProviderConfig>
  embedding: EmbeddingConfig
  timeoutMs: number
}

export function defaultSettings(): AiSettings {
  const providers = {} as Record<ProviderId, ProviderConfig>
  for (const id of PROVIDER_IDS) {
    const p = PROVIDERS[id].presets[0]!
    providers[id] = {
      apiKey: '',
      preset: 0,
      baseUrl: p.baseUrl,
      model: p.models[0]!,
      protocol: p.protocol ?? 'openai',
      availableModels: [...p.models],
    }
  }
  const e = EMBEDDING_PRESETS[0]!
  return { active: 'kimi', providers, embedding: { baseUrl: e.baseUrl, apiKey: '', model: e.model }, timeoutMs: 60000 }
}

/** 合并已存设置与默认值（新增供应商/字段时旧数据仍可用，支持 mimo -> minimax 自动迁移） */
export function mergeSettings(saved: Partial<AiSettings> | null): AiSettings {
  const d = defaultSettings()
  if (!saved) return d

  // 迁移老旧配置中的 mimo
  const rawActive = (saved.active as string) === 'mimo' ? 'minimax' : saved.active
  const active: ProviderId = rawActive && (PROVIDER_IDS as readonly string[]).includes(rawActive) ? (rawActive as ProviderId) : d.active

  const rawProviders = (saved.providers ?? {}) as Record<string, Partial<ProviderConfig>>
  if (rawProviders['mimo'] && !rawProviders['minimax']) {
    rawProviders['minimax'] = {
      ...rawProviders['mimo'],
      baseUrl: rawProviders['mimo'].baseUrl?.includes('xiaomi') ? d.providers.minimax.baseUrl : rawProviders['mimo'].baseUrl,
      model: rawProviders['mimo'].model?.includes('mimo') ? d.providers.minimax.model : rawProviders['mimo'].model,
    }
  }

  const providers = { ...d.providers }
  for (const id of PROVIDER_IDS) {
    const defPreset = PROVIDERS[id].presets[providers[id]?.preset ?? 0] ?? PROVIDERS[id].presets[0]!
    const savedProv = rawProviders[id] ?? {}
    providers[id] = {
      ...d.providers[id],
      ...savedProv,
      protocol: savedProv.protocol ?? defPreset.protocol ?? 'openai',
      availableModels: savedProv.availableModels?.length ? savedProv.availableModels : (d.providers[id].availableModels ?? [...defPreset.models]),
    }
  }

  return {
    active,
    providers,
    embedding: { ...d.embedding, ...(saved.embedding ?? {}) },
    timeoutMs: typeof saved.timeoutMs === 'number' ? saved.timeoutMs : d.timeoutMs,
  }
}

const KEY = 'ai.settings'
let current: AiSettings = defaultSettings()
let loaded: Promise<void> | null = null
const listeners = new Set<() => void>()

export function loadSettings(): Promise<void> {
  loaded ??= getSetting<Partial<AiSettings>>(KEY).then((s) => {
    current = mergeSettings(s)
    listeners.forEach((l) => l())
  })
  return loaded
}

export const getSettings = () => current

export async function saveSettings(next: AiSettings): Promise<void> {
  current = next
  listeners.forEach((l) => l())
  await setSetting(KEY, next)
}

export function useAiSettings(): AiSettings {
  void loadSettings()
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
  )
}

/** 界面上标注"用了哪家模型"的统一格式 */
export const modelLabel = (id: ProviderId, model: string) => `${PROVIDERS[id]?.label ?? id} · ${model}`
