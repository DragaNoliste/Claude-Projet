@echo off
rem Planifie la sauvegarde quotidienne du cloud (12:30, ou des que le PC est allume ensuite).
rem Retirer avec Retirer-sauvegarde-cloud.bat
cd /d "%~dp0"
set "VBS=%~dp0scripts\cloud-backup-hidden.vbs"
powershell -NoProfile -Command "$ErrorActionPreference = 'Stop'; $a = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ([char]34 + $env:VBS + [char]34); $t = New-ScheduledTaskTrigger -Daily -At 12:30; $s = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries; Register-ScheduledTask -TaskName 'Controle Production - sauvegarde cloud' -Action $a -Trigger $t -Settings $s -Force | Out-Null; Write-Host 'Sauvegarde quotidienne installee (12:30).'"
if errorlevel 1 echo ECHEC : la tache n'a pas ete installee.
echo.
pause
