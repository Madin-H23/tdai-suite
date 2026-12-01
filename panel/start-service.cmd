@echo off
rem AI Console (tdai-panel) service wrapper - used by scheduled task "AI-Console"
rem Guard: skip if 8460 already listening; otherwise run node+tsx in foreground
rem (task restart-on-failure covers crashes; EADDRINUSE exits nonzero -> retry)
cd /d "%~dp0"
netstat -ano | findstr /c:":8460" | findstr /c:"LISTENING" >nul 2>&1
if not errorlevel 1 exit /b 0
"C:\Program Files\nodejs\node.exe" --import tsx server\index.ts
