import { describe, expect, it } from 'vitest'
import { DEFAULT_PREFS, parsePrefs, serializePrefs, stepFontSize } from '@/reader/layoutPrefs'

describe('layoutPrefs', () => {
  it('空值/损坏 JSON 回退默认值', () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS)
    expect(parsePrefs('{oops')).toEqual(DEFAULT_PREFS)
  })
  it('序列化往返一致', () => {
    const p = { ...DEFAULT_PREFS, fontSize: 22, lineWidth: 32, theme: 'sepia' as const, columns: 2 as const }
    expect(parsePrefs(serializePrefs(p))).toEqual(p)
  })
  it('旧书使用默认行宽，异常行宽不会挤压或撑开正文', () => {
    expect(parsePrefs('{"fontSize":22}')).toMatchObject({ fontSize: 22, lineWidth: 38 })
    expect(parsePrefs('{"lineWidth":0}').lineWidth).toBe(24)
    expect(parsePrefs('{"lineWidth":100}').lineWidth).toBe(56)
    expect(parsePrefs('{"lineWidth":"wide"}').lineWidth).toBe(DEFAULT_PREFS.lineWidth)
  })
  it('越界与非法值被校正', () => {
    const p = parsePrefs(JSON.stringify({ fontSize: 99, lineHeight: 0, theme: 'pink', columns: 3 }))
    expect(p.fontSize).toBe(36)
    expect(p.lineHeight).toBe(1.2)
    expect(p.theme).toBe(DEFAULT_PREFS.theme)
    expect(p.columns).toBe(1)
  })
  it('阅读方式：默认滚动，旧数据（无此字段）也按滚动', () => {
    expect(parsePrefs(JSON.stringify({ fontSize: 20 })).readMode).toBe('scroll')
    expect(parsePrefs(JSON.stringify({ readMode: 'paged' })).readMode).toBe('paged')
    expect(parsePrefs(JSON.stringify({ readMode: 'weird' })).readMode).toBe('scroll')
  })
  it('字号步进夹取', () => {
    expect(stepFontSize({ ...DEFAULT_PREFS, fontSize: 36 }, 1).fontSize).toBe(36)
    expect(stepFontSize({ ...DEFAULT_PREFS, fontSize: 18 }, -1).fontSize).toBe(17)
  })
})
