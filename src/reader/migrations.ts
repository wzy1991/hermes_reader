/**
 * 一次性数据迁移。
 * 浅色界面上线时，阅读器默认主题由"深色"改为"日间"。此前默认保存为深色的书，
 * 这里统一改为日间；只执行一次，之后读者手动选的深色不会再被改动。
 */
import { listBooks, saveLayoutPrefs } from '@/db/books'
import { getSetting, setSetting } from '@/db/kv'
import { parsePrefs, serializePrefs } from './layoutPrefs'

const KEY = 'migrate.reader-theme-day.v1'

export async function migrateNightThemeToDay(): Promise<void> {
  if (await getSetting<boolean>(KEY)) return
  for (const b of await listBooks()) {
    if (!b.layout_prefs_json) continue
    let raw: unknown
    try {
      raw = JSON.parse(b.layout_prefs_json)
    } catch {
      continue // 损坏的设置交给 parsePrefs 回退默认值，这里不改
    }
    if (raw && typeof raw === 'object' && (raw as { theme?: unknown }).theme === 'night') {
      await saveLayoutPrefs(b.id, serializePrefs({ ...parsePrefs(b.layout_prefs_json), theme: 'day' }))
    }
  }
  await setSetting(KEY, true)
}
