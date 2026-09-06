/** 根据扩展名判断文件类型分类（渲染进程版本） */
import type { FileCategory } from '../../../shared/types'

export function detectFileCategory(filePath: string): FileCategory {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase()
  const map: Record<string, FileCategory> = {
    '.md': 'markdown',
    '.markdown': 'markdown',
    '.json': 'json',
    '.yaml': 'yaml',
    '.yml': 'yaml',
    '.xml': 'xml',
    '.svg': 'xml',
    '.html': 'html',
    '.htm': 'html',
    '.css': 'css',
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.py': 'python',
    '.txt': 'text',
    '.log': 'text',
    '.ini': 'text',
    '.cfg': 'text',
    '.conf': 'text',
    '.csv': 'text',
    '.sh': 'text',
    '.bat': 'text',
    '.ps1': 'text',
    '.sql': 'text',
    '.toml': 'text',
    '.properties': 'text'
  }
  return map[ext] ?? 'other'
}

/** 获取文件类型的显示名称 */
export function getFileCategoryLabel(category: FileCategory): string {
  const labels: Record<FileCategory, string> = {
    markdown: 'Markdown',
    json: 'JSON',
    yaml: 'YAML',
    xml: 'XML',
    html: 'HTML',
    css: 'CSS',
    javascript: 'JavaScript',
    typescript: 'TypeScript',
    python: 'Python',
    text: '纯文本',
    other: '文件'
  }
  return labels[category]
}

/** 获取文件类型的颜色 */
export function getFileCategoryColor(category: FileCategory): string {
  const colors: Record<FileCategory, string> = {
    markdown: '#409eff',
    json: '#e6a23c',
    yaml: '#f56c6c',
    xml: '#e6a23c',
    html: '#f56c6c',
    css: '#67c23a',
    javascript: '#e6a23c',
    typescript: '#409eff',
    python: '#67c23a',
    text: '#909399',
    other: '#909399'
  }
  return colors[category]
}
