@echo off
setlocal EnableExtensions

REM Windows launcher for ProjectAppmaker (use start.sh on macOS and Linux)
REM Auto-installs and upgrades missing/outdated Node.js LTS, npm, project dependencies,
REM and (for Tauri projects) Rust, WebView2, VC++ Build Tools, and @tauri-apps/cli.

cd /d "%~dp0"
set "SCRIPT_DIR=%cd%"

set "PS_BIN=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS_BIN%" set "PS_BIN=powershell"

set "MODE=dev"
set "OPEN_BROWSER=1"
set "PORT_OVERRIDE=%PORT%"
if not defined PORT set "PORT=3000"

:parse_args
if "%~1"=="" goto args_done
if /I "%~1"=="--prod" (
  set "MODE=prod"
  shift
  goto parse_args
)
if /I "%~1"=="--production" (
  set "MODE=prod"
  shift
  goto parse_args
)
if /I "%~1"=="--dev" (
  set "MODE=dev"
  shift
  goto parse_args
)
if /I "%~1"=="--build" (
  set "MODE=build"
  shift
  goto parse_args
)
if /I "%~1"=="--no-open" (
  set "OPEN_BROWSER=0"
  shift
  goto parse_args
)
if /I "%~1"=="-h" goto show_help
if /I "%~1"=="--help" goto show_help
if "%~1"=="/?" goto show_help
echo Unknown option: %~1 ^(use --help for usage^) 1>&2
exit /b 1

:show_help
echo Usage: start.bat [OPTIONS]
echo.
echo Windows launcher for ProjectAppmaker.
echo Auto-installs and upgrades required runtimes and dependencies.
echo ^(Use ./start.sh on macOS and Linux.^)
echo.
echo Options:
echo   --dev         Start in development mode ^(default^)
echo   --prod        Build and start in production mode
echo   --build       Build production assets/binaries without starting
echo   --no-open     Do not automatically open the browser URL
echo   -h, --help    Show this help message
exit /b 0

:args_done
echo ==^> Detected OS: Windows ^(%OS%^)

REM 1. Refresh PATH from Windows Registry and common install folders
call :refresh_path

REM 2. Ensure Node.js LTS (v20+) is installed and up to date
set "NODE_MIN_MAJOR=20"
call :check_node_version
if "%NODE_OK%"=="1" goto node_ready

if "%NODE_FOUND%"=="1" goto upgrade_node
echo ==^> Node.js was not found. Auto-installing latest Node.js LTS...
goto install_node_winget

:upgrade_node
echo ==^> Node.js %NODE_VER% is outdated ^(requires v%NODE_MIN_MAJOR%+^). Auto-upgrading to latest LTS...
where winget >nul 2>&1
if errorlevel 1 goto install_node_msi
winget upgrade --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements --silent
call :refresh_path
call :check_node_version
if "%NODE_OK%"=="1" goto node_ready
goto install_node_msi

:install_node_winget
where winget >nul 2>&1
if errorlevel 1 goto install_node_msi
echo ==^> Installing OpenJS.NodeJS.LTS via winget...
winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements --silent
call :refresh_path
call :check_node_version
if "%NODE_OK%"=="1" goto node_ready
echo ==^> winget did not finish Node.js setup; falling back to official nodejs.org installer...

:install_node_msi
echo ==^> Downloading official Node.js LTS installer from https://nodejs.org...
"%PS_BIN%" -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }; $releases = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 30; $lts = $releases | Where-Object { $_.lts -ne $false } | Select-Object -First 1; if (-not $lts) { throw 'Could not resolve latest Node.js LTS release.' }; $ver = $lts.version; $url = 'https://nodejs.org/dist/' + $ver + '/node-' + $ver + '-' + $arch + '.msi'; $out = Join-Path $env:TEMP ('node-' + $ver + '-' + $arch + '.msi'); Write-Host ('==> Downloading ' + $url); Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing; Write-Host '==> Running Node.js installer (approve UAC prompt if shown)...'; $q = [char]34; $p = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', ($q + $out + $q), '/passive', '/norestart') -Wait -PassThru; Remove-Item -Force $out -ErrorAction SilentlyContinue; if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { throw ('msiexec exited with code ' + $p.ExitCode) }"
if errorlevel 1 goto node_install_failed
call :refresh_path
call :check_node_version
if "%NODE_OK%"=="1" goto node_ready

