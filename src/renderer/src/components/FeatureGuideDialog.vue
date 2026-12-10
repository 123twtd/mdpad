<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from './AppIcon.vue'

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit('update:modelValue', value)
})

const openableFormats = [
  '.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.xml', '.svg',
  '.html', '.htm', '.css', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx',
  '.py', '.log', '.ini', '.cfg', '.conf', '.csv', '.sh', '.bat', '.ps1',
  '.sql', '.toml', '.properties'
]

const renderFeatures = [
  '标题、段落、列表、引用、分隔线、链接',
  'GFM 表格、任务列表、删除线、自动链接',
  '围栏代码块与语法高亮',
  '行内公式与独立公式（KaTeX）',
  '相对路径图片、远程图片、内嵌图片',
  '图片查看器：前后切换、滚轮缩放、裁剪与写入缩放图（结果落盘到文档同目录 assets/）',
  'AI 项目与对话：项目可挂多个目录，也可不挂目录（使用默认工作区）；项目下可建多个对话，无项目时固定一条“主对话”，历史存应用数据目录',
  '==高亮== 等扩展标记',
  '单行进度/周期组件（:::progress）',
  '完整阶段进度：单行当前阶段 + 全部阶段表'
]

const createFeatures = [
  '新建 Markdown 文档（默认 .md）',
  '另存为 Markdown / 纯文本等文本文件',
  '导出单文件 Markdown',
  '导出带图片与资源的 ZIP 资料包',
  '导出独立 HTML'
]

const workspaceParts = [
  {
    icon: 'panel-left',
    title: '左侧栏',
    body: '历史记录、分类树、未分类三个入口。分类和未分类共用一个滚动面，可分别收起；底部显示当前文件已归入哪个分类。'
  },
  {
    icon: 'columns',
    title: '标签与工具栏',
    body: '多标签打开文件；工具栏切换编辑、预览、分栏，并提供保存、加入分类、导出、更多操作和设置入口。'
  },
  {
    icon: 'pencil',
    title: '编辑区',
    body: 'CodeMirror 编辑器，支持语法高亮、行号、自动换行、字号与字体设置、查找替换和撤销重做。'
  },
  {
    icon: 'eye',
    title: '预览区',
    body: 'Markdown 按规则实时渲染；HTML 进入沙箱预览并默认执行页面脚本，可在预览栏取消「执行脚本」只看静态内容。任务复选框可直接点击并回写原文；顶部可复制全文，代码块可单独复制。'
  }
] as const

