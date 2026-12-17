/**
 * 读取/保存当前书的排版设置。修改后防抖写回 books.layout_prefs_json。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { saveLayoutPrefs, type BookRow } from '@/db/books'
import { parsePrefs, serializePrefs, type LayoutPrefs } from './layoutPrefs'
import { createSnapshotSaver } from './progressSaver'

export function useLayoutPrefs(book: BookRow) {
  const [prefs, setPrefs] = useState<LayoutPrefs>(() => parsePrefs(book.layout_prefs_json))
  const initial = useRef(prefs)
  const saver = useMemo(
    () => createSnapshotSaver((p: LayoutPrefs) => saveLayoutPrefs(book.id, serializePrefs(p)), 250),
    [book.id],
  )
  useEffect(() => {
    if (prefs !== initial.current) saver.update(prefs)
  }, [prefs, saver])
  return [prefs, setPrefs, saver.flush] as const
}
