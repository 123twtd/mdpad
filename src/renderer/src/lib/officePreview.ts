/** Office 文档判定：这些扩展统一走编辑区标签的版式预览，不按 UTF-8 文本硬读。 */
import { OFFICE_EXTENSION_SET } from '../../../shared/officeExtensions'

export function isOfficeFile(filePath: string): boolean {
  const ext = filePath.split('.').pop()?.toLowerCase() || ''
  return OFFICE_EXTENSION_SET.has(ext)
}
