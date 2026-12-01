@echo off
rem ============================================================
rem tdai-panel one-click launcher (ASCII only: cmd reads GBK)
rem Double-click = panel + gateway ready + browser opened.
rem Both services run HIDDEN (Start-Process -WindowStyle Hidden):
rem closing terminals never kills them. Stop via Task Manager
rem (node.exe) or: powershell "Stop-Process -Name tsx -Force"
rem   1. Inject vendor env vars by re-executing the `set` lines
rem      from the official gateway bat (incl. TDAI_KEY_*). Key
rem      VALUES stay in process env only - never echoed here.
rem      NOTE (2026-10-16): source = v3 bat (start-gateway-hidden-v3.bat).
rem      It was the v2 bat until the full v3 migration — injecting v2's
rem      set lines also forced TDAI_GATEWAY_CONFIG to the v2 yaml.
rem   2. If panel (8460) is not listening, start it hidden with
rem      the repo-local tsx (faster than npx resolution).
rem   3. If gateway (8420) is not listening, raise it via the
rem      official (v3) bat, hidden as well.
rem   4. Open the browser to the panel.
rem To make it autostart at logon, copy a shortcut of this bat
rem into the Startup folder - no script change needed.
rem ============================================================
for /f "usebackq tokens=* delims=" %%L in (`findstr /b /c:"set " "D:\develop\TencentDB-Agent-Memory\start-gateway-hidden-v3.bat"`) do %%L

netstat -ano | findstr /c:":8460" | findstr /c:"LISTENING" >nul 2>&1
if errorlevel 1 (
  powershell.exe -NoProfile -Command "Start-Process -FilePath 'D:\Develop\tdai-panel\node_modules\.bin\tsx.cmd' -ArgumentList 'server\index.ts' -WorkingDirectory 'D:\Develop\tdai-panel' -WindowStyle Hidden"
  timeout /t 2 /nobreak >nul
)

netstat -ano | findstr /c:":8420" | findstr /c:"LISTENING" >nul 2>&1
if errorlevel 1 (
  powershell.exe -NoProfile -Command "Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','D:\develop\TencentDB-Agent-Memory\start-gateway-hidden-v3.bat' -WindowStyle Hidden"
)

start "" http://127.0.0.1:8460/
