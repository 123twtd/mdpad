import { createApp } from 'vue'
import {
  ElButton,
  ElDialog,
  ElDrawer,
  ElInput,
  ElInputNumber,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElSlider,
  ElSwitch
} from 'element-plus'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import { getScrollBarWidth } from 'element-plus/es/utils/dom/scroll'
import App from './App.vue'
import './assets/main.css'
import './assets/themes.css'
import './assets/theme-atmosphere.css'
import './assets/skin-layers.css'

// Element Plus 第一次挂载锁屏/虚拟列表时才测量滚动条宽度，读 offsetWidth 会强制整页布局。
// 等 9 个标签和工作区都挂满再量，会打出 200ms 级长任务；趁 #app 还是空的先量一次。
getScrollBarWidth('el')

const app = createApp(App)
// 只注册实际使用的组件，避免把整个 Element Plus 打进渲染包
for (const component of [
  ElButton,
  ElDialog,
  ElDrawer,
  ElInput,
  ElInputNumber,
  ElOption,
  ElRadioButton,
  ElRadioGroup,
  ElSelect,
  ElSlider,
  ElSwitch
]) {
  app.component(component.name as string, component)
}
app.mount('#app')
