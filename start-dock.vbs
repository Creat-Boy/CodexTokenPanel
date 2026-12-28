Option Explicit

Dim fso, shell, projectDir, psPath, scriptPath, command
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

projectDir = fso.GetParentFolderName(WScript.ScriptFullName)
psPath = "C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
scriptPath = projectDir & "\dock.ps1"
command = """" & psPath & """ -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & scriptPath & """"

shell.CurrentDirectory = projectDir
shell.Run command, 0, False
