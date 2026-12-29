param(
  [switch]$DebugBuild,
  [int]$VersionCode = 5,
  [string]$VersionName = '1.2.0',
  [switch]$BakeLanIp,
  [string]$Toolchain = 'D:\AI\AndroidToolchain'
)
$ErrorActionPreference = 'Stop'
$project = Split-Path $PSScriptRoot -Parent
$workspaceRoot = Split-Path $project -Parent
Set-Location -LiteralPath $project

function Checked {
  param([scriptblock]$Command)
  & $Command
  if ($LASTEXITCODE -ne 0) { throw "命令失败：$LASTEXITCODE" }
}

if (Test-Path -LiteralPath (Join-Path $Toolchain 'jdk21')) {
  $jdk = Get-ChildItem -LiteralPath (Join-Path $Toolchain 'jdk21') -Directory | Select-Object -First 1
  if (!$jdk) { throw "未在 $Toolchain\jdk21 找到 JDK 21" }
  $env:JAVA_HOME = $jdk.FullName
  $env:PATH = "$($jdk.FullName)\bin;" + $env:PATH
  $env:ANDROID_HOME = Join-Path $Toolchain 'sdk'
  $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
  $env:GRADLE_USER_HOME = Join-Path $Toolchain 'gradle-cache'
  $env:JAVA_TOOL_OPTIONS = "-Djdk.net.unixdomain.tmpdir=$Toolchain/no-unix-socket-directory"
} elseif (!$env:JAVA_HOME -or !$env:ANDROID_HOME) {
  throw "请指定 -Toolchain 或提前配置 JAVA_HOME 与 ANDROID_HOME"
}

$proxy = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\Internet Settings' -ErrorAction SilentlyContinue
if ($proxy.ProxyEnable -eq 1 -and $proxy.ProxyServer -match '^([^:;=]+):(\d+)$') {
  $env:JAVA_TOOL_OPTIONS += " -Dhttps.proxyHost=$($Matches[1]) -Dhttps.proxyPort=$($Matches[2]) -Dhttp.proxyHost=$($Matches[1]) -Dhttp.proxyPort=$($Matches[2]) -Dhttp.nonProxyHosts=localhost|127.*"
}

