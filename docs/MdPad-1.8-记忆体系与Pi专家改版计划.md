# MdPad 1.8 记忆体系与 Pi 专家改版计划



* 日期：2026-12-06

* 状态：P0 / P1 / P2.0 / P2.1 / P3 已落地；通用 `cli-main`、宿主 MCP 清单/询问/记忆桥与 `engine:'pi'` 用户可见入口退役已完成，1.8.0-alpha.2 已进入打包验收

* 适用范围：MdPad 1.8.x

* 目标：把 “画像 + 溯源 + 关键词检索” 补成可定位、可阅读、可维护的记忆体系；把 Pi 从 “自动注入的 CLI worker” 改成 “专家库里的可选外部 CLI 专家”



***

## 0. 结论先行



1. **现在不是完全没有记忆，而是只有半套。** 已有全局 / 项目画像、会话溯源、关键词索引和每轮注入；缺的是目录、概述、稳定 ID、时间线，以及 “AI 知道自己有记忆、需要时会去查” 的读取意识。

2. **Pi 现在确实不妥。** 它被自动塞进团队，代码模式还被要求 “新建 / 大改代码必须先交给 pi-worker”；但 Pi 只是一个拿到 brief 的外部 CLI，没有内核子会话的历史、工具白名单和权限边界。这个位置放错了。

3. **Pi 应该是“专家库里的可选专家”，不是内核依赖。** 没有 Pi 时，MdPad 的对话、代码修改、团队派发、记忆都必须完整可用；Pi 只提供“一键安装 + 一键创建专家 + 可选主代理/子代理”。

4. **Nota6 闭源，不能抄代码。** 可借鉴的是阅读器的目录、View Source、自动刷新 diff、滚动锚点、深链和 Library 导航，不是实现。
5. **专家是身份 + 工具策略，不是运行时本身。** 默认/自建专家都跑 MdPad 内核；只有外部 CLI 专家当主代理时才是换内核。Pi 作为主代理应真正启动 Pi；`engine:'pi'` 在通用 `cli-main` 落地后退役。清单和询问必须做成宿主级服务，通过 MCP 同时供 kernel 和 CLI 主代理使用，否则换主代理就会丢约束。详见 `MdPad-1.8-Agent清单与询问组件设计.md` 第 4 节。



***

## 1. 现状核查

### 1.1 记忆：已有半套，不是零

当前实际存在的东西：



* `memory/global/profile.md`：全局用户画像，约 2400 字符上限。

* `memory/projects/<projectId>/profile.md`：项目知识画像，约 3200 字符上限。

* `memory/inbox/*.md`：每次有效任务的会话溯源，front matter 含 `title/date/session/status/tags`。

* `memory/index.json`：关键词倒排索引，无向量库，可从 md 重建。

* `sessions/*.jsonl`：append-only 会话事实，压缩不销毁。

* 自动沉淀：默认每 5 条新溯源调用一次模型，把画像重写成 800/1200 字以内的摘要。

* 注入：画像进 `host_state`，历史之后、当前任务之前；召回 top 3、最多 1200 字符，拼到当前任务文本。

* 工具：`memory_read` 只读画像 + 近期溯源标题；`memory_remember` 按 `section` 往画像追加；`memory_update_profile` 整篇覆盖；`memory_forget` 按关键词删行。

缺口：



* 没有 “目录”：AI 和用户都不知道总共有哪些记忆、分布在哪些分类、最近改了什么。

* 没有 “概述”：只有一份被反复覆盖的画像，缺少稳定条目和来源。

* 没有 “稳定 ID”：无法精确引用、合并、纠错或标记过期。

* 没有 “时间线”：重要决策没有日期，无法判断新旧。

* 没有 “读取意识”：画像被注入，但模型不知道还有哪些记忆可查，也没有 “先查再答” 的稳定指令。

* 自动沉淀是整篇重写，容易丢条目、无法审计、无法回滚到单条。

### 1.2 Pi：三个层次被混在一起

当前代码里其实有三条不同的东西：



| 层             | 入口                                                  | 实际行为                                            | 问题                                        |
| ------------- | --------------------------------------------------- | ----------------------------------------------- | ----------------------------------------- |
| Pi CLI worker | `agentBridge.ts` 的自动注入 + `pi-worker` 团队             | `pi --print {task}` 子进程，stdout/stderr 回传，按 1 步计 | 被包装成团队成员，但没有内核上下文 / 工具 / 权限；还被强制放在关键路径    |
| Pi RPC 引擎     | `engine: 'pi'` + `piRuntime.ts` + `piHostBridge.ts` | Pi 作为 “代码对话内核”，桥接 MdPad 事件                      | 实验层，和 kernel 并行，增加耦合；不该是默认路径              |
| 通用 CLI 工人     | `runner='cli'` + `AgentSettings` 的 CLI 预设           | 任何外部 CLI 都可以接                                   | 配置项对 CLI 大量无效：`maxSteps/tools/model` 都不生效 |

具体问题：



* `agentBridge.ts` 在代码模式自动检测 PATH 上的 `pi`，自动 push 一个 `pi-worker` 成员。

* `piWorkerNote` 写进 `host_state`，明确要求 “新建 / 大改代码必须先 delegate 给 pi-worker”。

* `commandAvailable('pi')` 在每个代码模式回合 `spawnSync` 一次，最长 4 秒；Pi 未安装或响应慢时白等。

* `pi-worker` 配了 `maxSteps: 8`，但 `_run_cli_worker` 固定 `steps=1`，这个配置是假的。

* `tools: []` 不代表 “没有工具”，只代表内核不注入工具；Pi 进程自己有什么工具，内核管不到。

* Pi 未安装时，理论上不会注入；但只要有人手工创建过 `pi-worker`，派发就会报 “找不到命令”。这不是 “功能”，是残留耦合。

