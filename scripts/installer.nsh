; MdPad NSIS 自定义安装逻辑（electron-builder custom include）
;
; 重要约束：electron-builder 的模板已经定义了 .onInit 与各安装 Section，
; 这里只能通过 customInstall / customUnInstall 宏注入逻辑；
; 直接写 Function .onInit 或裸 Section 会导致 NSIS 编译失败或时序错误
; （裸 Section 会在文件解包之前执行，$INSTDIR\MdPad.exe 尚不存在）。

; 升级前先备份桌面快捷方式。
; 旧版安装器的卸载器会在升级时删除 $DESKTOP\MdPad.lnk；新版安装器如果只判断
; “已有应用数据”就跳过创建，用户的快捷方式就会被永久删掉。这里在 .onInit
; 阶段先复制一份到临时目录，customInstall 里再恢复，避免升级丢快捷方式。
!macro MdPadRegisterOfficeOpenWith EXT
  WriteRegStr HKCU "Software\Classes\.${EXT}\OpenWithProgIds" "MdPad.office" ""
!macroend

!macro MdPadUnregisterOfficeOpenWith EXT
  DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgIds" "MdPad.office"
!macroend

!macro customInit
  Delete "$TEMP\MdPad-desktop-shortcut.lnk.backup"
  IfFileExists "$DESKTOP\MdPad.lnk" mdpad_backup_desktop_shortcut mdpad_no_desktop_shortcut
  mdpad_backup_desktop_shortcut:
    CopyFiles /SILENT "$DESKTOP\MdPad.lnk" "$TEMP\MdPad-desktop-shortcut.lnk.backup"
  mdpad_no_desktop_shortcut:
!macroend

