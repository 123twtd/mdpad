# MdPad 窗口内悬浮 / 停靠组件与 AI 对话窗口规范

> 适用版本：MdPad 1.0.9 源码基线  
> 代码位置：`src/renderer/src/components/FloatingPanel.vue`、`AiChatPane.vue`、`src/renderer/src/App.vue`、`src/renderer/src/assets/main.css`  
> 文档目的：后续新增任何“窗口内可停靠组件”时，直接按本文的几何、交互、视觉和状态口径实现，避免重新踩 1.0.7–1.0.9 已经踩过的坑。

---

## 1. 这个组件到底是什么

它不是独立的 `BrowserWindow`，也不是系统级置顶窗口。

- 悬浮时：`position: absolute` 的窗口内浮层，层级只在 MdPad 自己的渲染层内。
- 停靠时：进入 `App.vue` 的 `.workspace-shell` / `.workspace-row` 布局，成为编辑区旁边真实的一列，或上方 / 下方真实的一行；编辑区缩小让位，而不是被覆盖。
- 关闭、折叠、停靠、拖离都不会创建新窗口、不会抢系统焦点、不会出现在任务栏。
- 当前内容层是 AI 对话窗口；容器本身只负责几何、停靠和窗口动作。

### 硬约束

1. **同一层级**：组件必须始终在 MdPad 窗口内，不能做成独立窗口或系统置顶层。
2. **不抢焦点**：打开、拖动、停靠都不能主动激活窗口或抢占用户当前前台应用。
3. **默认为关闭**：首次安装 / 没有历史状态时 `open: false`；用户主动打开后按状态恢复，关闭后保持关闭，不能因为初始化脚本或默认值把面板强行弹出来。
4. **上限 4 个**：数据结构已经支持多实例，但归一化最多保留 4 个；当前 UI 只做 1 个。
5. **编辑区真实让位**：停靠后必须改变布局，不能只把浮层贴到边上。
6. **几何必须可解释**：位置、宽高都有下限、上限和归一化规则，不能出现负值、越界或重启后跳位。

---

## 2. 状态模型

`src/shared/types.ts`：

```ts
export type SearchResultMode = 'category' | 'split' | 'mixed'

export interface FloatingPanelState {
  id: string
  open: boolean
  x: number
  y: number
  width: number
  height: number
  dock: 'left' | 'right' | 'top' | 'bottom' | 'none'
  docked: boolean
  collapsed: boolean
}
```

字段语义：

| 字段 | 含义 | 约束 |
|---|---|---|
| `open` | 面板是否打开 | 默认 false |
| `x` / `y` | 悬浮时的左上角坐标 | `x` 12–5000；`y` 98–5000；运行时还会按视口再夹紧 |
| `width` / `height` | 悬浮或停靠时的尺寸 | 宽 280–640；高 220–720 |
| `dock` | 最近一次停靠/吸附边 | 四边 + `none` |
| `docked` | 是否真的进入布局停靠 | `dock !== 'none' && docked === true` 才生效 |
| `collapsed` | 悬浮态是否折叠 | 仅悬浮可用；停靠态强制 false |

默认值（`src/shared/defaults.ts`）：

```ts
{
  id: 'component-1',
  open: false,
  x: 0,
  y: 98,
  width: 360,
  height: 420,
  dock: 'right',
  docked: false,
  collapsed: false
}
```

常量：

```ts
FLOATING_PANEL_MIN_WIDTH = 280
FLOATING_PANEL_MAX_WIDTH = 640
FLOATING_PANEL_MIN_HEIGHT = 220
FLOATING_PANEL_MAX_HEIGHT = 720
```

归一化规则（`src/main/settingsStore.ts` 的 `normalizeFloatingPanels()`）：

- 非数组 → 回退默认面板。
- 每项必须是对象；`dock` 只接受 `left/right/top/bottom`，其他一律 `none`。
- `docked = dock !== 'none' && Boolean(docked)`；`dock: 'none'` 时强制不吸附。
- `x` 夹在 0–5000，`y` 夹在 98–5000，宽 280–640，高 220–720。
- 最多 4 个；空数组回退默认；停靠态强制 `collapsed = false`。

**重要**：归一化只负责“值合法”，真正的视口边界夹紧由 `FloatingPanel.vue` 的 `maxLeft` / `maxTop` 在运行时完成。不要把两套边界混在一起写。

---

## 3. 布局模型

`App.vue` 里的结构：

