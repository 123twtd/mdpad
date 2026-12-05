/** 常用模型元数据：只做“已知模型的更好默认值”，未知模型回退保守值。 */
export interface ModelSpec {
  vendor: string
  model: string
  contextWindow: number
  maxOutput: number
  inputPrice: number
  outputPrice: number
  vision: boolean
  thinking: boolean
}

const SPECS: ModelSpec[] = [
  { vendor: 'deepseek', model: 'deepseek-chat', contextWindow: 64_000, maxOutput: 8_192, inputPrice: 0.27, outputPrice: 1.1, vision: false, thinking: false },
  { vendor: 'deepseek', model: 'deepseek-reasoner', contextWindow: 64_000, maxOutput: 8_192, inputPrice: 0.55, outputPrice: 2.19, vision: false, thinking: true },
  { vendor: 'openai', model: 'gpt-4.1-mini', contextWindow: 1_000_000, maxOutput: 32_768, inputPrice: 0.4, outputPrice: 1.6, vision: true, thinking: false },
  { vendor: 'openai', model: 'gpt-4.1', contextWindow: 1_000_000, maxOutput: 32_768, inputPrice: 2, outputPrice: 8, vision: true, thinking: false },
  { vendor: 'openai', model: 'gpt-4o-mini', contextWindow: 128_000, maxOutput: 16_384, inputPrice: 0.15, outputPrice: 0.6, vision: true, thinking: false },
  { vendor: 'openai', model: 'gpt-4o', contextWindow: 128_000, maxOutput: 16_384, inputPrice: 2.5, outputPrice: 10, vision: true, thinking: false },
  { vendor: 'anthropic', model: 'claude-3-7-sonnet', contextWindow: 200_000, maxOutput: 64_000, inputPrice: 3, outputPrice: 15, vision: true, thinking: true },
  { vendor: 'anthropic', model: 'claude-3-5-sonnet', contextWindow: 200_000, maxOutput: 8_192, inputPrice: 3, outputPrice: 15, vision: true, thinking: false },
  { vendor: 'anthropic', model: 'claude-3-5-haiku', contextWindow: 200_000, maxOutput: 8_192, inputPrice: 0.8, outputPrice: 4, vision: true, thinking: false },
  { vendor: 'gemini', model: 'gemini-2.5-pro', contextWindow: 1_048_576, maxOutput: 65_536, inputPrice: 1.25, outputPrice: 10, vision: true, thinking: true },
  { vendor: 'gemini', model: 'gemini-2.5-flash', contextWindow: 1_048_576, maxOutput: 65_536, inputPrice: 0.3, outputPrice: 2.5, vision: true, thinking: true },
  { vendor: 'moonshot', model: 'kimi-k2', contextWindow: 128_000, maxOutput: 16_384, inputPrice: 0.6, outputPrice: 2.5, vision: false, thinking: false },
  { vendor: 'zhipu', model: 'glm-4.5', contextWindow: 128_000, maxOutput: 16_384, inputPrice: 0.6, outputPrice: 2.2, vision: true, thinking: true },
  { vendor: 'dashscope', model: 'qwen-max', contextWindow: 128_000, maxOutput: 8_192, inputPrice: 1.6, outputPrice: 6.4, vision: false, thinking: false },
  { vendor: 'dashscope', model: 'qwen-plus', contextWindow: 128_000, maxOutput: 8_192, inputPrice: 0.4, outputPrice: 1.2, vision: false, thinking: false }
]

export const DEFAULT_MODEL_SPEC: ModelSpec = {
  vendor: 'custom',
  model: '*',
  contextWindow: 64_000,
  maxOutput: 8_192,
  inputPrice: 0,
  outputPrice: 0,
  vision: false,
  thinking: false
}

export function lookupModelSpec(vendor: string, model: string): ModelSpec {
  const v = (vendor || '').trim().toLowerCase()
  const m = (model || '').trim().toLowerCase()
  if (!m) return DEFAULT_MODEL_SPEC
  let matches = SPECS.filter((spec) => (!v || spec.vendor === v) && m.includes(spec.model.toLowerCase()))
  if (!matches.length) matches = SPECS.filter((spec) => m.includes(spec.model.toLowerCase()))
  if (!matches.length) return DEFAULT_MODEL_SPEC
  return matches.reduce((best, current) => (current.model.length > best.model.length ? current : best))
}

export function modelContextWindow(vendor: string, model: string): number {
  return lookupModelSpec(vendor, model).contextWindow
}
