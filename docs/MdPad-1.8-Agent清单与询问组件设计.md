# MdPad Agent 清单驱动执行与询问组件设计

- 日期：2026-12-06
- 状态：P0 / P1 / P2 / P3 主体已落地（1.8.0-alpha.2）。通用 `cli-main` 已接管 CLI 专家主代理，清单 / 询问 / 记忆 / UI 走宿主 MCP 桥；用户可见 `engine:'pi'` 与 Pi 运行内核选择器已退役；`impact_scan` 仍未实现
- 关联文档：`MdPad-1.8-记忆体系与Pi专家改版计划.md`
- 解决的问题：Agent 执行前没有强制清单、执行中会漏项、结束后没有全局影响检查、遇到不确定只能靠一条普通回复追问

---

## 0. 结论

1. **当前 Agent 不是“清单驱动”，而是“模型即兴驱动 + 可选计划”。** `plan_set/plan_update` 只是记录，不是闸门；终答时计划没做完也只写一条 `plan_incomplete`，不会阻止回答。
2. **需要新增一层 `RunChecklist`，和现有 `Plan` 分开。** `Plan` 是对用户的承诺，`RunChecklist` 是本轮执行的账本；前者可以粗，后者必须可验收、可阻断、可续跑。
3. **询问组件不能靠“再发一条用户消息”。** 正确做法是内核工具 `ask_user` + 宿主事件往返：工具调用阻塞等待，用户在对话内回答，内核继续同一个 run，不新开一轮。
4. **Pi 引擎是否退役，取决于“外部 CLI 专家能否真的当主代理”。** 当前 UI 允许把 CLI 专家选为“主代理”，但代码只把它当人设注入，并没有真的启动 CLI；所以现状下 Pi 引擎不能退役。

---

## 1. 当前 Agent 过程（代码事实）

### 1.1 一轮请求怎么装配

`assemble()` 产出的消息顺序大致是：

1. `system`：稳定指令。
2. 历史消息。
3. `host_state`：宿主世界状态（标签页、项目根、余额、画像等），作为 user 消息放在历史之后。
4. 当前任务 + `## 相关知识库条目`（记忆召回 top 3 / 1200 字符）。

`host_state` 不写进会话，避免下一轮重复；每轮重新注入。

### 1.2 主循环怎么跑

`AgentLoop.run()` 的实际阶段是：

```text
REQUEST -> DECODE -> DISPATCH -> OBSERVE -> REQUEST -> ... -> ANSWER
```

- **REQUEST**：裁剪上下文、压缩、装配本轮请求。
- **DECODE**：调模型；流式或非流式。
- **DISPATCH**：执行工具。只读工具可并行，有副作用的工具串行；权限审批走 `ApprovalBroker`。
- **OBSERVE**：把工具结果写回消息。
- **ANSWER**：模型不再调用工具，输出终答，写记忆，结束。

这不是“需求分析 -> 调研 -> 计划 -> 执行”的语义阶段，只是请求/解码/派发的传输阶段。

### 1.3 计划现在是什么

- `plan_set(goal, steps)`：写目标 + 步骤，最多 20 步。
- `plan_update(step_id, status, note)`：改单步状态，状态只有 `pending/active/done/failed/skipped`。
- `loop` 不因计划未完成而阻断；终答时如果有 `pending/active`，只写 `plan_incomplete` 事件。
- `plan_approval` 可以让宿主批准计划，但只是布尔 allow/deny，不能回答“为什么”“改成这样行不行”。

代码注释写得很明确：**计划是契约与事实，不是控制流**。这是为了避免工作流引擎式的卡死，但也导致“做了前面忘了后面”没有硬约束。

### 1.4 当前缺口

- 没有“需求读取后先调研”的强制阶段；模型可以直接开始改。
- 没有清单验收标准；步骤只有标题，没有“怎样算完成”。
- 没有依赖、影响文件、风险级别；不能判断改 A 会不会碰 B。
- 计划未完成不会阻止终答；用户可能拿到一个“看起来完成、其实漏项”的结果。
- 没有全局影响扫描；改完不做引用/导入/测试/文档的反向检查。
- 没有中途自由文本询问；只有权限审批的 yes/no。

---

## 2. RunChecklist：清单驱动执行

### 2.1 和 Plan 的分工

