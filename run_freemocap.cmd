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
where wt >nul 2>nul
if errorlevel 1 (
    start "FreeMoCap Server" /d "%~dp0." cmd /c "%~f0" server
    start "FreeMoCap UI" /d "%~dp0." cmd /c "%~f0" window
) else (
    start "" wt -w new --title FreeMoCap --suppressApplicationTitle -d . cmd /c "%~f0" server ; split-pane -H -s 0.3 --title FreeMoCap --suppressApplicationTitle -d . cmd /c "%~f0" window
)
exit /b 0

:server
rem A worktree has no Python environment of its own and uses that of the main checkout.
set "main=%~dp0."
for /f "delims=" %%g in ('git rev-parse --path-format^=absolute --git-common-dir 2^>nul') do set "main=%%~dpg."
uv run --project "%main%" python -m freemocap
rem -1: ended by the :window part.
if %errorlevel%==-1 exit /b 0
exit /b

:window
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
curl.exe --fail --silent --output nul --retry 60 --retry-delay 1 --retry-connrefused http://127.0.0.1:53117/health
if errorlevel 1 (
    echo FreeMoCap server did not respond on http://127.0.0.1:53117/health.
    pause
    exit /b 1
)
call npm run dev
set "result=%errorlevel%"
rem On Windows the server sometimes hangs while it stops, waiting for a connection that is gone. It gets 30 seconds.
powershell -NoProfile -Command "$port = Get-NetTCPConnection -LocalPort 53117 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($port) { $server = Get-Process -Id $port.OwningProcess; $null = $server.Handle; curl.exe --silent --output nul --max-time 10 --request POST http://127.0.0.1:53117/shutdown; if (-not $server.WaitForExit(30000)) { $server.Kill() } }"
exit /b %result%