### 1.3 Nota6：闭源，功能可借鉴

核查结果：



* 官方支持页：`https://coldplay-now.github.io/nota6-support/`

* 页面里的 “Source on GitHub” 指向 `https://github.com/Coldplay-now/nota6`，当前返回 404。

* GitHub 用户 `Coldplay-now` 的公开仓库里只有 `nota6-support`（支持页 / 隐私政策 / FAQ），没有 Nota6 应用源码。

* App Store 版权信息为 `© Liu XT`。

* 结论：**Nota6 是闭源应用，不能把它的源码搬进 MdPad；只能借鉴交互和产品结构。**

Nota6 值得看的点：



* 阅读优先：只读 Markdown 预览器，面向 AI 生成的 `.md` 文件。

* 内置 Reference Library：12 篇离线参考文档，按 Markdown / Mermaid / KaTeX / 代码高亮 / AI 工作流 / AGENTS.md 规范分组。

* 目录：大纲面板、过滤、滚动同步、面包屑、标题深链。

* View Source：渲染视图和原始 Markdown 一键切换。

* 自动刷新：文件变化监听、变更块琥珀色高亮、智能滚动锚点。

* 工作区：快速切换、全文搜索、每文件阅读进度、主题、沉浸模式。

* 系统集成：`nota6 file.md` CLI、`nota6://open?path=...&heading=...` 深链、QuickLook、PDF/HTML 导出。

不适合直接照搬：



* 它是只读阅读器，MdPad 是编辑 + AI 工作台，不能把编辑能力砍掉。

* 它是 Swift/macOS/iPad 技术栈，MdPad 是 Electron，渲染管线不同。

* 它的 App Store 沙箱和分发方式不适用于 MdPad。



***

## 2. 目标与边界

### 2.1 目标

**记忆：**



* 有总览、有目录、有分类、有稳定 ID、有日期、有来源。

* AI 每轮知道 “我有记忆、有哪些分类、要细节可以查”。

* 用户能快速定位一条记忆、看它的来源、改它、忘它。

* 不引入向量库也能用；关键词 + 分类 + 时间足够。

**Pi：**



* Pi 是专家库里的一个可选外部 CLI 专家。

* 专家库提供一键安装、状态检测、一键创建 Pi 专家。

* 没有 Pi 时，所有核心功能零影响。

* 所有 “没有 Pi 就用不了” 的路径必须解耦或删除。

### 2.2 非目标



* 不做云同步、不做多端记忆合并。

* 不在 1.8 引入向量数据库 / 嵌入模型。

* 不自动把 Pi 加入每轮对话，不自动派发。

* 不把 Node.js 运行时打包进安装包；“一键安装” 指在已有 Node 22.19+ 的机器上一键执行 npm 安装。

* 不复制 Nota6 的代码或资源。



***

## 3. 记忆体系设计

### 3.1 四层模型



| 层        | 文件                                                      | 作用                               | 是否注入      |
| -------- | ------------------------------------------------------- | -------------------------------- | --------- |
| L0 会话事实  | `sessions/*.jsonl`                                      | append-only，可重放，压缩不销毁            | 否         |
| L1 原始溯源  | `memory/inbox/*.md`                                     | 一次任务的原始记录，证据源                    | 否，按需检索    |
| L2 记忆条目  | `memory/entries/<scope>/<id>.md`                        | 提炼后的原子事实 / 偏好 / 决策，带 ID、分类、日期、来源 | 否，按需读取    |
| L3 目录与画像 | `memory/catalog.json`、`memory/overview.md`、`profile.md` | 目录索引、人类可读总览、稳定注入画像               | 画像注入；目录按需 |

原则：



* **L1 不删**：原始溯源是证据，出错时可回溯。

* **L2 可改**：用户和 AI 都可以修改、合并、标记过期。

* **L3 可重建**：`catalog.json` 和 `overview.md` 从 L2 生成；`profile.md` 从 L2 的高重要度条目压缩生成。

* `profile.md`**&#x20;不再是唯一事实源**：它只是 “每轮要带上的小抄”。

### 3.2 记忆条目数据模型

每条记忆一个 Markdown 文件，front matter + 正文：



```
---
id: G-PREF-001
scope: global            # global | project
category: 偏好与表达风格
title: 回复风格
date: 2026-10-27         # 首次出现
updated: 2026-12-06      # 最近确认/修改
importance: high         # high | normal
status: active           # active | superseded | archived
tags: [沟通, 格式]
source:
  - inbox/2026-12-06-记忆与Pi.md
supersedes: []
---

先给结论，少铺陈；细节分步给；说人话，避免防御性话术。
```

`catalog.json` 是派生索引：



```
{
  "version": 1,
  "generatedAt": "2026-12-06T17:30:00+08:00",
  "scope": "global",
  "categories": [
    {
      "id": "preference-style",
      "name": "偏好与表达风格",
      "count": 8,
      "updated": "2026-12-06"
    }
  ],
  "entries": [
    {
      "id": "G-PREF-001",
      "category": "偏好与表达风格",
      "title": "回复风格",
      "summary": "先结论、少铺陈、细节分步、说人话",
      "date": "2026-10-27",
      "updated": "2026-12-06",
      "importance": "high",
      "status": "active",
      "tags": ["沟通", "格式"],
      "source": ["inbox/2026-12-06-记忆与Pi.md"],
      "path": "entries/global/G-PREF-001.md"
    }
  ]
}
```

固定分类（先定顶层，子类可扩展）：

**全局：**



1. 身份与长期背景

2. 偏好与表达风格

3. 技术栈与工具

4. 工作流与决策原则

5. 重要经历与时间线

**项目：**



1. 项目概况与目标