| 对象 | 面向 | 粒度 | 是否阻断 | 作用 |
|---|---|---|---|---|
| `Plan` | 用户/审计 | 粗步骤 | 不阻断 | 承诺“我打算做哪几步” |
| `RunChecklist` | 执行/验收 | 可验收条目 | 关键点阻断 | 保证“每一步真的做完、没有漏” |

不要把 `Plan` 直接改成工作流引擎；新增 `RunChecklist`，让计划保持轻，清单负责执行。

### 2.2 数据模型

```json
{
  "goal": "修复 HTML 预览脚本不执行",
  "constraints": ["不改编辑器默认行为", "保持 1.7.40 回归通过"],
  "nonGoals": ["不重写预览组件"],
  "assumptions": ["问题在 CSP nonce 注入"],
  "openQuestions": [],
  "revision": 3,
  "items": [
    {
      "id": "C1",
      "title": "定位脚本被拦截的位置",
      "intent": "确认是 CSP、sandbox 还是 iframe 重建导致",
      "inputs": ["PreviewPane.vue", "index.ts"],
      "actions": ["读代码", "跑 1.7.40 探针", "看控制台"],
      "acceptance": "能指出具体拦截点，并有复现证据",
      "verification": "探针复现 + 控制台错误",
      "files": ["src/renderer/src/components/PreviewPane.vue"],
      "risk": "low",
      "dependsOn": [],
      "status": "done",
      "evidence": "控制台报 CSP nonce 缺失；探针 01 复现"
    },
    {
      "id": "C2",
      "title": "补 nonce 并验证脚本执行",
      "intent": "让默认脚本在打包态也能跑",
      "inputs": ["C1 结论"],
      "actions": ["改主进程 nonce 注入", "暴露 preload", "跑打包探针"],
      "acceptance": "开发态/安装版都能绘制 Canvas，关闭脚本仍回静态页",
      "verification": "ui-1.7.40-html-scripts-default.mjs",
      "files": ["src/main/index.ts", "src/preload/index.ts", "src/shared/types.ts"],
      "risk": "medium",
      "dependsOn": ["C1"],
      "status": "active",
      "evidence": ""
    }
  ]
}
```

状态：

- `pending`：未开始
- `active`：正在做
- `done`：完成，必须有 evidence
- `blocked`：被问题卡住，必须带 `blockedReason`，通常触发 `ask_user`
- `failed`：做了但失败，必须带原因
- `skipped`：明确不做，必须带理由

### 2.3 工具

新增：

- `checklist_create(goal, constraints, non_goals, assumptions, items[])`
- `checklist_start(id)`
- `checklist_complete(id, evidence)`
- `checklist_block(id, reason, question?)`
- `checklist_revise(id?, reason, patch)`：修改标题/验收/依赖/风险；不能静默删除
- `checklist_append(items[])`：调研或执行中发现新事实，随时追加条目
- `checklist_close(reason, deferred[])`：收口时明确未完成项，不静默丢
- `impact_scan(paths/globs)`：扫描引用、导入、配置、测试、文档，返回影响报告

可以复用现有 `plan_set/plan_update` 作为用户可见的粗计划；`RunChecklist` 是**宿主级执行账本**，kernel 通过原生工具接入，CLI 主代理通过 MCP 接入；UI 可合并展示，但数据分开。

### 2.4 最小纪律：清单是账本，不是固定流程

不规定“必须先调研、再分析、再建清单”的死顺序。允许边查边写、边做边补。但必须满足三条最小纪律：

1. **进入实质执行前要有清单**：开始写文件、跑有副作用的命令、批量改代码之前，至少有一条 `active` 条目；可以是“C0 先调研并补全清单”这种粗条目。
2. **每个写入动作要挂到条目上**：工具结果 meta 带 `checklistId`；对不上就 `checklist_revise` 或新增条目，不能“先改了再说”。
3. **终答前不能静默漏项**：还有 `pending/active/blocked`，要么继续，要么明确标 `skipped/deferred` 并说明原因；不能假装做完。

清单可以随时：

- `checklist_create`：先建粗清单；
- `checklist_revise`：改标题、补验收、加依赖、拆条目；
- `checklist_append`：调研中发现新问题，直接追加；
- `checklist_complete`：写 evidence；
- `checklist_block`：卡住，触发 `ask_user`。

