/** Office 扩展名单一事实源：主进程命令行识别与渲染层标签路由共用。 */
export const OFFICE_EXTENSIONS = [
  'docx',
  'docm',
  'doc',
  'pptx',
  'pptm',
  'ppt',
  'xlsx',
  'xlsm',
  'xls',
  'rtf',
  'pdf'
] as const

export const OFFICE_EXTENSION_SET: ReadonlySet<string> = new Set(OFFICE_EXTENSIONS)