2. 关键文档与结构

3. 已定决策

4. 待办与风险

5. 变更时间线

日期规则：



* 稳定偏好不标日期，或标 `长期`。

* 决策、版本、项目状态、用户纠正必须标日期，格式 `（2026-12-06）`。

* 同一条记忆有首次日期和最近确认日期时，总览显示最近确认；详情显示两者。

### 3.3 目录与概述

`overview.md` 由 `catalog.json` 确定性渲染，不让模型自由发挥：



```
# 全局记忆总览

> 5 类 / 38 条 / 最近更新 2026-12-06

## 偏好与表达风格（8）

- [G-PREF-001] 回复先结论、少铺陈（2026-12-06）
- [G-PREF-004] 视觉生成要求高精度、多约束，排斥线条人（2026-11-01）

## 技术栈与工具（9）

- [G-TECH-003] MdPad 使用 Electron + Vue 3 + TypeScript（2026-12-06）
...
```

要求：



* 每条都有稳定 ID，便于引用、合并、纠错。

* 每条都能跳到 `entries/...md` 和原始 `inbox/...md`。

* 重要条目标日期；普通条目不强行标日期。

* `overview.md` 不注入，只用于 UI 和 `memory_overview` 工具。

* `catalog.json` 损坏可从 `entries/*.md` 重建；`entries` 损坏可从 `inbox` 重提炼，但需要人工确认。

### 3.4 读取意识与注入

**静态指令**（加进 `STABLE_INSTRUCTIONS`，保持逐字节稳定）：

> 你有长期记忆。遇到历史偏好、项目决策、旧结论、用户纠正时，先调用 
>
> `memory_overview`
>
>  看目录，必要时用 
>
> `memory_search`
>
>  查细节；不要凭印象编造记忆。

**每轮&#x20;**`host_state`**&#x20;增加一个很小的&#x20;**`<memory_map>`**：**



```
<memory_map>
global: 5 类 / 38 条 / 更新 2026-12-06
project: 4 类 / 12 条 / 更新 2026-12-06
details: memory_overview / memory_search / memory_read
</memory_map>
```

限制在 300–400 字符以内，不把整份目录塞进上下文。

**工具：**



* `memory_overview(scope, category?)`：返回目录树、分类计数、最近更新、重要条目标题；不返回全文。

* `memory_search(query, scope, category?, limit=5)`：返回匹配条目的 ID、标题、摘要、日期、来源；最多 2000 字符。

* `memory_read(id | scope/category)`：读单条或某分类的完整正文。

* `memory_remember(...)`：新增条目，必须带 `category/title/fact/source`；自动生成 ID、更新 catalog。

* `memory_forget(id | keyword)`：按 ID 精确删除 / 归档；保留审计记录。

* `memory_update_profile`：保留，用于人工压缩画像；不再作为唯一写入方式。

**注入顺序保持不变：**



1. system：稳定指令（含上面的静态记忆说明）

2. developer：权限

3. user：环境 / AGENTS.md/ 技能

4. history

5. user：`<host_state>`（画像 + `<memory_map>`）

6. user：当前任务 + `## 相关知识库条目`（top 3 / 1200 字符）

**可观测：**



* trace 增加 `memory_context` 事件：`available`（可查条数）、`injected`（本轮注入条数）、`titles`、`chars`。

* AI 回复上方显示一个小标签：“记忆：画像 + 3 条召回”；点开看具体条目。

* 设置页提供 “查看本轮注入” 预览，让用户看到 AI 到底读到了什么。

### 3.5 写入与自动沉淀

流程：



1. 任务结束，写 `inbox/*.md`（现有逻辑保留）。

2. 达到阈值（默认 5 条新溯源）触发 curator。

3. curator 读 `inbox` + 已有 `entries`，输出 JSON 批次：

* `create`：新条目

* `update`：补充 / 修正已有条目

* `supersede`：旧决策被新决策替代

* `archive`：过期 / 无效

1. 校验：

* 每条必须有 `source`，且 source 必须存在。

* 不允许新增没有来源的事实。

* `id` 必须稳定；更新不能换 ID。

* 分类必须在固定 taxonomy 内，子类可新增。

1. 写 `entries/*.md`，重建 `catalog.json` 和 `overview.md`。

2. 从高重要度条目重新生成 `profile.md`（保留人工锁定段落）。

3. 失败时只写 `inbox`，不破坏旧条目；UI 显示 “待整理”。

关键约束：



* **不让模型直接重写&#x20;**`profile.md`**&#x20;全文**；改为 “条目 -> 目录 -> 画像” 的可审计流水线。

* `overview.md` 由代码渲染，不让模型自由生成，避免编造。

* 合并重复：用 `canonicalKey`（分类 + 规范化标题 / 事实）和 `supersedes`。

* 隐私：写入前过滤 `apiKey/token/password/secret` 等字段；项目记忆不跨项目注入。

### 3.6 UI

“规则与记忆” 页改成三层：



1. **记忆总览**

* 顶部：全局 / 项目切换、总条数、最近更新、搜索框。

* 分类卡：5 个全局分类 / 5 个项目分类，显示条数和最近更新。

* 最近变更时间线：最近 10 条，带日期和来源。

* 按钮：`从溯源提炼`、`重建目录`、`查看本轮注入`。

1. **目录**

* 左侧分类树；中间条目列表；右侧详情。

* 详情：标题、正文、ID、日期、标签、来源链接、`编辑/归档/删除`。

* `View Source` 切换：渲染视图 / 原始 Markdown（借鉴 Nota6）。

* 点击来源跳到 `inbox` 原文对应段落。

1. **溯源**

* 保留现有原始记录列表和编辑器，作为证据层。

* 不再把 “溯源” 当记忆本身；它是 L1，不是 L3。