这不是工作流引擎，不会因为“第 2 步没做”就禁止做第 3 步；它只保证“做过什么、还剩什么、为什么停”有账可查。

### 2.5 运行方式：可即兴，但始终有账本

典型路径可以是这样，但不是强制顺序：

```text
接需求
  -> 先建一条 C0「调研并补全清单」
  -> 边读代码/文档边追加条目
  -> 做到哪条就 start 哪条
  -> 发现新影响面就 revise/append
  -> 完成一条写 evidence
  -> 最后 impact_scan + close
```

也可以：

```text
接需求
  -> 先凭经验建 3 条粗清单
  -> 做第 1 条时发现要拆，revise 成 2 条
  -> 做第 2 条时发现新风险，append 1 条
  -> 继续
```

关键是“不要无头苍蝇”，不是“必须按七步走”。

### 2.6 提示词约束

在稳定指令里加一段（保持逐字节稳定，不影响前缀缓存）：

> 主要过程必须清单化，但不要为了流程而流程。可以在调研前先建粗清单，也可以边做边补；清单要能随时修订、追加、拆分。开始实质写入前至少有一条 active 条目；每次写入要对应条目；终答前不能静默漏项。遇到目标不唯一、权限扩大、破坏性操作、验收不清或与现有约束冲突时，先用 ask_user 询问，不要猜。

这段是静态的，不随任务变化。

### 2.7 UI

在 AI 对话面板里增加一个可折叠的“执行清单”：

- 顶部：进度 `3/7`、当前 active 条目、阻塞数。
- 列表：每条显示状态、标题、验收、证据。
- 当前条目高亮；点击展开详情。
- 阻塞条目显示“等待回答”，与询问卡片联动。
- 结束后显示“影响扫描”报告：改了哪些文件、检查了哪些引用、跑了哪些测试、还有什么风险。

清单不打断聊天；它挂在当前 assistant 轮次里，像执行轨迹一样可展开。

---

## 3. AskUser：一轮内询问组件

### 3.1 为什么不能靠普通消息

如果模型在终答里问“你要改 A 还是 B”，用户回复会变成**新一轮用户消息**，上一轮已经结束，运行状态、工具上下文、未完成的清单都可能丢。用户要求“不中断一轮会话”，所以必须在同一个 run 内暂停/恢复。

### 3.2 复用现有 ApprovalBroker 模式

当前 `ApprovalBroker` 已经证明这条路可行：

```text
内核 emit approval_request
宿主收到事件，画审批卡
用户点 allow/deny
宿主写 {"command":"approve"|"reject","id":"..."} 到内核 stdin
内核 resolve，工具调用继续
```

新增 `QuestionBroker`，同构：

```text
内核 emit question_request {id, header, question, context, options, allowFreeText}
宿主收到事件，画询问卡
用户输入/选择
宿主写 {"command":"answer_question","id":"...","answer":"..."} 到内核 stdin
内核 resolve，ask_user 工具返回答案，模型继续同一个 run
```

### 3.3 工具定义

```json
{
  "name": "ask_user",
  "description": "当目标不唯一、权限会扩大、操作有破坏性、验收不清或与现有约束冲突时，暂停当前工具调用，向用户询问。不要用于普通寒暄或可以自行查证的问题。",
  "parameters": {
    "header": "一句话标题，最多 20 字",
    "question": "具体问题",
    "context": "为什么问、已确认什么、不同选择的影响",
    "options": [
      {"label": "选项 A", "description": "影响说明"},
      {"label": "选项 B", "description": "影响说明"}
    ],
    "allowFreeText": true,
    "blocking": true
  }
}
```

约束：

- 一次最多 4 个选项；允许自由文本。
- 必须给出 `context`，不能只问“怎么办”。
- 不得用 `ask_user` 代替自己查证；能读代码/文档确认的，先查。
- `blocking=true`：当前条目暂停，其他只读检查可以继续；`blocking=false`：仅提示，不等待（v1 可先不做）。

### 3.4 宿主链路

1. `host.py` 新增 `QuestionBroker`，与 `ApprovalBroker` 类似，等待 `threading.Event`。
2. `cli.py` 创建 broker，注入 `ask_user` 工具；`start_control_reader` 处理 `answer_question`。
3. `agentBridge.ts` 收到 `question_request`，按 `conversationId` 存 pending map，转发 `agent:event`。
4. preload 暴露 `answerAgentQuestion({ conversationId, id, answer })`。
5. `AiChatPane.vue` 渲染 `AgentQuestionCard.vue`：标题、问题、上下文、选项、自由文本、提交/取消。
6. 用户提交 -> `agentBridge` 写 control command -> broker resolve -> `ask_user` 返回 `ToolResult` -> 模型继续。

