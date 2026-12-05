import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  main: {
    // pinyin-pro 需要随主进程一起打包：安装包只带 out/，不能依赖运行时 node_modules
    plugins: [externalizeDepsPlugin({ exclude: ['pinyin-pro'] })]
  },
  preload: {
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    plugins: [vue()],
    build: {
      rollupOptions: {
        output: {
          // 把稳定的大依赖拆成独立 chunk：主包变小，升级业务代码时浏览器/Electron
          // 不必重新解析 Element Plus、CodeMirror 与 Markdown 渲染栈。
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined
            if (id.includes('element-plus')) return 'element-plus'
            if (id.includes('@codemirror') || id.includes('/codemirror/')) return 'codemirror'
            if (id.includes('katex') || id.includes('markdown-it') || id.includes('highlight.js')) return 'markdown'
            return undefined
          }
        }
      }
    }
  }
})