```text
.app-body
  Sidebar（可折叠）
  .workspace-shell
    FloatingPanel（dock=top，按 index 叠放）
    .workspace-row
      FloatingPanel（dock=left）
      .editor-area
        EditorPane / PreviewPane / SplitView / 空状态
      FloatingPanel（dock=right）
    FloatingPanel（dock=bottom）
```

规则：

- **左侧 / 右侧停靠**：进入 `.workspace-row`，宽度由 `panel.width` 决定，高度 `100%`；使用 `flex: 0 0 auto`，编辑区 `flex: 1` 自动缩窄。
- **顶部 / 底部停靠**：整行占满 `.workspace-shell` 的宽度，高度由 `panel.height` 决定；编辑区高度自动缩小。
- **悬浮**：不进入布局，渲染为 `.workspace-shell` 里的 absolute 层；`z-index: 55 + stackIndex`。
- `.workspace-shell` / `.workspace-row` 的 `min-width: 0; min-height: 0` 不能删，否则停靠面板会把编辑区挤出容器。

停靠顺序：top → row → bottom；row 内是 left → editor → right。多个同侧面板按 `stackIndex` 叠放，当前没有多实例创建 UI。

---

## 4. 几何与交互口径（最关键）

### 4.1 拖动：必须跟手

实现要点：

- `header` 上 `pointerdown` 开始拖动；`setPointerCapture` 锁定指针。
- 拖动过程中直接写 **`reactive` 的 `live.x/live.y`**，所有 `left` / `top` / `panelStyle` 都读 `live.*`。
- **禁止**用普通 `let liveX = 0` 再靠 computed 读：普通变量赋值不会触发 Vue 更新，表现就是“松手后才跳过去”。
- **禁止**把拖动位置只写进 `props.panel` 等异步 IPC 回包：会先回弹到旧位置。
- 每次 `pointermove` 立即更新 DOM；不要等 rAF、不要做 100ms 防抖。
- 指针捕获后监听 window 的 `pointermove` / `pointerup`，避免快速移出面板后丢事件。
- `pointerdown` 在 header 的动作按钮上必须 `stop`，否则点折叠/关闭会顺带开始拖动。

当前坐标夹紧：

```ts
x ∈ [12, max(12, viewportWidth - width - 12)]
y ∈ [98, max(98, viewportHeight - height - 24)]
```

### 4.2 四边吸附 / 停靠

- 拖动时指针距编辑区任一边缘 **26px** 内，显示对应边的虚线停靠预览。
- 松手时若 `dockTarget` 有值：写入 `dock` 与 `docked: true`，进入布局；保留当前宽/高。
- 从停靠态拖出：拖动距离超过 **80px** 才转为悬浮，避免轻点就掉出布局。
- 转悬浮时 `docked: false`，但保留 `dock` 作为最近吸附侧，用来决定缩放手柄在哪一侧。
- 四个方向都支持：`left/right/top/bottom`；不能只做左右。
- 预览层在面板下方、编辑区上方，不改变布局，不抢焦点。

### 4.3 悬浮缩放：必须实时

- 手柄 20×20，位于右下角；`cursor: nwse-resize`。
- **右侧吸附的悬浮态**：手柄移到左下角，`cursor: nesw-resize`；宽度向左生长，左边固定，右边贴住窗口右缘。
- 自由悬浮 / 左侧吸附：右下角手柄，宽高向右下生长。
- 缩放开始时记录基准：

```ts
dragBaseLeft = left.value
dragBaseTop = top.value
dragBaseWidth = props.panel.width
dragBaseHeight = props.panel.height
```

- 每次 `pointermove` 直接写 `live.width/live.height`，必要时写 `live.x`；不要等松手。
- 宽高范围：280–640 / 220–720；右侧吸附还要满足 `dragBaseLeft + dragBaseWidth - 12` 的可用宽度。
- footer 的尺寸标签必须读 `live.*`，拖动过程中同步变化；否则用户只能靠猜。
- 松手只做一次 `emit('update', { x, y, width, height })` 落盘；不要因为松手把 `dock` 强行改掉。

右侧吸附的公式（必须保持）：

```ts
live.width = clamp(dragBaseWidth - dx, MIN_WIDTH, widthLimit)
live.x = dragBaseLeft + (dragBaseWidth - live.width)
```

自由 / 左侧吸附：

```ts
live.width = clamp(dragBaseWidth + dx, MIN_WIDTH, widthLimit)
live.x = dragBaseLeft
```