### 3.5 不中断一轮的关键

- **不是新用户消息**：回答走控制通道，不走 chat send。
- **不是新 run**：同一个 `AgentLoop.run()`，同一个 tool call，同一个 assistant 轮次。
- **UI 不冻结**：只有 `ask_user` 的工具调用在等；聊天可滚动、可取消、可看清单。
- **记录完整**：`question_request` / `answer` 都写 trace 和 session，续跑可恢复。
- **超时不猜**：默认 30 分钟；超时返回 `USER_INPUT_TIMEOUT`，模型必须停下说明，不能自行选一个答案。
- **取消可回收**：用户取消本轮，broker close，所有 pending 问题按取消返回。

### 3.6 询问卡片的交互

- 位置：当前 assistant 消息内，执行轨迹下方；不是系统弹窗。
- 形态：标题 + 问题 + 上下文 + 选项按钮 + “其他（填写）”。
- 操作：`回答并继续`、`先不回答`（保持 pending，不结束 run）、`取消本轮`。
- 多问题：一次只显示一个；后续排队，避免连环弹窗。
- 普通输入框：有 pending 问题时，placeholder 改为“请先回答上方问题，或直接在这里输入答案”；发送即作为答案。
- 已回答：卡片折叠为“你选择了：…”，旁边继续显示后续执行。

### 3.7 与权限审批的区别

| 类型 | 回答 | 目的 | 能否跳过 |
|---|---|---|---|
| `approval_request` | allow / deny | 安全边界 | 不能 |
| `question_request` | 文本 / 选项 | 需求澄清 | 可以取消本轮，但不能默认猜 |

两者都走事件往返，但不要合并成一个组件；权限审批是安全闸门，询问是需求澄清，语义不同。

---

## 4. 专家身份、运行时与主代理

### 4.1 先纠正模型：专家是身份，不是运行时

专家 = **身份 + 工具策略**，不是“内核”本身：

- 每个专家都有**全部基础工具**：读文件、写文件、搜索、执行命令、记忆、清单、询问等。
- 专家可以额外拥有**有限特殊工具**，例如 docx 生成、图片处理、表格导出。
- 特殊工具是**追加**，不是把基础工具裁掉；不能因为专家勾了 docx 就只剩 docx。
- 专家可以作为主代理，也可以作为子代理被派发。
- 运行时由 `runner` 决定，不由“专家”这个词决定。

| 专家类型 | 作为主代理 | 作为子代理 |
|---|---|---|
| 默认 / 自建专家（`runner='kernel'`） | MdPad 内核 + 专家身份 + 全部基础工具 + 特殊工具 | MdPad 内核派生子会话 + 专家身份 + 工具 |
| 外部 CLI 专家（`runner='cli'`） | **换内核**：CLI 成为主运行时 | MdPad 内核保留，CLI 作为外部工人被调用 |

所以：

- “专家即主代理”成立，但**不是“所有专家都换内核”**。
- 只有外部 CLI 专家当主代理时，才是换内核；默认/自建专家仍然跑 MdPad 内核。
- 外部 CLI 当子代理时，内核不变，CLI 只是一个被派发的执行者。

### 4.2 主代理路由

`expertId` 是“选谁当主代理”，路由规则：

```text
expertId 为空
  -> MdPad 默认内核主代理

expertId = kernel 专家（runner='kernel'）
  -> MdPad 内核主代理
  -> 注入专家身份、职责、特殊工具
  -> 全部基础工具仍然可用

expertId = CLI 专家（runner='cli'）且 mainAgentEligible=true
  -> 切换到 cli-main 运行时
  -> CLI 自己的 system prompt + 可选 appendPrompt
  -> CLI 自己的工具 + 宿主 MCP 工具（清单/询问/记忆等）
  -> kernel 不再作为主循环

expertId = CLI 专家但 mainAgentEligible=false
  -> 不能当主代理
  -> 仍可作为子代理被 kernel 派发
```

UI 语义：

