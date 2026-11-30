/**
 * 模型是否原生支持图片输入。
 *
 * 首选 `/models` 返回的 `input_modalities`（由调用方整理成 visionModels）；
 * 列表不可用时才用模型名做保守兜底。默认模型不再预填，未来编号变化由列表决定。
 * `deepseek-flash` 只保留为 1.6.14 旧配置的兼容别名，不作为模型默认值。
 */
export function supportsImageInput(vendor: string, model: string, visionModels: string[] = []): boolean {
  const vendorId = (vendor || '').trim().toLowerCase()
  const name = (model || '').trim().toLowerCase()
  if (!name) return false
  if (visionModels.some((item) => item.trim().toLowerCase() === name)) return true
  if (vendorId !== 'deepseek') return true
  // 旧配置兼容兜底；当前模型是否读图以 /models 的 input_modalities 为准。
  if (name === 'deepseek-flash') return true
  return /(?:^|[-_.])(vision|vl|omni|multimodal|image)(?:$|[-_.])/.test(name)
}
