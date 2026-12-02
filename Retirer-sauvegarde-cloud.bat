@echo off
rem Retire la sauvegarde quotidienne du cloud (les sauvegardes deja faites sont conservees).
powershell -NoProfile -Command "Unregister-ScheduledTask -TaskName 'Controle Production - sauvegarde cloud' -Confirm:$false; Write-Host 'Sauvegarde quotidienne retiree.'"
echo.
pause
