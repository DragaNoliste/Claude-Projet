@echo off
rem Sauvegarde des donnees du cloud sur ce PC (Sauvegardes\cloud), maintenant.
title Controle Production - sauvegarde cloud
cd /d "%~dp0"
call npm run backup:cloud --silent
echo.
pause
