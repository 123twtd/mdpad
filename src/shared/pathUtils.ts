/**
 * 路径工具：Windows 下同一文件可能以不同大小写或斜杠形式出现。
 * 所有“是否为同一文件”的判断都必须经过归一化，展示层仍保留用户原始路径。
 */

export function normalizePathKey(filePath: string): string {
  return filePath
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^([A-Za-z]):/, (_match, drive: string) => `${drive.toLowerCase()}:`)
    .toLowerCase()
}

/** 用于展示的短文件名；同时兼容 Windows 反斜杠与 POSIX 斜杠 */
export function fileNameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}
