/**
 * 模型网关 —— 所有 AI 调用的唯一入口。
 *
 *   call(model, messages, options)  → 对话补全（可流式，支持 OpenAI 与 Anthropic Claude 兼容协议）
 *   embed(texts)                    → 向量化（走兜底 embedding 服务）
 *   fetchModelList(baseUrl, apiKey) → 动态获取模型列表
 *
 * 统一处理：配置校验、超时、取消、错误归一化、429/5xx 自动重试一次、结果标注供应商与模型。
 */
import { GatewayError, fromHttp } from './errors'
import { httpFetch } from './http'
import { PROVIDERS, type ApiProtocol, type ProviderId } from './providers'
import { getSettings, loadSettings, modelLabel } from './settings'
import { isPrivateBook, loadPrivacy } from '@/privacy/privacy'
import { SseParser, deltaOf } from './sse'

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface ModelRef {
  provider: ProviderId
  model?: string
}

export interface CallOptions {
  temperature?: number
  maxTokens?: number
  timeoutMs?: number
  signal?: AbortSignal
  /** 要求 JSON 输出（OpenAI 兼容的 response_format） */
  json?: boolean
  /** 内容来自哪本书；该书开启隐私模式时网关直接拒绝 */
  bookId?: string
  /** 流式增量回调；提供即走 stream 模式 */
  onDelta?: (delta: string, full: string) => void
}

export interface CallResult {
  text: string
  provider: ProviderId
  model: string
  /** 形如 "Kimi · kimi-k2.6"，界面直接展示 */
  label: string
}

/** 合并外部取消信号与超时，返回 signal 与清理函数 */
function withTimeout(ms: number, outer?: AbortSignal) {
  const ac = new AbortController()
  let timedOut = false
  const t = setTimeout(() => {
    timedOut = true
    ac.abort()
  }, ms)
  const onAbort = () => ac.abort()
  outer?.addEventListener('abort', onAbort)
  return {
    signal: ac.signal,
    timedOut: () => timedOut,
    done: () => {
      clearTimeout(t)
      outer?.removeEventListener('abort', onAbort)
    },
  }
}

/** 规范化 OpenAI 对话补全 URL */
function getOpenAiUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '')
  if (clean.endsWith('/chat/completions')) return clean
  return `${clean}/chat/completions`
}

/** 规范化 Anthropic (Claude) Messages URL */
function getAnthropicUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/messages$/, '')
  if (clean.endsWith('/v1')) return `${clean}/messages`
  return `${clean}/v1/messages`
}

/** 将通用消息列表转换为 Anthropic 要求的格式（system 抽离，user/assistant 交替且首条为 user） */
function formatAnthropicMessages(messages: ChatMessage[]): {
  systemPrompt?: string
  messages: { role: 'user' | 'assistant'; content: string }[]
} {
  const systemTexts: string[] = []
  const formatted: { role: 'user' | 'assistant'; content: string }[] = []

  for (const m of messages) {
    if (m.role === 'system') {
      if (m.content.trim()) systemTexts.push(m.content)
      continue
    }
    const role: 'user' | 'assistant' = m.role === 'assistant' ? 'assistant' : 'user'
    const last = formatted[formatted.length - 1]
    if (last && last.role === role) {
      last.content += '\n\n' + m.content
    } else {
      formatted.push({ role, content: m.content })
    }
  }

  if (formatted.length === 0) {
    formatted.push({ role: 'user', content: ' ' })
  }
  if (formatted[0]!.role !== 'user') {
    formatted.unshift({ role: 'user', content: '你好' })
  }

  return {
    systemPrompt: systemTexts.length > 0 ? systemTexts.join('\n\n') : undefined,
    messages: formatted,
  }
}