:node_install_failed
echo Error: Could not automatically install or upgrade Node.js LTS ^(v%NODE_MIN_MAJOR%+^). 1>&2
echo Install Node.js LTS manually from https://nodejs.org and re-run start.bat. 1>&2
pause
exit /b 1

:node_ready
call :resolve_npm_bins
if not defined NPM_BIN (
  echo Error: npm was not found even after installing Node.js. 1>&2
  echo Reinstall Node.js LTS from https://nodejs.org and re-run start.bat. 1>&2
  pause
  exit /b 1
)

echo ==^> Node %NODE_VER% ^| using %NPM_BIN%

REM 3. Ensure npm is working and reasonably current (v10+)
set "NPM_VER="
set "NPM_MAJOR=0"
for /f "delims=" %%N in ('call "%NPM_BIN%" --version 2^>nul') do set "NPM_VER=%%N"
if not defined NPM_VER if defined NPM_CLI_JS if defined NODE_EXE (
  for /f "delims=" %%N in ('call "%NODE_EXE%" "%NPM_CLI_JS%" --version 2^>nul') do set "NPM_VER=%%N"
)
if not defined NPM_VER (
  echo ==^> Warning: Could not read npm version from "%NPM_BIN%".
  goto npm_ok
)
for /f "tokens=1 delims=." %%M in ("%NPM_VER%") do set "NPM_MAJOR=%%M"
if not defined NPM_MAJOR set "NPM_MAJOR=0"
if %NPM_MAJOR% GEQ 10 goto npm_ok
echo ==^> Upgrading outdated npm ^(%NPM_VER%^) to latest...
call "%NPM_BIN%" install -g npm@latest --no-audit --no-fund --loglevel=error
if errorlevel 1 (
  echo ==^> Warning: Could not upgrade global npm ^(continuing with %NPM_VER%^).
)
:npm_ok

REM 4. Load saved port from Windows AppData settings (matches server/settings.ts)
if defined PORT_OVERRIDE goto skip_port_load
set "PORT_TMP=%TEMP%\gaism_port_%RANDOM%.txt"
"%PS_BIN%" -NoProfile -Command "$c=@(); if($env:APPDATA){$c+=(Join-Path $env:APPDATA 'ProjectAppmaker\settings.json'); $c+=(Join-Path $env:APPDATA 'GoogleAIStudio Appmaker\settings.json')}; $c+=(Join-Path $env:USERPROFILE 'AppData\Roaming\ProjectAppmaker\settings.json'); $c+=(Join-Path $env:USERPROFILE 'AppData\Roaming\GoogleAIStudio Appmaker\settings.json'); if($env:XDG_CONFIG_HOME){$c+=(Join-Path $env:XDG_CONFIG_HOME 'ProjectAppmaker\settings.json'); $c+=(Join-Path $env:XDG_CONFIG_HOME 'GoogleAIStudio Appmaker\settings.json')}; $c+=(Join-Path $env:USERPROFILE '.config\ProjectAppmaker\settings.json'); $c+=(Join-Path $env:USERPROFILE '.config\GoogleAIStudio Appmaker\settings.json'); foreach($p in $c){try{if(Test-Path $p){$d=Get-Content $p -Raw | ConvertFrom-Json; $port=[int]$d.port; if($port -ge 1024 -and $port -le 65535){[IO.File]::WriteAllText($env:PORT_TMP, [string]$port); exit 0}}}catch{}}" >nul 2>&1
if exist "%PORT_TMP%" (
  for /f "usebackq delims=" %%P in ("%PORT_TMP%") do set "PORT=%%P"
  del /q "%PORT_TMP%" >nul 2>&1
)
:skip_port_load

REM 5. Install or sync npm dependencies automatically
set "NEED_NPM_INSTALL=0"
if not exist "%SCRIPT_DIR%\node_modules" set "NEED_NPM_INSTALL=1"
if "%NEED_NPM_INSTALL%"=="0" (
  "%PS_BIN%" -NoProfile -Command "if ((Test-Path 'package.json') -and ((-not (Test-Path 'node_modules\.package-lock.json')) -or ((Get-Item 'package.json').LastWriteTimeUtc -gt (Get-Item 'node_modules\.package-lock.json').LastWriteTimeUtc))) { exit 1 } else { exit 0 }" >nul 2>&1
  if errorlevel 1 set "NEED_NPM_INSTALL=1"
)
if "%NEED_NPM_INSTALL%"=="0" goto deps_ok

