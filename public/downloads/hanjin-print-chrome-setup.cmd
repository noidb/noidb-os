@echo off
rem NOID-B: register the Hanjin print Chrome link (run once per PC, no admin needed).
rem 2026-12-09: find chrome.exe wherever it is installed, remove any old link first,
rem open chrome.exe directly (same options as the desktop shortcut), then test it.
setlocal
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
reg delete "HKCU\Software\Classes\hanjinprint" /f >nul 2>&1
reg add "HKCU\Software\Classes\hanjinprint" /ve /t REG_SZ /d "URL:Hanjin Print Chrome" /f >nul
reg add "HKCU\Software\Classes\hanjinprint" /v "URL Protocol" /t REG_SZ /d "" /f >nul
reg add "HKCU\Software\Classes\hanjinprint\shell\open\command" /ve /t REG_SZ /d "\"%CHROME%\" --user-data-dir=\"%PROFILE%\" --disable-extensions --disable-background-networking --no-first-run https://focus.hanjin.com/" /f >nul
if errorlevel 1 goto failed

echo.
echo OK. The Hanjin print link is registered.
echo Chrome : %CHROME%
echo Profile: %PROFILE%
echo.
echo The Hanjin print Chrome will now open once as a test.
start "" "hanjinprint:open"
echo.
echo Next: on the NOID-B site, click the Hanjin print button.
echo If Chrome asks to open "Hanjin Print Chrome", tick "Always allow" and click Open.
goto done

:nochrome
echo FAILED. chrome.exe was not found on this PC. Please install Google Chrome first.
goto done

:failed
echo FAILED. The Hanjin print link was not registered.

:done
echo.
pause