### 3.7 迁移



* 启动时检测旧数据：只有 `profile.md` + `inbox`，没有 `entries/catalog`。

* 迁移器：

1. 解析 `profile.md` 的 `##` 分区和 `-` 条目，生成 `legacy` 条目；日期取文件 mtime，标记 `legacy: true`。

2. 把 `inbox` 的 front matter 作为来源。

3. 生成 `catalog.json` 和 `overview.md`。

4. 保留原 `profile.md` 作为 `profile.legacy.md` 备份。

* 迁移是只读 + 新增，不删除旧文件；失败可回退。

* UI 首次进入显示 “已迁移 N 条，M 条待确认”，不静默改数据。



***

## 4. Pi 专家改版

### 4.1 语义先定清楚



| 概念    | 定义                                | 不是什么             |
| ----- | --------------------------------- | ---------------- |
| 专家库   | 一组可安装 / 可创建的专家卡片                 | 不是每轮自动注入的成员      |
| 常驻专家  | 专家库里长期存在、可一键安装/创建的卡片              | 不是自动启用、自动派发      |
| 专家    | 身份 + 工具策略：全部基础工具 + 有限特殊工具         | 不是内核本身，不是工具白名单 |
| Pi 专家 | `runner='cli'` 的专家；作为主代理时换内核 | 不是套壳人设，不是 kernel 的一个提示词 |
| 主代理专家 | 对话中选中后作为主代理运行的专家；运行时看 runner  | 不是所有专家都换内核      |
| 对话选择  | 只列 `mainAgentEligible=true` 的专家   | 不是所有团队成员都能当主代理   |
| 一键安装  | 检测 Node/npm 后执行官方 npm 安装并验证       | 不是零依赖、不是自动登录     |
| 一键创建  | 安装 / 检测通过后生成预填好的 Pi 专家            | 不是自动派发           |

“常驻” 指**专家库常驻**，不是“每轮对话常驻”。Pi 被选中时是主代理；没被选中时不会自动注入、不会自动派发。不能当主代理的 CLI 专家不出现在主代理选择器里，但仍可作为子代理被派发。

### 4.2 目标架构



```
专家库（静态 catalog）
  └─ Pi 卡片
       ├─ 状态检测（未安装/安装中/已安装/未登录/可用/版本过旧）
       ├─ 一键安装（npm global）
       ├─ 一键创建（生成 AgentTeamMember）
       └─ 文档/登录入口

对话选专家
  └─ MainAgentRouter（expertId + runner）
       ├─ kernel 专家（runner='kernel'）
       │    -> MdPad 内核主代理 + 专家身份 + 全部基础工具 + 特殊工具
       └─ CLI 专家（runner='cli'，mainAgentEligible=true）
            -> 通用 cli-main adapter（换内核）
                 ├─ CLI 会话（session id / rpc）
                 ├─ 追加提示词（appendPrompt，不注入身份）
                 ├─ 宿主 MCP 工具桥（清单 / 询问 / 影响扫描）
                 └─ 找不到命令 -> 结构化错误，不崩

团队派发
  ├─ kernel 专家 -> 内核子会话
  └─ CLI 专家 -> 外部 CLI 工人（内核保留）
```

Pi 专家是**身份**，不是内核本身：作为主代理时，运行时从 kernel 换成 Pi CLI；作为子代理时，内核保留，Pi 作为外部工人被调用。

新增模块建议：



* `src/shared/expertCatalog.ts`：Pi 及其他专家的静态描述、安装规格、默认参数。

* `src/main/expertInstaller.ts`：检测、安装、验证、登录检查、创建成员。

* `src/renderer/src/components/ExpertLibrary.vue`：专家库卡片与安装进度（也可先嵌在 `AgentSettings.vue`）。

* `src/main/agentBridge.ts`：只保留通用 CLI 派发，不再有 Pi 自动注入。

* `agent-kernel/core/agents.py`：通用 CLI runner 增强，不出现 Pi 特判。

### 4.3 Pi 安装规格

已核实：



* npm 包：`@earendil-works/pi-coding-agent`

* 版本：1.8.0（当前）

* 许可证：MIT

* 可执行：`pi`

* Node 要求：`>=22.19.0`

* 安装：`npm install -g @earendil-works/pi-coding-agent`

* 验证：`pi --version`

* 登录检查：`pi auth check`（需要 provider/model；无法判断时显示 “未验证”）

* 常用参数：`--print`、`--no-session`、`--mode text|json|rpc`、`--tools`

一键安装流程：



1. 检测 `node --version`，低于 22.19 则阻止，给 Node 下载入口。

2. 检测 `npm --version`。

3. 执行 `npm install -g @earendil-works/pi-coding-agent`，流式回传 stdout/stderr。

4. 验证 `pi --version`，解析版本。

5. 检查登录状态；未登录显示 “登录 Pi” 按钮。

6. 任何一步失败都给可读错误，不自动重试、不静默 fallback。

注意：



* Windows 用 `npm.cmd`，`shell:false`，参数数组，不拼字符串。

* 安装过程加锁，防重复点击。

* 安装超时 5 分钟；可取消。

* 不把 npm 输出原样弹给用户；转成阶段进度 + 最后错误摘要。

### 4.4 一键创建 Pi 专家

创建出的成员：



```
{
  "id": "pi-expert",
  "name": "Pi",
  "role": "外部代码专家",
  "description": "调用本机 Pi CLI，接收自包含任务，返回补丁、测试结果和变更摘要。",
  "runner": "cli",
  "cliCommand": "pi",
  "cliArgs": "--print --no-session {task}",
  "cliTimeoutS": 300,
  "maxSteps": 1,
  "tools": [],
  "enabled": true,
  "presetId": "pi"
}
```

