; Muxbird installer hooks (tauri.conf.json: bundle.windows.nsis.installerHooks). Per-user install, no admin:
; everything here writes to HKCU only. The user's data (%APPDATA%\Muxbird, the browser profile) is never touched.
!include "FileFunc.nsh"

; PowerShell edits the user PATH through the registry so %VAR% entries stay unexpanded (REG_EXPAND_SZ);
; add + remove give back the exact original string (a trailing ';' and empty entries are kept)
!define MB_PATH_ADD `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR'; $$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $$true); $$p = [string]$$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); if (-not (($$p -split ';') -contains $$d)) { $$n = if (-not $$p) { $$d } elseif ($$p.EndsWith(';')) { $$p + $$d + ';' } else { $$p + ';' + $$d }; $$k.SetValue('Path', $$n, 'ExpandString') }"`
!define MB_PATH_REMOVE `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR'; $$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $$true); if ($$k) { $$p = [string]$$k.GetValue('Path', '', 'DoNotExpandEnvironmentNames'); $$n = (($$p -split ';') | Where-Object { $$_ -ne $$d }) -join ';'; if ($$n -ne $$p) { $$k.SetValue('Path', $$n, 'ExpandString') } }"`

!macro NSIS_HOOK_POSTINSTALL
  ; Explorer: "Open in Muxbird" on a folder and on the empty space inside one
  WriteRegStr HKCU "Software\Classes\Directory\shell\Muxbird" "" "Open in Muxbird"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Muxbird" "Icon" "$INSTDIR\muxbird.exe"
  WriteRegStr HKCU "Software\Classes\Directory\shell\Muxbird\command" "" '"$INSTDIR\muxbird.exe" "%V"'
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Muxbird" "" "Open in Muxbird"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Muxbird" "Icon" "$INSTDIR\muxbird.exe"
  WriteRegStr HKCU "Software\Classes\Directory\Background\shell\Muxbird\command" "" '"$INSTDIR\muxbird.exe" "%V"'

  ; Optional: mb on the user PATH (only for terminals outside Muxbird; its own panes always have it).
  ; Default off: a Yes/No question (default No), or /ADDTOPATH for a silent install.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/ADDTOPATH" $R1
  IfErrors 0 mb_add_path
  IfSilent mb_path_done
  MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONQUESTION "Add mb (the Muxbird command-line tool) to your PATH?$\r$\n$\r$\nOnly needed for terminals outside Muxbird; its own terminals always have it." IDNO mb_path_done
  mb_add_path:
    nsExec::ExecToLog `${MB_PATH_ADD}`
    Pop $R2
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
  mb_path_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; the optional `cmux` shim (Settings → General) lives next to mb.exe: it goes with it
  Delete "$INSTDIR\cmux.cmd"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey HKCU "Software\Classes\Directory\shell\Muxbird"
  DeleteRegKey HKCU "Software\Classes\Directory\Background\shell\Muxbird"
  nsExec::ExecToLog `${MB_PATH_REMOVE}`
  Pop $R2
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=5000
!macroend