### 4.4 停靠态缩放

- 边缘 splitter 宽 7px，常显 grip：
  - 左右：4×38 的竖向 grip；
  - 上下：38×4 的横向 grip。
- 左停靠：`width = baseWidth + dx`。
- 右停靠：`width = baseWidth - dx`。
- 上停靠：`height = baseHeight + dy`。
- 下停靠：`height = baseHeight - dy`。
- 同样必须直接写 `live.width/live.height`，每次 pointermove 更新；编辑区实时让位。
- 停靠态 splitter 的 cursor：左右 `col-resize`，上下 `row-resize`。

### 4.5 折叠 / 展开 / 关闭 / 转悬浮

- 折叠只在悬浮态可用：高度固定 44px，宽度取 `min(280, panel.width)`；折叠时 header 仍可拖动。
- 停靠态没有折叠按钮，只有“转为悬浮”按钮。
- 关闭按钮在 header 右侧，`@pointerdown.stop` + `@click.stop`。
- 关闭只写 `open: false`，不销毁状态；再次打开恢复上次几何。
- 折叠不写 `docked`；停靠态归一化会强制 `collapsed: false`。

### 4.6 层级与焦点

- 悬浮层 `z-index: 55 + stackIndex`；点击面板时 `emit('focus')`，store 里先本地重排、再异步落盘，保证叠放顺序即时变化。
- 面板内部输入框、按钮的 pointerdown 不应触发面板拖动；header 之外的区域不绑定拖动。
- 不要用 `window.focus()`、`BrowserWindow.show()`、`setAlwaysOnTop()` 来实现“置前”。

---

## 5. 视觉规范

### 悬浮态

- `border-radius: 16px`；边框 1px，使用 `color-mix` 把 `--md-border` 压到 82% 透明混合。
- 背景：`linear-gradient(145deg, surface 96% → 88% 混合 soft-bg)`，`backdrop-filter: blur(18px) saturate(130%)`。
- 阴影：`0 22px 64px rgba(15,23,42,.18)` + `0 4px 14px rgba(15,23,42,.08)` + 内高光；深色主题单独加深。
- 拖动/缩放中取消 transition，避免“橡皮筋”延迟。
- 头部 44px，左侧 26×26 图标底座，标题 12.5px / 650，副标题 10.5px；右侧动作按钮 27×27、圆角 7px。
- 折叠态圆角 14px，高度 44px。

### 停靠态

- `border-radius: 0`、`box-shadow: none`、`backdrop-filter: none`、无入场动画。
- 只保留与编辑区相邻的一条边线；其他三边不画粗边框。
- 宽度/高度完全由布局与 splitter 决定；不要给停靠态加固定 `min-width: 280px`（会撑坏窄窗口）。

### 颜色与层级

- 主色只用于图标底座、发送按钮、命中标记；面板本身以 surface / soft-bg / border 为主。
- 深色模式必须单独校验阴影和内高光，不能直接复用浅色阴影。
- 停靠预览用虚线，透明度低，不能盖住编辑区文字。

---

## 6. 持久化与数据流

- 面板状态存放在 `AppSettings.floatingPanels`，写入 `%APPDATA%/MdPad/settings.json`。
- 渲染层 `store.ts` 的 `updateFloatingPanel()`：先本地乐观更新 `settings.value` 与 `floatingPanels.value`，再 `await updateSettings({ floatingPanels })`。
- 拖动/缩放过程中**不落盘**；只在 `pointerup` 落一次，避免高频 IPC。
- 设置加载后 `syncFloatingPanels()` 把 settings 同步到独立 ref；任何来源的修改（设置面板、恢复默认）都要走同一入口。
- `normalizeSettings()` 每次保存都会重写白名单字段；新增字段必须同时改 `types.ts` / `defaults.ts` / `normalizeSettings()`，否则会被旧版本键值吞掉。

---

## 7. AI 对话窗口（当前内容层）

### 7.1 当前实现

`AiChatPane.vue` 是容器内容层，负责：

- 顶部状态条：`预览模式 · 模型未接入`，右侧清空按钮。
- 消息流：assistant / user 气泡、时间、头像、自动滚到底。
- 空态快捷提问：总结当前文档、整理 Markdown 大纲、检查文档结构（只填入输入框，不自动发送）。
- 输入区：当前标签名 + 行数/字数上下文提示；Enter 发送，Shift+Enter 换行；中文输入法组合期间不发送。
- 发送中显示三点 typing；可停止；发送按钮与停止按钮互斥。
- 清空对话；消息写入 `localStorage` 的 `mdpad.aiChat.v1`，最多 40 条。
- 预览回复只说明“模型未接入”，不会伪造摘要、代码或事实。