UI 行为：



* 未安装：卡片显示 “未安装”，主按钮 “一键安装”；不创建成员。

* 安装中：进度条 + 阶段文案；禁止重复点击。

* 已安装未登录：显示 “已安装・未登录”，主按钮 “登录 Pi”；创建按钮可点但提示 “首次运行可能失败”。

* 可用：主按钮 “创建 Pi 专家”；点击后直接加入 “我的团队”，打开编辑面板但字段已预填。

* 已创建：卡片显示 “已加入团队”，按钮变 “再创建一个”/“编辑”。

* 已卸载 / 命令丢失：卡片 “已失效”，团队成员保留但标红；派发返回结构化错误。

### 4.5 运行时解耦

必须删除 / 停用的 Pi 耦合：



* `autoPiWorkerTeamMember` / 自动 push `pi-worker`。

* `piWorkerEnabled`、`existingPi`、`commandAvailable('pi')` 每轮检测。

* `piWorkerNote` 整段 `host_state` 提示。

* `piAutoRoute` 配置项与 UI。

* `piTools` 配置项与 UI。

* `engine: 'pi'` 选择器：**仅在路线 B（通用 `cli-main` 主代理）落地后**迁移并退役；路线 A 下保留为 Pi 主代理专用入口，不能直接删。

* `piRuntime.ts` / `piHostBridge.ts`：路线 B 落地后从主路径移除；路线 A 下保留，但限制为 Pi 主代理路径。如要保留，移到 `src/labs/pi-rpc/` 并默认关闭。

* `piApprovals` / `piUiActions` 如只服务 Pi 引擎，一并清理。

保留 / 增强：



* 通用 `runner='cli'` 派发。

* `cliCommand` 用 `shutil.which` 解析；找不到返回 `cli_not_found`。

* `cliArgs` 用 `shlex` 分词；`{task}` 替换为单个 argv 元素，不拼 shell。

* `cwd=工作区`，`stdin=DEVNULL`，超时 10–600 秒，输出上限 12000 字符。

* CLI 成员编辑器只显示：命令、参数模板、超时、职责 / 派发说明；隐藏 `maxSteps/tools/model`。

* 外部 CLI 权限提示保留：它不受内核工具白名单和权限卡约束。

### 4.6 无 Pi 降级



* 启动：不检测 Pi，不加载 Pi 模块，不显示 Pi 错误。

* 对话：代码模式不自动加成员，不出现 “必须先 delegate 给 Pi”。

* 团队页：专家库有 Pi 卡片（未安装），但 “我的团队” 没有 Pi 成员。

* 记忆：完全不依赖 Pi。

* 测试：在无 Pi 的隔离环境跑完整回归；所有核心用例通过。

* 用户手工创建了 Pi 专家但 Pi 被卸载：派发返回 “Pi CLI 未安装，请到 扩展 → 专家库 安装或移除该专家”，不重试、不崩溃。



***

## 5. Nota6 可借鉴清单

### 5.1 值得借鉴



1. **阅读 / 源码双视图**：Markdown 渲染和原始文本一键切换。MdPad 可用于记忆条目、AI 生成的说明文档、diff 审查。

2. **目录 + 滚动同步 + 面包屑**：长文档和记忆总览都需要；目录不是装饰，是定位工具。

3. **标题深链**：`mdpad://open?path=...&heading=...` 或内部 `#anchor`，让 AI 可以给出精确跳转。

4. **自动刷新 + 变更高亮 + 滚动锚点**：文件被 AI 或外部编辑器改动后，不打断阅读位置，只高亮变化块。

5. **工作区快速切换 + 全文搜索 + 阅读进度**：项目多、文档多时，比树形目录更快。

6. **Library 式导航**：固定分类 + 过滤 + 最近更新；可直接迁移到 “记忆总览” 的分类卡和时间线。

7. **离线渲染栈**：Mermaid / KaTeX / 代码高亮本地打包，不依赖网络；MdPad 已有部分能力，需统一。

### 5.2 不照搬



* 只读定位：MdPad 要编辑，不能砍掉编辑能力。

* Swift/macOS 实现：技术栈不同。

* App Store 沙盒 / 分发：MdPad 是 Electron 桌面应用。

* 自定义渲染器全部重写：优先复用 MdPad 现有 Markdown 渲染，缺口再补。

### 5.3 对记忆 UI 的具体映射



* Nota6 的 “Library 分类” → 记忆分类卡。

* “Outline” → 记忆目录树。

* “View Source” → 记忆条目渲染 / 原文切换。

* “阅读进度” → 每条记忆的 “最近查看 / 最近确认”。

* “深链” → 从 AI 回答直接跳到某条记忆或某个标题。

* “自动刷新 + diff 高亮” → 记忆条目被自动沉淀修改后，显示变更块。



***

## 6. 版本计划

### P0：Pi 解耦 + 记忆读取意识（1.8.0-alpha.1）

目标：先止血，保证没有 Pi 也能完整用；让 AI 知道自己有记忆。

任务：



* 删除 Pi 自动注入、`piWorkerNote`、`piAutoRoute`、每轮 `commandAvailable`。

* **不要**在 P0 删除 `engine: 'pi'`：它是当前唯一真实的 Pi 主代理通道，等通用 `cli-main` 落地后再退役。
* 先修语义：`runner='cli'` 的专家在 `cli-main` 完成前不进入对话“主代理”选择器；禁止 kernel 套 CLI 专家人设。

* 清理 CLI 编辑器里的 `maxSteps/tools/model`（CLI 模式）。

* 加静态记忆指令 + `<memory_map>` + trace `memory_context`（静态指令已在 P2.0 随条目层一起落地）。

* 加无 Pi 回归测试。

验收：



