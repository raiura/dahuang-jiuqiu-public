@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0"
title 大荒九丘 · 体验版

echo.
echo   ============================================
echo      大荒九丘 · 体验版   正在启动
echo   ============================================
echo.

REM ---------- 运行时检查 ----------
if not exist "runtime\node\node.exe" (
  echo   [错误] 缺少 runtime\node\node.exe，请确认压缩包已完整解压。
  pause & exit /b 1
)
if not exist "runtime\mongodb\bin\mongod.exe" (
  echo   [错误] 缺少 runtime\mongodb\bin\mongod.exe，请确认压缩包已完整解压。
  pause & exit /b 1
)

if not exist "data\db"   mkdir "data\db"
if not exist "data\logs" mkdir "data\logs"

set MONGO_PORT=27017
set APP_PORT=3000

REM ---------- 端口占用检查 ----------
netstat -an | findstr ":%MONGO_PORT% " | findstr LISTENING >nul
if not errorlevel 1 (
  echo   [提示] 端口 %MONGO_PORT% 已被占用。
  echo          若你已开着一个大荒九丘，直接访问 http://127.0.0.1:%APP_PORT% 即可。
  echo.
)
netstat -an | findstr ":%APP_PORT% " | findstr LISTENING >nul
if not errorlevel 1 (
  echo   [提示] 端口 %APP_PORT% 已被占用，将尝试直接打开游戏页面...
  start "" http://127.0.0.1:%APP_PORT%
  echo.
  echo   按任意键退出本窗口（游戏继续运行）。
  pause >nul & exit /b 0
)

REM ---------- 1/3 启动数据库 ----------
echo   [1/3] 启动数据库 ...
start "DHJQ-DB" /min "runtime\mongodb\bin\mongod.exe" --dbpath "%CD%\data\db" --logpath "%CD%\data\logs\mongod.log" --port %MONGO_PORT% --bind_ip 127.0.0.1

set /a tries=0
:waitmongo
timeout /t 1 /nobreak >nul
set /a tries+=1
netstat -an | findstr ":%MONGO_PORT% " | findstr LISTENING >nul
if errorlevel 1 (
  if !tries! lss 40 goto waitmongo
  echo   [警告] 数据库启动较慢或被安全软件拦截，继续尝试启动服务 ...
) else (
  echo         数据库就绪（%tries% 秒）
)

REM ---------- 2/3 启动后端 ----------
echo   [2/3] 启动服务 ...
start "DHJQ-Server" /min "runtime\node\node.exe" "app\backend\server.js"

set /a tries=0
:waitapp
timeout /t 1 /nobreak >nul
set /a tries+=1
netstat -an | findstr ":%APP_PORT% " | findstr LISTENING >nul
if errorlevel 1 (
  if !tries! lss 40 goto waitapp
  echo   [警告] 服务启动超时，请查看 data\logs\server.log
) else (
  echo         服务就绪（%tries% 秒）
)

REM ---------- 3/3 打开游戏 ----------
echo   [3/3] 打开游戏窗口 ...
start "" http://127.0.0.1:%APP_PORT%

echo.
echo   ============================================
echo      启动完成！浏览器中开始你的大荒之旅。
echo   ============================================
echo.
echo    · 首次进入请先「注册」一个账号（本地，仅存在你电脑上）
echo    · 游戏运行中请勿关闭那两个最小化的黑窗口
echo    · 玩完请双击「停止游戏.bat」关闭服务
echo.
echo   本窗口可以关闭（不影响游戏运行）。
echo.
echo   按任意键关闭本窗口 ...
pause >nul
exit /b 0
