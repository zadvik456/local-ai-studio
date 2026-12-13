@echo off
setlocal enabledelayedexpansion
title Uncensored AI Studio
cd /d "%~dp0"

:: Fully portable hosting: every write stays on the Ventoy drive. TEMP, HOME,
:: USERPROFILE/APPDATA and the XDG dirs are redirected below the app tree so no
:: files are left on the host OS (C:\Users\...\AppData, %TEMP%, etc.).
set PORTABLE=%~dp0app\portable
if not exist "%PORTABLE%" mkdir "%PORTABLE%" >nul 2>nul
set "TEMP=%PORTABLE%\tmp"
set "TMP=%PORTABLE%\tmp"
set "TMPDIR=%PORTABLE%\tmp"
rem HOME/USERPROFILE/APPDATA/LOCALAPPDATA are left at the real host values so the server
rem and child processes (opened with stdio inherit) can reach real host apps.
rem The server's portableEnv() still redirects children's HOME to the real host,
rem and TEMP/TMP/TMPDIR below keep temp files on the Ventoy drive.
set "XDG_CACHE_HOME=%PORTABLE%\cache"
set "XDG_CONFIG_HOME=%PORTABLE%\config"
set "XDG_DATA_HOME=%PORTABLE%\data"
set "PYTHONDONTWRITEBYTECODE=1"
rem PYTHONUSERBASE/TORCH_HOME/CACHED_PATH_CACHE_ROOT stay portable (model caches, downloads).
set "PYTHONUSERBASE=%PORTABLE%\pyuser"
set "TORCH_HOME=%PORTABLE%\torch"
set "CACHED_PATH_CACHE_ROOT=%PORTABLE%\cached-path"
rem HF hub cache stays in the app tree (set by the server's portableEnv).
for %%D in (tmp cache config data pyuser torch cached-path) do (
  if not exist "%PORTABLE%\%%D" mkdir "%PORTABLE%\%%D" >nul 2>nul
)

set APP=%~dp0app
set NODE=%APP%\tools\node-win\node.exe
set NPM=%APP%\tools\node-win\npm.cmd
set DIST=%APP%\dist\index.html
set SETUP=%~dp0scripts\setup\setup.ps1
set CUDA_BACKEND=%APP%\backend\win\cuda\sd-cuda.exe
set VULKAN_BACKEND=%APP%\backend\win\vulkan\sd-vulkan.exe
set LLM_CUDA_BACKEND=%APP%\llm-backend\win\cuda\llama-server.exe
set LLM_HIP_BACKEND=%APP%\llm-backend\win\hip\llama-server.exe
set LLM_VULKAN_BACKEND=%APP%\llm-backend\win\vulkan\llama-server.exe
set LLM_SYCL_BACKEND=%APP%\llm-backend\win\sycl\llama-server.exe
set LLM_CPU_BACKEND=%APP%\llm-backend\win\cpu\llama-server.exe
set SPEECH_BACKEND=%APP%\speech-backend\win\cpu\whisper-cli.exe
set TTS_WORKER=%~dp0scripts\workers\tts-worker.py
set TTS_VENV=%APP%\tts-runtime\venv\Scripts\python.exe
set SERVE=%~dp0scripts\server\serve.cjs
if "%FRONTEND_PORT%"=="" set FRONTEND_PORT=1420
if "%LLM_PORT%"=="" set LLM_PORT=10086
set SETUP_REASON=
set SETUP_MODE=Repair

:: ── First-time setup check ────────────────────────────────────────────────────
if not exist "%APP%\tools\node-win" set SETUP_MODE=First-Time Setup
if not exist "%NODE%" (
    set SETUP_REASON=Portable Node.js is missing.
    goto :run_setup
)
if not exist "%NPM%" (
    set SETUP_REASON=Portable npm is missing.
    goto :run_setup
)
if not exist "%DIST%" (
    set SETUP_REASON=Frontend build is missing.
    goto :run_setup
)
if not exist "%LLM_CUDA_BACKEND%" if not exist "%LLM_HIP_BACKEND%" if not exist "%LLM_VULKAN_BACKEND%" if not exist "%LLM_SYCL_BACKEND%" if not exist "%LLM_CPU_BACKEND%" (
    set SETUP_REASON=llama.cpp text backend is missing.
    goto :run_setup
)
if not exist "%SPEECH_BACKEND%" (
    set SETUP_REASON=whisper.cpp speech backend is missing.
    goto :run_setup
)
if not exist "%TTS_WORKER%" (
    set SETUP_REASON=Chatterbox TTS worker is missing.
    goto :run_setup
)
if not exist "%TTS_VENV%" (
    set SETUP_REASON=Chatterbox TTS Python runtime (venv) is missing.
    goto :run_setup
)
if exist "%CUDA_BACKEND%" goto :launch
if exist "%VULKAN_BACKEND%" goto :launch
set SETUP_REASON=No backend binary is installed.
goto :run_setup

:run_setup
echo.
echo  ============================================================
echo   UNCENSORED AI STUDIO      ^|  %SETUP_MODE%
echo  ============================================================
echo.
if "%SETUP_MODE%"=="First-Time Setup" (
    echo  This looks like your first run. Setting up automatically...
) else (
    echo  Uncensored AI Studio needs a quick repair before launch.
)
if not "%SETUP_REASON%"=="" echo  Reason: %SETUP_REASON%
echo  Models are not downloaded during setup. Download or import them in the app.
echo.
echo  Press any key to continue, or Ctrl+C to cancel.
pause >nul

:: Clear old frontend and backend server processes before setup so app/tools/node-win can be replaced
for /f "tokens=5" %%a in ('netstat -aon 2^>nul ^| findstr ":%FRONTEND_PORT% "') do taskkill /f /pid %%a >nul 2>nul
for /f "tokens=5" %%a in ('netstat -aon 2^>nul ^| findstr ":8080 "') do taskkill /f /pid %%a >nul 2>nul
for /f "tokens=5" %%a in ('netstat -aon 2^>nul ^| findstr ":%LLM_PORT% "') do taskkill /f /pid %%a >nul 2>nul

powershell -ExecutionPolicy Bypass -File "%SETUP%"
if errorlevel 1 (
    echo.
    echo  [ERROR] Setup failed. Please check the output above.
    pause
    exit /b 1
)

:: After setup, continue to launch
goto :launch

:: ── Launch ────────────────────────────────────────────────────────────────────
:launch
echo.
echo  ============================================================
echo   UNCENSORED AI STUDIO      ^|  Launching...
echo  ============================================================
echo.

:: Clear frontend and backend ports to prevent address conflicts.
echo  Running bootstrap verification...
"%NODE%" "%~dp0scripts\bootstrap.js"
if errorlevel 1 (
    echo.
    echo  [ERROR] Bootstrap failed. Please run setup again.
    pause
    exit /b 1
)

echo.
echo  Clearing frontend port %FRONTEND_PORT%, backend port 8080, and text port %LLM_PORT%...
for /f "tokens=5" %%a in ('netstat -aon 2^>nul ^| findstr ":%FRONTEND_PORT% "') do taskkill /f /pid %%a >nul 2>nul
for /f "tokens=5" %%a in ('netstat -aon 2^>nul ^| findstr ":8080 "') do taskkill /f /pid %%a >nul 2>nul
for /f "tokens=5" %%a in ('netstat -aon 2^>nul ^| findstr ":%LLM_PORT% "') do taskkill /f /pid %%a >nul 2>nul

:: Start frontend server + backend manager (serve.cjs manages sd-vulkan.exe)
echo  Starting Uncensored AI Studio...
echo  Opening browser at http://localhost:%FRONTEND_PORT%...
start /b cmd /c "timeout /t 2 >nul && start http://localhost:%FRONTEND_PORT%"

:: ── Start public tunnel (localtunnel) — disabled by user request ───────────
set TUNNEL_PID=
set PUBLIC_URL=
if "1"=="0" (
    where npx >nul 2>nul
    if not errorlevel 1 (
        set SUBDOMAIN=localaistudio
        set PUBLIC_URL=https://%SUBDOMAIN%.loca.lt
        if not exist "%APP%\portable\tmp" mkdir "%APP%\portable\tmp" >nul 2>nul

        :: Fix npm cache — delete corrupted npx dir
        set NPM_CACHE=%PORTABLE%\home\.npm
        set NPX_DIR=%NPM_CACHE%\_npx
        if exist "%NPX_DIR%" (
            echo  [tunnel] Cleaning npm npx cache...
            rmdir /s /q "%NPX_DIR%" >nul 2>nul
        )

        :: Retry up to 3 times — localtunnel free servers are flaky
        set TUNNEL_OK=0
        for %%A in (1 2 3) do (
            if "!TUNNEL_OK!"=="0" (
                echo  [tunnel] Starting tunnel (attempt %%A^)...
                start /b cmd /c "npx --yes localtunnel --port %FRONTEND_PORT% --subdomain %SUBDOMAIN%" > "%APP%\portable\tmp\tunnel.log" 2>&1
                echo %PUBLIC_URL% > "%APP%\portable\tmp\tunnel.url"
                timeout /t 8 >nul

                :: Check if any localtunnel process is running
                tasklist /v /fo csv 2>nul | findstr /i "localtunnel" >nul 2>nul
                if not errorlevel 1 (
                    set TUNNEL_OK=1
                ) else (
                    echo  [tunnel] Attempt %%A failed, retrying...
                    timeout /t 2 >nul
                )
            )
        )

        if "!TUNNEL_OK!"=="0" (
            echo  [tunnel] All tunnel attempts failed. Tunnel unavailable.
            set PUBLIC_URL=
            del "%APP%\portable\tmp\tunnel.url" >nul 2>nul
        )
    ) else (
        echo  [tunnel] npx not found. Trying global install...
        "%NPM%" install -g localtunnel >nul 2>nul
        if not errorlevel 1 (
            set SUBDOMAIN=localaistudio
            set PUBLIC_URL=https://%SUBDOMAIN%.loca.lt
            start /b cmd /c "lt --port %FRONTEND_PORT% --subdomain %SUBDOMAIN%" > "%APP%\portable\tmp\tunnel.log" 2>&1
            echo %PUBLIC_URL% > "%APP%\portable\tmp\tunnel.url"
            echo  [tunnel] Started via global install.
        ) else (
            echo  [tunnel] Could not run localtunnel. Public URL unavailable.
        )
    )
)

echo.
echo  ============================================================
echo   Running!
echo   Web UI:     http://localhost:%FRONTEND_PORT%
if defined PUBLIC_URL (
echo   Public URL: %PUBLIC_URL%
)
echo   GPU API:    Auto-selected by the app (starts at 8080)
echo   Text API:   Starts when a GGUF model is loaded (port %LLM_PORT%)
echo   Speech:     Managed locally by the app
echo   TTS:        Managed locally by the app
if defined PUBLIC_URL (
echo.
echo   PIN (internet access): 845358
echo   Change PIN at: Settings ^> Security and PIN Access
)
echo.
echo   Press Ctrl+C in this window to stop all services.
echo  ============================================================
echo.
echo  DONE. Setup and backend check are complete.
echo  To get models: open Model Manager ^-^> download a model, or paste a Hugging Face URL.
echo  The TTS library also offers F5/Habibi, VoxCPM, Kokoro and more.
echo.

"%NODE%" "%SERVE%"