### 7.2 为什么现在不接模型

项目当前没有模型后端、API Key、流式 IPC 或上下文预算策略。直接把某个第三方接口硬编码进渲染层会带来：

- Key 暴露在渲染进程 / localStorage；
- 网络错误、限流、取消、重试没有统一状态；
- 上下文（当前标签全文）可能超长，需要截断策略；
- 多实例会话隔离与持久化没有定义。

因此这一版先把**对话窗口本身**做完整，模型接入作为下一层适配器，不在 UI 里假装已经接通。

### 7.3 模型接入时的建议契约

保持 `AiChatPane` 的界面不变，只替换回复来源：

```ts
interface ChatRequest {
  panelId: string
  messages: Array<{ role: 'user' | 'assistant'; text: string }>
  context?: {
    fileName?: string
    filePath?: string
    content?: string
    selection?: string
  }
}

interface ChatChunk {
  delta: string
  done: boolean
  error?: string
}
```

约束：

- 网络请求与 Key 放在 **主进程**，通过 `ipcRenderer.invoke` / 事件流暴露；渲染层不直接持有 Key。
- 必须支持取消：用户点停止要能中止请求，不能只是隐藏 UI。
- 上下文默认只取当前标签；超过预算时先截断并明确提示，不要静默丢内容。
- 每个面板独立 `panelId` 会话；多实例不共享消息。
- 消息持久化仍可按 `panelId` 分开；敏感内容不写日志。
- 错误要显示可操作信息（未配置 / 网络失败 / 限流 / 取消），不要用“AI 正在思考”掩盖失败。

### 7.4 AI 窗口的布局约束

- 内容区必须 `flex: 1; min-height: 0; overflow: auto`；输入区固定在底部。
- 面板最小 280×220 时，状态条 + 消息 + 输入区仍要可用；输入框最大高度 88px，避免挤掉消息区。
- 停靠到顶部 / 底部时，宽度全宽、高度受 `panel.height` 控制；消息区不能把 footer 顶出容器。
- 文字必须可换行（`overflow-wrap: anywhere`），长路径 / 长 URL 不能撑破气泡。
- 输入框 placeholder、按钮 aria-label、消息 `aria-live` 不能省。

---

## 8. 已经踩过的坑（不要再犯）

| 现象 | 根因 | 正确做法 |
|---|---|---|
| 拖动/缩放“松手才变” | `liveX/liveY/liveWidth/liveHeight` 是普通 `let`，computed 不刷新 | 改成 `reactive({ x, y, width, height })`，所有几何 computed 读 `live.*` |
| 缩放时宽高突然跳到最小 | `dragBaseWidth/Height` 没在 `beginResize()` 初始化 | 每次缩放开始记录 `dragBaseLeft/Top/Width/Height` |
| 右侧吸附缩放方向反了 | 手柄仍在右下角，宽度向右长 | 右侧吸附把手柄移到左下角，宽度向左生长 |
| 缩放结束被右侧公式拉回 | `pointerup` 重新套右侧定位 | 只 emit 当前几何，不强行改 dock |
| 停靠后编辑区没让位 | 面板只 absolute 贴在边上 | 进入 `.workspace-row` / `.workspace-shell` 的真实 flex 布局 |
| 停靠边缘没法调整 | 只有浮层手柄，没有 splitter | 停靠态加 7px splitter + 常显 grip |
| 面板打开就抢前台 | 用了独立 BrowserWindow / focus | 只用窗口内 absolute 层；不调用 focus/show/alwaysOnTop |
| 折叠后位置漂移 | 折叠高度与宽度没有单独计算 | 折叠固定 44px 高，宽度 `min(280, panel.width)` |

---

## 9. 验收清单

### 容器

- [ ] 默认关闭；关闭后重启仍关闭。
- [ ] 拖动标题栏跟手，无回弹；拖动中 footer 尺寸不变、位置实时变化。
- [ ] 靠近左/右/上/下边缘 26px 出现对应虚线预览；松手停靠。
- [ ] 停靠后编辑区真实缩窄/变矮；左右停靠全高，上下停靠全宽。
- [ ] 停靠边缘 splitter 可拖动，宽/高实时变化，grip 常显。
- [ ] 从停靠拖离超过 80px 转悬浮；不因轻点掉出布局。
- [ ] 悬浮右下角手柄缩放跟手；右侧吸附时手柄在左下角、宽度向左生长。
- [ ] 缩放中 footer 尺寸标签同步；松手后不回弹。
- [ ] 折叠 44px，展开恢复原尺寸；停靠态无折叠按钮。
- [ ] 关闭/折叠/转悬浮按钮不会误触发拖动。
- [ ] 多面板叠放时点击哪个哪个在上；不抢系统焦点。

