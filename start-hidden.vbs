Option Explicit

Dim fso, shell, projectDir, nodePath
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

projectDir = fso.GetParentFolderName(WScript.ScriptFullName)
nodePath = "C:\Program Files\nodejs\node.exe"

shell.CurrentDirectory = projectDir
shell.Run """" & nodePath & """ ""server.mjs""", 0, False
