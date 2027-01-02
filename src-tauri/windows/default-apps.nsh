; Offers Papyrash for text files: in "Open with", and on its own page in Settings > Default apps.
; It never takes a file type over by itself. The name "Papyrash" is also used in src/default_app.rs.

!macro PAPYRASH_EACH_TYPE DO
  !insertmacro ${DO} "txt"
  !insertmacro ${DO} "log"
  !insertmacro ${DO} "md"
  !insertmacro ${DO} "markdown"
  !insertmacro ${DO} "html"
  !insertmacro ${DO} "htm"
  !insertmacro ${DO} "css"
  !insertmacro ${DO} "json"
  !insertmacro ${DO} "js"
  !insertmacro ${DO} "ts"
  !insertmacro ${DO} "csv"
  !insertmacro ${DO} "xml"
  !insertmacro ${DO} "yml"
  !insertmacro ${DO} "yaml"
  !insertmacro ${DO} "py"
!macroend

!macro PAPYRASH_ADD EXT
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Papyrash.Text" ""
  WriteRegStr SHCTX "Software\Papyrash\Capabilities\FileAssociations" ".${EXT}" "Papyrash.Text"
!macroend

!macro PAPYRASH_REMOVE EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "Papyrash.Text"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "Software\Classes\Papyrash.Text" "" "Text file"
  WriteRegStr SHCTX "Software\Classes\Papyrash.Text\DefaultIcon" "" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr SHCTX "Software\Classes\Papyrash.Text\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr SHCTX "Software\Papyrash\Capabilities" "ApplicationName" "Papyrash"
  WriteRegStr SHCTX "Software\Papyrash\Capabilities" "ApplicationDescription" "A quiet, local-first writing pad"
  WriteRegStr SHCTX "Software\Papyrash\Capabilities" "ApplicationIcon" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  ; Tauri adds the type "Papyrash note" itself, from tauri.windows.conf.json.
  WriteRegStr SHCTX "Software\Papyrash\Capabilities\FileAssociations" ".ash" "Papyrash note"
  !insertmacro PAPYRASH_EACH_TYPE PAPYRASH_ADD
  WriteRegStr SHCTX "Software\RegisteredApplications" "Papyrash" "Software\Papyrash\Capabilities"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ; An update runs the old uninstaller first, and the new version adds all of this again.
  DeleteRegValue SHCTX "Software\RegisteredApplications" "Papyrash"
  DeleteRegKey SHCTX "Software\Papyrash\Capabilities"
  DeleteRegKey /ifempty SHCTX "Software\Papyrash"
  DeleteRegKey SHCTX "Software\Classes\Papyrash.Text"
  !insertmacro PAPYRASH_EACH_TYPE PAPYRASH_REMOVE
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
