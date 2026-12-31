Unicode true
!include "MUI2.nsh"
Name "Blank"
OutFile "..\dist\Blank-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\Blank"
RequestExecutionLevel user
SetCompressor /SOLID lzma
Icon "icon.ico"
!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Blank"
!define WV2 "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!define MUI_FINISHPAGE_RUN "$INSTDIR\Blank.exe"
!define MUI_FINISHPAGE_RUN_TEXT "$(RunApp)"
; Вторая галочка на последней странице — запуск вместе с Windows (по умолчанию снята).
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(Autostart)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION EnableAutostart
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
; Язык установщика выбирается по языку Windows; первый в списке — запасной.
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"
LangString RunApp ${LANG_ENGLISH} "Launch Blank"
LangString RunApp ${LANG_RUSSIAN} "Запустить Blank"
LangString CloseApp ${LANG_ENGLISH} "Close Blank and click Retry. If it is in the tray, use the icon next to the clock → Quit."
LangString CloseApp ${LANG_RUSSIAN} "Закройте Blank и нажмите «Повтор». Если он свёрнут в трей: значок рядом с часами → «Выход»."
LangString Autostart ${LANG_ENGLISH} "Start Blank with Windows"
LangString Autostart ${LANG_RUSSIAN} "Запускать Blank вместе с Windows"
LangString NoWebView ${LANG_ENGLISH} "The Microsoft Edge WebView2 component is required but was not found.$\r$\nOpen the Microsoft download page?"
LangString NoWebView ${LANG_RUSSIAN} "Для работы нужен компонент Microsoft Edge WebView2, он не найден.$\r$\nОткрыть страницу загрузки Microsoft?"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=${LANG_RUSSIAN} "ProductName" "Blank"
VIAddVersionKey /LANG=${LANG_RUSSIAN} "FileDescription" "Установка программы Blank"
VIAddVersionKey /LANG=${LANG_RUSSIAN} "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_RUSSIAN} "LegalCopyright" ""
VIAddVersionKey /LANG=${LANG_ENGLISH} "ProductName" "Blank"
VIAddVersionKey /LANG=${LANG_ENGLISH} "FileDescription" "Blank setup"
VIAddVersionKey /LANG=${LANG_ENGLISH} "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_ENGLISH} "LegalCopyright" ""

!define RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"

Function EnableAutostart
  WriteRegStr HKCU "${RUNKEY}" "Blank" '"$INSTDIR\Blank.exe" --tray'
FunctionEnd

!macro CloseCheck un
Function ${un}CloseCheck
  ; Открытую программу сначала просим выйти самой: она сохранит правки и закроется.
  FindWindow $0 "BlankMainWindow"
  StrCmp $0 0 retry
  IfFileExists "$INSTDIR\Blank.exe" 0 retry
  Exec '"$INSTDIR\Blank.exe" --quit'
  StrCpy $1 0
  wait:
  Sleep 250
  FindWindow $0 "BlankMainWindow"
  StrCmp $0 0 retry
  IntOp $1 $1 + 1
  IntCmp $1 24 retry wait retry
  retry:
  FindWindow $0 "BlankMainWindow"
  StrCmp $0 0 0 open
  FindWindow $0 "ZametkiMainWindow"
  StrCmp $0 0 done
  open:
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(CloseApp)" /SD IDCANCEL IDRETRY retry
  Abort
  done:
FunctionEnd
!macroend
!insertmacro CloseCheck ""
!insertmacro CloseCheck "un."

Section
  Call CloseCheck
  SetOutPath "$INSTDIR"
  File /oname=Blank.exe "..\target\x86_64-pc-windows-gnu\release\blank.exe"
  File /oname=WebView2Loader.dll loader.bin
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; Версия 1.0 называлась «Заметки»: убираем её программу и ярлыки. Сами заметки не трогаются.
  StrCpy $2 "$LOCALAPPDATA\Programs\Zametki"
  Delete "$2\Zametki.exe"
  Delete "$2\WebView2Loader.dll"
  Delete "$2\Uninstall.exe"
  RMDir "$2"
  RMDir /r "$LOCALAPPDATA\Zametki\webview"
  RMDir "$LOCALAPPDATA\Zametki"
  Delete "$SMPROGRAMS\Заметки.lnk"
  Delete "$DESKTOP\Заметки.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Zametki"
  CreateShortcut "$SMPROGRAMS\Blank.lnk" "$INSTDIR\Blank.exe"
  CreateShortcut "$DESKTOP\Blank.lnk" "$INSTDIR\Blank.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "Blank"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\Blank.exe"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1

  ; Движок WebView2 есть в Windows 11 и обновлённой Windows 10; если нет, подсказываем, где взять.
  SetRegView 32
  ReadRegStr $1 HKLM "${WV2}" "pv"
  StrCmp $1 "" 0 found
  ReadRegStr $1 HKCU "${WV2}" "pv"
  StrCmp $1 "" 0 found
  MessageBox MB_YESNO|MB_ICONINFORMATION "$(NoWebView)" /SD IDNO IDNO found
  ExecShell "open" "https://developer.microsoft.com/microsoft-edge/webview2/"
  found:
  SetRegView lastused
SectionEnd

; Сами заметки лежат в %APPDATA%\Blank и при удалении программы не трогаются.
Section "Uninstall"
  Call un.CloseCheck
  Delete "$INSTDIR\Blank.exe"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\Blank.lnk"
  Delete "$DESKTOP\Blank.lnk"
  DeleteRegValue HKCU "${RUNKEY}" "Blank"
  DeleteRegKey HKCU "${UNKEY}"
SectionEnd
