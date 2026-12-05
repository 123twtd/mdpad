export interface ContextUsageLegendItem {
  key: string
  label: string
  color: string
}

export interface ContextUsageSegment extends ContextUsageLegendItem {
  value: number
  percent: number
  width: number
}

export interface ContextUsageModel {
  segments: ContextUsageSegment[]
  /** 已归入分类的估算 token */
  accountedTokens: number
  /** 实际 prompt 与分类估算的差额，归入“其他” */
  unaccountedTokens: number
  /** 分类百分比合计，应与本轮输入占预算的比例一致 */
  totalPercent: number
}

/** 与内核 context_breakdown 的 key 一一对应；other 只在存在计数差额时追加。 */
export const CONTEXT_USAGE_LEGEND: ContextUsageLegendItem[] = [
  { key: 'system', label: '系统提示词 / 环境', color: '#5b5bd6' },
  { key: 'tools', label: '工具定义 / 子智能体', color: '#22a06b' },
  { key: 'conversation', label: '对话消息', color: '#f0a020' },
  { key: 'mcp', label: '连接器 / MCP', color: '#8b5cf6' },
  { key: 'skills', label: '技能说明', color: '#ec4899' }
]

const OTHER_COLOR = '#94a3b8'
const round1 = (value: number): number => Math.round(value * 10) / 10

/**
 * 把内核估算的 breakdown 和厂商实际 prompt tokens 对齐。
 *
 * - breakdown 是字符估算，实际 prompt 往往更大；差额单独列为“其他”，
 *   这样图例合计不会小于顶部的本轮输入占比。
 * - 如果估算反而更大，则按实际值等比缩小分类，避免合计超过顶部数字。
 */
export function buildContextUsage(
  used: number,
  limit: number,
  breakdown: Record<string, number>
): ContextUsageModel {
  const safeLimit = Math.max(1, Number(limit) || 0)
  const safeUsed = Math.max(0, Number(used) || 0)
  const known = CONTEXT_USAGE_LEGEND.reduce((sum, item) => {
    const value = Number(breakdown[item.key]) || 0
    return sum + Math.max(0, value)
  }, 0)
  const effective = safeUsed > 0 ? safeUsed : known
  const scale = known > 0 && effective > 0 && known > effective ? effective / known : 1
  const segments: ContextUsageSegment[] = CONTEXT_USAGE_LEGEND.map((item) => {
    const value = Math.max(0, Number(breakdown[item.key]) || 0) * scale
    return {
      ...item,
      value,
      percent: round1((value / safeLimit) * 100),
      width: value > 0 ? Math.min(100, (value / Math.max(safeLimit, effective)) * 100) : 0
    }
  })
  const accountedTokens = known * scale
  const unaccountedTokens = known > 0 ? Math.max(0, effective - accountedTokens) : 0
  if (unaccountedTokens > 0) {
    segments.push({
      key: 'other',
      label: '其他 / 计数差异',
      color: OTHER_COLOR,
      value: unaccountedTokens,
      percent: round1((unaccountedTokens / safeLimit) * 100),
      width: Math.min(100, (unaccountedTokens / Math.max(safeLimit, effective)) * 100)
    })
  }
  const totalPercent = round1(segments.reduce((sum, item) => sum + item.percent, 0))
  return { segments, accountedTokens, unaccountedTokens, totalPercent }
}
