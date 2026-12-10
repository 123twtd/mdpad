# MdPad 1.7.41 变更与机制说明

> 适用版本：`1.7.41`（已打包并安装到 `F:\Apps\MdPad`）  
> 记录时间：2026-12-06  
> 用途：把本轮六项问题清单化，并给出可查阅的主结论与过程大纲。

## 0. 一句话结论

1.7.41 已完成四项交付：完成态思考收口、标准 unified diff、压缩摘要可回看、安装版验证。Pi worker 与记忆机制不是新功能，本轮只做事实澄清。

## 1. 六项清单

| # | 你的问题 | 结论 | 状态 |
|---|---|---|---|
| 1 | 清单化 | 本文档即清单；代码、测试、安装结果都在第 7 节 | 已交付 |
| 2 | 压缩过程？总结主加大纲次 | 规则摘要，不调用模型；摘要已能在执行轨迹里展开查看 | 已交付 |
| 3 | Pi worker 是什么；与子智能体、专家的关系 | Pi worker 是外部 CLI 工人，不是第二大脑；专家是配置，子智能体是运行时 | 已说明 |
| 4 | 完成后仍显示“正在思考”且全部展开 | 旧版只收口工具、不收口思考；设置项也只管外层轨迹 | 已修复并安装验证 |
| 5 | diff 不够规范 | 改为标准 `@@` 头 + 3 行上下文 + 并排/统一双视图 | 已修复并截图验证 |
| 6 | 记忆结构、实现、记忆注入、是否进系统提示词 | 两层记忆；画像进 `host_state`，检索进当前任务文本；都不进 system prompt | 已说明 |

## 2. 上下文压缩

### 2.1 主结论

压缩不是“再叫一个模型总结”，而是**用规则从已有消息里抽取事实**，把更早的回合替换成一份固定结构的摘要。这样不会在压缩时编造新事实，完整原文也仍然留在会话 JSONL 里。

### 2.2 过程大纲

1. **触发**：每次模型请求前估算消息 token；超过上下文预算的 80% 才压缩。当前默认预算 `64k`，阈值约 `51.2k`。
2. **切段**：保留头部（system、环境、技能说明等稳定前缀）和尾部（最近约 30% token 的回合）；只处理中间 body。
3. **保护**：少于 3 个 unit 不压；可压缩 unit 少于 2 个也不压，避免摘要比原文更长。
4. **摘要**：`RuleSummarizer` 从消息与工具结果中抽取，固定五个小节：目标 / 进展 / 决策 / 未决 / 涉及文件。
5. **替换**：摘要作为一条 user 消息（前缀 `[此前对话的压缩摘要]`）替换 body；head 与 tail 尽量保持逐字节稳定。
6. **留痕**：完整原文仍在 `sessions/*.jsonl`，可回放、可分支；压缩动作本身也写入会话与 trace。
7. **可回看**：1.7.41 起 `compaction` 事件附带摘要正文，AI 执行轨迹里的“上下文已压缩”可展开查看，不再只有 token 数字。

### 2.3 参数与边界

- 上下文预算：`maxContextTokens`，默认 `64000`，设置可改。
- 触发阈值：`max_tokens * (1 - reserve_ratio)`，`reserve_ratio=0.2`。
- 保留比例：`keep_ratio=0.3`；另有最近 3 个完整回合的裁剪兜底。
- 摘要器：`RuleSummarizer`，不调用模型；需要更强摘要时可替换为 `LLMSummarizer`，但那时应把摘要当输入审阅。
- UI 展示：摘要最多带 1200 字符，避免一条活动块过长；完整摘要仍在 session 文件里。

## 3. Pi worker、子智能体、专家

### 3.1 关系图

```text
主智能体（MdPad 内核 AgentLoop）
  └─ delegate_task(role=...)
       ├─ 内置子智能体：独立 AgentLoop、独立上下文、受允许工具集约束
       ├─ 专家（team member, runner=builtin）：按角色提示词/工具/技能/模型配置，派发后就是内置子智能体
       └─ Pi worker（team member, runner=cli）：启动外部 `pi --print {task}` 子进程，只拿 brief，不回传内核上下文
```

### 3.2 三者定义

