; Clean install for the Windows installer.
;
; electron-builder already replaces an earlier copy registered under this app's
; own key. This file adds what that does not cover:
;   - says what will be removed, and lets people stop before anything changes
;   - refuses to continue if the app folder holds someone's setup or media
;   - removes entries left by other copies, and entries whose files are gone
;   - moves older Stack-Setup-*.exe files into a dated folder (never deletes)
; An in-place update (/STACKSETUPUPDATE, started by the app) does none of
; that: it replaces the app where it is and leaves everything else alone.
;
; Rules: no folder is ever deleted recursively here, and only exact, known names
; are acted on. src/core/cleaninstall.js follows the same rules and shows the
; same list in the app; test/cleaninstall.test.js keeps the two in step.
;
; electron-builder compiles this twice and treats warnings as errors, so
; everything is left out of the pass that only builds the uninstaller.

!ifndef BUILD_UNINSTALLER

!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"

!define CS_NAME "Stack Setup"
!define CS_PUBLISHER "torrentsec"
!define CS_UNINSTALLER "Uninstall Stack Setup.exe"
!define CS_QUARANTINE "Old Stack Setup installers"
!define CS_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall"
!define CS_KEY_32 "Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"
!define CS_KEPT "Your setup folder, settings, .env file, downloads and media are not touched."

Var csIndex      ; position in the list of installed programs
Var csKey        ; its registry key name
Var csName       ; DisplayName
Var csPublisher
Var csUninst     ; UninstallString
Var csExe        ; uninstaller path taken from it
Var csDir        ; folder the uninstaller is in
Var csOurs       ; "1" when the entry is certainly this app
Var csText       ; input of csIsVersion
Var csValid      ; output of csIsVersion
Var csPos
Var csChar
Var csDigit
Var csPath       ; input of csLooksLikeStack
Var csHolds      ; "1" when a folder holds a setup or media
Var csBlocked    ; the folder that stopped the install, if any
Var csList       ; what the message lists
Var csLeft       ; what could not be removed
Var csFolder     ; folder searched for old installers
Var csFind
Var csFile
Var csRest
Var csOld
Var csMove       ; "1" to move old installers, "0" only to list them
Var csUpdate     ; "1" for an in-place update started by the app itself
Var csStamp      ; date folder, for example 2026-12-28
Var csTarget
Var csDay
Var csMonth
Var csYear
Var csWeekday
Var csHour
Var csMinute
Var csSecond

; Is $csText digits and dots, starting with a digit?
Function csIsVersion
  StrCpy $csValid "0"
  StrCpy $csPos 0
  ${Do}
    StrCpy $csChar $csText 1 $csPos
    ${If} $csChar == ""
      ${ExitDo}
    ${EndIf}
    IntOp $csDigit $csChar + 0
    ${If} $csChar == $csDigit
      StrCpy $csValid "1"
    ${ElseIf} $csChar == "."
    ${AndIf} $csPos > 0
      StrCpy $csValid "1"
    ${Else}
      StrCpy $csValid "0"
      ${ExitDo}
    ${EndIf}
    IntOp $csPos $csPos + 1
  ${Loop}
FunctionEnd

!macro csSign NAME
  ${If} ${FileExists} "$csPath\${NAME}"
    StrCpy $csHolds "1"
  ${EndIf}
!macroend

; Sets $csHolds to "1" if $csPath looks like a setup or media folder. Never
; resets it. The same names are in STACK_SIGNS in cleaninstall.js.
Function csLooksLikeStack
  !insertmacro csSign ".stack-setup.json"
  !insertmacro csSign ".env"
  !insertmacro csSign "compose.yaml"
  !insertmacro csSign "torrents\movies"
  !insertmacro csSign "torrents\tv"
  !insertmacro csSign "media\movies"
  !insertmacro csSign "media\tv"
FunctionEnd

; Does $csDir, or a folder directly in it, hold a setup or media?
Function csAppFolderHoldsStack
  StrCpy $csHolds "0"
  ${If} $csDir != ""
    StrCpy $csPath $csDir
    Call csLooksLikeStack
    FindFirst $csFind $csFile "$csDir\*.*"
    ${DoWhile} $csFile != ""
      ${If} $csFile != "."
      ${AndIf} $csFile != ".."
        StrCpy $csPath "$csDir\$csFile"
        Call csLooksLikeStack
      ${EndIf}
      FindNext $csFind $csFile
    ${Loop}
    FindClose $csFind
    ${If} $csHolds == "1"
      StrCpy $csBlocked $csDir
    ${EndIf}
  ${EndIf}
  ClearErrors
