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
    plugins: [vue()]
  }
})
