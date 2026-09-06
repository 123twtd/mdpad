; MdPad NSIS 自定义安装逻辑（electron-builder custom include）
;
; 重要约束：electron-builder 的模板已经定义了 .onInit 与各安装 Section，
; 这里只能通过 customInstall / customUnInstall 宏注入逻辑；
; 直接写 Function .onInit 或裸 Section 会导致 NSIS 编译失败或时序错误
; （裸 Section 会在文件解包之前执行，$INSTDIR\MdPad.exe 尚不存在）。

!macro customInstall
  ; ---------- 1. 注册 ProgId 与 Applications，进入所有文件的"打开方式" ----------
  WriteRegStr HKCR "MdPad.md" "" "Markdown 文件"
  WriteRegStr HKCR "MdPad.md\DefaultIcon" "" "$INSTDIR\MdPad.exe,0"
  WriteRegStr HKCR "MdPad.md\shell\open\command" "" '"$INSTDIR\MdPad.exe" "%1"'

  WriteRegStr HKCR "Applications\MdPad.exe" "" "MdPad"
  WriteRegStr HKCR "Applications\MdPad.exe\DefaultIcon" "" "$INSTDIR\MdPad.exe,0"
  WriteRegStr HKCR "Applications\MdPad.exe\shell\open" "" "用 MdPad 打开"
  WriteRegStr HKCR "Applications\MdPad.exe\shell\open\command" "" '"$INSTDIR\MdPad.exe" "%1"'

  ; ---------- 2. .md / .markdown：未关联时才设为默认，否则只进"打开方式" ----------
  ; 不无条件抢占默认程序：机器上若已用别的编辑器关联 .md，尊重用户现状，
  ; 用户仍可通过 属性 → 打开方式 手动改为 MdPad。
  WriteRegStr HKCR ".md" "Content Type" "text/markdown"
  WriteRegStr HKCR ".md\OpenWithProgIds" "MdPad.md" ""
  WriteRegStr HKCR ".md\OpenWithList" "MdPad.exe" ""
  ReadRegStr $R0 HKCR ".md" ""
  StrCmp $R0 "" mdpad_set_md
  StrCmp $R0 "MdPad.md" mdpad_set_md mdpad_skip_md
  mdpad_set_md:
    WriteRegStr HKCR ".md" "" "MdPad.md"
  mdpad_skip_md:

  WriteRegStr HKCR ".markdown" "Content Type" "text/markdown"
  WriteRegStr HKCR ".markdown\OpenWithProgIds" "MdPad.md" ""
  WriteRegStr HKCR ".markdown\OpenWithList" "MdPad.exe" ""
  ReadRegStr $R0 HKCR ".markdown" ""
  StrCmp $R0 "" mdpad_set_mkd
  StrCmp $R0 "MdPad.md" mdpad_set_mkd mdpad_skip_mkd
  mdpad_set_mkd:
    WriteRegStr HKCR ".markdown" "" "MdPad.md"
  mdpad_skip_mkd:

  ; ---------- 3. .txt：只加入"打开方式"与右键菜单，绝不抢默认 ----------
  WriteRegStr HKCR ".txt\OpenWithProgIds" "MdPad.md" ""
  WriteRegStr HKCR ".txt\OpenWithList" "MdPad.exe" ""

  ; ---------- 4. 任意文件右键菜单："用 MdPad 打开" ----------
  WriteRegStr HKCR "*\shell\MdPad" "" "用 MdPad 打开"
  WriteRegStr HKCR "*\shell\MdPad" "Icon" "$INSTDIR\MdPad.exe,0"
  WriteRegStr HKCR "*\shell\MdPad\command" "" '"$INSTDIR\MdPad.exe" "%1"'

  ; ---------- 5. 记录安装信息 + 刷新图标/关联缓存 ----------
  WriteRegStr HKCU "Software\MdPad" "InstallDir" "$INSTDIR"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  ; 仅当默认关联仍指向 MdPad 时才清除，避免误删用户改过的关联
  ReadRegStr $R0 HKCR ".md" ""
  StrCmp $R0 "MdPad.md" 0 mdpad_keep_md
  DeleteRegValue HKCR ".md" ""
  mdpad_keep_md:
  ReadRegStr $R0 HKCR ".markdown" ""
  StrCmp $R0 "MdPad.md" 0 mdpad_keep_mkd
  DeleteRegValue HKCR ".markdown" ""
  mdpad_keep_mkd:

  DeleteRegValue HKCR ".md" "Content Type"
  DeleteRegValue HKCR ".markdown" "Content Type"
  DeleteRegValue HKCR ".md\OpenWithProgIds" "MdPad.md"
  DeleteRegValue HKCR ".markdown\OpenWithProgIds" "MdPad.md"
  DeleteRegValue HKCR ".txt\OpenWithProgIds" "MdPad.md"
  DeleteRegValue HKCR ".md\OpenWithList" "MdPad.exe"
  DeleteRegValue HKCR ".markdown\OpenWithList" "MdPad.exe"
  DeleteRegValue HKCR ".txt\OpenWithList" "MdPad.exe"

  DeleteRegKey HKCR "MdPad.md"
  DeleteRegKey HKCR "Applications\MdPad.exe"
  DeleteRegKey HKCR "*\shell\MdPad"
  DeleteRegKey HKCU "Software\MdPad"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