echo ==^> Installing / updating project dependencies...
call "%NPM_BIN%" install --include=dev --no-audit --no-fund --loglevel=error
if errorlevel 1 (
  echo ==^> Retrying install with --legacy-peer-deps...
  call "%NPM_BIN%" install --include=dev --legacy-peer-deps --no-audit --no-fund --loglevel=error
  if errorlevel 1 (
    echo Error: Failed to install project dependencies. 1>&2
    pause
    exit /b 1
  )
)
:deps_ok

REM 6. Detect Tauri desktop project
if exist "%SCRIPT_DIR%\src-tauri\tauri.conf.json" goto run_tauri
if exist "%SCRIPT_DIR%\tauri.conf.json" goto run_tauri

REM 7. Detect Electron desktop project
if exist "%SCRIPT_DIR%\electron\main.ts" goto run_electron

REM 8. Web Studio Server (server.ts)
set "APP_URL_LOCAL=http://localhost:%PORT%"

if /I "%MODE%"=="build" (
  echo ==^> Building production web bundle...
  call "%NPM_BIN%" run build
  if errorlevel 1 exit /b 1
  echo ==^> Build finished.
  exit /b 0
)

if /I "%MODE%"=="prod" (
  echo ==^> Building production bundle...
  call "%NPM_BIN%" run build
  if errorlevel 1 exit /b 1
  set "NODE_ENV=production"
  echo ==^> Starting ProjectAppmaker ^(production^) at %APP_URL_LOCAL%
  if "%OPEN_BROWSER%"=="1" call :open_url_when_ready "%APP_URL_LOCAL%"
  if defined NPX_BIN (
    call "%NPX_BIN%" tsx server.ts
  ) else (
    node server.ts
  )
  exit /b %errorlevel%
)

echo ==^> Starting ProjectAppmaker at %APP_URL_LOCAL%
if "%OPEN_BROWSER%"=="1" call :open_url_when_ready "%APP_URL_LOCAL%"
call "%NPM_BIN%" run dev
exit /b %errorlevel%

:run_tauri
echo ==^> Tauri desktop project detected
call :refresh_path

REM 6a. Ensure Rust toolchain (rustc / cargo / rustup) is installed and current
where rustc >nul 2>&1
set "RUSTC_RC=%errorlevel%"
where cargo >nul 2>&1
set "CARGO_RC=%errorlevel%"
if "%RUSTC_RC%%CARGO_RC%"=="00" goto rust_update

where rustup >nul 2>&1
if not errorlevel 1 (
  echo ==^> rustup found without active toolchain; installing stable...
  call rustup toolchain install stable --profile minimal
  call rustup default stable
  goto rust_ready
)

echo ==^> Rust toolchain missing; auto-installing via official rustup...
where winget >nul 2>&1
if not errorlevel 1 (
  winget install --id Rustlang.Rustup -e --accept-package-agreements --accept-source-agreements --silent
  call :refresh_path
)
where rustc >nul 2>&1
if not errorlevel 1 goto rust_ready

"%PS_BIN%" -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $triple = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'aarch64-pc-windows-msvc' } else { 'x86_64-pc-windows-msvc' }; $url = 'https://static.rust-lang.org/rustup/dist/' + $triple + '/rustup-init.exe'; $out = Join-Path $env:TEMP 'rustup-init.exe'; Write-Host ('==> Downloading ' + $url); Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing; $p = Start-Process -FilePath $out -ArgumentList @('-y', '--default-toolchain', 'stable', '--profile', 'minimal') -Wait -PassThru; Remove-Item -Force $out -ErrorAction SilentlyContinue; if ($p.ExitCode -ne 0) { throw ('rustup-init exited with code ' + $p.ExitCode) }"
call :refresh_path
where rustc >nul 2>&1
if errorlevel 1 (
  echo Error: Could not install Rust toolchain automatically. Install from https://rustup.rs and re-run start.bat. 1>&2
  pause
  exit /b 1
)
goto rust_ready

:rust_update
where rustup >nul 2>&1
if not errorlevel 1 (
  echo ==^> Checking for Rust toolchain updates...
  call rustup update stable
)
:rust_ready

REM 6b. Ensure Microsoft Edge WebView2 Runtime is available
"%PS_BIN%" -NoProfile -Command "$k1='HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'; $k2='HKCU:\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'; if ((Test-Path $k1) -or (Test-Path $k2)) { exit 0 } else { exit 1 }" >nul 2>&1
if errorlevel 1 (
  where winget >nul 2>&1
  if not errorlevel 1 (
    echo ==^> WebView2 Runtime missing; installing via winget...
    winget install --id Microsoft.EdgeWebView2Runtime -e --accept-package-agreements --accept-source-agreements --silent
  )
)