- 对话里的“指定专家”是**主代理选择器**，只列 `mainAgentEligible=true` 的专家。
- 每个卡片标清运行时：
  - `MdPad 内核`
  - `外部 CLI · 切换内核`
- `mainAgentEligible=false` 的 CLI 专家不进入主代理选择器，但在团队/子代理配置里仍然可用；不是“没用”，只是不能当主代理。
- 选中 CLI 专家时明确提示：“将切换到外部 CLI 内核；MdPad 内核的工具/记忆/团队不会自动继承，需通过 MCP 桥接。”

### 4.3 工具模型：基础工具 + 特殊工具

专家配置不要用“工具白名单”把基础工具裁掉。改成两层：

```json
{
  "baseTools": "all",
  "specialTools": ["docx.generate", "docx.template", "table.export"],
  "toolPolicy": {
    "deny": [],
    "requireApproval": ["shell"]
  }
}
```

- `baseTools: all`：所有专家默认拥有全部基础工具。
- `specialTools`：该专家额外获得的有限特殊工具。
- `toolPolicy.deny`：确实需要禁用某些危险工具时才用，默认空。
- `toolPolicy.requireApproval`：对写/执行类工具加审批，不靠裁剪工具实现。
- 子代理继承同一套规则；派发时可以临时追加工具，但不能默认把基础工具裁掉。

当前代码里“成员 tools 非空就作为子代理工具白名单”的做法要改：它会让专家变成“只会 docx、不会读文件”的残废。正确做法是 `baseTools + specialTools` 的并集，再做权限审批。

### 4.4 CLI 主代理的能力门槛

外部 CLI 当主代理 = 换内核，因此不能只看“命令能不能跑”。最低能力：

```json
{
  "mainAgentEligible": true,
  "session": "persistent-id | rpc | none",
  "streaming": true,
  "toolBridge": "mcp | rpc | none",
  "cancel": true,
  "appendSystemPrompt": true
}
```

- `mainAgentEligible`：显式声明，不靠猜。
- `session` 不能是 `none`：主代理要跨轮保留上下文；一次性 `--print` 没有 session id 只能当子代理。
- `toolBridge` 不能是 `none`：清单、询问、影响扫描要挂到主代理上；没有桥的 CLI 当主代理会变成无约束黑盒。
- `cancel`：能中断当前 run，不是只能杀进程。
- `appendSystemPrompt`：能追加 MdPad 的操作约束；不支持就不能保证清单/询问纪律。

Pi 的能力（已核实）：

- `mainAgentEligible`: true
- `session`: `persistent-id`（`--session-id`）或 `rpc`（`--mode rpc`）
- `streaming`: true（json/rpc）
- `toolBridge`: `mcp`（Pi 支持 MCP server）或 `rpc`
- `cancel`: true
- `appendSystemPrompt`: true（`--append-system-prompt`）

不满足门槛的 CLI 仍可作为子代理，但不能出现在主代理选择器里。

### 4.5 通用 `cli-main` 架构

```text
Renderer
  -> Main process: MainAgentRouter
       -> kernel adapter（runner='kernel'）
       -> cli-main adapter（runner='cli'，mainAgentEligible=true）
            -> CLI process
            -> session id / rpc
            -> tool bridge (MCP)
            -> cancel / events / approval

Host services（两种主代理共用）
  -> RunChecklist service
  -> QuestionBroker / ask_user
  -> ImpactScan service
  -> Memory service（可选）
```

关键点：

- `MainAgentRouter` 看 `expertId` 的 `runner`，不再把 CLI 专家塞进 kernel 提示词。
- `cli-main` 是通用适配器，Pi 只是 `presetId: 'pi'`，不是特判。
- 外部 CLI 自己的 system prompt 保留；MdPad 只追加：
  - 工作区路径与项目约束；
  - 清单/询问/影响扫描工具的使用说明；
  - 安全边界与权限提示。
- **不注入“你是 Pi 专家/你是某某角色”的身份段落。** 专家名称只用于 UI 和审计；CLI 本身就是那个专家。
- 对于 kernel 专家，身份提示仍然有意义；它跑在 MdPad 内核里，不是换内核。

### 4.6 清单与询问必须跨运行时

