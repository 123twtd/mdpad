/**
 * 更新检查使用的轻量版本比较。
 *
 * 只处理 GitHub tag 里常见的 `v1.7.2` / `1.7.2-beta.1` 形式，不引入 semver 依赖。
 * 规则与 semver 对齐：主版本 > 次版本 > 补丁；预发布版本低于同号正式版；
 * 预发布标识按“数字段按数值、文本段按字典序”比较。
 */

export function normalizeVersion(value: string): string {
  const trimmed = String(value || '').trim()
  return trimmed.replace(/^[vV]/, '')
}

function parseCore(value: string): number[] {
  const core = normalizeVersion(value).split('-')[0].split('+')[0]
  const parts = core.split('.').map((item) => {
    const n = Number.parseInt(item, 10)
    return Number.isFinite(n) ? n : 0
  })
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0]
}

function parsePre(value: string): string[] {
  const withoutBuild = normalizeVersion(value).split('+')[0]
  const dash = withoutBuild.indexOf('-')
  if (dash < 0) return []
  return withoutBuild
    .slice(dash + 1)
    .split('.')
    .map((item) => item.trim())
    .filter(Boolean)
}

function comparePreIdentifier(a: string, b: string): number {
  const an = /^\d+$/.test(a)
  const bn = /^\d+$/.test(b)
  if (an && bn) return Number(a) - Number(b)
  if (an) return -1
  if (bn) return 1
  return a < b ? -1 : a > b ? 1 : 0
}

/** 返回 -1 / 0 / 1；a 高于 b 时为正数。 */
export function compareVersions(a: string, b: string): number {
  const ac = parseCore(a)
  const bc = parseCore(b)
  for (let i = 0; i < 3; i += 1) {
    if (ac[i] !== bc[i]) return ac[i] - bc[i]
  }

  const ap = parsePre(a)
  const bp = parsePre(b)
  if (!ap.length && !bp.length) return 0
  if (!ap.length) return 1
  if (!bp.length) return -1

  const len = Math.max(ap.length, bp.length)
  for (let i = 0; i < len; i += 1) {
    if (ap[i] === undefined) return -1
    if (bp[i] === undefined) return 1
    const diff = comparePreIdentifier(ap[i], bp[i])
    if (diff !== 0) return diff
  }
  return 0
}

export function isVersionNewer(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0
}