- **专家**：用户在“智能体团队”里配置的角色卡。它有 `role`、提示词、允许工具/技能/模型。它是配置，不是运行中的实例。
- **子智能体**：`delegate_task` 真正派生出来的 child session。它有独立上下文、工具白名单、步数与深度限制；默认最大深度 1、最大并行宽度 3，可在设置中放宽。
- **Pi worker**：一种特殊团队成员，`runner='cli'`。它不创建内核子会话，而是用 `subprocess` 启动本机 Pi CLI，传入自包含任务 brief，收集 stdout/stderr，最多回传 12000 字符；超时默认 300 秒。它只算 1 步，不是第二个大脑。

### 3.3 自动注入条件

代码模式下，同时满足以下条件才会自动准备 `pi-worker`：

1. 当前任务被判定为 `code`；
2. `piAutoRoute` 未被关闭；
3. 团队里还没有启用的 `pi-worker`；
4. 本机 PATH 上能找到 `pi`。

它只是“可选工人”。主智能体仍然通过 `delegate_task` 决定是否派发；没有派发就不会运行。

## 4. “正在思考”为什么残留

### 4.1 根因

旧版 `aiChatSession.ts` 里：

- `reasoning_delta` 会创建 `status: 'running'` 的思考项；
- `model_response` / `model_delta` 通常会把最后一条置为 `ok`；
- 但 `result`、`run_end`、`run_cancelled`、`error`、内核退出只调用 `closeRunningTools()`，**没有收口 reasoning**。

于是历史记录里会留下 `status='running'` 的思考项。UI 内层 `<details>` 的条件是：

```text
defaultExpanded || item.status === 'running'
```

只要历史里残留 running，就会永久显示“正在思考…”并自动展开。外层设置 `aiActivityDefaultExpanded=false` 只控制外层执行轨迹，管不到内层思考，所以你会觉得“我明明关了默认展开”。

### 4.2 修复

- 新增 `closeRunningReasoning(turn, status)`，在 `result` / `run_end` / `run_cancelled` / `error` / `handleExit` 中把仍在 running 的思考置为 `ok` / `error` / `stopped`。
- `captureReasoning()` 创建的思考直接 `status: 'ok'`；`tool_call` 到来时先把上一条 running 思考收口。
- 新增 `isLiveReasoning()`：只有“本轮仍 running、且是当前最后一条思考”才显示“正在思考…”并展开。
- 其他思考显示“思考过程 / 思考中断 / 思考已停止”。
- 执行轨迹的 key 加入 `turn.status`，任务完成时强制重建，运行中展开的轨迹会按设置重新折叠。
- 工具卡、委派卡的展开条件也改为 `turn.status === 'running' && item.status === 'running'`，不再被历史残留状态带偏。

### 4.3 验证

专项探针 `tests/ui-1.7.41-thinking-trace.mjs`：

- 3 条历史思考全部为 running；
- 完成态外层轨迹默认不展开；
- 展开后 3 条标签均为“思考过程”，`正在思考` 数量为 0；
- 3 条内层思考全部 `open=false`。

开发构建与安装版各跑一次，均通过。

## 5. diff 规范化

### 5.1 旧问题

旧弹层把每个 hunk 的“全部旧行”和“全部新行”分两列整块铺开：

- 没有 `@@ -a,b +c,d @@` hunk 头；
- 没有上下文行；
- 删除行与新增行没有逐行配对；
- 行号与 +/- 语义不完整。

### 5.2 新实现

`src/shared/diffHunks.ts`：

- `DiffHunk` 增加 `oldStart`；
- 新增 `buildDiffDisplay(before, after, contextLines=3)`；
- 生成标准 `@@ -oldStart,oldCount +newStart,newCount @@`；
- 每个 hunk 带 3 行上下文；
- 同时生成并排行（splitRows）与统一行（unifiedLines）。

`DiffCompareDialog.vue`：

- 顶部「并排 / 统一」切换；
- 并排视图逐行配对，左侧删除、右侧新增，上下文两侧同号；
- 统一视图显示 `@@` 头、双行号、+/- 行；
- 新增「复制 unified」；
- 保留旧的兼容类，避免破坏既有审查探针。

没有引入第三方 diff 库；按 unified diff 规范实现，原因是现有 hunk 已经带审查状态，直接复用比套一个库更可控。

### 5.3 验证

