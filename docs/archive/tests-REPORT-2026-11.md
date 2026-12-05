> **历史快照（已归档）**：本文记录的是旧版本状态，不代表当前实现；现行契约以 README、CHANGELOG 与实际测试命令结果为准。

# MdPad 第三轮质量审计：测试清单与结果

运行环境：Windows 11 / Node 22.23.2 / Electron 44.2.0（`^44.0.0` 实际解析版本）
命令：`npm test`（单元）、`npm run test:ui`（实机 UI 冒烟，需先 `npm run build`）

## 一、死代码 / 死键 / 无用 UI 审计结果

工具：`vue-tsc / tsc --noUnusedLocals --noUnusedParameters` + 导出符号跨文件引用计数 + 快捷键表逐条比对 + AppIcon 注册表与使用名交叉核对。

| 类型 | 位置 | 处理 |
|---|---|---|
| 未使用 computed | `FloatingPanel.vue` dockSide / panelWidth / panelHeight | 删除（模板直接用 effectiveDock* / floating*） |
| 未使用 import | `store.ts` FLOATING_PANEL_MIN/MAX_WIDTH/HEIGHT 4 个常量 | 删除 |
| 未使用参数 | `PreviewPane.vue` table_open/close 的 `env` | 改 `_env` |
| 未使用参数 | `progressDirective.ts` stageStatus 的 `stage` | 删除参数 |
| 死导出 | `startupTimeline.ts` STARTUP_TOTAL_MS | 删除（无引用） |
| 死图标 | `AppIcon.vue` moon / type / wrap / hash | 删除（注册表 + IconName 联合类型） |
| 恒真属性 | `TabBar.vue` 两处 `:disabled="!activeTab"`（外层已有 `v-if="activeTab"`） | 删除 |
| 快捷键表 | ShortcutsDialog 全部 30 条 | 逐条核对 App.vue handler / CodeMirror keymap / App 全局 paste，**无死键** |

结果：`--noUnusedLocals --noUnusedParameters` 在 web 与 node 端均 **0 error**。

## 二、本轮抓到的真实缺陷（不是测试脚本问题）

1. **应用版本显示错误**：未打包运行 `out/main/index.js` 时 `app.getVersion()` 返回 Electron 自己的版本 44.2.0，导致设置面板与「已看过版本」都记成 44.2.0。
   修复：新增 `src/main/appInfo.ts`，开发态读项目 `package.json` 的 version，打包后仍用 `app.getVersion()`；IPC `app:getVersion` 改用它。
2. **字号缩放无可见反馈**：`saveHint` 只在「已保存」状态渲染，文档一改动就被「未保存」覆盖，Ctrl+= / Ctrl+0 实际上看不到任何提示。
   修复：新增 `flashHint` 通道（1.8s 自动消失），StatusBar 独立槽位优先显示。
3. **测试无法隔离数据**：Electron 的 `appData` 走系统 Known Folder，不读 `APPDATA` 环境变量，冒烟测试直接连到真实配置（活动标签是用户本人的文档）。
   修复：主进程支持 `MDPAD_USER_DATA` 覆盖数据目录（测试/便携两用），测试脚本改用该变量，并确认隔离后不再读写真实目录。
4. **程序图标与界面品牌不一致**：原 `icon.ico` 是蓝底白 V，界面是主色 #0f766e + 白色 Markdown 符号。
   修复：`scripts/generate-icon.ps1` 按品牌色与字形重绘，7 个尺寸（16/24/32/48/64/128/256）；≤32px 只保留 M 字标，避免小尺寸糊成白块。

## 三、单元测试（6/6 通过）

| # | 用例 | 结果 |
|---|---|---|
| 1 | searchMatch：中文子串 / 全拼 / 首字母 / 中英混输 / 不命中 | PASS |
| 2 | pathUtils：大小写 + 斜杠归一、文件名提取 | PASS |
| 3 | markdownCompat：tabSize 归一、行首 Tab 展开、围栏代码块保持原样、CRLF | PASS |
| 4 | defaults：侧栏宽度夹取与默认值 | PASS |
| 5 | fileCategory：扩展名分类与显示标签 | PASS |
| 6 | contextMenuPosition：边缘翻转与夹取、空元素返回 null | PASS |

> 注：首字母用例最初写成 `wqhq`，实际「谓我何求」首字母是 `wwhq`，属测试断言写错，已修正为 `wwhq`。

## 四、实机 UI 冒烟（12/12 通过）

隔离方式：独立 `MDPAD_USER_DATA` 临时目录 + `--remote-debugging-port` + playwright-core CDP。