- 如果 CLI 是主代理，kernel 不跑主循环，kernel 里的 `checklist_*` / `ask_user` 就用不上。
- 所以清单和询问不能只做在 kernel 里，必须做成**宿主级服务**，通过 MCP 暴露给任何主代理：
  - kernel 主代理：原生工具或 MCP 客户端接入。
  - CLI 主代理：通过 Pi 的 MCP 支持接入同一个服务。
- 这样“清单驱动执行”和“轮内询问”不会因为换主代理而消失。

实现顺序：

1. 先在 kernel 内实现 `RunChecklist` / `ask_user`，把状态机和 UI 跑通。
2. 再把同一套服务抽到宿主 MCP，CLI 主代理接入；UI 和持久化不变。

不要先做 CLI 主代理、再补清单和询问；那样 Pi 主代理会先变成一个没有约束的黑盒。

### 4.7 Pi 引擎退役

路线 B 落地后：

- 删除 `engine: 'pi'` 的特判。
- `piRuntime.ts` / `piHostBridge.ts` 的 Pi 专用逻辑迁移到通用 `cli-main` adapter，或移入 labs。
- Pi 变成专家库里的一个 preset：
  - `runner='cli'`
  - `mainAgentEligible=true`
  - `session: rpc` 或 `persistent-id`
  - `toolBridge: mcp`
  - `appendSystemPrompt: true`
- 旧 `engine:'pi'` 配置自动迁移到 `cli-main` + Pi preset。

### 4.8 代价与边界

- 外部 CLI 主代理不继承 kernel 的记忆、团队、工具白名单；这些能力要么通过 MCP 桥接，要么明确不可用。
- 外部 CLI 的工具权限不受 kernel 沙箱约束；必须在创建专家时明确警告。
- 不是所有 CLI 都能当主代理；能力不满足的只能当子代理，主代理选择器里不显示。
- 这条路线工作量大于“只做子代理”，但它符合“专家可以作为主代理”的产品语义，也不会留下假选择。

---

## 5. 实施阶段

### P0：语义止血 + 能力模型

目标：先停止“选了 CLI 专家却跑 kernel”的假主代理，同时不破坏专家作为子代理的用途。

- 给专家加 `mainAgentEligible` 能力标记，区分 `runner='kernel'` 和 `runner='cli'`。
- 对话专家选择器只列 `mainAgentEligible=true` 的专家；P0 时 CLI 专家在 `cli-main` 完成前不出现，P3 已放开为可当主代理。
- 主代理卡片标清运行时：`MdPad 内核` / `外部 CLI · 切换内核`。
- `agentBridge.ts` 不把 `runner='cli'` 专家交给 kernel；P3 起由 `launchCliMain()` 真正启动外部 CLI。
- 专家工具模型改为 `baseTools + specialTools`：全部基础工具默认可用，特殊工具追加，不再用成员 tools 当白名单裁掉基础工具。
- P0 曾保留 `engine:'pi'` 作为过渡；P3 已删除 `AgentConfig.engine` 与 UI 运行内核选择器，Pi 只作为 CLI 专家 preset。

验收：

- 选择 CLI 专家不会再出现“Pi 名字 + kernel 行为”。
- 不能当主代理的 CLI 专家不出现在主代理选择器，但仍能在团队里作为子代理被派发。
- 专家只勾 docx 时，仍然能读文件、搜索、写文件，不会变成残废。
- 现有 Pi 主代理仍能用旧通道，不回归。

**P0 落地状态（2026-12-06）**

- `AgentTeamMember` 已增加 `mainAgentEligible`、`baseTools`、`specialTools`；`tools` 作为旧字段兼容到 `specialTools`。
- `normalizeTeam` 当前默认：所有专家 `mainAgentEligible=true`、`baseTools=['*']`；CLI 专家可在详情里手动改为「仅子代理」。P0 当时曾默认 CLI 为 false，P3 已随 `cli-main` 落地改为可当主代理。
- `AiChatPane` 的主代理选择器列出 `mainAgentEligible!==false` 的专家，包括 CLI；历史对话里已停用或取消主代理资格的专家会自动清回默认主代理。
- `agentBridge` 不再把 `runner='cli'` 专家交给 kernel；CLI 专家由通用 `launchCliMain()` 启动，kernel 分支只处理内置专家。已删除代码模式自动注入 Pi worker、`piWorkerNote` 强制派发和每轮 PATH 探测。
- 内核 `Delegator` 支持专家子代理 `allow_all_tools`：基础工具全量注册，`specialTools` 追加；不再把成员 `tools` 当子代理白名单。
- 主代理工具参数改为 `allowedTools + specialTools` 并集；`allowedTools` 为空时保持“全部基础工具”，不会被特殊工具覆盖成只剩特殊工具。
- 验证：`npm run typecheck` 通过；`npm test` 62/62；内核 `pytest tests` 448 passed；`npm run build` 通过。
- P0 当时未做、现已由 P2/P3 补齐：主代理卡片运行时标签（CLI 顶部显示「外部 CLI」）、`engine:'pi'` 旧通道 UI 移除、通用 `cli-main`；P1 清单/询问见下节。