`tests/ui-1.7.38-review-tabs.mjs` 重新跑通：

- 3 个 hunk；
- 旧行 3 条、新行 2 条；
- 并排视图与统一视图都有删除/新增行；
- 截图：`tests/.artifacts/1.7.38-review-tabs/10-diff-compare.png`、`10b-diff-unified.png`。

## 6. 记忆结构

### 6.1 两层结构

**宿主侧（MdPad 主进程）**

- 全局：`<userData>/agent-kernel/memory/global/profile.md`、`inbox/*.md`；
- 项目：`<userData>/agent-kernel/memory/projects/<projectId>/profile.md`、`inbox/*.md`；
- `profile.md`：给人看、也给模型看的长期画像；
- `inbox/*.md`：每次有效任务结束后的溯源草稿，带 front-matter 与结构化大纲；
- `.distill-state.json`：记录上次提炼时间与条数，避免重复沉淀。

**内核侧（agent-kernel）**

- `sessions/*.jsonl`：append-only 机器事实，压缩不销毁；
- `memory/inbox/*.md`：人可读、可改、可版本化的结论；
- `memory/index.json`：关键词倒排索引，无向量库，可随时从 md 重建；
- 召回：关键词 + IDF + 标题加权 + 标题子串 + 30 天半衰期新近度；同标题折叠；默认取 3 条、最多 1200 字符。

### 6.2 什么是“记忆注入”

本项目里有两种注入，位置不同：

1. **画像注入**：每轮把当前范围的 `profile.md` 放进 `host_state`，随请求发送。全局最多约 2400 字，项目最多约 3200 字。`host_state` 位于历史消息之后，不写入会话文件，下一轮不会当历史重复发送。
2. **检索注入**：内核按当前任务召回相关条目，拼成 `## 相关知识库条目`，追加到本轮任务文本（或 head 的末尾）。

### 6.3 是否作为系统提示词的补充

**不是。**

- `system prompt` 只保留稳定指令，要求逐字节稳定，目的是命中前缀缓存；
- 画像和召回结果都是易变内容，放进 system 会让每轮 `system_hash` 变化，缓存直接失效；
- 所以画像放 `host_state`，检索放当前任务文本；两者都不进 system prompt。

### 6.4 形成与删除

- `memory_remember`：向全局/项目画像追加一条结构化事实，自动去重；
- `memory_update_profile`：整理并重写画像；
- `memory_forget`：按关键词删除画像中的条目；
- 自动沉淀：成功、非 demo、非取消的任务结束后，若新增溯源达到阈值（默认 5 条），后台调用当前模型合并进 `profile.md`；每次最多读 12 条、每条截 800 字；
- `memoryRead` 控制是否注入画像，`memoryWrite` 控制是否允许记忆工具与自动沉淀。

## 7. 交付与验证

### 7.1 版本与产物

- 源码版本：`1.7.41`
- 安装版：`F:\Apps\MdPad\MdPad.exe`，文件版本 `1.7.41`
- 安装包：`F:\WorkSpace\03_vibe_apptools\MdPad\release\MdPad Setup 1.7.41.exe`

### 7.2 回归结果

- `npm run typecheck`：通过
- `npm test`：54/54
- `npm run build`：通过
- `npm run test:ui`：18/18
- `npm run test:agent:ui`：26/26
- 内核 `pytest tests/test_compaction.py`：9/9
- `tests/ui-1.7.37-fixes.mjs`：通过（已适配默认执行脚本后的跨源沙箱）
- `tests/ui-1.7.38-review-tabs.mjs`：通过（并排 + 统一 diff）
- `tests/ui-1.7.40-html-scripts-default.mjs`：开发构建与安装版均通过，Canvas `1967×1463`
- `tests/ui-1.7.41-thinking-trace.mjs`：开发构建与安装版均通过

### 7.3 已知边界

- 旧对话里已经写死的错误 AI 回答不会自动改写；`host_runtime` 只影响后续回答。
- 压缩摘要 UI 只展示前 1200 字符；完整摘要看 session JSONL。
- Pi worker 依赖本机 `pi` 命令；没有安装时不会自动注入。
- 自动沉淀调用当前模型，会产生一次额外请求；不想产生费用可在设置里关闭“后台自动沉淀”。
