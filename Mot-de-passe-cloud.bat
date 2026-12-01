@echo off
rem Nouveau mot de passe de l'administrateur de la version cloud (saisie sur ce PC uniquement).
title Controle Production - mot de passe cloud
cd /d "%~dp0"
call npm run cloud:password --silent -- --page
echo.
pause