REM 6c. Ensure Visual Studio C++ Build Tools exist for Rust MSVC linker
"%PS_BIN%" -NoProfile -Command "$pf86=[Environment]::GetFolderPath('ProgramFilesX86'); $vsw=Join-Path $pf86 'Microsoft Visual Studio\Installer\vswhere.exe'; if (Test-Path $vsw) { $found = & $vsw -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath; if ($found) { exit 0 } }; exit 1" >nul 2>&1
if errorlevel 1 (
  where winget >nul 2>&1
  if not errorlevel 1 (
    echo ==^> Visual Studio C++ Build Tools missing; installing via winget...
    winget install --id Microsoft.VisualStudio.2022.BuildTools -e --accept-package-agreements --accept-source-agreements --override "--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
  )
)

REM 6d. Ensure @tauri-apps/cli is installed and up to date (preserving v1 projects)
set "TAURI_IS_V1=0"
"%PS_BIN%" -NoProfile -Command "if (Test-Path 'src-tauri\Cargo.toml') { $c = Get-Content 'src-tauri\Cargo.toml' -Raw; if ($c -match 'tauri\s*=\s*\{[^}]*version\s*=\s*.1\.' -or $c -match 'tauri\s*=\s*.1\.') { exit 1 } }; exit 0" >nul 2>&1
if errorlevel 1 set "TAURI_IS_V1=1"

call "%NPX_BIN%" --no-install tauri --version >nul 2>&1
if errorlevel 1 (
  if "%TAURI_IS_V1%"=="1" (
    echo ==^> Installing @tauri-apps/cli@1...
    call "%NPM_BIN%" install -D @tauri-apps/cli@1 --no-audit --no-fund --loglevel=error
  ) else (
    echo ==^> Installing @tauri-apps/cli@latest...
    call "%NPM_BIN%" install -D @tauri-apps/cli@latest --no-audit --no-fund --loglevel=error
  )
) else (
  if "%TAURI_IS_V1%"=="0" (
    "%PS_BIN%" -NoProfile -Command "try { $local = (Get-Content 'node_modules\@tauri-apps\cli\package.json' -Raw | ConvertFrom-Json).version; $remote = (Invoke-RestMethod 'https://registry.npmjs.org/@tauri-apps/cli/latest' -TimeoutSec 5).version; if ($local -and $remote -and ([version]$local -lt [version]$remote)) { Write-Host ('==> Upgrading @tauri-apps/cli (' + $local + ' -> ' + $remote + ')...'); exit 1 } } catch {}; exit 0"
    if errorlevel 1 (
      call "%NPM_BIN%" install -D @tauri-apps/cli@latest --no-audit --no-fund --loglevel=error
    )
  )
)

if /I "%MODE%"=="build" (
  set "CI=true"
  call "%NPX_BIN%" tauri build
  exit /b %errorlevel%
)
call "%NPX_BIN%" tauri dev
exit /b %errorlevel%

:run_electron
echo ==^> Electron desktop project detected
call "%NPM_BIN%" run build
if errorlevel 1 exit /b 1
if /I "%MODE%"=="build" (
  echo ==^> Desktop build complete.
  exit /b 0
)
call "%NPX_BIN%" electron .
exit /b %errorlevel%

:refresh_path
set "PATH_TMP=%TEMP%\gaism_path_%RANDOM%.txt"
"%PS_BIN%" -NoProfile -Command "$m=[Environment]::GetEnvironmentVariable('Path','Machine'); $u=[Environment]::GetEnvironmentVariable('Path','User'); $pf=[Environment]::GetFolderPath('ProgramFiles'); $pf86=[Environment]::GetFolderPath('ProgramFilesX86'); $la=$env:LOCALAPPDATA; $up=$env:USERPROFILE; $ch=$env:CARGO_HOME; $extras=@(); if($ch){$extras+=(Join-Path $ch 'bin')}; $extras+=@((Join-Path $up '.cargo\bin'),(Join-Path $pf 'nodejs'),(Join-Path $pf86 'nodejs'),(Join-Path $la 'Programs\nodejs'),(Join-Path $up 'scoop\shims'),(Join-Path $env:ProgramData 'chocolatey\bin'),$env:NVM_SYMLINK); $all=(@($extras)+($m -split ';')+($u -split ';')+($env:PATH -split ';')) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique; [IO.File]::WriteAllText($env:PATH_TMP, ($all -join ';'))" >nul 2>&1
if exist "%PATH_TMP%" (
  for /f "usebackq delims=" %%P in ("%PATH_TMP%") do set "PATH=%%P"
  del /q "%PATH_TMP%" >nul 2>&1
)
exit /b 0

