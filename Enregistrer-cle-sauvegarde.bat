@echo off
rem Enregistre la cle secrete Supabase "backup" copiee dans le presse-papiers, dans .env.backup.local
rem (fichier ignore par Git). La cle n'est jamais affichee.
title Controle Production - cle de sauvegarde
set "KEYFILE=%~dp0.env.backup.local"
powershell -NoProfile -Command "$k = ('' + (Get-Clipboard -Raw)).Trim(); if ($k -match '^sb_secret_[A-Za-z0-9_-]{25,}$') { Set-Content -Encoding ascii -LiteralPath $env:KEYFILE -Value ('SUPABASE_SECRET_KEY=' + $k); Set-Clipboard -Value ' '; Write-Host ('Cle de sauvegarde enregistree (' + $k.Length + ' caracteres).') } else { Write-Host ('Le presse-papiers ne contient pas une cle secrete complete (' + $k.Length + ' caracteres).'); Write-Host 'Dans Supabase, copiez la cle avec son icone de copie, puis relancez ce fichier.' }"
echo.
pause
