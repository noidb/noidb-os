@echo off
rem NOID-B: one-time setup for the Hanjin auto print helper (run once; it asks for administrator permission).
setlocal
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
set "DIR=%LOCALAPPDATA%\NoidbHanjin"
if not exist "%DIR%" mkdir "%DIR%"
rem The launcher downloads the newest helper each time and falls back to the saved copy when offline.
> "%DIR%\run.ps1" echo $d = Join-Path $env:LOCALAPPDATA 'NoidbHanjin'
>> "%DIR%\run.ps1" echo $f = Join-Path $d 'hanjin_auto_print.ps1'
>> "%DIR%\run.ps1" echo try { Invoke-WebRequest -UseBasicParsing 'https://noidb-os.vercel.app/downloads/hanjin_auto_print.ps1' -OutFile ($f + '.new') -TimeoutSec 15; if ((Get-Item ($f + '.new')).Length -gt 5000) { Move-Item ($f + '.new') $f -Force } } catch {}
>> "%DIR%\run.ps1" echo ^& powershell -NoProfile -ExecutionPolicy Bypass -File $f
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing 'https://noidb-os.vercel.app/downloads/hanjin_auto_print.ps1' -OutFile '%DIR%\hanjin_auto_print.ps1' -TimeoutSec 30 } catch { exit 1 }"
if errorlevel 1 goto failed
reg add "HKCU\Software\Classes\hanjinauto" /ve /t REG_SZ /d "URL:Hanjin Auto Print" /f >nul
reg add "HKCU\Software\Classes\hanjinauto" /v "URL Protocol" /t REG_SZ /d "" /f >nul
reg add "HKCU\Software\Classes\hanjinauto\shell\open\command" /ve /t REG_SZ /d "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"%DIR%\run.ps1\"" /f >nul
if errorlevel 1 goto failed
rem Output-set print helper: waits for the combined PDF in Google Drive and sends it to the Windows default printer.
powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing 'https://noidb-os.vercel.app/downloads/print_shipment_documents.ps1' -OutFile '%DIR%\print_shipment_documents.ps1' -TimeoutSec 30 } catch { exit 1 }"
if errorlevel 1 goto failed
reg add "HKCU\Software\Classes\noidbprint" /ve /t REG_SZ /d "URL:NOID-B Output Set Print" /f >nul
reg add "HKCU\Software\Classes\noidbprint" /v "URL Protocol" /t REG_SZ /d "" /f >nul
reg add "HKCU\Software\Classes\noidbprint\shell\open\command" /ve /t REG_SZ /d "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"%DIR%\print_shipment_documents.ps1\" \"%%1\"" /f >nul
if errorlevel 1 goto failed
rem Dedicated Hanjin Chrome: debug port (this PC only) + silent printing.
set "CHROME="
for /f "tokens=2,*" %%A in ('reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" /ve 2^>nul ^| find "REG_SZ"') do set "CHROME=%%B"
if not defined CHROME for /f "tokens=2,*" %%A in ('reg query "HKLM\Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" /ve 2^>nul ^| find "REG_SZ"') do set "CHROME=%%B"
if defined CHROME set "CHROME=%CHROME:"=%"
if defined CHROME if not exist "%CHROME%" set "CHROME="
if not defined CHROME if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe" set "CHROME=%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"
if not defined CHROME goto nochrome
set "PROFILE=%LOCALAPPDATA%\HanjinPrintChrome"
reg add "HKCU\Software\Classes\hanjinprint" /ve /t REG_SZ /d "URL:Hanjin Print Chrome" /f >nul
reg add "HKCU\Software\Classes\hanjinprint" /v "URL Protocol" /t REG_SZ /d "" /f >nul
reg add "HKCU\Software\Classes\hanjinprint\shell\open\command" /ve /t REG_SZ /d "\"%CHROME%\" --user-data-dir=\"%PROFILE%\" --remote-debugging-port=9333 --remote-debugging-address=127.0.0.1 --disable-extensions --kiosk-printing --disable-background-networking --no-first-run https://focus.hanjin.com/" /f >nul
rem OK-button watcher (auto start at logon, administrator).
if exist "%~dp0hanjin_ok_watcher.ps1" copy /y "%~dp0hanjin_ok_watcher.ps1" "%DIR%\hanjin_ok_watcher.ps1" >nul
if exist "%DIR%\hanjin_ok_watcher.ps1" schtasks /create /tn "NOIDB Hanjin OK Watcher" /tr "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"%DIR%\hanjin_ok_watcher.ps1\"" /sc onlogon /rl highest /f >nul
echo.
echo Done. You can close this window. Use the site button "Hanjin auto print".
goto done
:nochrome
echo FAILED. chrome.exe was not found.
goto done
:failed
echo FAILED. Setup could not finish (internet or permission problem).
:done
echo.
pause
