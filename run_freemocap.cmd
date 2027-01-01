@echo off
rem Double-click: starts the server and the UI from the code in this folder. Closing the FreeMoCap window stops both.
cd /d "%~dp0"
if not "%~1"=="" goto %~1

powershell -NoProfile -Command "exit @(Get-Process electron -ErrorAction SilentlyContinue | Where-Object Path -Like '*\freemocap-ui\node_modules\*').Count"
if errorlevel 1 (
    echo FreeMoCap is already open. Close it first.
    pause
    exit /b 1
)
set "statusfile=%TEMP%\freemocap-server-%RANDOM%-%RANDOM%.exit"
if exist "%statusfile%" del /q "%statusfile%" >nul 2>nul
where wt >nul 2>nul
if errorlevel 1 (
    start "FreeMoCap Server" /d "%~dp0." cmd /c "%~f0" server "%statusfile%"
    start "FreeMoCap UI" /d "%~dp0." cmd /c "%~f0" window "%statusfile%"
) else (
    start "" wt -w new --title FreeMoCap --suppressApplicationTitle -d . cmd /c "%~f0" server "%statusfile%" ; split-pane -H -s 0.3 --title FreeMoCap --suppressApplicationTitle -d . cmd /c "%~f0" window "%statusfile%"
)
exit /b 0

:server
set "statusfile=%~2"
rem A worktree has no Python environment of its own and uses that of the main checkout.
set "main=%~dp0."
for /f "delims=" %%g in ('git rev-parse --path-format^=absolute --git-common-dir 2^>nul') do set "main=%%~dpg."
call uv run --frozen --project "%main%" python -m freemocap
set "code=%errorlevel%"
if not "%statusfile%"=="" >"%statusfile%" echo %code%
rem -1: ended by the :window part.
if "%code%"=="-1" exit /b 0
if not "%code%"=="0" (
    echo.
    echo FreeMoCap server exited with code %code%.
    pause
)
exit /b %code%

:window
set "statusfile=%~2"
cd /d "%~dp0freemocap-ui"
powershell -NoProfile -Command "if ((Get-Item package-lock.json).LastWriteTime -gt (Get-Item node_modules\.package-lock.json -ErrorAction SilentlyContinue).LastWriteTime) { exit 1 }"
if errorlevel 1 (
    call npm install
    if errorlevel 1 (
        echo npm install failed.
        pause
        exit /b 1
    )
)
rem The UI asks for the microphones only once, when it opens.
set "ready=0"
for /l %%i in (1,1,60) do (
    curl.exe --fail --silent --output nul --max-time 1 http://127.0.0.1:53117/health
    if not errorlevel 1 (
        set "ready=1"
        goto :window_ready
    )
    if not "%statusfile%"=="" if exist "%statusfile%" goto :server_exited
    ping -n 2 127.0.0.1 >nul
)
:window_ready
if not "%ready%"=="1" (
    echo FreeMoCap server did not respond on http://127.0.0.1:53117/health.
    if not "%statusfile%"=="" del /q "%statusfile%" >nul 2>nul
    pause
    exit /b 1
)
call npm run dev
set "result=%errorlevel%"
if not "%statusfile%"=="" del /q "%statusfile%" >nul 2>nul
rem On Windows the server sometimes hangs while it stops, waiting for a connection that is gone. It gets 30 seconds.
powershell -NoProfile -Command "$port = Get-NetTCPConnection -LocalPort 53117 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($port) { $server = Get-Process -Id $port.OwningProcess; $null = $server.Handle; curl.exe --silent --output nul --max-time 10 --request POST http://127.0.0.1:53117/shutdown; if (-not $server.WaitForExit(30000)) { $server.Kill() } }"
exit /b %result%

:server_exited
set "server_code="
set /p server_code=<"%statusfile%"
del /q "%statusfile%" >nul 2>nul
echo FreeMoCap server exited before becoming ready (exit code %server_code%). See the server pane above for details.
pause
exit /b 1
