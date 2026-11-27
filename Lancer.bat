@echo off
chcp 65001 >nul
title Controle Production
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERREUR] Node.js n'est pas installe.
  echo Telechargez la version LTS sur https://nodejs.org puis relancez ce fichier.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installation des dependances ^(premiere utilisation uniquement^)...
  call npm install
  if errorlevel 1 (
    echo [ERREUR] L'installation a echoue.
    pause
    exit /b 1
  )
)

rem L'application tourne deja (PM2 ou autre fenetre) : on l'ouvre simplement.
netstat -ano | findstr /r /c:":5173 .*LISTENING" >nul
if not errorlevel 1 (
  echo L'application est deja lancee : ouverture de http://localhost:5173
  start "" http://localhost:5173
  timeout /t 3 >nul
  exit /b 0
)

echo Preparation de l'application...
call npm run build >nul
if errorlevel 1 (
  echo [ERREUR] La preparation ^(npm run build^) a echoue.
  pause
  exit /b 1
)

echo.
echo ===============================================================
echo  Controle Production - donnees : data\annotator.db ^(SQLite^)
echo.
echo  Sur ce PC   : http://localhost:5173
echo  Sur le reseau ^(meme Wi-Fi^) :
for /f "usebackq delims=" %%i in (`powershell -NoProfile -Command "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' }).IPAddress"`) do echo                http://%%i:5173
echo.
echo  Fermez cette fenetre pour arreter l'application.
echo ===============================================================
echo.
start "" http://localhost:5173
node server\index.mjs
pause