FunctionEnd

; Is the entry just read this app? Needs the exact name (with or without a
; version), our publisher or none, and a quoted path to our uninstaller.
Function csCheckEntry
  StrCpy $csOurs "0"
  StrCpy $csExe ""
  StrCpy $csDir ""
  StrCpy $csValid "0"
  StrCpy $csText $csName "" 11
  ${If} $csText == ""
    StrCpy $csValid "1"
  ${Else}
    StrCpy $csChar $csText 1
    ${If} $csChar == " "
      StrCpy $csText $csText "" 1
      Call csIsVersion
    ${EndIf}
  ${EndIf}
  StrCpy $csText $csName 11
  StrCpy $csChar $csUninst 1
  ${If} $csValid == "1"
  ${AndIf} $csText == "${CS_NAME}"
  ${AndIf} $csChar == '"'
    StrCpy $csPos 1
    ${Do}
      StrCpy $csChar $csUninst 1 $csPos
      ${If} $csChar == '"'
        IntOp $csPos $csPos - 1
        StrCpy $csExe $csUninst $csPos 1
        ${ExitDo}
      ${ElseIf} $csChar == ""
        ${ExitDo}
      ${EndIf}
      IntOp $csPos $csPos + 1
    ${Loop}
    ${If} $csExe != ""
      ${GetFileName} "$csExe" $csText
      ${GetParent} "$csExe" $csDir
      ${If} $csText == "${CS_UNINSTALLER}"
      ${AndIf} $csDir != ""
        ${If} $csPublisher == ""
        ${OrIf} $csPublisher == "${CS_PUBLISHER}"
          StrCpy $csOurs "1"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ClearErrors
FunctionEnd

; Add $csText to the list, within the length a message can show.
Function csAddToList
  StrLen $csPos $csList
  ${If} $csPos < 360
    StrCpy $csList "$csList   -  $csText$\r$\n"
  ${EndIf}
FunctionEnd

!macro csListUser ROOT KEY
  Call csAppFolderHoldsStack
  ${If} $csName != "${CS_NAME} ${VERSION}"
  ${OrIf} $csKey != "${UNINSTALL_APP_KEY}"
    StrCpy $csText "Remove: $csName (the app only)"
    Call csAddToList
  ${EndIf}
!macroend

!macro csListMachine ROOT KEY
  Call csAppFolderHoldsStack
  StrCpy $csText "Remove: $csName, installed for everyone (Windows asks first)"
  Call csAddToList
!macroend

!macro csActUser ROOT KEY
  ${If} ${FileExists} "$csExe"
    ; Our own key is left to electron-builder, which runs that uninstaller next.
    ${If} $csKey != "${UNINSTALL_APP_KEY}"
    ${AndIf} ${FileExists} "$csDir\${CS_NAME}.exe"
      ; Run a copy, so that it can be waited for and can delete itself.
      InitPluginsDir
      CopyFiles /SILENT /FILESONLY "$csExe" "$PLUGINSDIR\cs-old-uninstaller.exe"
      ExecWait '"$PLUGINSDIR\cs-old-uninstaller.exe" /S /KEEP_APP_DATA /currentuser --keep-shortcuts _?=$csDir'
      Delete "$PLUGINSDIR\cs-old-uninstaller.exe"
    ${EndIf}
  ${Else}
    ; The program is gone and only its entry is left.
    DeleteRegKey ${ROOT} "${KEY}\$csKey"
    ${If} $csKey == "${UNINSTALL_APP_KEY}"
      ; These point at nothing. The install that follows makes new ones.
      Delete "$DESKTOP\${CS_NAME}.lnk"
      Delete "$SMPROGRAMS\${CS_NAME}.lnk"
    ${EndIf}
  ${EndIf}
!macroend

; Needs permission, so it is skipped when silent. The uninstaller is started from
; its own protected folder, never from a copy other programs could change.
!macro csActMachine ROOT KEY
  ${IfNot} ${Silent}
    ${If} ${FileExists} "$csExe"
    ${AndIf} ${FileExists} "$csDir\${CS_NAME}.exe"
      ClearErrors
      ExecShell "runas" "$csExe" "/S /allusers"
      ${IfNot} ${Errors}
        ; It returns at once, so wait up to a minute for its entry to go.
        StrCpy $csPos 0
        ${Do}
          Sleep 500
          ReadRegStr $csText ${ROOT} "${KEY}\$csKey" "DisplayName"
          IntOp $csPos $csPos + 1
          ${If} $csText == ""
          ${OrIf} $csPos > 120
            ${ExitDo}
          ${EndIf}
        ${Loop}
      ${EndIf}
    ${EndIf}
    ReadRegStr $csText ${ROOT} "${KEY}\$csKey" "DisplayName"
    ${If} $csText != ""
      StrCpy $csLeft $csText
    ${EndIf}
  ${EndIf}