### AI 对话

- [ ] 面板打开后显示 AI 对话标题、状态条、消息流、输入区。
- [ ] 快捷提问只填入输入框；Enter 发送、Shift+Enter 换行；中文输入法组合期间不误发。
- [ ] 发送后用户消息立即出现，typing 出现，停止可中断，清空可复位。
- [ ] 消息超过容器高度时只在消息区滚动，输入区与 footer 固定。
- [ ] 窄面板 280px、矮面板 220px 下不溢出；长文件名/长 URL 不撑破。
- [ ] 关闭再打开，对话仍在（localStorage）；清空后重启为空。
- [ ] 预览回复明确说明模型未接入，不伪造摘要/事实。
- [ ] 悬浮、四边停靠、折叠、关闭后重新打开，对话内容与输入状态不异常。

### 验证方式

- 不使用可见窗口反复开关；用隐藏 / 离屏 `BrowserWindow` + mock preload 跑几何回归。
- 真实鼠标手感必须在用户可见窗口里最终验收；离屏只能证明 DOM 几何与事件逻辑。
- 打包前跑 `npm run typecheck` / `npm run build`；安装包构建前 PATH 前置 `C:\Windows\System32\WindowsPowerShell\v1.0`。

---

## 10. 多实例与后续扩展

- 数据结构已支持最多 4 个实例；当前 UI 只创建 `component-1`。
- 新增实例时必须：
  1. 生成唯一 `id`；
  2. 给每个实例独立 `open` / 几何 / dock 状态；
  3. AI 会话按 `panelId` 隔离，或明确共享策略；
  4. 同侧多个停靠面板要有稳定排序，不能互相覆盖；
  5. 设置归一化仍限制 4 个，避免无限增长。
- 若未来做“检索面板”或“预览面板”，复用 `FloatingPanel` 容器，只替换 `AiChatPane` 为对应内容组件；不要把停靠逻辑复制到内容组件里。

---

## 11. 文件地图

| 文件 | 职责 |
|---|---|
| `src/renderer/src/components/FloatingPanel.vue` | 容器几何、拖动、缩放、四边停靠、splitter、折叠/关闭/转悬浮 |
| `src/renderer/src/components/AiChatPane.vue` | AI 对话内容层、消息流、输入、预览回复、localStorage |
| `src/renderer/src/App.vue` | `.workspace-shell` / `.workspace-row`、四边停靠挂载、悬浮层挂载 |
| `src/renderer/src/assets/main.css` | 工作区布局的 `min-width/min-height` 约束 |
| `src/renderer/src/store.ts` | `floatingPanels`、乐观更新、focus 重排、设置同步 |
| `src/main/settingsStore.ts` | `normalizeFloatingPanels()`、设置持久化白名单 |
| `src/shared/types.ts` | `FloatingPanelState`、`AppSettings`、`SearchResultMode` |
| `src/shared/defaults.ts` | 默认面板、尺寸常量、默认设置 |

---

## 12. 设计决策记录

1. **为什么用窗口内 absolute，而不是独立窗口**：用户明确要求“显示层级始终与 MdPad 同一层级，不单独显示”；独立窗口会进任务栏、可能置顶、抢焦点。
2. **为什么停靠要进 flex 布局**：覆盖式贴边会挡住编辑内容；进布局才能“真实让位”。
3. **为什么拖动/缩放直接写 reactive，不做 rAF**：用户对“松手才变”极其敏感；即时写 DOM 的合成层开销可接受，延迟比性能更不可接受。
4. **为什么右侧吸附手柄换到左下角**：右侧宽度向左生长，手柄必须跟着生长方向，否则拖动方向与视觉方向相反。
5. **为什么缩放结束不改 dock**：用户可能只是调整当前吸附侧的尺寸，强行改回右侧会“跳一下”。
6. **为什么 AI 先做界面不接模型**：先把输入、消息流、停止、清空、持久化、窄面板布局做对；模型接入是独立适配层，不能混在 UI 里假装完成。
