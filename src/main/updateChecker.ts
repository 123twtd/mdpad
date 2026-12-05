import { app, net } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AppUpdateCheckResult, AppUpdateRelease } from '../shared/types'
import { isVersionNewer, normalizeVersion } from '../shared/versionCompare'
import { APP_VERSION } from './appInfo'

const REPO = '123twtd/mdpad'
const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=10`
const CACHE_TTL_MS = 10 * 60 * 1000
const REQUEST_TIMEOUT_MS = 12_000

interface GithubAsset {
  name?: string
  browser_download_url?: string
  size?: number
}

interface GithubRelease {
  tag_name?: string
  name?: string
  body?: string
  html_url?: string
  published_at?: string
  draft?: boolean
  prerelease?: boolean
  assets?: GithubAsset[]
}

let cache: { result: AppUpdateCheckResult; at: number } | null = null

function releaseVersion(release: GithubRelease): string {
  return normalizeVersion(release.tag_name || release.name || '')
}

function pickAsset(release: GithubRelease): GithubAsset | null {
  const assets = Array.isArray(release.assets) ? release.assets : []
  const exe = assets.filter((item) => typeof item.name === 'string' && /\.exe$/i.test(item.name))
  if (!exe.length) return null
  return (
    exe.find((item) => /setup/i.test(item.name || '')) ||
    exe.find((item) => /mdpad/i.test(item.name || '')) ||
    exe[0]
  )
}

function toRelease(release: GithubRelease): AppUpdateRelease {
  const asset = pickAsset(release)
  const tag = release.tag_name || ''
  return {
    version: releaseVersion(release),
    tag,
    name: release.name || tag || 'MdPad Release',
    publishedAt: release.published_at || '',
    notes: release.body || '',
    releaseUrl: release.html_url || `https://github.com/${REPO}/releases`,
    downloadUrl: asset?.browser_download_url,
    assetName: asset?.name,
    assetSize: typeof asset?.size === 'number' ? asset.size : undefined
  }
}

function errorResult(message: string): AppUpdateCheckResult {
  return {
    ok: false,
    currentVersion: APP_VERSION,
    latestVersion: null,
    hasUpdate: false,
    checkedAt: new Date().toISOString(),
    release: null,
    error: message
  }
}

async function fetchReleases(): Promise<GithubRelease[]> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await net.fetch(RELEASES_API, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `MdPad/${APP_VERSION}`
      },
      signal: controller.signal
    })
    if (!response.ok) {
      throw new Error(`GitHub API HTTP ${response.status}`)
    }
    const data = (await response.json()) as unknown
    if (!Array.isArray(data)) throw new Error('GitHub API 返回格式异常')
    return data.filter((item): item is GithubRelease => Boolean(item) && typeof item === 'object')
  } finally {
    clearTimeout(timer)
  }
}

function selectLatest(releases: GithubRelease[]): GithubRelease | null {
  const available = releases.filter((item) => !item.draft && releaseVersion(item))
  if (!available.length) return null
  // 优先正式版；只有仓库还没有正式 Release 时才退回预发布版。
  const stable = available.filter((item) => !item.prerelease)
  const pool = stable.length ? stable : available
  return pool.reduce((best, item) => {
    if (!best) return item
    return isVersionNewer(releaseVersion(item), releaseVersion(best)) ? item : best
  }, null as GithubRelease | null)
}

export async function checkForUpdates(force = false): Promise<AppUpdateCheckResult> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) {
    return cache.result
  }

  try {
    const releases = await fetchReleases()
    const latest = selectLatest(releases)
    if (!latest) {
      const result: AppUpdateCheckResult = {
        ok: true,
        currentVersion: APP_VERSION,
        latestVersion: null,
        hasUpdate: false,
        checkedAt: new Date().toISOString(),
        release: null
      }
      cache = { result, at: Date.now() }
      return result
    }

    const release = toRelease(latest)
    const result: AppUpdateCheckResult = {
      ok: true,
      currentVersion: APP_VERSION,
      latestVersion: release.version,
      hasUpdate: isVersionNewer(release.version, APP_VERSION),
      checkedAt: new Date().toISOString(),
      release
    }
    cache = { result, at: Date.now() }
    return result
  } catch (error) {
    const message =
      error instanceof Error && error.name === 'AbortError'
        ? '连接 GitHub 超时'
        : error instanceof Error
          ? error.message
          : String(error)
    if (cache) {
      // 网络暂时不可用时保留上一次成功结果，但把错误带给界面，避免“看起来检查成功”。
      return { ...cache.result, ok: false, error: message }
    }
    return errorResult(message)
  }
}

function readChangelogCandidate(filePath: string): string {
  try {
    if (!fs.existsSync(filePath)) return ''
    return fs.readFileSync(filePath, 'utf8')
  } catch {
    return ''
  }
}

export function readChangelog(): string {
  const candidates = [
    path.join(app.getAppPath(), 'CHANGELOG.md'),
    path.join(process.resourcesPath, 'CHANGELOG.md'),
    path.join(process.cwd(), 'CHANGELOG.md')
  ]
  for (const candidate of candidates) {
    const content = readChangelogCandidate(candidate)
    if (content.trim()) return content
  }
  return '# 更新日志\n\n未能读取到随安装包附带的 CHANGELOG.md。'
}
