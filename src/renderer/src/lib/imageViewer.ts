/** 图片查看器里的一张图：src 是浏览器可加载的地址，mdSrc 是 Markdown 里的原始写法 */
export interface ViewerImage {
  src: string
  alt?: string
  mdSrc?: string | null
  /** 编辑模式里的文档偏移，用于同图多次引用时定位到"点的那一张" */
  at?: number
}
