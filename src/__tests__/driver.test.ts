import { describe, expect, it } from 'vitest'
import { toDollarParams } from '@/db/driver'

describe('driver', () => {
  it('? → $n，跳过字符串字面量', () => {
    expect(toDollarParams("SELECT * FROM t WHERE a = ? AND b = '?' AND c = ?")).toBe("SELECT * FROM t WHERE a = $1 AND b = '?' AND c = $2")
  })
})
