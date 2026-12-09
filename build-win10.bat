@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo ===================================================
echo LiteM Windows 10 Standalone Builder (.exe)
echo ===================================================
echo.

:: Resilient npm network settings (prevents ECONNRESET drops)
set "npm_config_legacy_peer_deps=true"
set "npm_config_audit=false"
set "npm_config_fund=false"
set "npm_config_fetch_retries=5"
set "npm_config_fetch_retry_mintimeout=3000"
set "npm_config_fetch_retry_maxtimeout=30000"
set "npm_config_maxsockets=3"

:: Check if running inside OneDrive (OneDrive locks node_modules with EPERM)
set "CURR_DIR=%CD%"
echo "!CURR_DIR!" | findstr /I "OneDrive" >nul
if !errorlevel! equ 0 (
  echo [WARNING] This folder is inside OneDrive:
  echo   "!CURR_DIR!"
  echo   OneDrive file sync frequently locks node_modules and causes EPERM errors.
  echo   Move this folder out of OneDrive ^(e.g. C:\LiteM^) for fast, error-free builds.
  echo.
)

:: Pre-check Node.js and Rust
where node >nul 2>nul
if !errorlevel! neq 0 (
  echo [ERROR] Node.js is not installed or not in PATH.
  echo Download LTS from: https://nodejs.org/
  goto :fail
)
where cargo >nul 2>nul
if !errorlevel! neq 0 (
  echo [ERROR] Rust / Cargo is not installed or not in PATH.
  echo Install Rust from: https://rustup.rs and restart your terminal.
  goto :fail
)

set "FORCE_INSTALL=0"
if /I "%~1"=="--reinstall" set "FORCE_INSTALL=1"

set "INSTALL_OK=0"
if "!FORCE_INSTALL!"=="0" (
  if exist "node_modules\.bin\vite.cmd" (
    if exist "node_modules\lucide-react\package.json" (
      echo [1/3] Existing node_modules found - skipping slow npm install!
      set "INSTALL_OK=1"
    )
  )
)

if "!INSTALL_OK!"=="0" (
  echo [1/3] Installing dependencies...
  for %%A in (1 2 3) do (
    if "!INSTALL_OK!"=="0" (
      if %%A gtr 1 (
        echo.
        echo Retrying npm install ^(attempt %%A of 3^)...
        timeout /t 3 /nobreak >nul
      )
      call npm install --legacy-peer-deps --no-audit --no-fund
      if !errorlevel! equ 0 (
        if exist "node_modules\.bin\vite.cmd" (
          set "INSTALL_OK=1"
        )
      )
    )
  )
)

if "!INSTALL_OK!"=="0" (
  echo.
  echo [ERROR] npm install failed ^(network ECONNRESET or OneDrive EPERM lock^).
  echo Please do the following:
  echo   1. Move this folder out of OneDrive ^(for example: C:\LiteM^)
  echo   2. Delete any partial "node_modules" folder inside it
  echo   3. Run build-win10.bat again with an active internet connection
  goto :fail
)

echo.
echo [2/3] Building client assets...
call npm run build
if !errorlevel! neq 0 goto :fail

echo.
echo [3/3] Compiling native Windows .exe with Tauri...
call npx --yes @tauri-apps/cli@^2 build
if !errorlevel! neq 0 goto :fail

echo.
echo ===================================================
echo BUILD SUCCESSFUL!
echo Executable located at: src-tauri\target\release\litem.exe
echo Installer located at:  src-tauri\target\release\bundle\nsis\
echo ===================================================
echo.
pause
exit /b 0

:fail
echo.
echo ===================================================
echo [ERROR] Build failed. Review the message above.
echo Requirements:
echo   - Folder outside OneDrive ^(e.g. C:\LiteM^)
echo   - Node.js LTS ^(https://nodejs.org^)
echo   - Rust ^(https://rustup.rs^)
echo   - Visual Studio C++ Build Tools ^(Desktop development with C++^)
echo ===================================================
echo.
pause
exit /b 1