async function once(ref: ModelRef, messages: ChatMessage[], opt: CallOptions): Promise<CallResult> {
  await loadSettings()
  const s = getSettings()
  const cfg = s.providers[ref.provider]
  const who = PROVIDERS[ref.provider]?.label ?? ref.provider
  const model = ref.model || cfg.model
  if (!cfg.apiKey) throw new GatewayError('config', `尚未填写 ${who} 的 API Key（设置 → AI 供应商）`)

  const tm = withTimeout(opt.timeoutMs ?? s.timeoutMs, opt.signal)
  try {
    const stream = !!opt.onDelta
    const preset = PROVIDERS[ref.provider]?.presets[cfg.preset]
    const isAnthropic = (cfg.protocol ?? preset?.protocol) === 'anthropic' || cfg.baseUrl.includes('/coding')

    let url: string
    let headers: Record<string, string>
    let body: string

    if (isAnthropic) {
      url = getAnthropicUrl(cfg.baseUrl)
      headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
        'x-api-key': cfg.apiKey,
        'anthropic-version': '2023-06-01',
        'User-Agent': 'ClaudeCode/1.0',
      }
      const { systemPrompt, messages: anthropicMsgs } = formatAnthropicMessages(messages)
      body = JSON.stringify({
        model,
        messages: anthropicMsgs,
        ...(systemPrompt ? { system: systemPrompt } : {}),
        max_tokens: opt.maxTokens ?? 4096,
        temperature: opt.temperature ?? 0.4,
        stream,
      })
    } else {
      url = getOpenAiUrl(cfg.baseUrl)
      headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.apiKey}`,
      }
      body = JSON.stringify({
        model,
        messages,
        temperature: opt.temperature ?? 0.4,
        max_tokens: opt.maxTokens,
        stream,
        ...(opt.json ? { response_format: { type: 'json_object' } } : {}),
      })
    }

    let res: Response
    try {
      res = await httpFetch(url, {
        method: 'POST',
        headers,
        body,
        signal: tm.signal,
      })
    } catch (e) {
      if (opt.signal?.aborted) throw new GatewayError('abort', '已取消')
      if (tm.timedOut()) throw new GatewayError('timeout', `${who}：请求超时`)
      throw new GatewayError('network', `${who}：网络错误（${e instanceof Error ? e.message : e}）`)
    }
    if (!res.ok) throw fromHttp(res.status, await res.text(), who)

    let text = ''
    if (stream && res.body) {
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      const sse = new SseParser()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        for (const d of sse.push(dec.decode(value, { stream: true }))) {
          const delta = deltaOf(d)
          if (delta) {
            text += delta
            opt.onDelta!(delta, text)
          }
        }
      }
    } else {
      const j = await res.json()
      if (Array.isArray(j?.content)) {
        // Anthropic Messages API 响应结构
        text = j.content
          .filter((c: { type?: string; text?: string }) => c.type === 'text' || typeof c.text === 'string')
          .map((c: { text?: string }) => c.text ?? '')
          .join('')
      } else if (typeof j?.content === 'string') {
        text = j.content
      } else {
        // OpenAI Chat Completions 响应结构
        text = j?.choices?.[0]?.message?.content ?? ''
      }
    }
    return { text, provider: ref.provider, model, label: modelLabel(ref.provider, model) }
  } catch (e) {
    if (e instanceof GatewayError) throw e
    if (opt.signal?.aborted) throw new GatewayError('abort', '已取消')
    if (tm.timedOut()) throw new GatewayError('timeout', `${who}：响应超时`)
    throw new GatewayError('network', `${who}：${e instanceof Error ? e.message : e}`)
  } finally {
    tm.done()
  }
}

/**
 * 统一调用接口。model 省略时使用设置中的当前供应商。
 * 可重试错误（429/5xx/网络）在非流式或尚未输出时自动重试一次。
 */
export async function call(model: ModelRef | undefined, messages: ChatMessage[], options: CallOptions = {}): Promise<CallResult> {
  await Promise.all([loadSettings(), loadPrivacy()])
  guardPrivacy(options.bookId)
  const ref = model ?? { provider: getSettings().active }
  let emitted = false
  const opt: CallOptions = options.onDelta ? { ...options, onDelta: (d, f) => ((emitted = true), options.onDelta!(d, f)) } : options
  try {
    return await once(ref, messages, opt)
  } catch (e) {
    if (e instanceof GatewayError && e.retryable && !emitted && !options.signal?.aborted) {
      await new Promise((r) => setTimeout(r, e.kind === 'rate' ? 2000 : 800))
      return once(ref, messages, opt)
    }
    throw e
  }
}

/** 隐私模式拦截：所有云端调用（对话 + 向量化）都经过这里 */
export function guardPrivacy(bookId?: string) {
  if (isPrivateBook(bookId)) throw new GatewayError('privacy', '本书已开启隐私模式，不会向云端发送任何内容')
}

/** 兜底 embedding 的标识（写入 rag_index，用于判断是否需要重建） */
export function embeddingId(): string {
  const e = getSettings().embedding
  return `${e.baseUrl}#${e.model}`
}