:check_node_version
set "NODE_FOUND=0"
set "NODE_OK=0"
set "NODE_EXE="
set "NODE_DIR="
set "NODE_VER="
set "NODE_MAJOR=0"
for /f "delims=" %%I in ('where node.exe 2^>nul') do (
  if not defined NODE_EXE if exist "%%~fI" (
    set "NODE_EXE=%%~fI"
    set "NODE_DIR=%%~dpI"
  )
)
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" (
  set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
  set "NODE_DIR=%ProgramFiles%\nodejs\"
)
if not defined NODE_EXE exit /b 0
set "NODE_FOUND=1"
for /f "delims=" %%V in ('call "%NODE_EXE%" -v 2^>nul') do set "NODE_VER=%%V"
if not defined NODE_VER exit /b 0
for /f "tokens=1 delims=.vV" %%M in ("%NODE_VER%") do set "NODE_MAJOR=%%M"
if not defined NODE_MAJOR set "NODE_MAJOR=0"
if %NODE_MAJOR% GEQ %NODE_MIN_MAJOR% set "NODE_OK=1"
exit /b 0

:resolve_npm_bins
set "NPM_BIN="
set "NPX_BIN="
set "NPM_CLI_JS="
if defined NODE_DIR if exist "%NODE_DIR%node_modules\npm\bin\npm-cli.js" set "NPM_CLI_JS=%NODE_DIR%node_modules\npm\bin\npm-cli.js"
if defined NODE_DIR if exist "%NODE_DIR%npm.cmd" if exist "%NODE_DIR%node_modules\npm\bin\npm-cli.js" set "NPM_BIN=%NODE_DIR%npm.cmd"
if defined NODE_DIR if exist "%NODE_DIR%npx.cmd" if exist "%NODE_DIR%node_modules\npm\bin\npx-cli.js" set "NPX_BIN=%NODE_DIR%npx.cmd"
if not defined NPM_BIN (
  for /f "delims=" %%I in ('where npm.cmd 2^>nul') do (
    if not defined NPM_BIN if exist "%%~dpInode_modules\npm\bin\npm-cli.js" (
      set "NPM_BIN=%%~fI"
      set "NPM_CLI_JS=%%~dpInode_modules\npm\bin\npm-cli.js"
    )
  )
)
if not defined NPM_BIN if exist "%ProgramFiles%\nodejs\npm.cmd" if exist "%ProgramFiles%\nodejs\node_modules\npm\bin\npm-cli.js" set "NPM_BIN=%ProgramFiles%\nodejs\npm.cmd"
if not defined NPM_CLI_JS if exist "%ProgramFiles%\nodejs\node_modules\npm\bin\npm-cli.js" set "NPM_CLI_JS=%ProgramFiles%\nodejs\node_modules\npm\bin\npm-cli.js"
if not defined NPX_BIN (
  for /f "delims=" %%I in ('where npx.cmd 2^>nul') do (
    if not defined NPX_BIN if exist "%%~dpInode_modules\npm\bin\npx-cli.js" set "NPX_BIN=%%~fI"
  )
)
if not defined NPX_BIN if exist "%ProgramFiles%\nodejs\npx.cmd" if exist "%ProgramFiles%\nodejs\node_modules\npm\bin\npx-cli.js" set "NPX_BIN=%ProgramFiles%\nodejs\npx.cmd"
if not defined NPM_BIN (
  for /f "delims=" %%I in ('where npm.cmd 2^>nul') do (
    if not defined NPM_BIN set "NPM_BIN=%%~fI"
  )
)
if not defined NPX_BIN (
  for /f "delims=" %%I in ('where npx.cmd 2^>nul') do (
    if not defined NPX_BIN set "NPX_BIN=%%~fI"
  )
)
exit /b 0

:open_url_when_ready
set "TARGET_URL=%~1"
start "" /b "%PS_BIN%" -NoProfile -WindowStyle Hidden -Command "for ($i = 0; $i -lt 60; $i++) { try { $r = Invoke-WebRequest -Uri '%TARGET_URL%' -UseBasicParsing -TimeoutSec 1 -ErrorAction Stop; if ($r.StatusCode -ge 200) { Start-Process '%TARGET_URL%'; exit 0 } } catch {}; Start-Sleep -Milliseconds 500 }"
exit /b 0