| # | 检查项 | 结果 |
|---|---|---|
| 1 | 启动渲染、无首启导引遮挡 | PASS |
| 2 | 程序图标与界面品牌色一致（石墨黑 `rgb(27,29,34)`） | PASS |
| 3 | Ctrl+N 新建标签并更新窗口标题 | PASS |
| 4 | 输入后标题出现未保存标记 ● | PASS |
| 5 | Ctrl+= 放大 / Ctrl+0 重置（含状态栏反馈） | PASS（15 → 14） |
| 6 | 更多菜单：打开 / ↓ 聚焦 / Esc 关闭 / 回焦按钮 | PASS |
| 7 | 标签右键菜单含「保存」，Esc 关闭 | PASS |
| 8 | 纯预览 Ctrl+F 查找条计数 1 / 1，Esc 关闭 | PASS |
| 9 | 编辑区右键含「粘贴」「查找替换」，Esc 关闭 | PASS |
| 10 | Alt+→ 移动活动标签 | PASS |
| 11 | 设置弹窗打开时 Ctrl+N 被隔离 | PASS |
| 12 | Ctrl+W 关闭标签 | PASS（2 → 1） |

## 五、构建验证

- `npm run typecheck`：通过（0 error）
- `npm run build`：通过（renderer 5.03 MB / css 635 KB）
- 未重新打安装包；`resources/icon.ico` 已更新，下次 `npm run dist` 生效

## 五B、本轮追加的产品决策修复

**未分类区与历史记录职责冲突**：原实现把「历史里未归类的文件」自动灌进分类树的未分类区，与历史记录模块形成双入口，且大多数临时打开的文件本来就不该进知识库。处理：

- 新增设置项 `showUncategorizedFiles`（默认 **false**）：分类树定位为「手动归类的知识库」，未分类区默认不显示；
- 设置 → 侧栏 → 「显示未分类区」开关，需要集中处理待归类文件时可临时打开；
- 开屏动画里残留的青绿强调色（`brand-mark span`）同步改为中性色，品牌层不再出现绿色。

## 六、法律与版权风险排查（全量复核）

### 依赖与代码

| 对象 | 结论 | 处理 |
|---|---|---|
| 生产依赖 93 个包 | 全宽松许可：MIT 85 / BSD-3 3 / BSD-2 2 / ISC 1 / Python-2.0 1 / Apache-2.0 1（构建期 TS） | 无 GPL/AGPL/未知 |
| 源码复制痕迹 | 全仓 grep `Copyright` / `@author` / `Copied from` / `Based on` / `forked`：**0 命中**，无整段搬来的第三方代码 | 无风险 |
| 外链素材 | src 仅 2 个 http 字符串（编辑器链接前缀、语法示例），**无任何 CDN 图片/字体/脚本** | 无风险 |
| 代码高亮配色 | 自写 CSS，未复制第三方主题文件 | 无风险 |
| Electron / Chromium | 许可随 Electron 发行包 `LICENSES.chromium.html` 分发 | 无风险 |
| 开发依赖 | playwright-core（Apache-2.0）、typescript（Apache-2.0）仅测试/构建用，不随包分发 | 无风险 |

### 素材文件（全仓枚举，排除 node_modules / out / release）

| 文件 | 来源 | 结论 |
|---|---|---|
| `resources/icon.ico` | `scripts/generate-icon.ps1` 程序化自绘 | 无第三方素材 |
| `resources/icon-preview.png` / `icon-candidates.png` | 本次自绘预览 | 无风险 |
| `.screenshots/**`（约 70 张） | 应用自身界面截图（历史验收产物），已 gitignore、不打包 | 无版权风险；**注意：部分截图含你私人文档内容，公开仓库前建议清理，这是隐私问题不是版权问题** |
| 界面图标 46 个 | 自绘为主；与 Feather 完全重合 2 个、Lucide 3 个，均为加号/减号/图钉等无独创性几何 | 已在 NOTICES 声明 |
| 旧程序图标 | 「蓝底白 V」形似 Vue logo | 已替换，不再分发；git 历史仍存，公开前建议 `git filter-repo` 清理 |

### 字体

- 随包只有 KaTeX 数学字体（SIL OFL 1.1），`licenses/OFL-1.1.txt` 已附，声明含 0.16.47 与 0.18.11 两个副本
- `Cascadia Code` / `Consolas` / `Segoe UI` / `Microsoft YaHei` 仅作回退名称，不打包、不再分发
- 未修改任何字体文件，OFL 的 Reserved Font Names 条款不触发

### 名称与商标

`MdPad` 未注册商标；公开检索已有 mdpad.com 站点与 crates.io 同名 Rust 包。商业化或上架前建议做中国商标网第 9 类检索。

### 需要人工判断的一项（工具无法自动判定）

开屏动画若参考过某个具体产品的启动视频，请在公开前自查是否构成「实质性相似」。NOTICES 已声明未使用其品牌标志与视频帧；如果你记得参考来源，告诉我，我可以帮你做差异分析。

## 七、遗留（非阻塞）

- 快捷键表 30 条为静态核对 + 6 条实机抽查，未做 30 条全量实机回放（成本高，收益递减）
- 打包产物图标需 `npm run dist` 后才能看到最终效果
- 本轮只验证到 `typecheck + build + 开发态实机冒烟`，未重新生成安装包，未覆盖安装到 F:\Apps\MdPad
