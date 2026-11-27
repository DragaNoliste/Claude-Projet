@echo off
chcp 65001 >nul
title Controle Production - retirer le demarrage automatique
set "F=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Industrial Photo Annotator (PM2).vbs"
if exist "%F%" (
  del "%F%"
  echo Demarrage automatique retire. L'application continue de tourner jusqu'au prochain redemarrage
  echo ^(pour l'arreter maintenant : pm2 stop annotator^).
) else (
  echo Le demarrage automatique n'etait pas installe.
)
echo.
pause
