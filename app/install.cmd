@echo off
setlocal
where npm >nul 2>&1
if errorlevel 1 (
  echo [!] Khong tim thay npm. Cai Node.js 18+ truoc: https://nodejs.org
  exit /b 1
)
call npm uninstall -g multi-native >nul 2>&1
call npm install -g "%~dp0.."
if errorlevel 1 (
  echo [!] npm install that bai.
  exit /b 1
)
echo Da cai dat. Go "multi-native" o bat ky dau.
