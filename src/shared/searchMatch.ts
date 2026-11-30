import { pinyin } from 'pinyin-pro'

/**
 * 统一搜索匹配层。
 *
 * 只负责“文本是否命中”，不负责结果长什么样：历史记录仍返回标题/文件名/路径/正文，
 * 分类树仍返回分类/文件/面包屑；两边共用这里的四种输入：
 * 1. 中文子串：谓我
 * 2. 全拼：weiwoheqiu
 * 3. 首字母：wqhq
 * 4. 中英混输：谓wo
 */

export type SearchMatchMode = 'direct' | 'pinyin' | 'initials' | 'mixed'

export interface SearchMatchResult {
  hit: boolean
  /** 越大越精确；调用方只用于同类型结果内的排序 */
  score: number
  mode: SearchMatchMode | null
}

interface SearchUnit {
  original: string
  full: string
  initial: string
}

interface SearchProfile {
  text: string
  full: string
  initials: string
  units: SearchUnit[]
  hasCjk: boolean
}

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/
const ASCII_WORD_RE = /^[a-z]+$/
const PROFILE_CACHE_LIMIT = 2000
const profileCache = new Map<string, SearchProfile>()

function normalizeText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .trim()
}

function buildProfile(text: string): SearchProfile {
  const chars = Array.from(text)
  const fullParts = pinyin(text, { toneType: 'none', type: 'array' })
  const initialParts = pinyin(text, { pattern: 'first', toneType: 'none', type: 'array' })
  const units: SearchUnit[] = []
  for (let i = 0; i < chars.length; i++) {
    const original = chars[i]
    const full = (fullParts[i] || original).toLowerCase()
    const initial = (initialParts[i] || full[0] || original).toLowerCase()
    units.push({ original, full, initial })
  }
  return {
    text,
    full: units.map((unit) => unit.full).join(''),
    initials: units.map((unit) => unit.initial).join(''),
    units,
    hasCjk: CJK_RE.test(text)
  }
}

function getProfile(text: string): SearchProfile {
  const key = text
  const hit = profileCache.get(key)
  if (hit) return hit
  const profile = buildProfile(text)
  if (profileCache.size >= PROFILE_CACHE_LIMIT) {
    const oldest = profileCache.keys().next().value
    if (typeof oldest === 'string') profileCache.delete(oldest)
  }
  profileCache.set(key, profile)
  return profile
}

function directScore(text: string, query: string): number {
  if (text === query) return 100
  if (text.startsWith(query)) return 92
  if (text.includes(query)) return 84
  return 0
}

function scoreIndexOf(value: string, query: string, exact: number, prefix: number, includes: number): number {
  if (!query) return 0
  if (value === query) return exact
  if (value.startsWith(query)) return prefix
  if (value.includes(query)) return includes
  return 0
}

/** 中英混输：按连续中文 / 连续英文字母切段，再按顺序在字符单元里向前匹配 */
function mixedScore(profile: SearchProfile, query: string): number {
  const segments = query.match(/[\u3400-\u9fff\uf900-\ufaff]+|[a-z]+|[0-9]+/g)
  if (!segments || segments.length < 2) return 0
  let cursor = 0
  let matched = 0
  for (const segment of segments) {
    const isCjk = CJK_RE.test(segment)
    let found = false
    for (let i = cursor; i < profile.units.length; i++) {
      const unit = profile.units[i]
      if (isCjk) {
        // 中文段：允许跨多个字符
        if (segment.length === 1) {
          if (unit.original === segment) {
            cursor = i + 1
            found = true
            break
          }
          continue
        }
        const chunk = profile.units
          .slice(i, i + segment.length)
          .map((item) => item.original)
          .join('')
        if (chunk === segment) {
          cursor = i + segment.length
          found = true
          break
        }
        continue
      }
      // 英文段：优先匹配单个音节的完整拼音 / 声母
      if (unit.full.startsWith(segment) || unit.initial.startsWith(segment)) {
        cursor = i + 1
        found = true
        break
      }
      // 也允许逐字母匹配英文原文（例如文件名里的英文片段）
      if (unit.original.startsWith(segment[0])) {
        const chunk = profile.units
          .slice(i, i + segment.length)
          .map((item) => item.original)
          .join('')
        if (chunk === segment) {
          cursor = i + segment.length
          found = true
          break
        }
      }
    }
    if (!found) return 0
    matched++
  }
  return matched === segments.length ? 58 : 0
}

export function matchSearchText(rawText: string, rawQuery: string): SearchMatchResult {
  const query = normalizeText(rawQuery)
  if (!query) return { hit: false, score: 0, mode: null }
  const text = normalizeText(rawText)

  // 中文 / 普通子串永远先走原文，拼音不能压过精确文本
  const direct = directScore(text, query)
  if (direct > 0) return { hit: true, score: direct, mode: 'direct' }

  // 纯英文（可带空格）才走全拼 / 首字母，避免中文查询做无谓的转换
  const compact = query.replace(/\s+/g, '')
  if (ASCII_WORD_RE.test(compact)) {
    const profile = getProfile(text)
    if (profile.hasCjk) {
      const fullScore = scoreIndexOf(profile.full, compact, 78, 74, 68)
      const initialScore = scoreIndexOf(profile.initials, compact, 72, 68, 62)
      if (fullScore >= initialScore && fullScore > 0) {
        return { hit: true, score: fullScore, mode: 'pinyin' }
      }
      if (initialScore > 0) {
        return { hit: true, score: initialScore, mode: 'initials' }
      }
    }
  }

  if (CJK_RE.test(query) && /[a-z0-9]/.test(query)) {
    const profile = getProfile(text)
    const score = mixedScore(profile, query)
    if (score > 0) return { hit: true, score, mode: 'mixed' }
  }

  return { hit: false, score: 0, mode: null }
}

/** 给调用方做预判：纯英文查询才可能触发正文拼音扫描 */
export function isAsciiPinyinQuery(rawQuery: string): boolean {
  const compact = normalizeText(rawQuery).replace(/\s+/g, '')
  return !!compact && ASCII_WORD_RE.test(compact)
}
