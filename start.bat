@echo off
REM One-click launcher for the Precursor screener. Double-click to start the app in its own
REM window (independent of any Claude session), then open http://localhost:3001.
cd /d "%~dp0"

if not exist "node_modules" (
    echo Installing packages...
    call npm install || goto :error
)
if not exist ".env.local" (
    echo .env.local is missing. Copy .env.example to .env.local and add your API keys.
    pause
    exit /b 1
)

echo Starting Precursor on http://localhost:3001  (close this window to stop it)
start "" http://localhost:3001
call npx next dev -p 3001
exit /b 0

:error
echo Setup failed - see the message above.
pause
exit /b 1
