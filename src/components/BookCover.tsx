/**
 * 封面：有图显示图片（叠一层高光扫过）；无图时生成"数据卡"式封面：
 * 由书名哈希决定的深色底色 + 等宽元信息 + 书名。深底白字，在浅色界面上依然清晰。
 */
import { useEffect, useState } from 'react'
import { displayFormat, type BookRow } from '@/db/books'
import { coverUrl } from '@/storage/fileStore'

/** 书名 → 稳定的数字种子 */
const seedOf = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)

/** 封面底色（靛青、石板、赭褐、墨绿、藕紫、暮紫灰）：每组为 [浅, 深] */
const PAIRS = [
  ['#2f6f91', '#1c4a63'],
  ['#4f627f', '#2f3d55'],
  ['#7a5a40', '#4a3423'],
  ['#44735f', '#2a4a3d'],
  ['#7d5070', '#4e3046'],
  ['#5d5c82', '#383755'],
]

export default function BookCover({ book }: { book: BookRow }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    if (book.cover_path) coverUrl(book.cover_path).then((u) => alive && setSrc(u)).catch(() => {})
    return () => {
      alive = false
    }
  }, [book.cover_path])

  const sheen = (
    <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(115deg,transparent_35%,rgb(255_255_255/0.14)_50%,transparent_65%)] bg-[length:250%_100%] bg-[position:120%_0] transition-[background-position] duration-700 group-hover:bg-[position:-20%_0]" />
  )

  if (src)
    return (
      <>
        <img src={src} alt={`《${book.title}》封面`} className="h-full w-full object-cover" draggable={false} />
        {sheen}
      </>
    )

  const seed = seedOf(book.title)
  const [light, dark] = PAIRS[seed % PAIRS.length]!
  const ax = 20 + (seed % 60)
  return (
    <div
      className="relative flex h-full w-full flex-col justify-between overflow-hidden p-4 text-white"
      style={{
        backgroundImage: `radial-gradient(circle at ${ax}% 0%, rgb(255 255 255 / 0.16), transparent 60%), linear-gradient(165deg, ${light}, ${dark})`,
      }}
    >
      <div className="absolute inset-0 bg-[linear-gradient(rgb(255_255_255/0.05)_1px,transparent_1px)] bg-[size:100%_14px]" />
      <div className="relative flex items-center justify-between font-mono text-[9px] tracking-[0.2em] text-white/70 uppercase">
        <span>{displayFormat(book)}</span>
        <span>#{(seed % 9999).toString().padStart(4, '0')}</span>
      </div>
      <h3 className="relative line-clamp-4 font-serif text-[17px] leading-snug font-semibold text-white">{book.title}</h3>
      <span className="relative truncate font-mono text-[10px] text-white/75">{book.author || '佚名'}</span>
      {sheen}
    </div>
  )
}
