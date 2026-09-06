# MdPad

MdPad 是一款 Windows 桌面 Markdown 管理器与编辑器——像记事本一样轻快，为 Markdown 而生。

![Markdown](https://img.shields.io/badge/Markdown-编辑器-blue) ![Electron](https://img.shields.io/badge/Electron-44-47848F) ![Vue](https://img.shields.io/badge/Vue-3-42B883) ![License](https://img.shields.io/badge/License-MIT-green)

## 功能特性

**编辑与预览**

- 多标签编辑，三种视图模式：编辑 / 预览 / 分栏（分栏可拖拽调整比例）
- CodeMirror 6 编辑器，9 种语言语法高亮（Markdown / JS / TS / JSON / HTML / CSS / Python / XML / YAML）
- GitHub 风格 Markdown 预览，支持：
  - `==高亮==`（Typora / Obsidian 风格）
  - 围栏代码块 + highlight.js 语法高亮
  - 任务列表、表格、删除线等 GFM 扩展
- **截图即贴即用**：`Ctrl+V` 粘贴截图或拖入图片，自动压缩并以 Base64 内嵌到文档——**单文件即可携带**，复制给别人也能看到图
- 内嵌图片在编辑器内渲染为缩略图，且为原子区块：整体选中、整体删除，不会破坏文档
- Markdown 格式化快捷键：`Ctrl+B` 加粗 / `Ctrl+I` 斜体 / `Ctrl+K` 插入链接
- 内置 Markdown 语法指南（`F2`）与快捷键速查（`F1`）

**文件管理**

- 历史记录：按打开时间聚合，支持固定、移除、一键清空
- 虚拟分类：树形目录整理文件（只保存路径引用，不移动文件）
- 会话恢复：重开应用自动恢复上次打开的文件
- 编码自动检测：UTF-8 / GBK，保留原换行符（CRLF / LF）
- 自动保存（可选，按间隔自动写盘）

**Windows 深度集成**

- 文件关联：.md / .markdown / .txt（未占用时设为默认，已占用则进入"打开方式"列表，不强抢）
- 任意文件右键菜单"用 MdPad 打开"
- 单实例锁：重复打开文件会聚合到已有窗口
- 无边框自绘标题栏，跟随系统深色模式

## 下载安装

前往 [Releases](../../releases) 下载 `MdPad Setup x.x.x.exe`，双击安装即可（离线安装包，无需联网）。

- 系统要求：Windows 10 / 11（x64）
- 安装为按用户模式，不需要管理员权限
- 首次运行如遇 SmartScreen 提示，点击"更多信息 → 仍要运行"

## 从源码构建

```bash
# 安装依赖
npm install

# 开发模式（热重载）
npm run dev

# 类型检查
npm run typecheck

# 打包 Windows 安装程序（NSIS）
npm run dist
```

产物位于 `release/MdPad Setup x.x.x.exe`。

## 数据存储位置

应用数据（设置 / 历史 / 分类）保存在 `%APPDATA%\MdPad\`，卸载重装均不会丢失；分类与历史均为 JSON 文件，可直接查看与备份。

## 技术栈

| 模块 | 技术 |
| --- | --- |
| 框架 | Electron 44 + Vue 3.5 + TypeScript |
| 编辑器 | CodeMirror 6（@codemirror/*） |
| 预览渲染 | markdown-it + highlight.js |
| UI 组件 | Element Plus 2.14 |
| 构建 | electron-vite + electron-builder（NSIS） |

## 许可证

[MIT](LICENSE) © 2026 123twtd