### P1：清单 + AskUser（内核原生 + 宿主 UI）

目标：先把清单和询问在 kernel 主代理里跑通，UI 能看到、能回答；宿主 MCP 化留到 P2。

- 新增 `Checklist` / `ChecklistStore`：`checklist_create`、`checklist_append`、`checklist_revise`、`checklist_update`；清单随会话落盘，新一轮不继承上一轮。
- 新增 `QuestionBroker` + `ask_user` 工具 + `answer_question` control command。
- kernel 主代理先用原生工具接入；UI 增加执行清单面板和轮内询问卡。
- 三个闸门：首次写入前、每步写入映射、终答前未完成检查。

验收：

- 没有清单时，写工具返回 `checklist_gate`，指明先建清单或激活条目。
- 清单未完成时，终答先被提醒一次；第二次仍未收口则发出 `checklist_incomplete`，不假装全做完。
- 模型在同一个 run 内发起问题，用户回答后继续执行，不新开一轮。
- 用户点停止时，等待中的询问立刻按取消放行，不卡满 300 秒超时。

**P1 落地状态（2026-12-06）**

- 内核新增 `core/checklist.py`、`tools/checklist.py`、`tools/question.py`、`host.QuestionBroker`。
- `loop.py` 增加清单闸门、`checklist` 事件、终答提醒、`checklist_incomplete`；状态机补 `DECODE -> REQUEST`。
- `session.py` 增加 `append_checklist/current_checklist`；新一轮 `begin_run()` 只清从会话恢复的旧清单，不删历史。
- `aiChatSession.ts` 增加 `QuestionCard`、`ChecklistSnapshot`、`parseChecklist`；`AiChatPane.vue` 增加清单面板、询问卡和明暗主题样式。
- `answerQuestion` 走 IPC → `agentBridge` → stdin `answer_question`；回答不另起用户消息。
- 验证：内核 `pytest tests` **439 passed**；`npm test` 55/55；`npm run typecheck` 通过；`npm run build` 通过；UI 冒烟新增清单与询问场景通过（浅色/暗色截图见 `tests/.artifacts/agent-checklist-question*.png`）。
- 未做：宿主 MCP 版清单/询问、`impact_scan`、清单纯终答后编辑、询问多选与回答历史回看。

### P2：通用 `cli-main` + Pi 主代理

目标：让 Pi 真正当主代理，清单/询问不丢。

- 新增 `MainAgentRouter`，按 `expertId.runner` 路由。
- 新增通用 `cli-main` adapter：
  - Pi 用 `--session-id` 或 `--mode rpc` 保持会话。
  - 用 `--append-system-prompt` 追加 MdPad 操作约束，不注入身份。
  - 通过 MCP 接入宿主清单/询问服务。
- Pi 专家标记 `mainAgentEligible=true`，进入对话专家选择器。
- 退役 `engine:'pi'` 特判；旧配置迁移到 `cli-main` + Pi preset。

验收：

- 选择 Pi 专家当主代理，真的启动 Pi，而不是 kernel 套人设。
- 在 Pi 主代理下，能建清单、能发起轮内询问、能取消。
- 没有 Pi 时，主代理回退 kernel，不崩。
- `engine:'pi'` 配置可迁移到 `cli-main`。

**P2 落地状态（2026-12-06）**

