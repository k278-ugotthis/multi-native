@echo off
setlocal
set "BIN=%LOCALAPPDATA%\agy\bin"
if not exist "%BIN%" mkdir "%BIN%"
> "%BIN%\multi-native.cmd" (
  echo @echo off
  echo node "%~dp0multi-native.js" %%*
)
if errorlevel 1 (
  echo [!] Khong tao duoc shim trong %BIN%
  exit /b 1
)
echo Da cai dat. Go "multi-native" o bat ky dau.