!macroend

; Go through one list of installed programs. ACTION is one of the macros above.
!macro csScan ACTION ROOT KEY
  StrCpy $csIndex 0
  ${Do}
    EnumRegKey $csKey ${ROOT} "${KEY}" $csIndex
    ${If} $csKey == ""
      ${ExitDo}
    ${EndIf}
    ReadRegStr $csName ${ROOT} "${KEY}\$csKey" "DisplayName"
    ReadRegStr $csPublisher ${ROOT} "${KEY}\$csKey" "Publisher"
    ReadRegStr $csUninst ${ROOT} "${KEY}\$csKey" "UninstallString"
    Call csCheckEntry
    ${If} $csOurs == "1"
      !insertmacro ${ACTION} ${ROOT} "${KEY}"
      ; Later keys move up by one when this one has gone.
      ReadRegStr $csName ${ROOT} "${KEY}\$csKey" "DisplayName"
      ${If} $csName == ""
        IntOp $csIndex $csIndex - 1
      ${EndIf}
    ${EndIf}
    IntOp $csIndex $csIndex + 1
  ${Loop}
  ClearErrors
!macroend

; Is $csFile an installer older than this one? Only names this project has
; released count: Stack-Setup-<version>-<arch>.exe, or a browser's " (1)" copy.
Function csCheckInstaller
  StrCpy $csOld "0"
  StrCpy $csPos 12
  ${Do}
    StrCpy $csChar $csFile 1 $csPos
    ${If} $csChar == "-"
    ${OrIf} $csChar == ""
      ${ExitDo}
    ${EndIf}
    IntOp $csPos $csPos + 1
  ${Loop}
  StrCpy $csRest $csFile "" $csPos
  IntOp $csPos $csPos - 12
  StrCpy $csText $csFile $csPos 12
  Call csIsVersion
  ${If} $csValid == "1"
    StrCpy $csValid "0"
    StrCpy $csChar $csRest "" -5
    ${If} $csRest == "-x64.exe"
    ${OrIf} $csRest == "-arm64.exe"
    ${OrIf} $csRest == "-ia32.exe"
      StrCpy $csValid "1"
    ${ElseIf} $csChar == ").exe"
      StrCpy $csChar $csRest 6
      ${If} $csChar == "-x64 ("
        StrCpy $csValid "1"
      ${EndIf}
      StrCpy $csChar $csRest 7
      ${If} $csChar == "-ia32 ("
        StrCpy $csValid "1"
      ${EndIf}
      StrCpy $csChar $csRest 8
      ${If} $csChar == "-arm64 ("
        StrCpy $csValid "1"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $csValid == "1"
    ${VersionCompare} "$csText" "${VERSION}" $csChar
    ${If} $csChar == "2"
    ${AndIf} "$csFolder\$csFile" != "$EXEPATH"
    ${AndIfNot} ${FileExists} "$csFolder\$csFile\*.*"
      StrCpy $csOld "1"
    ${EndIf}
  ${EndIf}
FunctionEnd

; Move $csFile into a dated folder beside it. A rename within one folder either
; happens or does not. Anything in the way means the file stays where it is.
Function csMoveInstaller
  StrCpy $csTarget "$csFolder\${CS_QUARANTINE}\$csStamp"
  CreateDirectory "$csTarget"
  ${IfNot} ${FileExists} "$csTarget\$csFile"
    Rename "$csFolder\$csFile" "$csTarget\$csFile"
  ${EndIf}
  ; Without /r these only remove folders that are empty.
  RMDir "$csTarget"
  RMDir "$csFolder\${CS_QUARANTINE}"
  ClearErrors
FunctionEnd

Function csSearchFolder
  ${If} $csFolder != ""
    StrCpy $csHolds "0"
    StrCpy $csPath $csFolder
    Call csLooksLikeStack
    ${If} $csHolds == "0"
      FindFirst $csFind $csFile "$csFolder\Stack-Setup-*.exe"
      ${DoWhile} $csFile != ""
        Call csCheckInstaller
        ${If} $csOld == "1"
          ${If} $csMove == "1"
            Call csMoveInstaller
          ${Else}
            StrCpy $csText "Move, not delete: $csFile"
            Call csAddToList
          ${EndIf}
        ${EndIf}
        FindNext $csFind $csFile
      ${Loop}
      FindClose $csFind
    ${EndIf}
  ${EndIf}
  ClearErrors
