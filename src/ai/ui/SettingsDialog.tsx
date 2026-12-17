/**
 * AI 设置弹窗：供应商的 Key / 通道 / 模型，兜底 embedding 服务，超时；每项可"测试连接"与"获取模型列表"。
 * Key 仅保存在本机 SQLite。另有「隐私与数据」页：外发清单 + 每书隐私模式 + 隐私段落。
 */
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { call, embed, fetchModelList } from '../gateway'
import { friendly } from '../errors'
import { EMBEDDING_PRESETS, PROVIDER_IDS, PROVIDERS, type ProviderId } from '../providers'
import PrivacyPanel from '@/privacy/PrivacyPanel'
import { saveSettings, useAiSettings, type AiSettings } from '../settings'

type TestState = { busy?: boolean; ok?: boolean; msg?: string }

const input = 'w-full rounded-lg border border-line bg-canvas/60 px-3 py-2 font-mono text-[12.5px] text-ink outline-none transition placeholder:text-ink-3 focus:border-accent/60'
const label = 'mb-1.5 block font-mono text-[10px] tracking-[0.16em] text-ink-3 uppercase'

export default function SettingsDialog({ onClose, initialTab }: { onClose: () => void; initialTab?: 'privacy' }) {
  const saved = useAiSettings()
  const [s, setS] = useState<AiSettings>(saved)
  const [tab, setTab] = useState<ProviderId | 'embedding' | 'privacy'>(initialTab ?? saved.active)
  const [tests, setTests] = useState<Record<string, TestState>>({})
  const [fetchState, setFetchState] = useState<Record<string, { busy?: boolean; ok?: boolean; msg?: string }>>({})

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])

  const setProv = (id: ProviderId, patch: Partial<AiSettings['providers'][ProviderId]>) =>
    setS((x) => ({ ...x, providers: { ...x.providers, [id]: { ...x.providers[id], ...patch } } }))

  const runTest = async (key: string, fn: () => Promise<string>) => {
    setTests((t) => ({ ...t, [key]: { busy: true } }))
    await saveSettings(s) // 用当前填写的值测试
    try {
      const msg = await fn()
      setTests((t) => ({ ...t, [key]: { ok: true, msg } }))
    } catch (e) {
      setTests((t) => ({ ...t, [key]: { ok: false, msg: friendly(e) } }))
    }
  }

  const handleFetchModels = async (id: ProviderId) => {
    const cfg = s.providers[id]
    const def = PROVIDERS[id]
    const preset = def.presets[cfg.preset] ?? def.presets[0]!
    const protocol = cfg.protocol ?? preset.protocol ?? 'openai'

    setFetchState((fs) => ({ ...fs, [id]: { busy: true } }))
    try {
      const models = await fetchModelList(cfg.baseUrl, cfg.apiKey, protocol)
      // 更新可用模型列表并持久化保存当前设置
      const nextProviders = {
        ...s.providers,
        [id]: {
          ...cfg,
          availableModels: models,
          // 如果当前模型不在列表且列表中有值，默认选中第一个
          model: models.includes(cfg.model) ? cfg.model : (models[0] ?? cfg.model),
        },
      }
      const nextSettings = { ...s, providers: nextProviders }
      setS(nextSettings)
      await saveSettings(nextSettings)
      setFetchState((fs) => ({ ...fs, [id]: { ok: true, msg: `获取成功，共 ${models.length} 个模型` } }))
    } catch (e) {
      setFetchState((fs) => ({ ...fs, [id]: { ok: false, msg: friendly(e) } }))
    }
  }

  const save = async () => {
    await saveSettings(s)
    onClose()
  }

  const testView = (key: string) => {
    const t = tests[key]
    if (!t) return null
    if (t.busy) return <span className="text-ink-2">测试中…</span>
    return <span className={t.ok ? 'text-accent' : 'text-accent'}>{t.ok ? `✓ 连接正常 ${t.msg}` : `✕ ${t.msg}`}</span>
  }

  const modal = (
    <div className="fixed inset-0 z-[100] grid place-items-center bg-ink/60 p-3 sm:p-6 backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label="AI 设置"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Escape' && onClose(), e.stopPropagation())}
        className="glass flex max-h-[90vh] w-[740px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden shadow-2xl"
      >
        <header className="flex items-center justify-between border-b border-line px-5 py-3.5 sm:px-6 sm:py-4">
          <div>
            <div className="font-mono text-[10px] tracking-[0.2em] text-accent">MODEL GATEWAY</div>
            <h2 className="mt-0.5 text-base sm:text-lg font-semibold">AI 设置</h2>
          </div>
          <button onClick={onClose} aria-label="关闭" className="text-ink-2 hover:text-ink">✕</button>
        </header>

        <div className="flex min-h-0 flex-1 max-sm:flex-col">
          <nav className="w-44 max-sm:w-full shrink-0 border-r max-sm:border-r-0 max-sm:border-b border-line p-3 max-sm:p-2 max-sm:flex max-sm:overflow-x-auto max-sm:gap-1.5">
            {PROVIDER_IDS.map((id) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={`mb-1 max-sm:mb-0 max-sm:shrink-0 flex w-full max-sm:w-auto items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${tab === id ? 'bg-muted text-ink' : 'text-ink-2 hover:text-ink'}`}
              >
                {PROVIDERS[id].label}
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.providers[id].apiKey ? 'bg-accent shadow-[0_0_8px_var(--color-volt)]' : 'bg-line'}`} />
              </button>
            ))}
            <div className="my-3 border-t border-line max-sm:hidden" />
            <button
              onClick={() => setTab('embedding')}
              className={`flex w-full max-sm:w-auto max-sm:shrink-0 items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${tab === 'embedding' ? 'bg-muted text-ink' : 'text-ink-2 hover:text-ink'}`}
            >
              向量化
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${s.embedding.apiKey ? 'bg-accent shadow-[0_0_8px_var(--color-volt)]' : 'bg-line'}`} />
            </button>
            <button
              onClick={() => setTab('privacy')}
              className={`mt-1 max-sm:mt-0 max-sm:shrink-0 flex w-full max-sm:w-auto items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${tab === 'privacy' ? 'bg-muted text-ink' : 'text-ink-2 hover:text-ink'}`}
            >
              隐私与数据
              <span className="text-[11px]">🔒</span>
            </button>
          </nav>

          <div className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-6">
            {tab === 'privacy' ? (
              <PrivacyPanel />
            ) : tab === 'embedding' ? (
              <div className="space-y-4">
                <p className="text-[13px] leading-relaxed text-ink-2">
                  全书问答的检索统一走这里配置的兜底服务（OpenAI 兼容 /embeddings）。更换模型后需重建各书索引。
                </p>
                <div className="flex flex-wrap gap-2">
                  {EMBEDDING_PRESETS.map((p) => (
                    <button
                      key={p.model}
                      onClick={() => setS((x) => ({ ...x, embedding: { ...x.embedding, baseUrl: p.baseUrl, model: p.model } }))}
                      className={`rounded-lg border px-3 py-1.5 text-xs transition ${s.embedding.model === p.model ? 'border-accent/60 text-accent' : 'border-line text-ink-2 hover:text-ink'}`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div><span className={label}>Base URL</span><input className={input} value={s.embedding.baseUrl} onChange={(e) => setS((x) => ({ ...x, embedding: { ...x.embedding, baseUrl: e.target.value } }))} /></div>
                <div><span className={label}>Model</span><input className={input} value={s.embedding.model} onChange={(e) => setS((x) => ({ ...x, embedding: { ...x.embedding, model: e.target.value } }))} /></div>
                <div>
                  <span className={label}>API Key</span>
                  <input className={input} type="password" placeholder="sk-…" value={s.embedding.apiKey} onChange={(e) => setS((x) => ({ ...x, embedding: { ...x.embedding, apiKey: e.target.value.trim() } }))} />
                  <a className="mt-1.5 inline-block text-xs text-ink-3 hover:text-accent" href={EMBEDDING_PRESETS.find((p) => p.model === s.embedding.model)?.keyUrl ?? EMBEDDING_PRESETS[0]!.keyUrl} target="_blank" rel="noreferrer">获取 Key ↗</a>
                </div>
                <div className="flex items-center gap-3 text-xs">
                  <button className="rounded-lg border border-line px-3 py-1.5 hover:border-accent/60" onClick={() => runTest('embedding', async () => `· ${(await embed(['测试']))[0]!.length} 维`)}>测试连接</button>
                  {testView('embedding')}
                </div>
              </div>
            ) : (
              (() => {
                const def = PROVIDERS[tab]
                const cfg = s.providers[tab]
                const preset = def.presets[cfg.preset] ?? def.presets[0]!
                // 汇总可选模型列表：预设模型 + 动态获取的模型
                const availableList = Array.from(new Set([...preset.models, ...(cfg.availableModels ?? [])]))
                const fState = fetchState[tab]

                return (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex items-center gap-2 text-sm">
                        <input type="radio" checked={s.active === tab} onChange={() => setS((x) => ({ ...x, active: tab }))} className="accent-[var(--color-volt)]" />
                        设为当前供应商
                      </label>
                      <span className="font-mono text-[10.5px] text-ink-3 px-2 py-0.5 rounded bg-muted border border-line">
                        协议: {(cfg.protocol ?? preset.protocol) === 'anthropic' ? 'Anthropic (Claude)' : 'OpenAI 兼容'}
                      </span>
                    </div>

                    {def.presets.length > 1 && (
                      <div>
                        <span className={label}>通道</span>
                        <div className="flex flex-wrap gap-2">
                          {def.presets.map((p, i) => (
                            <button
                              key={p.label}
                              onClick={() =>
                                setProv(tab, {
                                  preset: i,
                                  baseUrl: p.baseUrl,
                                  model: p.models[0]!,
                                  protocol: p.protocol ?? 'openai',
                                  availableModels: p.models,
                                })
                              }
                              className={`rounded-lg border px-3 py-1.5 text-xs transition ${cfg.preset === i ? 'border-accent/60 text-accent' : 'border-line text-ink-2 hover:text-ink'}`}
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                        {preset.hint && <p className="mt-2 text-xs leading-relaxed text-ink-3">{preset.hint}</p>}
                      </div>
                    )}

                    <div>
                      <span className={label}>Base URL</span>
                      <input className={input} value={cfg.baseUrl} onChange={(e) => setProv(tab, { baseUrl: e.target.value.trim() })} />
                    </div>

                    <div>
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                        <span className={label} style={{ marginBottom: 0 }}>Model（模型）</span>
                        <div className="flex items-center gap-2">
                          {fState?.msg && (
                            <span className={`text-[11px] ${fState.ok ? 'text-accent' : 'text-danger'}`}>
                              {fState.msg}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleFetchModels(tab)}
                            disabled={fState?.busy || !cfg.apiKey}
                            className="rounded border border-line bg-muted px-2 py-0.5 font-mono text-[11px] text-ink-2 transition hover:border-accent/60 hover:text-accent disabled:opacity-40"
                          >
                            {fState?.busy ? '获取中…' : '⟳ 获取模型列表'}
                          </button>
                        </div>
                      </div>

                      {/* 下拉选择器与自定义输入 */}
                      <div className="space-y-1.5">
                        <select
                          className={input}
                          value={availableList.includes(cfg.model) ? cfg.model : '__custom__'}
                          onChange={(e) => {
                            if (e.target.value !== '__custom__') {
                              setProv(tab, { model: e.target.value })
                            }
                          }}
                        >
                          <option disabled value="">从列表选择模型...</option>
                          {availableList.map((m) => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                          <option value="__custom__">手动输入自定义模型名称 ✎</option>
                        </select>

                        <input
                          className={input}
                          placeholder="也可直接输入模型名称"
                          list={`models-${tab}`}
                          value={cfg.model}
                          onChange={(e) => setProv(tab, { model: e.target.value.trim() })}
                        />
                        <datalist id={`models-${tab}`}>
                          {availableList.map((m) => (
                            <option key={m} value={m} />
                          ))}
                        </datalist>
                      </div>

                      {/* 快速选择徽章 */}
                      <div className="mt-2 flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                        {availableList.map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setProv(tab, { model: m })}
                            className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] transition ${
                              cfg.model === m ? 'bg-accent/20 text-accent border border-accent/50' : 'bg-canvas/40 text-ink-3 hover:text-ink border border-line'
                            }`}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <span className={label}>API Key</span>
                      <input className={input} type="password" placeholder="sk-…" value={cfg.apiKey} onChange={(e) => setProv(tab, { apiKey: e.target.value.trim() })} />
                      <a className="mt-1.5 inline-block text-xs text-ink-3 hover:text-accent" href={def.keyUrl} target="_blank" rel="noreferrer">获取 Key ↗</a>
                    </div>

                    <div className="flex items-center gap-3 text-xs">
                      <button
                        className="rounded-lg border border-line px-3 py-1.5 hover:border-accent/60"
                        onClick={() => runTest(tab, async () => `· ${(await call({ provider: tab }, [{ role: 'user', content: '只回复"OK"' }], { maxTokens: 16 })).label}`)}
                      >
                        测试连接
                      </button>
                      {testView(tab)}
                    </div>
                  </div>
                )
              })()
            )}
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 sm:px-6">
          <label className="flex items-center gap-2 text-xs text-ink-2">
            超时
            <input type="number" min={10} max={300} value={Math.round(s.timeoutMs / 1000)} onChange={(e) => setS((x) => ({ ...x, timeoutMs: Math.max(10, Number(e.target.value) || 60) * 1000 }))} className="w-16 rounded border border-line bg-canvas/60 px-2 py-1 font-mono" />
            秒
          </label>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="px-4 py-2 text-sm text-ink-2 hover:text-ink">取消</button>
            <button onClick={save} className="btn-primary rounded-lg px-4 py-2 text-sm font-medium">保存</button>
          </div>
        </footer>
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modal, document.body) : modal
}