const interactionGroups = [
  {
    title: '打开与保存',
    items: [
      '通过“打开文件”、拖拽文件到窗口、或系统“打开方式”打开文档。',
      '打开后自动进入历史记录；文件不存在时会在分类里标记“已失效”。',
      'Ctrl+S 保存；未保存的标签带修改标记，关闭前会提示。',
      '自动保存可在设置中开启，并调整延迟。'
    ]
  },
  {
    title: '分类与搜索',
    items: [
      '分类只保存文件路径引用，不移动、不复制、不改写原文件。',
      '历史记录只记录打开过的文件；删除历史记录不删除文件，也不会把文件移出分类。',
      '删除分类只删除分类节点和路径引用，不删除磁盘文件，也不影响历史记录。',
      '同一文件只保留一个分类归属；拖到新分类时会从旧分类移除。',
      '分类可无限嵌套；箭头展开/收起当前分类，标题右侧按钮收起整个分类面板。',
      '“加入分类”打开可搜索选择器；分类行右侧的 + 把当前文件直接加入该分类。',
      '分类可拖动排序，也可直接拖到其他分类中间成为其子分类，或拖到“分类”标题栏移到根目录；跨层级移动会连同子分类和文件一起带走。',
      '目标层级已有同名分类时会拒绝移动并提示，不会产生两个同名分类。',
      '分类内的文件也可拖动调整先后，顺序会随分类一起保存。',
      '标签可拖动排序，也可用 Alt+← / Alt+→ 或右键菜单左右移动；顺序会随会话恢复。',
      '标签栏不再显示横向滚动条；鼠标滚轮或触控板横向滑动可直接左右滚动标签。',
      '搜索结果是过滤视图，不参与拖动排序；清除搜索后再调整。',
      '分类搜索只匹配分类名和文件名，不把完整磁盘路径当命中文本；结果会标注“分类/文件”并显示父级分类。',
      '未分类区展示历史中尚未归入任何分类的文件，可单独收起。'
    ]
  },
  {
    title: '编辑、预览与分栏',
    items: [
      '编辑、预览、分栏三种视图；Ctrl+1 / Ctrl+2 / Ctrl+3 快速切换。',
      '分栏支持左右、上下两种方向；工具栏的“交换”可切换编辑区与预览区谁在前。',
      '分栏两侧使用同一页眉高度与页边距，中间分隔条只占一条细线，不压正文。',
      '拖动中间分隔条调整比例，方向键也可微调。',
      '预览中的 GFM 任务复选框可点击，状态会同步写回 Markdown 原文。',
      '在 Markdown 中写 :::progress 配置块，可生成一条进度状态行：距目标还有多少、已经坚持多少、到达某阶段完成百分比；mode 可选 auto / countdown / streak / percent / stages。',
      '进度字段均为可选：title、start、target、done、total、unit、mode、stage、note、period、autoDate、last、currentStage、stages。period 支持 day / week / month；start: auto 或 autoDate: true 使用当天日期。',
      '周期任务右侧复选框代表本周期完成，勾选会把 done 加一并写入 last；次数任务用 +1 累加；阶段任务用“下一阶段”推进，阶段表会同步标出当前行。',
      '预览顶部“复制全文”复制 Markdown 原文；每个代码块悬停出现“复制”，复制代码文本。'
    ]
  },
  {
    title: 'AI 对话',
    items: [
      '“更多 → AI 对话”打开窗口内已有的对话面板：一条消息就是一次内核运行，多轮都留在同一个面板里。',
      '左侧栏“AI 对话”区按项目 / 对话树管理：项目可挂多个真实目录，项目下可建多个对话；不建项目时使用固定“主对话”，不可改名、删除或归档。',
      '对话项右键可打开、重命名、复制标题或删除；任务运行中会禁用改名与删除，避免事件写进错误对话。',
      '模型与内核统一在“设置 → AI”：默认 DeepSeek，可换厂商、拉取模型列表；发行版内置内核与 Python 运行时，留空即可运行。',
      '对话顶部的权限 chip 直接切只读 / 每次确认 / 工作区可写 / 项目内可写 / 跨项目授权 / 完全访问，立即写入配置，下一次运行按内核 work-mode 生效。',
      '工具调用先出“运行中”卡，完成后原地更新耗时、参数与输出；最终答案、步数、耗时、token 与缓存命中率共用一条消息。',
      '阶段、计划与并行子任务折叠在气泡上方；停止写 cancel，最终答案、步数与耗时落在同一条对话里。'
    ]
  },
  {
    title: '外观、布局、设置与帮助',
    items: [
      '设置内提供浅色与深色多套主题；外观只显示当前明暗模式的 6 套，切换后立即生效并保存。',
      '设置页有独立品牌页眉、导航卡与内容区，浅色纸张主题下也保持清楚的分层与对比。',
      '设置窗固定高度并垂直居中，切换分组不上下跳；内容超出时只滚动右侧内容区。',
      '外观、布局分开：侧栏显示、模块顺序与宽度在“布局”，字号、字体、行号等在“编辑器”。',
      '可调整字号、字体、行号、自动换行、启动动画、历史条数等。',
      'F1 查看快捷键，F2 查看语法说明（基础 Markdown 与 MdPad 特殊语法分组）。',
      '“更多 → 功能导引”可重新打开首次/更新导引；本页可从设置 → 关于再次打开。'
    ]
  }
]
</script>