FunctionEnd

; Downloads, Desktop and Public only. Folders inside them are not searched.
Function csSearchFolders
  ${GetTime} "" "L" $csDay $csMonth $csYear $csWeekday $csHour $csMinute $csSecond
  StrCpy $csStamp "$csYear-$csMonth-$csDay"

  ; Downloads can be moved to another drive, so ask Windows where it is.
  ReadRegStr $csFolder HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders" "{374DE290-123F-4565-9164-39C4925E467B}"
  ${If} $csFolder == ""
    StrCpy $csFolder "$PROFILE\Downloads"
  ${Else}
    ExpandEnvStrings $csFolder $csFolder
  ${EndIf}
  Call csSearchFolder

  StrCpy $csFolder "$DESKTOP"
  Call csSearchFolder

  ReadEnvStr $csTarget "PUBLIC"
  ${If} $csTarget != ""
    StrCpy $csFolder $csTarget
    Call csSearchFolder
    ReadEnvStr $csTarget "PUBLIC"
    StrCpy $csFolder "$csTarget\Downloads"
    Call csSearchFolder
    ReadEnvStr $csTarget "PUBLIC"
    StrCpy $csFolder "$csTarget\Desktop"
    Call csSearchFolder
  ${EndIf}
  ClearErrors
FunctionEnd

; Runs before anything is installed or removed.
!macro customInit
  StrCpy $csList ""
  StrCpy $csLeft ""
  StrCpy $csBlocked ""
  StrCpy $csMove "0"
  StrCpy $csUpdate "0"
  ${GetOptions} $CMDLINE "/STACKSETUPUPDATE" $csText
  ${IfNot} ${Errors}
    StrCpy $csUpdate "1"
  ${EndIf}
  ClearErrors

  ; First only look. Replacing the app empties its folder, so a setup kept in
  ; there would be lost: stop instead.
  StrCpy $csDir $INSTDIR
  Call csAppFolderHoldsStack
  !insertmacro csScan csListUser HKCU "${CS_KEY}"
  !insertmacro csScan csListMachine HKLM "${CS_KEY}"
  !insertmacro csScan csListMachine HKLM "${CS_KEY_32}"
  ${If} $csBlocked != ""
    MessageBox MB_OK|MB_ICONSTOP "Nothing has been changed.$\r$\n$\r$\nThis folder belongs to the Stack Setup app, but it also holds your setup or media:$\r$\n$csBlocked$\r$\n$\r$\nInstalling would empty it. Move your files to another folder, then run this installer again." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
  ${If} $csUpdate != "1"
    Call csSearchFolders
  ${EndIf}

  ${If} $csList != ""
  ${AndIf} $csUpdate != "1"
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "Stack Setup ${VERSION} will replace earlier copies:$\r$\n$\r$\n$csList$\r$\nOld installers go to a folder named $\"${CS_QUARANTINE}$\" beside where they are now.$\r$\n$\r$\n${CS_KEPT}$\r$\n$\r$\nChoose OK to continue, or Cancel to change nothing." /SD IDOK IDOK csContinue
    SetErrorLevel 1
    Quit
    csContinue:
  ${EndIf}

  ; An in-place update replaces only this app, in its own folder, through
  ; electron-builder's own upgrade path. Other copies and old installer
  ; files are left exactly where they are: no archive, no quarantine.
  ${If} $csUpdate != "1"
    !insertmacro csScan csActUser HKCU "${CS_KEY}"
    !insertmacro csScan csActMachine HKLM "${CS_KEY}"
    !insertmacro csScan csActMachine HKLM "${CS_KEY_32}"
  ${EndIf}
  ${If} $csLeft != ""
    MessageBox MB_OK|MB_ICONINFORMATION "$csLeft is still installed for everyone on this PC. You can remove it later in Windows Settings, under Apps.$\r$\n$\r$\n${CS_KEPT}" /SD IDOK
  ${EndIf}
!macroend

; Runs once the new version is in place, so a failed install moves nothing.
!macro customInstall
  ${If} $csUpdate != "1"
    StrCpy $csMove "1"
    Call csSearchFolders
  ${EndIf}
!macroend

!endif
