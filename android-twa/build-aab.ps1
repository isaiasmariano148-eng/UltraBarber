$ErrorActionPreference = "Stop"
$twaDir = "D:\RadarNexus\Products\ultra-barber\android-twa"
$infoPath = "D:\RadarNexus\ops\secrets\android\ultrabarber-keystore-info.txt"
$env:npm_config_cache = "D:\Nexus\storage\npm-cache"
$env:ANDROID_HOME = "D:\Nexus\android-sdk"
$env:ANDROID_SDK_ROOT = "D:\Nexus\android-sdk"
$env:GRADLE_USER_HOME = "D:\Nexus\storage\gradle-home"
$env:JAVA_HOME = "C:\Program Files\Eclipse Adoptium\jdk-17.0.20.101-hotspot"

New-Item -ItemType Directory -Force -Path $env:ANDROID_HOME, $env:GRADLE_USER_HOME, "$env:USERPROFILE\.bubblewrap" | Out-Null

# Configure Bubblewrap to use JDK 17 + Drive D Android SDK (never bloat Drive C!)
$cfgJson = (@{
  jdkPath = $env:JAVA_HOME
  androidSdkPath = $env:ANDROID_HOME
} | ConvertTo-Json)
[System.IO.File]::WriteAllText("$env:USERPROFILE\.bubblewrap\config.json", $cfgJson, (New-Object System.Text.UTF8Encoding $false))

# Load keystore passwords safely from local Drive D secret file (outside Git)
$lines = Get-Content $infoPath
$storePass = (($lines | Where-Object { $_ -match "^STOREPASS=" }) -split "=", 2)[1].Trim()
$keyPass   = (($lines | Where-Object { $_ -match "^KEYPASS=" }) -split "=", 2)[1].Trim()

$env:BUBBLEWRAP_KEYSTORE_PASSWORD = $storePass
$env:BUBBLEWRAP_KEY_PASSWORD = $keyPass

Set-Location $twaDir
Write-Host "=== Generating Android TWA project from twa-manifest.json ==="
npx.cmd --yes @bubblewrap/cli update --skipVersionUpgrade

Write-Host "=== Building signed Google Play AAB ==="
npx.cmd --yes @bubblewrap/cli build --skipPwaValidation

$aab = Join-Path $twaDir "app-release-bundle.aab"
if (Test-Path $aab) {
  $size = (Get-Item $aab).Length
  Write-Host "AAB_READY: $aab ($size bytes)"
} else {
  throw "AAB not generated at $aab"
}