<template>
  <el-dialog
    v-model="visible"
    class="feature-guide-dialog"
    width="860px"
    top="5vh"
    :close-on-click-modal="false"
    destroy-on-close
  >
    <template #header>
      <div class="guide-head">
        <span class="guide-logo">
          <AppIcon name="markdown" :size="22" :stroke-width="1.5" />
        </span>
        <div class="guide-head-copy">
          <strong>MdPad 功能说明</strong>
          <span>这份页面讲“有什么可以用、怎么用”，不讲实现原理</span>
        </div>
      </div>
    </template>

    <div class="guide-body">
      <section class="guide-hero">
        <div>
          <span class="guide-eyebrow">总览</span>
          <h3>一个本地优先的 Markdown 工作台</h3>
          <p>
            MdPad 把“打开文档、整理分类、编辑、预览、导出”放在同一个窗口里。
            文档始终留在你的磁盘上；分类只是路径引用，应用不接管、不上传你的文件。
          </p>
        </div>
        <div class="guide-stats">
          <span><strong>3</strong> 种视图</span>
          <span><strong>29</strong> 种可打开扩展名</span>
          <span><strong>16</strong> 套主题</span>
        </div>
      </section>

      <section class="guide-section">
        <div class="guide-section-head">
          <span class="guide-index">01</span>
          <div>
            <h4>文件能力</h4>
            <p>能打开什么、能渲染什么、能创建什么。</p>
          </div>
        </div>
        <div class="guide-file-grid">
          <article class="guide-file-card">
            <div class="guide-file-title">
              <AppIcon name="folder-open" :size="15" />
              <strong>支持打开</strong>
              <span>文本与代码文件</span>
            </div>
            <p>通过打开对话框、拖拽或系统关联打开。非 Markdown 文件按纯文本编辑。</p>
            <div class="format-chips">
              <code v-for="format in openableFormats" :key="format">{{ format }}</code>
            </div>
          </article>
          <article class="guide-file-card">
            <div class="guide-file-title">
              <AppIcon name="eye" :size="15" />
              <strong>支持渲染</strong>
              <span>Markdown + HTML 预览</span>
            </div>
            <p>Markdown 进入渲染预览；HTML 文件进入沙箱预览并默认执行页面脚本，需要只看静态内容时可在预览栏取消「执行脚本」；其他格式按代码或纯文本显示。</p>
            <ul class="guide-list compact">
              <li v-for="item in renderFeatures" :key="item">{{ item }}</li>
            </ul>
          </article>
          <article class="guide-file-card">
            <div class="guide-file-title">
              <AppIcon name="plus" :size="15" />
              <strong>支持创建</strong>
              <span>新文档与导出</span>
            </div>
            <p>新建文档默认是 Markdown；也可以另存为其他文本扩展名。</p>
            <ul class="guide-list compact">
              <li v-for="item in createFeatures" :key="item">{{ item }}</li>
            </ul>
          </article>
        </div>
      </section>

      <section class="guide-section">
        <div class="guide-section-head">
          <span class="guide-index">02</span>
          <div>
            <h4>工作区结构</h4>
            <p>窗口里每一块负责什么。</p>
          </div>
        </div>
        <div class="guide-part-grid">
          <article v-for="part in workspaceParts" :key="part.title" class="guide-part-card">
            <div class="guide-part-head">
              <span class="guide-part-icon"><AppIcon :name="part.icon" :size="14" /></span>
              <strong>{{ part.title }}</strong>
            </div>
            <p>{{ part.body }}</p>
          </article>
        </div>
      </section>

      <section class="guide-section">
        <div class="guide-section-head">
          <span class="guide-index">03</span>
          <div>
            <h4>功能体系与交互细节</h4>
            <p>按使用路径组织的操作说明。</p>
          </div>
        </div>
        <div class="guide-interaction-grid">
          <article v-for="group in interactionGroups" :key="group.title" class="guide-interaction-card">
            <h5>{{ group.title }}</h5>
            <ul class="guide-list">
              <li v-for="item in group.items" :key="item">{{ item }}</li>
            </ul>
          </article>
        </div>
      </section>

      <section class="guide-section guide-section-last">
        <div class="guide-section-head">
          <span class="guide-index">04</span>
          <div>
            <h4>边界说明</h4>
            <p>哪些是本地能力，哪些不做。</p>
          </div>
        </div>
        <ul class="guide-list guide-boundary-list">
          <li>不提供云同步、账号体系或多人协作；文档和分类数据保存在本机。</li>
          <li>HTML 预览运行在 sandbox iframe 中：默认执行页面脚本，可在预览栏取消「执行脚本」只看静态内容；不提供浏览器扩展、下载或跨域权限。</li>
          <li>分类引用不会复制文件；原文件被移动或删除后，分类里会显示“已失效”。</li>
          <li>导出 ZIP 只收集 Markdown 引用到的本地图片与资源；远程链接保持原样。</li>
        </ul>
      </section>
    </div>

    <template #footer>
      <div class="guide-footer">
        <span class="guide-footer-hint">随时可从 设置 → 关于 → 功能说明 重新打开</span>
        <el-button type="primary" @click="visible = false">知道了</el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.guide-head {
  display: flex;
  align-items: center;
  gap: 11px;
  padding-right: 20px;
}

