' Antigravity-NSFW - silent guard launcher
'
' Runs via wscript so there is no console window. That is its only reason
' for existing: a scheduled task calling powershell.exe creates the console
' window BEFORE -WindowStyle Hidden takes effect, so the window flashes.
'
' Usage: put a shortcut to this .vbs in the Startup folder, or double-click.

Option Explicit

Dim shell, fso, kit, cli, nodeExe, out, lines

Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

kit = fso.GetParentFolderName(WScript.ScriptFullName)
cli = kit & "\bin\guard.mjs"

If Not fso.FileExists(cli) Then WScript.Quit 0

' Locate node: prefer the standard install, fall back to PATH lookup.
nodeExe = ""
If fso.FileExists("C:\Program Files\nodejs\node.exe") Then
  nodeExe = "C:\Program Files\nodejs\node.exe"
Else
  On Error Resume Next
  out = shell.Exec("cmd /c where node").StdOut.ReadAll()
  If Len(Trim(out)) > 0 Then
    lines = Split(Replace(out, vbLf, vbCr), vbCr)
    nodeExe = Trim(lines(0))
  End If
  On Error GoTo 0
End If

If nodeExe = "" Then WScript.Quit 0
If Not fso.FileExists(nodeExe) Then WScript.Quit 0

' Mark the child so guard.mjs does not warn about shell-parented launch.
' Accurate here: wscript was started by explorer or Task Scheduler,
' so the process tree is not under any shell's job object.
shell.Environment("PROCESS")("AGY_GUARD_DETACHED") = "1"

' 0 = hidden window, False = do not wait
shell.Run """" & nodeExe & """ """ & cli & """", 0, False