/**
 * 批量向量化。OpenAI 兼容 /embeddings；按 batch 分批，结果顺序与输入一致。
 */
export async function embed(texts: string[], opts: { signal?: AbortSignal; batch?: number; bookId?: string; onProgress?: (done: number) => void } = {}): Promise<number[][]> {
  await Promise.all([loadSettings(), loadPrivacy()])
  guardPrivacy(opts.bookId)
  const { embedding: e, timeoutMs } = getSettings()
  if (!e.apiKey) throw new GatewayError('config', '尚未填写 embedding 服务的 API Key（设置 → 向量化）')
  const batch = opts.batch ?? 32
  const out: number[][] = []
  for (let i = 0; i < texts.length; i += batch) {
    const slice = texts.slice(i, i + batch)
    let attempt = 0
    for (;;) {
      const tm = withTimeout(timeoutMs, opts.signal)
      try {
        const res = await httpFetch(`${e.baseUrl.replace(/\/+$/, '')}/embeddings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${e.apiKey}` },
          body: JSON.stringify({ model: e.model, input: slice, encoding_format: 'float' }),
          signal: tm.signal,
        }).catch((err) => {
          if (opts.signal?.aborted) throw new GatewayError('abort', '已取消')
          if (tm.timedOut()) throw new GatewayError('timeout', 'Embedding：请求超时')
          throw new GatewayError('network', `Embedding：网络错误（${err instanceof Error ? err.message : err}）`)
        })
        if (!res.ok) throw fromHttp(res.status, await res.text(), 'Embedding')
        const j = (await res.json()) as { data: { index: number; embedding: number[] }[] }
        const sorted = [...j.data].sort((a, b) => a.index - b.index)
        out.push(...sorted.map((d) => d.embedding))
        break
      } catch (err) {
        if (err instanceof GatewayError && err.retryable && attempt++ < 2) {
          await new Promise((r) => setTimeout(r, 1500 * attempt))
          continue
        }
        throw err
      } finally {
        tm.done()
      }
    }
    opts.onProgress?.(Math.min(texts.length, i + batch))
  }
  return out
}

/**
 * 动态从供应商接口获取可用模型列表（支持 OpenAI /models 及 Anthropic 协议）。
 */
export async function fetchModelList(baseUrl: string, apiKey: string, _protocol?: ApiProtocol): Promise<string[]> {
  if (!apiKey) throw new GatewayError('config', '请先填写 API Key 才能获取模型列表')
  const clean = baseUrl.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '').replace(/\/messages$/, '')
  const modelsUrl = clean.endsWith('/models') ? clean : `${clean}/models`

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'x-api-key': apiKey,
    'anthropic-version': '2023-06-01',
    'User-Agent': 'ClaudeCode/1.0',
  }

  let res: Response
  try {
    res = await httpFetch(modelsUrl, { method: 'GET', headers })
    if (res.status === 404 && !clean.endsWith('/v1')) {
      res = await httpFetch(`${clean}/v1/models`, { method: 'GET', headers })
    }
  } catch (e) {
    throw new GatewayError('network', `获取模型列表网络错误（${e instanceof Error ? e.message : e}）`)
  }

  if (!res.ok) {
    throw fromHttp(res.status, await res.text(), '获取模型列表')
  }

  const json = await res.json()
  const results = new Set<string>()

  const inspectItem = (item: unknown) => {
    if (!item) return
    if (typeof item === 'string' && item.trim()) {
      results.add(item.trim())
    } else if (typeof item === 'object') {
      const obj = item as Record<string, unknown>
      if (typeof obj.id === 'string' && obj.id.trim()) results.add(obj.id.trim())
      else if (typeof obj.name === 'string' && obj.name.trim()) results.add(obj.name.trim())
      else if (typeof obj.model === 'string' && obj.model.trim()) results.add(obj.model.trim())
    }
  }

  if (Array.isArray(json)) {
    json.forEach(inspectItem)
  } else if (typeof json === 'object' && json !== null) {
    const obj = json as Record<string, unknown>
    if (Array.isArray(obj.data)) obj.data.forEach(inspectItem)
    if (Array.isArray(obj.models)) obj.models.forEach(inspectItem)
    if (Array.isArray(obj.model_list)) obj.model_list.forEach(inspectItem)
  }

  const list = Array.from(results).filter(Boolean)
  if (!list.length) {
    throw new GatewayError('server', '接口返回成功，但未解析到可用模型列表')
  }
  return list.sort()
}
