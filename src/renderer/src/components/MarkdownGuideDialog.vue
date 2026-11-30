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

interface GuideGroup {
  title: string
  note: string
  sections: GuideSection[]
}

const BT = '`'
const FENCE = BT + BT + BT

const GROUPS: GuideGroup[] = [
  {
    title: '基础 Markdown 语法',
    note: '通用 Markdown 写法；大多数 Markdown 编辑器都支持。',
    sections: [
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
          { syntax: '1. 第一项\n2. 第二项', desc: '有序列表；预览按你写的数字显示' },
          {
            syntax: '1. 第一项\n\n1. 重新开始',
            desc: '空行后重新写 1. 就从 1 重新计数',
            effect: '不会强制接着上一组编号；写 0. 也可以从 0 开始'
          },
          {
            syntax: '- 一级\n\t- 二级',
            desc: '子项用行首 Tab 缩进',
            effect: 'Tab 会按设置里的“缩进宽度”展开；2 / 4 / 8 只改变缩进列宽'
          }
        ]
      },
      {
        title: '缩进',
        rows: [
          {
            syntax: '  首行缩进',
            desc: '段首 1–3 个空格 = 只缩进第一行',
            effect: '每 2 个空格约 1em；适合中文段落的首行缩进'
          },
          {
            syntax: '    整段缩进',
            desc: '段首 4 个及以上空格 = 整段左移',
            effect: '段落每一行都会向右缩进；用于引文、旁注或整体降级'
          },
          {
            syntax: '正文中间\tTab',
            desc: '行中 / 行尾 Tab 只插入空格',
            effect: '不会把整行推到右边；行首 Tab 才是缩进'
          }
        ]
      },
      {
        title: '引用 / 分隔线',
        rows: [
          { syntax: '> 引用内容', desc: '块引用（> 后加空格）' },
          {
            syntax: '> 引用内容\n    > 缩进后的引用',
            desc: '缩进引用（行首 Tab 或 4 个空格）',
            effect: '缩进后写 > 会渲染为内层引用，视觉上向右缩进；连续引用行会合并到同一引用块'
          },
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
      }
    ]
  },
  {
    title: 'MdPad 特殊语法',
    note: '这些写法依赖 MdPad 的渲染与交互能力，不是所有 Markdown 编辑器都支持。',
    sections: [
      {
        title: '高亮与任务',
        rows: [
          { syntax: '==高亮==', desc: '高亮标记（内容需紧贴 ==，两侧不能是空格）' },
          {
            syntax: '- [x] 已完成\n- [ ] 待办',
            desc: '任务列表；预览中可直接勾选并回写源码'
          }
        ]
      },
      {
        title: '进度 / 周期任务',
        rows: [
          {
            syntax: ':::progress\ntitle: 2027 考研\ntarget: 2026-12-20\ntotal: 354\nmode: auto\n:::',
            desc: '在预览中显示一条日期进度',
            effect: 'mode: auto 自动选口径；countdown 显示“距离目标还有多少天”，streak 显示“已经坚持多少天”，percent 显示“到达阶段，完成百分之几”'
          },
          {
            syntax: ':::progress\ntitle: 每日背单词\nmode: streak\nperiod: day\nstart: auto\ndone: 0\ntotal: 30\nunit: 天\n:::',
            desc: '周期打卡：右侧复选框表示本周期是否完成',
            effect: 'period 可为 day / week / month；start: auto 或 autoDate: true 用当天日期；勾选会把 done 加一，并把 last 写成当前周期'
          },
          {
            syntax: ':::progress\ntitle: 复试准备\nmode: stages\nstage: 初试\nstages:\n- 初试 | 2026-12-20 | 初试结束，等成绩\n- 复试 | 2027-03-01 | 准备材料\n- 录取 | 2027-04-01 | 等通知\n:::',
            desc: '阶段递进：当前阶段保留一行，下面附全部阶段表',
            effect: '表格列为阶段 / 目标 / 状态 / 说明；点“下一阶段”会把 stage 写回下一阶段名'
          },
          {
            syntax: ':::progress\ntitle: 英语真题\ndone: 4\ntotal: 20\nunit: 次\nmode: streak\n:::',
            desc: '按次数累计的周期任务',
            effect: 'unit 可写 天 / 次；done 为已完成，total 为总量；次数任务右侧提供 +1 快捷操作'
          }
        ]
      },
      {
        title: '数学公式',
        rows: [
          { syntax: '行内公式：$E = mc^2$', desc: '行内公式', effect: '用 KaTeX 渲染' },
          { syntax: '$$\n\\int_0^1 x^2 dx\n$$', desc: '块级公式', effect: '独占一段，前后留空行更稳妥' },
          { syntax: '\\[ I_D=\\frac{1}{2}\\mu_n C_{ox}\\frac{W}{L}(V_{GS}-V_{TH})^2 \\]', desc: 'LaTeX 原生块级定界符', effect: '兼容 \\[…\\]，自动按块级公式渲染' },
          { syntax: '\\(g_m=\\frac{\\partial I_D}{\\partial V_{GS}}\\)', desc: 'LaTeX 原生行内定界符', effect: '兼容 \\(…\\)，自动按行内公式渲染' },
          { syntax: '```math\n\\frac{a}{b}\n```', desc: 'math 代码块', effect: '适合较长的公式' }
        ]
      }
    ]
  }
]
</script>

<template>
  <el-dialog v-model="visible" title="语法说明" width="680px" top="6vh">
    <div class="guide-body">
      <div class="guide-tip">
        <span>写的时候用 <b>Ctrl+3</b> 分栏模式，左边写源码、右边实时看效果。下面按“基础 Markdown”和“MdPad 特殊语法”分组。</span>
      </div>
      <div v-for="group in GROUPS" :key="group.title" class="guide-group">
        <div class="guide-group-head">
          <h2>{{ group.title }}</h2>
          <p>{{ group.note }}</p>
        </div>
        <section v-for="sec in group.sections" :key="sec.title" class="guide-section">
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

.guide-group {
  margin-top: 18px;
}

.guide-group-head {
  padding: 10px 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
  background: var(--el-fill-color-lighter);
  margin-bottom: 4px;
}

.guide-group-head h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  letter-spacing: 0.02em;
}

.guide-group-head p {
  margin: 4px 0 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--el-text-color-secondary);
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