* 无 Pi 环境：启动、对话、代码修改、团队派发、记忆全部正常；团队页没有自动 Pi 成员。

* 有 Pi 环境：不再自动注入；手工创建的 Pi 成员仍可派发。

* 代码模式不再出现 “必须先 delegate 给 pi-worker”。

### P1：Pi 专家库 + 一键安装 / 创建（1.8.0-beta.1）

目标：Pi 成为可安装、可创建、可移除的外部专家。

任务：



* 新增 `expertCatalog.ts` / `expertInstaller.ts`。

* 专家库 UI：Pi 卡片、状态、安装进度、登录检查、创建按钮。

* 一键创建 Pi 专家（预填成员）。

* 通用 CLI runner 增强：`{task}` 单参数、错误结构化、超时 / 取消。

* 文档：Pi 安装、登录、权限边界、卸载说明。

验收：



* 未安装 → 一键安装 → 验证版本 → 创建专家 → 派发 → 回收结果。

* 安装失败 / 无网络 / Node 版本低 → 可读错误，不崩。

* 卸载 Pi 后派发 → 结构化错误，不崩。

* 不安装 Pi 的用户看不到任何阻塞性提示。

### P2：记忆目录 / 概述 / 时间线（1.8.0-beta.2）

目标：从 “画像 + 溯源” 升级为完整记忆体系。

#### P2.0 已落地：记忆只读层

已实现：

* 内核新增 `core/memory_catalog.py`：`MemoryEntry` / `MemoryCatalog`，条目写入 `global/entries/<id>.md` 与 `projects/<id>/entries/<id>.md`，front matter 含 `id/scope/category/title/date/updated/importance/status/tags/source/supersedes/legacy`。
* `catalog.json` 与 `overview.md` 从 entries 确定性重建；不把 catalog 当事实源。
* 旧 `profile.md` 解析成虚拟 legacy 条目，只读可见、可检索；显式迁移才写盘，并备份 `profile.legacy.md`。
* 新工具：`memory_overview`（目录）、`memory_search`（关键词检索，返回 ID/标题/摘要/日期/来源）、扩展 `memory_read`（按 ID 或分类）、新增 `memory_migrate`（旧画像迁移）。
* `memory_remember` 支持 `category/title/source/importance` 写独立条目；不传分类时仍兼容旧画像追加。
* 每轮 `host_state` 注入 `<memory_map>`，只有分类数、条数、最近更新和工具名；静态指令要求先查目录再读全文。
* 自动召回先取条目 top 3，再拼旧 inbox 召回；trace 记录 `entries` 与 `inbox` 两段。
* 宿主新增 `memoryCatalog` / `migrateMemory` IPC；设置页「规则与记忆」新增记忆条目卡：范围切换、分类筛选、条目详情、legacy 标记与迁移按钮。

#### P2.1 已落地：条目写入、画像派生与批次沉淀

已实现：

* 内核新增 `update_entry` / `archive_entry` / `delete_entry` / `rebuild_profile` / `apply_batch` / `preview`；条目写盘原子化，标题、正文、标签、来源统一脱敏。
* `apply_batch` 支持 `create` / `update` / `archive` / `supersede`，先全量校验来源与字段，再统一写入；任一操作非法则整批失败，不产生部分写入。
* `profile.md` 改为从 active 条目按分类与重要度确定性生成，保留 `## 手动补充`；删除唯一 active 条目后不再残留旧画像。
* 新增工具 `memory_update` / `memory_archive` / `memory_delete` / `memory_rebuild_profile`，并加入记忆写权限组；`memory_delete` 必须显式 `confirm=true`。
* 宿主新增 `memoryDistill.ts`：统一批次提示词、严格 JSON 解析、模型请求与内核 `--memory-apply-batch` 落盘；手动提炼与后台自动沉淀都走条目批次，失败时保留 inbox 和沉淀状态。
* 设置页新增条目编辑、归档/恢复、删除确认、重建画像、View Source 和「本轮注入预览」；legacy 虚拟条目隐藏 View Source，避免读取不存在的 `entries/<id>.md`。
* 注入预览展示画像、`memory_map`、关键词召回和召回元信息；目录/画像变更后若预览面板已打开，会自动刷新。

已知边界：

* 自动沉淀已用真实线上模型完成端到端验收：模型返回 `G-FLOW-001` / `G-PREF-001` 两条 create，内核 `runMemoryBatch` 落盘成功，来源保留为 `inbox/2026-12-06-e2e.md`；模型返回非 JSON 时仍只保留 inbox，不写盘。
* 项目记忆仍只在有项目时注入；没有项目时仅预览全局。

待做（P3）：

* 去死代码、补 Nota6 式阅读体验与 View Source 深度联动。

任务：



* 新增 `entries/*.md`、`catalog.json`、`overview.md`。（P2.0 已完成）
* 迁移旧 `profile.md` + `inbox`。（P2.0 已完成 profile 部分；inbox 仍作为溯源保留）
* 新增 `memory_overview` / `memory_search`，扩展 `memory_read` / `memory_remember`。（P2.0 已完成）
* 自动沉淀改为 “条目批次 + 校验 + 重建目录 / 画像”。（P2.1 已完成）
* 记忆 UI：总览、分类、目录、详情、来源、View Source、注入预览。（P2.1 已完成，含编辑/归档/删除/重建画像）
* trace 显示本轮注入条数与标题。（P2.0 已完成条目 + inbox 两段快照）

验收：



* 旧数据迁移不丢条目；可回退。（P2.0：迁移前备份 `profile.legacy.md`）
* AI 能先查目录再回答；trace 能看到注入 / 召回。（P2.0：静态指令 + `<memory_map>` + `entries/inbox` 快照）
* 新增 / 修改 / 归档 / 删除一条记忆，目录和画像同步更新。（P2.1：内核写操作 + 主机 API + UI 编辑/归档/删除/重建画像均已落地）
* 项目记忆不跨项目注入；敏感字段不进入画像。（P2.0：项目 catalog 独立注入与检索）

