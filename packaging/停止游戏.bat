@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 大荒九丘 · 停止

echo.
echo   正在关闭大荒九丘 ...
echo.

taskkill /FI "WINDOWTITLE eq DHJQ-Server*" /T /F >nul 2>&1
if not errorlevel 1 (echo   ✓ 游戏服务已关闭) else (echo   · 游戏服务未在运行)

taskkill /FI "WINDOWTITLE eq DHJQ-DB*" /T /F >nul 2>&1
if not errorlevel 1 (echo   ✓ 数据库已关闭) else (echo   · 数据库未在运行)

echo.
echo   已全部关闭。你的存档保存在 data 目录，下次启动会继续。
echo.
timeout /t 3 /nobreak >nul
exit /b 0
