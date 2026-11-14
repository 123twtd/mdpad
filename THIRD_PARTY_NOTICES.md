# Third-Party Notices

MdPad 本身以 **MIT License** 发布，完整文本见根目录 [`LICENSE`](LICENSE)。

本文件记录随应用分发的第三方软件、字体与素材，以及它们的许可证。发布安装包时，请一并保留本文件与 [`licenses/`](licenses/) 目录。

## 运行时依赖

MdPad 的生产依赖闭包共 **88 个包**，许可证分布如下：

| 许可证 | 数量 |
|---|---:|
| MIT | 82 |
| BSD-3-Clause | 3 |
| BSD-2-Clause | 1 |
| ISC | 1 |
| Python-2.0 | 1 |

审查结果：**未发现 GPL、AGPL、LGPL、SSPL、CC-BY-NC 或未知许可证**。`argparse` 使用 Python-2.0（宽松许可证），`highlight.js` 与部分构建链依赖使用 BSD-3-Clause / BSD-2-Clause，其余为 MIT 或 ISC。

### 直接依赖

| 包 | 版本 | 许可证 |
|---|---|---|
| `@codemirror/commands` | 6.11.0 | MIT |
| `@codemirror/lang-css` | 6.3.1 | MIT |
| `@codemirror/lang-html` | 6.4.12 | MIT |
| `@codemirror/lang-javascript` | 6.2.5 | MIT |
| `@codemirror/lang-json` | 6.0.2 | MIT |
| `@codemirror/lang-markdown` | 6.5.2 | MIT |
| `@codemirror/lang-python` | 6.2.1 | MIT |
| `@codemirror/lang-xml` | 6.1.0 | MIT |
| `@codemirror/lang-yaml` | 6.1.3 | MIT |
| `@codemirror/language` | 6.12.4 | MIT |
| `@codemirror/search` | 6.7.2 | MIT |
| `@codemirror/state` | 6.7.4 | MIT |
| `@codemirror/view` | 6.43.11 | MIT |
| `@vscode/markdown-it-katex` | 1.1.2 | MIT |
| `adm-zip` | 0.6.1 | MIT |
| `codemirror` | 6.0.2 | MIT |
| `element-plus` | 2.14.5 | MIT |
| `highlight.js` | 11.12.0 | BSD-3-Clause |
| `iconv-lite` | 0.6.3 | MIT |
| `katex` | 0.16.47 | MIT |
| `markdown-it` | 15.0.1 | MIT |
| `vue` | 3.5.42 | MIT |

Electron 及其 Chromium 运行时的第三方许可证，随 Electron 发行包中的 `LICENSES.chromium.html` 一并分发。

## 字体

### KaTeX 数学字体

MdPad 在预览与导出的 HTML 中使用 KaTeX 附带的数学字体，字体文件位于 `node_modules/katex/dist/fonts`，并由打包流程收进安装包。字体本身**不是** MIT 软件的一部分，按 **SIL Open Font License 1.1** 分发。

字体版权声明：

```text
Copyright (c) 2009-2010, Design Science, Inc. (<www.mathjax.org>)
Copyright (c) 2014-2018 Khan Academy (<www.khanacademy.org>),
with Reserved Font Names KaTeX_AMS, KaTeX_Caligraphic, KaTeX_Fraktur,
KaTeX_Main, KaTeX_Math, KaTeX_SansSerif, KaTeX_Script, KaTeX_Size1,
KaTeX_Size2, KaTeX_Size3, KaTeX_Size4, KaTeX_Typewriter.

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL
```

完整许可证文本见 [`licenses/OFL-1.1.txt`](licenses/OFL-1.1.txt)。

KaTeX 软件本身（`katex` npm 包）使用 MIT License；其字体二进制使用上述 OFL 1.1。两者不可混为一谈。

### 系统字体

界面中的 `Cascadia Code`、`Consolas`、`Segoe UI`、`Microsoft YaHei` 仅作为**系统已安装字体的回退名称**，MdPad 不打包、不再分发这些字体文件。用户系统缺失时由浏览器 / Electron 回退到等宽或默认无衬线字体。

## 图标与动画素材

- `resources/icon.ico` 为 MdPad 项目自有图标。
- 开屏动画使用项目自写的 CSS / SVG，不使用参考视频中的品牌标志、视频帧或第三方素材。

## 许可证文本位置

- 项目许可证：[`LICENSE`](LICENSE)
- KaTeX 字体许可证：[`licenses/OFL-1.1.txt`](licenses/OFL-1.1.txt)
- 第三方 npm 包的完整许可证文本随包保存在 `node_modules/<package>/LICENSE*`，并在安装包中随对应依赖分发。
