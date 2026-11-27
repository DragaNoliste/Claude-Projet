' Controle Production - relance l'application enregistree par "pm2 save"
' a l'ouverture de session Windows, sans fenetre (equivalent de "pm2 resurrect").
' Installe par Installer-demarrage-auto.bat, retire par Retirer-demarrage-auto.bat.
Set sh = CreateObject("WScript.Shell")
pm2 = sh.ExpandEnvironmentStrings("%APPDATA%") & "\npm\pm2.cmd"
sh.Run """" & pm2 & """ resurrect", 0, False
