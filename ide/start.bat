@echo off
chcp 65001 >nul
title Gemini Web Antigravity IDE
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-ide.ps1"
if errorlevel 1 (
  echo.
  echo [LOI] Khong the khoi chay IDE. Nhan phim bat ky de dong...
  pause >nul
)
