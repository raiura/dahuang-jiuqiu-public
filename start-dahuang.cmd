@echo off
setlocal
set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"
if exist "%ROOT%\runtime\node.exe" (
  "%ROOT%\runtime\node.exe" "%ROOT%\packaging\portable\start.js" --root "%ROOT%" %*
) else (
  node "%ROOT%\packaging\portable\start.js" --root "%ROOT%" %*
)
if errorlevel 1 (
  echo.
  echo 启动失败。请查看 %ROOT%\logs\launcher.log
  pause
  exit /b 1
)
