' Runs Code Reviewer commands without a console window (keeps focus on the app you selected code in).
'   wscript launch.vbs serve   → start the app and open it
'   wscript launch.vbs snip    → analyze the current selection (bound to Ctrl+Alt+S)
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)))
cmd = "snip"
If WScript.Arguments.Count > 0 Then cmd = WScript.Arguments(0)
Set sh = CreateObject("WScript.Shell")
sh.Run "node """ & root & "\bin\code-reviewer.js"" " & cmd, 0, False