.guide-logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 10px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  flex-shrink: 0;
}

.guide-head-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.guide-head-copy strong {
  font-size: 16px;
  color: var(--el-text-color-primary);
}

.guide-head-copy span {
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
}

.guide-body {
  max-height: 72vh;
  overflow-y: auto;
  padding-right: 6px;
  scrollbar-gutter: stable;
}

.guide-hero {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  padding: 14px 16px;
  border: 1px solid var(--el-border-color-extra-light);
  border-radius: 8px;
  background:
    linear-gradient(135deg, var(--el-color-primary-light-9), transparent 62%),
    var(--el-fill-color-blank);
}

.guide-eyebrow {
  display: inline-block;
  margin-bottom: 5px;
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--el-color-primary);
  text-transform: uppercase;
}

.guide-hero h3 {
  margin: 0 0 6px;
  font-size: 17px;
  color: var(--el-text-color-primary);
}

.guide-hero p {
  max-width: 560px;
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-regular);
}

.guide-stats {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 7px;
  flex-shrink: 0;
}

.guide-stats span {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 5px 8px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  font-size: 10.5px;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-blank);
}

.guide-stats strong {
  font-size: 14px;
  color: var(--el-text-color-primary);
  font-variant-numeric: tabular-nums;
}

.guide-section {
  margin-top: 18px;
  padding-top: 15px;
  border-top: 1px solid var(--el-border-color-extra-light);
}

.guide-section-last {
  padding-bottom: 4px;
}

.guide-section-head {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin-bottom: 10px;
}

.guide-index {
  min-width: 22px;
  padding-top: 2px;
  font-size: 10px;
  color: var(--el-text-color-placeholder);
  font-variant-numeric: tabular-nums;
}

.guide-section-head h4 {
  margin: 0 0 2px;
  font-size: 14px;
  color: var(--el-text-color-primary);
}

.guide-section-head p {
  margin: 0;
  font-size: 11px;
  color: var(--el-text-color-secondary);
}

.guide-file-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 9px;
}

.guide-file-card,
.guide-part-card,
.guide-interaction-card {
  min-width: 0;
  padding: 11px 12px;
  border: 1px solid var(--el-border-color-extra-light);
  border-radius: 6px;
  background: var(--el-fill-color-blank);
}

.guide-file-title,
.guide-part-head {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--el-text-color-primary);
}

.guide-file-title span {
  margin-left: auto;
  font-size: 9.5px;
  color: var(--el-text-color-placeholder);
}

.guide-file-card p,
.guide-part-card p {
  margin: 7px 0;
  font-size: 11px;
  line-height: 1.65;
  color: var(--el-text-color-regular);
}

.format-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 3px;
}

.format-chips code {
  padding: 1px 4px;
  border-radius: 3px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
  font-size: 9.5px;
  line-height: 1.5;
}

.guide-list {
  margin: 0;
  padding-left: 15px;
  color: var(--el-text-color-regular);
  font-size: 11px;
  line-height: 1.7;
}

.guide-list li {
  margin-bottom: 2px;
}

.guide-list.compact {
  padding-left: 14px;
  font-size: 10.5px;
  line-height: 1.6;
}

.guide-part-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.guide-part-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 5px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-secondary);
}

.guide-interaction-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.guide-interaction-card h5 {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--el-text-color-primary);
}

.guide-boundary-list {
  padding: 10px 12px 10px 28px;
  border: 1px dashed var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
}

.guide-footer {
  display: flex;
  align-items: center;
  gap: 12px;
}

.guide-footer-hint {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  font-size: 10.5px;
  color: var(--el-text-color-placeholder);
  line-height: 1.5;
}

@media (max-width: 760px) {
  .guide-file-grid,
  .guide-part-grid,
  .guide-interaction-grid {
    grid-template-columns: 1fr;
  }

  .guide-hero {
    align-items: flex-start;
    flex-direction: column;
  }

  .guide-stats {
    justify-content: flex-start;
  }
}
</style>