### P3：清理与阅读体验（1.8.0-rc）

目标：去死代码，补 Nota6 式阅读体验。

状态：已落地（2026-12-06，1.8.0-alpha.2）。通用 `cli-main` 已接管 `runner='cli'` 主代理；清单、询问、记忆与 UI 动作统一走宿主 MCP 桥。`agent.json` 不再有用户可见的 `engine` 字段，README / 设置页也不再提供 Pi RPC 运行内核选择器。Pi 只作为 CLI 专家预设存在；其 RPC 适配器仅由 `isPiCommand()` 在单一 preset 分支内使用，不再是独立引擎选项。

任务：



* 通用 `cli-main`：任何 `runner='cli'` 且 `mainAgentEligible!==false` 的专家都能从 `/agent` 选择器当主代理；任务书写入 `task.md`，MCP 配置写入 `mcp.json`，超时/取消杀进程树，stdout 8M 截断，无 `{task}` 时只走 stdin。
* 宿主 MCP 桥：`/checklist`、`/question`、`/approval`、`/ui` 共用一次性 token；记忆工具 `memory_read/search/overview/remember/update/archive/delete` 与清单/询问同一份 `mcp.json` 暴露；清单状态在 MCP 进程内存，跨 run 重置。
* 用户可见 Pi 入口退役：删除 `AgentConfig.engine` 与 UI 运行内核选择器；设置页 CLI 详情新增「可当主代理 / 仅子代理」开关；历史对话里的失效 CLI 专家自动清回默认主代理。
* 气泡与状态修正：`ChatTurn.expert` / `ChatRunSnapshot.expert` 记录当轮主代理；气泡作者按当轮专家显示；CLI 主代理顶部显示「外部 CLI」，模型条禁用并显示专家名，不再误显示「演示 / DeepSeek」。
* 测试与验收：新增 `tests/ui-1.8-cli-main.mjs` 真 Electron UI 探针；真实 Pi 主代理、Pi MCP 清单+询问、自动沉淀真实模型 + 内核落库均通过；`npm test` 62/62。

验收：



* 全量测试通过；无 Pi 环境可正常使用 kernel 主代理与普通 CLI 主代理。
* 代码中不再有「没有 Pi 就不能用」的分支；Pi 缺失只影响 Pi preset 自身。
* 文档明确：Pi 是可选专家 preset，不是内核依赖。

### P3 落地记录（2026-12-06）

* `src/main/cliMain.ts`：新增通用一次性 CLI 主代理。`buildCliInvocation` 支持 `{task}/{workspace}/{session}/{mcpConfig}/{task_file}`；无 `{task}` 时任务只走 stdin；`.cmd/.bat` 只传任务书路径指针；POSIX 使用独立进程组，Windows 用 `taskkill /t /f` 杀进程树；stdout 上限 8,000,000 字符。
* `src/main/agentBridge.ts`：`launchCliMain()` 写任务书与 `mcp.json`，注入 `MDPAD_MCP_CONFIG / MDPAD_BRIDGE_URL / MDPAD_BRIDGE_TOKEN / MDPAD_TASK_FILE`；`startAgentRun()` 先校验 `mainAgentEligible`，再按 `isPiCommand()` 分流 Pi RPC 或通用 cli-main；取消、运行中更新、引导均识别 `engine='cli'`。
* `src/main/piHostBridge.ts`：从 Pi 专用桥扩展为通用宿主桥，新增 `/checklist` 与 `/question`；仍只监听 `127.0.0.1`，每次 run 随机 token，body 上限 1MB。
* `src/main/piRuntime.ts`：`writeWorkspaceMcpConfig()` 与 Pi 共用同一份 MCP 服务器脚本；Pi 预设支持自定义绝对路径（`piPath`），不再被全局 `whichPi()` 覆盖。
* UI：`AiChatPane.vue` 增加 `turnAuthor()`、`mainAgentIsCli`、CLI 状态/模型条/开工资讯/运行摘要分支；`AgentSettings.vue` 增加 CLI 主代理开关与 stdin 参数模板说明；`ChatTurn.expert` 与 `ChatRunSnapshot.expert` 随会话落盘。
* 验收证据：`tests/ui-1.8-cli-main.mjs` 通过（专家选择器可见 Fake CLI；一轮任务 `ok=true / task_chars=801 / has_task_file=true / has_mcp_config=true`）；一次性真实 Pi MCP 清单+询问 E2E 通过（清单 `CHECKLIST`、询问 `host-q-...`、final_text `收到`）；一次性自动沉淀真实模型 + 内核落库 E2E 通过（真实模型两条 create，`G-FLOW-001` / `G-PREF-001`）；`npm run typecheck`、`npm test` 62/62、`npm run build` 通过。一次性脚本已清理，正式探针保留 `tests/ui-1.8-cli-main.mjs`。CLI 主代理退出前已发工作区 diff，写入进入既有审查链路。



***

## 7. 验收清单

### 记忆



* [ ] 全局 / 项目各有总览、分类、条目数、最近更新时间。

* [ ] 每条记忆有稳定 ID、分类、日期、来源。

* [ ] AI 每轮能看到 `<memory_map>`，并知道 `memory_overview` / `memory_search`。

* [ ] 重要条目的总览显示日期；详情显示首次 / 最近确认。

* [ ] 画像仍控制在 2400/3200 字符内，不挤爆上下文。

* [ ] 旧数据迁移可回退，不删除原文件。

* [ ] 记忆写入 / 自动沉淀失败不影响主任务。

