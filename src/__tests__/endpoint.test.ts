import { describe, expect, it } from 'vitest'
import { consentKey, isLocalEndpoint } from '@/ai/rag/endpoint'

describe('isLocalEndpoint', () => {
  it('本机地址不算云端，无需征得同意', () => {
    expect(isLocalEndpoint('http://localhost:11434/v1')).toBe(true)
    expect(isLocalEndpoint('http://127.0.0.1:8080/v1')).toBe(true)
    expect(isLocalEndpoint('http://[::1]:8080/v1')).toBe(true)
    expect(isLocalEndpoint('http://embed.localhost:3000')).toBe(true)
  })

  it('其他主机都视为云端', () => {
    expect(isLocalEndpoint('https://api.moonshot.cn/v1')).toBe(false)
    expect(isLocalEndpoint('https://localhost.evil.com/v1')).toBe(false)
  })

  it('无法解析的地址按云端处理，从严', () => {
    expect(isLocalEndpoint('')).toBe(false)
    expect(isLocalEndpoint('not a url')).toBe(false)
  })
})

describe('consentKey', () => {
  it('按主机区分同意记录', () => {
    expect(consentKey('api.moonshot.cn')).toBe('hermes_index_consent:api.moonshot.cn')
    expect(consentKey('api.moonshot.cn')).not.toBe(consentKey('api.deepseek.com'))
  })
})
