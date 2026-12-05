import type { AgentModelProfile, AgentVendor } from '../shared/types'
import { supportsImageInput } from '../shared/modelCapability'
import { lookupModelSpec } from '../shared/modelSpecs'

/**
 * 厂商预设：用户只需要选厂商、填 Key，地址不用记。
 * 全部按 OpenAI 兼容协议走，模型列表统一从 `<base>/models` 拉。
 */
export const AGENT_VENDORS: AgentVendor[] = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', listable: true },
  { id: 'anthropic', name: 'Anthropic Claude', baseUrl: 'https://api.anthropic.com', listable: false, note: '手填模型名；原生 Messages 协议' },
  { id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', listable: false, note: '手填模型名；原生 generateContent 协议' },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', listable: true },
  { id: 'moonshot', name: '月之暗面 Kimi', baseUrl: 'https://api.moonshot.cn/v1', listable: true },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', listable: true },
  { id: 'dashscope', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', listable: true },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', listable: true },
  { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', listable: true },
  { id: 'custom', name: '自定义', baseUrl: '', listable: true, note: '自己填 Base URL 与模型名' }
]

export function vendorById(id: string): AgentVendor | undefined {
  return AGENT_VENDORS.find((item) => item.id === id)
}

function modelsEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '')
  if (!base) return ''
  return base.endsWith('/models') ? base : `${base}/models`
}

export interface VendorModelList {
  ok: boolean
  models: string[]
  /** 模型列表里 input_modalities 含 image 的模型，供视觉判定使用 */
  visionModels: string[]
  message: string
}

function inputModalities(item: string | Record<string, unknown>): string[] {
  if (typeof item === 'string') return []
  const direct = item.input_modalities
  if (Array.isArray(direct)) return direct.filter((value): value is string => typeof value === 'string')
  const architecture = item.architecture
  if (architecture && typeof architecture === 'object') {
    const nested = (architecture as Record<string, unknown>).input_modalities
    if (Array.isArray(nested)) return nested.filter((value): value is string => typeof value === 'string')
  }
  const capabilities = item.capabilities
  if (capabilities && typeof capabilities === 'object' && (capabilities as Record<string, unknown>).vision === true) {
    return ['image']
  }
  return []
}

/**
 * 拉取模型列表。只读 GET，不产生费用；失败时把 HTTP 状态与响应片段带回去，
 * 让用户知道是 Key 不对、地址不对，还是这个厂商不提供 /models。
 */
export async function listVendorModels(profile: AgentModelProfile): Promise<VendorModelList> {
  const endpoint = modelsEndpoint(profile.baseUrl)
  if (!endpoint) return { ok: false, models: [], visionModels: [], message: '先填 Base URL' }
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (profile.apiKey.trim()) headers.Authorization = `Bearer ${profile.apiKey.trim()}`
  if (profile.headers.trim()) {
    try {
      const extra = JSON.parse(profile.headers) as Record<string, unknown>
      for (const [key, value] of Object.entries(extra)) headers[key] = String(value)
    } catch {
      return { ok: false, models: [], visionModels: [], message: '自定义请求头不是合法 JSON 对象' }
    }
  }
  try {
    const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(20_000) })
    const text = await response.text()
    if (!response.ok) {
      return { ok: false, models: [], visionModels: [], message: `HTTP ${response.status} · ${text.slice(0, 240)}` }
    }
    const payload = JSON.parse(text) as {
      data?: Array<string | { id?: string; name?: string; [key: string]: unknown }>
      models?: Array<string | { id?: string; name?: string; [key: string]: unknown }>
    }
    const raw = payload.data ?? payload.models ?? []
    const entries = raw
      .map((item) => {
        const id = typeof item === 'string' ? item : item.id || item.name || ''
        const modalities = inputModalities(item)
        return { id: id.trim(), vision: modalities.includes('image'), hasModalities: modalities.length > 0 }
      })
      .filter((item) => Boolean(item.id))
    const models = Array.from(new Set(entries.map((item) => item.id))).sort((a, b) => a.localeCompare(b))
    let visionModels = Array.from(new Set(entries.filter((item) => item.vision).map((item) => item.id))).sort((a, b) =>
      a.localeCompare(b)
    )
    // 没有 modalities 字段的兼容网关：用名称兜底生成视觉列表；
    // 这样设置页仍能沿用旧行为，而 DeepSeek 官方列表直接信 input_modalities。
    if (!entries.some((item) => item.hasModalities)) {
      visionModels = models.filter((name) => {
        const spec = lookupModelSpec(profile.vendor, name)
        return spec.model !== '*' ? spec.vision : supportsImageInput(profile.vendor, name)
      })
    }
    if (!models.length) return { ok: false, models: [], visionModels: [], message: '厂商返回了空列表，可手填模型名' }
    return { ok: true, models, visionModels, message: `${models.length} 个模型` }
  } catch (error) {
    return { ok: false, models: [], visionModels: [], message: (error as Error).message }
  }
}