; 完成页“运行 MdPad”：用隐藏的 nsExec 调用 cmd /c start，
; 既不让 cmd 控制台窗口闪出，也不等待 Electron 首帧或 Defender 扫描。
; 默认勾选状态保持不变；用户取消勾选时不会启动。
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    nsExec::Exec '"$SYSDIR\cmd.exe" /c start "" /b "$launchLink" $1'
    Pop $0
  FunctionEnd

  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customInstall
  ; ---------- 0. 桌面快捷方式：保留用户现状，仅首次安装创建 ----------
  ; 先把升级前备份的桌面快捷方式放回去；旧卸载器已经删掉的，在这里恢复。
  IfFileExists "$TEMP\MdPad-desktop-shortcut.lnk.backup" 0 mdpad_no_desktop_restore
    CopyFiles /SILENT "$TEMP\MdPad-desktop-shortcut.lnk.backup" "$DESKTOP\MdPad.lnk"
    Delete "$TEMP\MdPad-desktop-shortcut.lnk.backup"
  mdpad_no_desktop_restore:

  ; 桌面已有同名快捷方式、settings.json、应用数据目录或标记文件存在，
  ; 都视为已有安装/已创建过，只保留现状，不再重建。
  IfFileExists "$DESKTOP\MdPad.lnk" mdpad_skip_desktop_shortcut
  IfFileExists "$APPDATA\MdPad\*.*" mdpad_skip_desktop_shortcut
  IfFileExists "$APPDATA\MdPad\settings.json" mdpad_skip_desktop_shortcut
  IfFileExists "$APPDATA\MdPad\.desktop-shortcut-created" mdpad_skip_desktop_shortcut
    CreateShortCut "$DESKTOP\MdPad.lnk" "$INSTDIR\MdPad.exe" "" "$INSTDIR\MdPad.exe" 0
    CreateDirectory "$APPDATA\MdPad"
    FileOpen $0 "$APPDATA\MdPad\.desktop-shortcut-created" w
    FileWrite $0 "created"
    FileClose $0
  mdpad_skip_desktop_shortcut:

  ; ---------- 1. 注册 ProgId 与 Applications，进入所有文件的"打开方式" ----------
  WriteRegStr HKCU "Software\Classes\MdPad.md" "" "Markdown 文件"
  WriteRegStr HKCU "Software\Classes\MdPad.md\DefaultIcon" "" "$INSTDIR\MdPad.exe,0"
  WriteRegStr HKCU "Software\Classes\MdPad.md\shell\open\command" "" '"$INSTDIR\MdPad.exe" "%1"'

  WriteRegStr HKCU "Software\Classes\Applications\MdPad.exe" "" "MdPad"
  WriteRegStr HKCU "Software\Classes\Applications\MdPad.exe\DefaultIcon" "" "$INSTDIR\MdPad.exe,0"
  WriteRegStr HKCU "Software\Classes\Applications\MdPad.exe\shell\open" "" "用 MdPad 打开"
  WriteRegStr HKCU "Software\Classes\Applications\MdPad.exe\shell\open\command" "" '"$INSTDIR\MdPad.exe" "%1"'

  ; ---------- 2. .md / .markdown：未关联时才设为默认，否则只进"打开方式" ----------
  ; 不无条件抢占默认程序：机器上若已用别的编辑器关联 .md，尊重用户现状，
  ; 用户仍可通过 属性 → 打开方式 手动改为 MdPad。
  WriteRegStr HKCU "Software\Classes\.md" "Content Type" "text/markdown"
  WriteRegStr HKCU "Software\Classes\.md\OpenWithProgIds" "MdPad.md" ""
  WriteRegStr HKCU "Software\Classes\.md\OpenWithList" "MdPad.exe" ""
  ReadRegStr $R0 HKCU "Software\Classes\.md" ""
  StrCmp $R0 "" mdpad_set_md
  StrCmp $R0 "MdPad.md" mdpad_set_md mdpad_skip_md
  mdpad_set_md:
    WriteRegStr HKCU "Software\Classes\.md" "" "MdPad.md"
  mdpad_skip_md:

  WriteRegStr HKCU "Software\Classes\.markdown" "Content Type" "text/markdown"
  WriteRegStr HKCU "Software\Classes\.markdown\OpenWithProgIds" "MdPad.md" ""
  WriteRegStr HKCU "Software\Classes\.markdown\OpenWithList" "MdPad.exe" ""
  ReadRegStr $R0 HKCU "Software\Classes\.markdown" ""
  StrCmp $R0 "" mdpad_set_mkd
  StrCmp $R0 "MdPad.md" mdpad_set_mkd mdpad_skip_mkd
  mdpad_set_mkd:
    WriteRegStr HKCU "Software\Classes\.markdown" "" "MdPad.md"
  mdpad_skip_mkd:

  ; ---------- 3. .txt：只加入"打开方式"与右键菜单，绝不抢默认 ----------
  ; 独立 ProgId，避免复用时把文本文件显示成 Markdown 关联。
  WriteRegStr HKCU "Software\Classes\MdPad.txt" "" "文本文件"
  WriteRegStr HKCU "Software\Classes\MdPad.txt\DefaultIcon" "" "$INSTDIR\MdPad.exe,0"
  WriteRegStr HKCU "Software\Classes\MdPad.txt\shell\open\command" "" '"$INSTDIR\MdPad.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\.txt\OpenWithProgIds" "MdPad.txt" ""
  WriteRegStr HKCU "Software\Classes\.txt\OpenWithList" "MdPad.exe" ""

  ; ---------- 3.5 Office：只进“打开方式”，不抢 WPS / Word 默认 ----------
  WriteRegStr HKCU "Software\Classes\MdPad.office" "" "Office 文档"
  WriteRegStr HKCU "Software\Classes\MdPad.office\DefaultIcon" "" "$INSTDIR\MdPad.exe,0"
  WriteRegStr HKCU "Software\Classes\MdPad.office\shell\open\command" "" '"$INSTDIR\MdPad.exe" "%1"'
  !insertmacro MdPadRegisterOfficeOpenWith docx
  !insertmacro MdPadRegisterOfficeOpenWith docm
  !insertmacro MdPadRegisterOfficeOpenWith doc
  !insertmacro MdPadRegisterOfficeOpenWith pptx
  !insertmacro MdPadRegisterOfficeOpenWith pptm
  !insertmacro MdPadRegisterOfficeOpenWith ppt
  !insertmacro MdPadRegisterOfficeOpenWith xlsx
  !insertmacro MdPadRegisterOfficeOpenWith xlsm
  !insertmacro MdPadRegisterOfficeOpenWith xls
  !insertmacro MdPadRegisterOfficeOpenWith rtf

  ; ---------- 4. 任意文件右键菜单："用 MdPad 打开" ----------
  WriteRegStr HKCU "Software\Classes\*\shell\MdPad" "" "用 MdPad 打开"
  WriteRegStr HKCU "Software\Classes\*\shell\MdPad" "Icon" "$INSTDIR\MdPad.exe,0"
  WriteRegStr HKCU "Software\Classes\*\shell\MdPad\command" "" '"$INSTDIR\MdPad.exe" "%1"'

  ; ---------- 5. 记录安装信息 + 刷新图标/关联缓存 ----------
  WriteRegStr HKCU "Software\MdPad" "InstallDir" "$INSTDIR"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  ; 仅当默认关联仍指向 MdPad 时才清除，避免误删用户改过的关联
  ReadRegStr $R0 HKCU "Software\Classes\.md" ""
  StrCmp $R0 "MdPad.md" 0 mdpad_keep_md
  DeleteRegValue HKCU "Software\Classes\.md" ""
  mdpad_keep_md:
  ReadRegStr $R0 HKCU "Software\Classes\.markdown" ""
  StrCmp $R0 "MdPad.md" 0 mdpad_keep_mkd
  DeleteRegValue HKCU "Software\Classes\.markdown" ""
  mdpad_keep_mkd:

  DeleteRegValue HKCU "Software\Classes\.md" "Content Type"
  DeleteRegValue HKCU "Software\Classes\.markdown" "Content Type"
  DeleteRegValue HKCU "Software\Classes\.md\OpenWithProgIds" "MdPad.md"
  DeleteRegValue HKCU "Software\Classes\.markdown\OpenWithProgIds" "MdPad.md"
  DeleteRegValue HKCU "Software\Classes\.txt\OpenWithProgIds" "MdPad.txt"
  DeleteRegValue HKCU "Software\Classes\.md\OpenWithList" "MdPad.exe"
  DeleteRegValue HKCU "Software\Classes\.markdown\OpenWithList" "MdPad.exe"
  DeleteRegValue HKCU "Software\Classes\.txt\OpenWithList" "MdPad.exe"
  !insertmacro MdPadUnregisterOfficeOpenWith docx
  !insertmacro MdPadUnregisterOfficeOpenWith docm
  !insertmacro MdPadUnregisterOfficeOpenWith doc
  !insertmacro MdPadUnregisterOfficeOpenWith pptx
  !insertmacro MdPadUnregisterOfficeOpenWith pptm
  !insertmacro MdPadUnregisterOfficeOpenWith ppt
  !insertmacro MdPadUnregisterOfficeOpenWith xlsx
  !insertmacro MdPadUnregisterOfficeOpenWith xlsm
  !insertmacro MdPadUnregisterOfficeOpenWith xls
  !insertmacro MdPadUnregisterOfficeOpenWith rtf

  DeleteRegKey HKCU "Software\Classes\MdPad.md"
  DeleteRegKey HKCU "Software\Classes\MdPad.txt"
  DeleteRegKey HKCU "Software\Classes\MdPad.office"
  DeleteRegKey HKCU "Software\Classes\Applications\MdPad.exe"
  DeleteRegKey HKCU "Software\Classes\*\shell\MdPad"
  DeleteRegKey HKCU "Software\MdPad"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
