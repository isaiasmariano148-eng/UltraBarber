# UltraBarber Windows Silent Launcher (zero black console window)
$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 18790
$url = "http://127.0.0.1:$port"

$running = $false
try {
  $h = Invoke-RestMethod -Uri "$url/health" -TimeoutSec 2
  if ($h.ok) { $running = $true }
} catch {}

if (-not $running) {
  $nodeCmd = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $nodeCmd) {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show("Node.js 22+ não encontrado. Instale em https://nodejs.org para executar o UltraBarber.", "UltraBarber")
    exit 1
  }
  $env:ULTRABARBER_OWNER_DESKTOP = '1'
  $env:PORT = "$port"
  Start-Process -FilePath $nodeCmd -ArgumentList "`"$root\server.cjs`"" -WorkingDirectory $root -WindowStyle Hidden
  for ($i = 0; $i -lt 25; $i++) {
    Start-Sleep -Milliseconds 200
    try {
      $h = Invoke-RestMethod -Uri "$url/health" -TimeoutSec 1
      if ($h.ok) { break }
    } catch {}
  }
}

Start-Process $url