- `agentBridge` 新增 `launchCliMain()`：`runner='cli'` 且 `mainAgentEligible!==false` 的专家由通用 CLI 进程启动，任务书写入 `task.md`，MCP 配置写入 `mcp.json`，环境变量 `MDPAD_MCP_CONFIG / MDPAD_TASK_FILE / MDPAD_BRIDGE_URL / MDPAD_BRIDGE_TOKEN` 一并注入。
- `piHostBridge` 扩展 `/checklist` 与 `/question`，与 `/approval` `/ui` 共用一次性 token；MCP 脚本同时暴露清单、询问、记忆与工作区工具。
- `AiChatPane` 的 `/agent` 选择器已能看到 CLI 专家；`ChatTurn.expert` / `ChatRunSnapshot.expert` 记录当轮主代理，气泡作者与顶部状态不再误标成 MdPad AI / DeepSeek。
- `AgentSettings` CLI 详情新增「可当主代理 / 仅子代理」开关；参数模板说明明确 `{task}` 缺省时任务书走 stdin。
- 验证：`tests/ui-1.8-cli-main.mjs` 通过；真实 Pi 主代理与 Pi MCP 清单+询问 E2E 通过；`npm test` 62/62；`npm run typecheck` / `npm run build` 通过。

### P3：全局影响扫描 + 收口

状态：引擎与 CLI 主代理清理已完成（2026-12-06，1.8.0-alpha.2）；`impact_scan` 工具与终答影响报告仍未实现，作为后续增强。

- `impact_scan` 工具：引用、导入、配置、测试、文档。
- 终答前生成影响报告；意外影响 -> 新增清单项或询问。
- UI 显示“改了什么/没改什么/验证了什么”。
- 清理 Pi 引擎残留、测试、文档。

验收：

- 修改一个共享模块，能列出所有引用点和测试。
- 发现未预期引用时，agent 不会直接结束，而是补项或询问。
- 代码中不再有“CLI 专家套 kernel 人设”的分支。

---

## 6. 文件影响

### 清单

- `src/main/orchestrator/checklistService.ts`（新增，宿主级；kernel 与 CLI 共用）
- `agent-kernel/agent_kernel/core/checklist.py`（新增，kernel 适配层）
- `agent-kernel/agent_kernel/tools/checklist.py`（新增，kernel 原生工具）
- `agent-kernel/agent_kernel/core/loop.py`：闸门、终答检查、事件
- `agent-kernel/agent_kernel/core/plan.py`：保持轻计划，不混入清单
- `agent-kernel/agent_kernel/core/assembly.py`：稳定指令
- `src/main/mcpHostServer.ts`：把清单暴露给 CLI 主代理
- `src/renderer/src/components/AiChatPane.vue`：清单面板
- `src/shared/types.ts`、`src/preload/index.ts`：清单/事件类型

### AskUser

- `src/main/orchestrator/questionService.ts`（新增，宿主级；kernel 与 CLI 共用）
- `agent-kernel/agent_kernel/host.py`：`QuestionBroker`（kernel 适配）
- `agent-kernel/agent_kernel/cli.py`：创建 broker、注册工具、control command
- `agent-kernel/agent_kernel/tools/ask.py`（新增）：`ask_user`
- `agent-kernel/agent_kernel/core/tools.py`：注册
- `src/main/mcpHostServer.ts`：把 `ask_user` 暴露给 CLI 主代理
- `src/main/agentBridge.ts`：`question_request`、`answerAgentQuestion`
- `src/preload/index.ts`、`src/shared/types.ts`
- `src/renderer/src/components/AgentQuestionCard.vue`（新增）
- `src/renderer/src/components/AiChatPane.vue`：挂载卡片、输入框联动

### 主代理条件

- `src/shared/types.ts`：`AgentTeamMember.mainAgentEligible`、`runner`、`appendPrompt`、能力字段。
- `src/renderer/src/components/AiChatPane.vue`：对话专家选择器只列 `mainAgentEligible=true`。
- `src/main/agentBridge.ts`：`MainAgentRouter`；拒绝 `runner='cli'` 走 kernel 人设。
- `src/main/cliMainBridge.ts`（新增）：通用 CLI 主代理适配器。
- `src/main/mcpHostServer.ts`（新增）：把清单/询问/影响扫描暴露给 CLI 主代理。

---

## 7. 来源

- 当前代码：`agent-kernel/agent_kernel/core/loop.py`、`core/plan.py`、`tools/plan.py`、`host.py`
- 当前代码：`src/main/agentBridge.ts` 的 `expertId` 分支、`AiChatPane.vue` 的 `expertOptions`
- 当前行为：`plan_incomplete` 只记录不阻断；`ApprovalBroker` 已支持事件往返暂停/恢复