# Detect default home LAN IP for first-boot auto-connect (opt-in only to avoid leaking personal IP into public builds)
$defaultPcUrl = ''
if ($BakeLanIp) {
  try {
    $ip = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
      Where-Object { $_.IPAddress -match '^192\.168\.' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Clash|TUN|TAP|VMware|VirtualBox' } |
      Select-Object -First 1 -ExpandProperty IPAddress
    if ($ip) { $defaultPcUrl = "http://${ip}:3838" }
  } catch { }
}
Write-Host "Default PC LAN URL baked into APK: $defaultPcUrl"

$env:VITE_ANDROID_SHELL = '1'
$env:VITE_DEFAULT_PC_URL = $defaultPcUrl

Write-Host '[1/5] 构建离线优先安卓前端包...'
Checked { node node_modules/vite/bin/vite.js build --mode android }

Write-Host '[2/5] 准备 Capacitor 安卓工程...'
Push-Location android-app
try {
  if (!(Test-Path 'android')) {
    Checked { node node_modules/@capacitor/cli/bin/capacitor add android }
  }
  Checked { node node_modules/@capacitor/cli/bin/capacitor sync android }
} finally {
  Pop-Location
}

Write-Host '[3/5] 配置局域网明文访问、图标与签名...'
$manifestPath = 'android-app/android/app/src/main/AndroidManifest.xml'
$manifest = Get-Content -Raw -Encoding UTF8 $manifestPath
if ($manifest -notmatch 'usesCleartextTraffic') {
  $manifest = $manifest -replace '<application', '<application android:usesCleartextTraffic="true"'
}
if ($manifest -notmatch 'android.permission.VIBRATE') {
  $manifest = $manifest -replace '<uses-permission android:name="android.permission.INTERNET" />', "<uses-permission android:name=`"android.permission.INTERNET`" />`r`n    <uses-permission android:name=`"android.permission.VIBRATE`" />"
}
[System.IO.File]::WriteAllText((Resolve-Path $manifestPath), $manifest, (New-Object System.Text.UTF8Encoding($false)))

# Generate launcher icons from assets/icon-512.png
Add-Type -AssemblyName System.Drawing
$srcIconPath = Join-Path $project 'assets\icon-512.png'
if (Test-Path $srcIconPath) {
  $srcBmp = [System.Drawing.Bitmap]::FromFile($srcIconPath)
  $densities = @{
    'mipmap-mdpi' = 48
    'mipmap-hdpi' = 72
    'mipmap-xhdpi' = 96
    'mipmap-xxhdpi' = 144
    'mipmap-xxxhdpi' = 192
  }
  foreach ($d in $densities.Keys) {
    $size = $densities[$d]
    $dir = Join-Path $project "android-app\android\app\src\main\res\$d"
    New-Item -ItemType Directory -Force $dir | Out-Null
    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($srcBmp, 0, 0, $size, $size)
    $g.Dispose()
    $bmp.Save((Join-Path $dir 'ic_launcher.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Save((Join-Path $dir 'ic_launcher_round.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Save((Join-Path $dir 'ic_launcher_foreground.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
  }
  $srcBmp.Dispose()
}

# Remove adaptive icon xml overrides so clean PNG icons render everywhere
Get-ChildItem 'android-app/android/app/src/main/res/mipmap-anydpi-v26' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue

"sdk.dir=$($env:ANDROID_HOME.Replace('\','/'))" | Set-Content -Encoding ascii android-app/android/local.properties

# Configure persistent release signing
$gradlePath = 'android-app/android/app/build.gradle'
$gradleTxt = Get-Content -Raw -Encoding UTF8 $gradlePath
if ($gradleTxt -notmatch 'lazyboxRelease') {
  $signBlock = @"
    signingConfigs {
        lazyboxRelease {
            if (System.getenv('LAZYBOX_KEYSTORE')) {
                storeFile file(System.getenv('LAZYBOX_KEYSTORE'))
                storePassword System.getenv('LAZYBOX_KEYSTORE_PASSWORD')
                keyAlias 'lazybox'
                keyPassword System.getenv('LAZYBOX_KEYSTORE_PASSWORD')
            }
        }
    }
    buildTypes {
        release {
            if (System.getenv('LAZYBOX_KEYSTORE')) {
                signingConfig signingConfigs.lazyboxRelease
            }
            minifyEnabled false
"@
  $gradleTxt = $gradleTxt -replace 'buildTypes\s*\{\s*release\s*\{\s*minifyEnabled\s+false', $signBlock
}
# Always keep versionCode and versionName updated on every build
$gradleTxt = $gradleTxt -replace 'versionCode\s+\d+', "versionCode $VersionCode"
$gradleTxt = $gradleTxt -replace 'versionName\s+"[^"]+"', "versionName `"$VersionName`""
[System.IO.File]::WriteAllText((Resolve-Path $gradlePath), $gradleTxt, (New-Object System.Text.UTF8Encoding($false)))

if (!$DebugBuild) {
  $signDir = Join-Path (Split-Path $Toolchain -Parent) '懒人工具箱-安卓签名'
  New-Item -ItemType Directory -Force $signDir | Out-Null
  $passwordPath = Join-Path $signDir 'signing.json'
  $env:LAZYBOX_KEYSTORE = Join-Path $signDir 'lazybox-release.jks'
  if (!(Test-Path -LiteralPath $passwordPath)) {
    $bytes = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    @{ password = ([BitConverter]::ToString($bytes).Replace('-','').ToLower()) } | ConvertTo-Json | Set-Content -Encoding utf8 $passwordPath
  }
  $env:LAZYBOX_KEYSTORE_PASSWORD = (Get-Content -Raw -LiteralPath $passwordPath | ConvertFrom-Json).password
  if (!(Test-Path -LiteralPath $env:LAZYBOX_KEYSTORE)) {
    Checked {
      & "$env:JAVA_HOME/bin/keytool.exe" -genkeypair `
        -keystore $env:LAZYBOX_KEYSTORE -storetype JKS -alias lazybox `
        -storepass:env LAZYBOX_KEYSTORE_PASSWORD -keypass:env LAZYBOX_KEYSTORE_PASSWORD `
        -keyalg RSA -keysize 3072 -validity 20000 -dname 'CN=LazyBox, O=LazyBox, C=CN'
    }
  }
}

Write-Host '[4/5] Gradle 编译 APK...'
$gradle = Join-Path $Toolchain 'gradle/gradle-8.11.1/bin/gradle.bat'
if (!(Test-Path -LiteralPath $gradle)) { $gradle = Join-Path $project 'android-app/android/gradlew.bat' }

$variant = if ($DebugBuild) { 'debug' } else { 'release' }
$task = if ($DebugBuild) { 'assembleDebug' } else { 'assembleRelease' }
Checked {
  & $gradle -p android-app/android $task --console=plain --no-daemon
}

Write-Host '[5/5] 输出 APK 安装包...'
$outDir = Join-Path $workspaceRoot "outputs/懒人工具箱-Android-$VersionName"
New-Item -ItemType Directory -Force $outDir | Out-Null
$target = Join-Path $outDir '懒人工具箱.apk'
Copy-Item -LiteralPath "android-app/android/app/build/outputs/apk/$variant/app-$variant.apk" -Destination $target -Force

Write-Host "`n✅ 安卓离线版 APK 打包完成：$target"
Get-Item -LiteralPath $target | Select-Object Name, Length
Get-FileHash -LiteralPath $target -Algorithm SHA256 | Format-List