### Pi



* [ ] 没有 Pi：应用启动、对话、代码修改、团队、记忆全部正常。

* [ ] 没有 Pi：团队页不自动出现 `pi-worker`，代码模式不强制派发。

* [ ] 有 Pi：专家库显示已安装 / 版本 / 登录状态。

* [ ] 一键安装：有 Node 22.19+ 时可用；缺 Node 时有明确提示。

* [ ] 一键创建：生成预填 Pi 专家，不自动派发。

* [ ] Pi 被卸载：派发返回结构化错误，不崩。

* [ ] CLI 编辑器不再展示无效的 `maxSteps/tools/model`。

### Nota6



* [ ] 不复制 Nota6 源码 / 资源。

* [ ] 只借鉴交互：目录、View Source、深链、自动刷新 diff、Library 导航。

* [ ] 不改变 MdPad 的编辑定位。



***

## 8. 风险与取舍



| 风险              | 影响            | 处理                                           |
| --------------- | ------------- | -------------------------------------------- |
| 外部 CLI 不受内核沙箱约束 | Pi 可能读写工作区外文件 | 创建时明确警告；默认 cwd = 工作区；保留 `--tools` 收窄选项；不自动创建 |
| npm 安装依赖网络 / 权限 | 一键安装失败        | 分阶段错误提示；不自动重试；提供手动命令                         |
| Node 版本不足       | Pi 无法运行       | 安装前检查 22.19+；给下载入口                           |
| Pi 登录 / API 费用  | 创建后首次运行失败     | 单独 “登录检查”；说明 Pi 使用自己的模型账号 / 费用               |
| 记忆自动沉淀编造        | 错误记忆进入画像      | 条目必须带 source；catalog 校验；overview 代码渲染；人工可改   |
| 迁移破坏旧数据         | 用户丢失画像        | 只新增不删除；备份 `profile.legacy.md`；可回退            |
| 记忆条目过多          | 上下文膨胀         | 只注入画像 + memory\_map；详情按需查；top 3/1200         |
| 移除 Pi 引擎是破坏性变更  | 旧配置无法启动       | 自动迁移到 kernel；启动提示；保留一个版本的兼容开关                |



***

## 9. 文件影响清单

### 记忆



* `agent-kernel/agent_kernel/core/memory.py`：条目模型、catalog、overview、迁移、搜索。

* `agent-kernel/agent_kernel/tools/memory.py`：`memory_overview`、`memory_search`、扩展 `memory_read/remember/forget`。

* `agent-kernel/agent_kernel/core/loop.py`：`<memory_map>` 注入、`memory_context` trace。

* `agent-kernel/agent_kernel/core/assembly.py`：静态记忆指令。

* `src/main/agentBridge.ts`：画像装配、memory map、自动沉淀流水线、IPC。

* `src/preload/index.ts`：记忆目录 / 详情 / 重建 / 注入预览 API。

* `src/shared/types.ts`：`MemoryEntry`、`MemoryCatalog`、API 类型。

* `src/renderer/src/components/AgentSettings.vue`：记忆总览 / 目录 / 详情 / 注入预览。

* `tests/`：迁移、catalog、overview、注入、无 Pi 回归。

### Pi



* `src/shared/expertCatalog.ts`（新增）：Pi 及其他专家静态描述。

* `src/main/expertInstaller.ts`（新增）：检测 / 安装 / 验证 / 登录 / 创建。

* `src/main/agentBridge.ts`：删除自动注入、`piWorkerNote`、每轮检测；接入 installer IPC。

* `src/main/agentProtocol.ts`：移除 `piAutoRoute/piTools`；`engine` 迁移。

* `src/shared/types.ts`：`AgentTeamMember.presetId`；移除 Pi 专属配置。

* `src/renderer/src/components/AgentSettings.vue`：专家库、安装进度、创建流程、CLI 编辑器收窄。

* `src/main/piRuntime.ts` / `piHostBridge.ts`：移入 labs 或删除。

* `agent-kernel/agent_kernel/core/agents.py`：通用 CLI runner 增强，不做 Pi 特判。

* `tests/`：安装状态、创建、派发、卸载、无 Pi 回归。



***

## 10. 来源



* Nota6 支持页：[https://coldplay-now.github.io/nota6-support/](https://coldplay-now.github.io/nota6-support/)

* Nota6 应用页：[https://apps.apple.com/cn/app/nota6/id6771324417](https://apps.apple.com/cn/app/nota6/id6771324417)

* Nota6 支持仓库：[https://github.com/Coldplay-now/nota6-support](https://github.com/Coldplay-now/nota6-support)

* Nota6 应用源码链接（当前 404）：[https://github.com/Coldplay-now/nota6](https://github.com/Coldplay-now/nota6)

* Pi npm 包：[https://www.npmjs.com/package/@earendil-works/pi-coding-agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)

* Pi 仓库：[https://github.com/earendil-works/pi](https://github.com/earendil-works/pi)

* 本机核查：`pi 1.8.0`，包 `@earendil-works/pi-coding-agent`，MIT，Node `>=22.19.0`



***

## 11. 建议的下一步

先确认两个决策，再开工：



1. **Pi 引擎退役：路线 B 已确认。** 外部 CLI 即主代理；先做通用 `cli-main` + 宿主 MCP 工具桥，Pi 只是 preset，再退役 Pi 专用引擎。不能直接删 `engine:'pi'`，否则中间态会失去 Pi 主代理能力。

2. **记忆条目是否落成独立&#x20;**`entries/*.md`**？** 建议：是。否则无法稳定引用、合并、纠错，最后又会退化成一份大画像。

确认后按 P0 → P1 → P2 → P3 执行；P0 只做解耦和读取意识，不改 UI 大结构，风险最低。