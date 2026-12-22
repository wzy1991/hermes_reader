import { httpFetch } from '@/ai/http'
import { isTauri } from '@/lib/env'
import config from '../../src-tauri/tauri.conf.json'

export const APP_VERSION = config.version
const RELEASES = 'https://github.com/wzy1991/hermes_reader/releases'
const API = 'https://api.github.com/repos/wzy1991/hermes_reader/releases/latest'

function versionParts(value: string) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?$/.exec(value)
  if (!match) throw new Error('版本号格式无法识别')
  const numbers = match.slice(1, 4).map(Number)
  if (!numbers.every(Number.isSafeInteger)) throw new Error('版本号格式无法识别')
  return { numbers, prerelease: !!match[4] }
}

export function isNewerVersion(latest: string, current: string): boolean {
  const a = versionParts(latest)
  const b = versionParts(current)
  for (let i = 0; i < 3; i++) {
    if (a.numbers[i] !== b.numbers[i]) return a.numbers[i]! > b.numbers[i]!
  }
  return !a.prerelease && b.prerelease
}

export interface ReleaseInfo {
  version: string
  notes: string
  installerReady: boolean
}
export interface UpdateResult {
  currentVersion: string
  latest: ReleaseInfo | null
  updateAvailable: boolean
}

export function releaseUrl(version: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('无效的发布版本')
  return `${RELEASES}/tag/v${version}`
}

/** Manual checks only; no credentials or library data are sent to the release service. */
export async function checkForUpdates(signal?: AbortSignal): Promise<UpdateResult> {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, 12000)
  try {
    const currentVersion = isTauri() ? await (await import('@tauri-apps/api/app')).getVersion() : APP_VERSION
    const res = await httpFetch(API, {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json' },
    })
    if (res.status === 404) return { currentVersion, latest: null, updateAvailable: false }
    if (res.status === 403 || res.status === 429) throw new Error('更新服务暂时限制访问，请稍后重试')
    if (!res.ok) throw new Error(`更新服务暂时不可用（${res.status}），请稍后重试`)
    const data = await res.json()
    if (data?.draft || data?.prerelease || !/^v\d+\.\d+\.\d+$/.test(data?.tag_name ?? '')) {
      throw new Error('未获取到有效的正式版本，请稍后重试')
    }
    const version = data.tag_name.slice(1) as string
    const latest: ReleaseInfo = {
      version,
      notes: typeof data.body === 'string' ? data.body.slice(0, 12000) : '',
      installerReady: Array.isArray(data.assets) && data.assets.some((asset: { name?: string; size?: number; state?: string }) =>
        asset.name === `Zhiyue-v${version}-windows-x64-setup.exe` && asset.state === 'uploaded' && (asset.size ?? 0) > 0),
    }
    return { currentVersion, latest, updateAvailable: isNewerVersion(version, currentVersion) }
  } catch (error) {
    if (signal?.aborted) throw new DOMException('检查已取消', 'AbortError')
    if (timedOut) throw new Error('检查更新超时，请检查网络后重试')
    if (error instanceof TypeError) throw new Error('无法连接更新服务，请检查网络后重试')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
  }
}

export async function openRelease(version: string) {
  const url = releaseUrl(version)
  if (isTauri()) {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('open_release_page', { version })
  } else {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}
