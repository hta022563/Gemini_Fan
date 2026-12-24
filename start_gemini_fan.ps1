# Gemini Fan Studio — One-click Windows launcher.
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$VenvPy = Join-Path $Root "venv2\Scripts\python.exe"
$Py = if (Test-Path $VenvPy) { $VenvPy } else { "python" }

& $Py (Join-Path $Root "gemini_fan.py") ui
