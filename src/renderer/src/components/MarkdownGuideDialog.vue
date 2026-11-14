<script setup lang="ts">
import { computed } from 'vue'

/**
 * Markdown 语法指南：分组速查（F2 / 标题栏 ? 按钮）。
 * 静态速查表而非实时渲染——重点让用户看清"源码长什么样"，
 * 尤其是代码块围栏字符（反引号）与引号的区别，这是最常见的误输入。
 */

const props = defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

interface GuideRow {
  /** 语法源码示例（等宽展示） */
  syntax: string
  /** 说明 */
  desc: string
  /** 可选：效果提示（补充说明渲染结果） */
  effect?: string
}

interface GuideSection {
  title: string
  rows: GuideRow[]
}

const BT = '`'
const FENCE = BT + BT + BT

const SECTIONS: GuideSection[] = [
  {
    title: '标题（# 后需要空格）',
    rows: [
      { syntax: '# 一级标题', desc: '一级标题（最大）' },
      { syntax: '## 二级标题', desc: '二级标题，### 到 ####~###### 依次变小' }
    ]
  },
  {
    title: '文字样式',
    rows: [
      { syntax: '**粗体**', desc: '粗体', effect: '也可用快捷键 Ctrl+B' },
      { syntax: '*斜体*', desc: '斜体', effect: '也可用快捷键 Ctrl+I' },
      { syntax: '~~删除线~~', desc: '删除线' },
      { syntax: '==高亮==', desc: '黄色高亮（内容需紧贴 ==，两侧不能是空格）' },
      { syntax: `${BT}行内代码${BT}`, desc: '行内代码（反引号包裹）' }
    ]
  },
  {
    title: '代码块（围栏是反引号，不是引号）',
    rows: [
      {
        syntax: `${FENCE}\n代码块内容\n${FENCE}`,
        desc: '整段代码块',
        effect: '反引号 ` 在键盘左上角 Esc 下方，需切换到英文输入法输入；三个双引号 """ 是引号，不会生效'
      },
      {
        syntax: `${FENCE}js\nconst a = 1\n${FENCE}`,
        desc: '指定语言可获得语法高亮',
        effect: '语言写在首个围栏后面，如 js / python / json / html'
      },
      {
        syntax: '~~~\n代码块内容\n~~~',
        desc: '波浪线 ~~~ 也可以作为围栏'
      }
    ]
  },
  {
    title: '列表',
    rows: [
      { syntax: '- 项目一\n- 项目二', desc: '无序列表（- 后加空格）' },
      { syntax: '1. 第一项\n2. 第二项', desc: '有序列表' },
      { syntax: '- [x] 已完成\n- [ ] 待办', desc: '任务列表（预览中显示为复选框，勾选需修改源码）' },
      { syntax: '- 一级\n  - 二级', desc: '嵌套列表（子项缩进两个空格）' }
    ]
  },
  {
    title: '引用 / 分隔线',
    rows: [
      { syntax: '> 引用内容', desc: '块引用（> 后加空格）' },
      { syntax: '---', desc: '分隔线（单独一行，前后留空行更稳妥）' }
    ]
  },
  {
    title: '链接与图片',
    rows: [
      { syntax: '[链接文字](https://example.com)', desc: '超链接', effect: 'Ctrl+K 可快速插入并选中网址' },
      {
        syntax: '![图片描述](图片地址)',
        desc: '图片',
        effect: '截图直接 Ctrl+V 或拖入窗口，会自动以 Base64 内嵌，单文件即可携带'
      }
    ]
  },
  {
    title: '表格',
    rows: [
      {
        syntax: '| 姓名 | 数量 |\n| --- | --- |\n| 苹果 | 3 |',
        desc: '三段式：表头、分隔行、内容行',
        effect: '第二行的 --- 至少三个，列与列用 | 分隔'
      }
    ]
  },
  {
    title: '数学公式',
    rows: [
      { syntax: '行内公式：$E = mc^2$', desc: '行内公式', effect: '用 KaTeX 渲染' },
      { syntax: '$$\n\\int_0^1 x^2 dx\n$$', desc: '块级公式', effect: '独占一段，前后留空行更稳妥' },
      { syntax: '```math\n\\frac{a}{b}\n```', desc: 'math 代码块', effect: '适合较长的公式' }
    ]
  }
]
</script>

<template>
  <el-dialog v-model="visible" title="Markdown 语法指南" width="640px" top="6vh">
    <div class="guide-body">
      <div class="guide-tip">
        <span>写的时候用 <b>Ctrl+3</b> 分栏模式，左边写源码、右边实时看效果。</span>
      </div>
      <section v-for="sec in SECTIONS" :key="sec.title" class="guide-section">
        <h3>{{ sec.title }}</h3>
        <div v-for="(row, i) in sec.rows" :key="i" class="guide-row">
          <pre class="guide-syntax">{{ row.syntax }}</pre>
          <div class="guide-desc">
            <p>{{ row.desc }}</p>
            <p v-if="row.effect" class="guide-effect">{{ row.effect }}</p>
          </div>
        </div>
      </section>
    </div>
    <template #footer>
      <el-button @click="visible = false">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.guide-body {
  max-height: 62vh;
  overflow-y: auto;
  padding-right: 4px;
}

.guide-tip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  background: var(--el-color-primary-light-9);
  border-radius: 4px;
  padding: 8px 12px;
  margin-bottom: 12px;
}

.guide-section h3 {
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  margin: 14px 0 8px;
}

.guide-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 6px 0;
}

.guide-row + .guide-row {
  border-top: 1px dashed var(--el-border-color-extra-light);
}

.guide-syntax {
  flex: 0 0 45%;
  margin: 0;
  padding: 6px 10px;
  font-family: 'Cascadia Code', 'Consolas', monospace;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--el-fill-color-light);
  border-radius: 4px;
  color: var(--el-text-color-primary);
}

.guide-desc {
  flex: 1;
  min-width: 0;
  padding-top: 4px;
}

.guide-desc p {
  margin: 0;
  font-size: 12.5px;
  color: var(--el-text-color-regular);
  line-height: 1.55;
}

.guide-desc .guide-effect {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--el-text-color-secondary);
}
</style>
