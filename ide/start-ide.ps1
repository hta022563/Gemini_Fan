$ErrorActionPreference = "SilentlyContinue"
$rootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverDir = Join-Path $rootDir "server"

Write-Host "==================================================" -ForegroundColor Cyan
Write-Host "  Gemini Web Antigravity IDE - 1-Click Launcher" -ForegroundColor Cyan
Write-Host "==================================================" -ForegroundColor Cyan

# 1. Kiem tra Node.js
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Host "[LOI] Khong tim thay Node.js. Hay cai dat Node.js >= 18 truoc." -ForegroundColor Red
  exit 1
}

# 2. Don cac tien trinh cu dang chiem cong 3000 / 3456 (tranh EADDRINUSE)
$pids = @(
  netstat -ano | Select-String "LISTENING" | Select-String ":3000\b|:3456\b" |
  ForEach-Object { ($_ -split "\s+")[-1] } |
  Where-Object { $_ -match "^\d+$" -and $_ -ne "0" } |
  Select-Object -Unique
)
if ($pids.Count -gt 0) {
  Write-Host "[INFO] Phat hien server cu dang chiem cong 3000/3456 (PID: $($pids -join ', ')) -> dang don..." -ForegroundColor Yellow
  foreach ($p in $pids) {
    taskkill /PID $p /F | Out-Null
  }
  Start-Sleep -Milliseconds 500
}

# 3. Cai dependencies neu chua co node_modules
if (-not (Test-Path (Join-Path $serverDir "node_modules"))) {
  Write-Host "[INFO] Dang cai dat thu vien (npm install)..." -ForegroundColor Yellow
  Push-Location $serverDir
  npm install
  Pop-Location
}

# 4. Khoi chay server va tu mo trinh duyet khi /api/health san sang
Write-Host "[INFO] Dang khoi dong Local IDE Server (http://localhost:3000)..." -ForegroundColor Green

$openerJob = Start-Job -ScriptBlock {
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 400
    try {
      $r = Invoke-WebRequest -Uri "http://localhost:3000/api/health" -UseBasicParsing -TimeoutSec 2
      if ($r.StatusCode -eq 200) {
        Start-Process "http://localhost:3000"
        break
      }
    } catch {
      # Cho server khoi dong xong
    }
  }
}

Push-Location $serverDir
try {
  node server.js
} finally {
  Pop-Location
  Remove-Job $openerJob -Force -ErrorAction SilentlyContinue
}
