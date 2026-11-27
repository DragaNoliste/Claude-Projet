@echo off
chcp 65001 >nul
title Controle Production - demarrage automatique
cd /d "%~dp0"

where pm2 >nul 2>nul
if errorlevel 1 (
  echo [ERREUR] PM2 n'est pas installe. Tapez d'abord : npm install -g pm2
  pause
  exit /b 1
)

rem Enregistre l'etat actuel de PM2 (l'application doit etre lancee : pm2 start ecosystem.config.cjs)
call pm2 save >nul

set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
copy /y "scripts\pm2-autostart.vbs" "%STARTUP%\Industrial Photo Annotator (PM2).vbs" >nul
if errorlevel 1 (
  echo [ERREUR] Impossible de copier le fichier dans le dossier Demarrage.
  pause
  exit /b 1
)

echo.
echo Demarrage automatique installe.
echo A chaque ouverture de session Windows, l'application sera relancee
echo en arriere-plan sur http://localhost:5173
echo.
echo Fichier cree : %STARTUP%\Industrial Photo Annotator (PM2).vbs
echo Pour l'enlever : Retirer-demarrage-auto.bat
echo.
pause
