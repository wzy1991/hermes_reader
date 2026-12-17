/**
 * 滚动方向（纯函数，便于单测）。
 * 位移不超过阈值视为抖动，返回 null，避免工具条在微小滚动时来回闪动。
 */
export function scrollDirection(prev: number, next: number, threshold = 4): 'down' | 'up' | null {
  if (next - prev > threshold) return 'down'
  if (prev - next > threshold) return 'up'
  return null
}
