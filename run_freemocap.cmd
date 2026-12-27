@echo off
rem Double-click: starts the server and the UI from the code in this folder. Closing the FreeMoCap window stops both.
cd /d "%~dp0"
if not "%~1"=="" goto %~1

powershell -NoProfile -Command "exit @(Get-Process electron -ErrorAction SilentlyContinue | Where-Object Path -Like '*\freemocap-ui\node_modules\*').Count"
if errorlevel 1 (
    echo FreeMoCap is already open. Close it first.
    pause
    exit /b
)
start "" wt -w new --title FreeMoCap --suppressApplicationTitle -d . cmd /c "%~f0" server ; split-pane -H -s 0.3 --title FreeMoCap --suppressApplicationTitle -d . cmd /c "%~f0" window
exit /b

:server
rem A worktree has no Python environment of its own and uses that of the main checkout.
set "main=%~dp0."
for /f "delims=" %%g in ('git rev-parse --path-format^=absolute --git-common-dir 2^>nul') do set "main=%%~dpg."
uv run --project "%main%" python -m freemocap
exit /b

:window
cd freemocap-ui
powershell -NoProfile -Command "if ((Get-Item package-lock.json).LastWriteTime -gt (Get-Item node_modules\.package-lock.json -ErrorAction SilentlyContinue).LastWriteTime) { exit 1 }"
if errorlevel 1 call npm install
rem The UI asks for the microphones only once, when it opens.
curl --silent --output nul --retry 60 --retry-delay 1 --retry-connrefused http://127.0.0.1:53117/health
call npm run dev
set "result=%errorlevel%"
curl --silent --output nul --request POST http://127.0.0.1:53117/shutdown
exit /b %result%
