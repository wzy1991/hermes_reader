import { describe, expect, it } from 'vitest'
import { scrollDirection } from '@/reader/scrollDir'

describe('scrollDirection', () => {
  it('向下滚动超过阈值返回 down', () => {
    expect(scrollDirection(0, 200)).toBe('down')
  })

  it('向上滚动超过阈值返回 up', () => {
    expect(scrollDirection(1000, 800)).toBe('up')
  })

  it('位移在阈值以内视为抖动', () => {
    expect(scrollDirection(100, 103)).toBeNull()
    expect(scrollDirection(100, 97)).toBeNull()
    expect(scrollDirection(100, 100)).toBeNull()
  })

  it('阈值可以调整', () => {
    expect(scrollDirection(100, 110, 20)).toBeNull()
    expect(scrollDirection(100, 130, 20)).toBe('down')
  })
})
