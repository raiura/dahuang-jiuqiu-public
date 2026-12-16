@echo off
setlocal
set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"
if exist "%ROOT%\runtime\node.exe" (
  "%ROOT%\runtime\node.exe" "%ROOT%\packaging\portable\start.js" --root "%ROOT%" --stop
) else (
  node "%ROOT%\packaging\portable\start.js" --root "%ROOT%" --stop
)
