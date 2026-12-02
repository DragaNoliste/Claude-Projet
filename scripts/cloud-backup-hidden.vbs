' Daily backup of the cloud data, without a window (scheduled task installed by Installer-sauvegarde-cloud.bat).
' Does nothing if the last backup is less than 20 hours old. Result: Sauvegardes\cloud\journal.txt
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
If Not fso.FolderExists("logs") Then fso.CreateFolder "logs"
code = sh.Run("cmd /c npm.cmd run backup:cloud --silent -- --if-older 20 > logs\backup-cloud.log 2>&1", 0, True)
WScript.Quit code
