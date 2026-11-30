@echo off
setlocal
set "package_dir=%~dp0"
if exist "%package_dir%runtime\webfig-setup.exe" (
  "%package_dir%runtime\webfig-setup.exe" install --source "%package_dir%." %*
) else (
  where py >nul 2>nul
  if errorlevel 1 (
    echo Download the Windows installation ZIP from Releases.
    pause
    exit /b 1
  )
  py -3 "%package_dir%renderer\setup.py" install --source "%package_dir%." %*
)
if errorlevel 1 (
  echo Setup failed. Read the message above.
  pause
  exit /b 1
)
endlocal
