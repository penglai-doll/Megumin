# Local smoke test only. Use a freshly staged SDK, with no personal AVDs or APKs.
# Requires PowerShell 7, a fresh output directory and no other Android devices.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Cli,
    [Parameter(Mandatory)][string]$Sandbox,
    [Parameter(Mandatory)][string]$Output,
    [int]$AdbPort = 26137,
    [int]$HttpPort = 26138,
    [ValidateRange(0,900)][int]$HoldSeconds = 0
)
$ErrorActionPreference = "Stop"
$Cli = (Get-Item -LiteralPath $Cli).FullName
$Sandbox = (Get-Item -LiteralPath $Sandbox).FullName
$catalog = Get-Content -Raw -LiteralPath (Join-Path $Sandbox "sandbox-manifest.json") | ConvertFrom-Json
if ($catalog.profile -ne 'Megumin-Lab' -or ($catalog.components.id | Where-Object { $_ -notin 'image','emulator','platform-tools' })) { throw "Use a clean local preset" }
if (Test-Path -LiteralPath $Output) { throw "Output already exists" }
$TestDir = (New-Item -ItemType Directory -Path $Output).FullName
if ($AdbPort -eq 5037 -or $AdbPort -eq $HttpPort) { throw "Expected an isolated test port" }
$Listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
if ($Listeners | Where-Object { ($_.Port -in $AdbPort,$HttpPort,5037) -or ($_.Port -ge 5554 -and $_.Port -le 5683) }) { throw "Another local service is present" }
if (Get-Process -Name adb,emulator,qemu-system-* -ErrorAction SilentlyContinue) { throw "Another Android client is active" }
if (@(Get-CimInstance Win32_PnPEntity -Filter "Present=TRUE AND (Name LIKE '%Android%' OR Name LIKE '%ADB Interface%' OR PNPClass='WPD')" | Where-Object {$_.DeviceID -like 'USB*'}).Count -gt 0) { throw "Skip with connected handhelds" }
$env:MEGUMIN_PRESET_DIR = $Sandbox
$env:MEGUMIN_CONFIG_DIR = "$TestDir\config"
$env:HOME = "$TestDir\home"
$env:USERPROFILE = $env:HOME
$env:HOMEDRIVE = $env:HOME.Substring(0,2)
$env:HOMEPATH = $env:HOME.Substring(2)
$env:APPDATA = "$TestDir\appdata"
$env:LOCALAPPDATA = "$TestDir\local"
$env:TEMP = "$TestDir\temp"
$env:TMP = $env:TEMP
$env:ANDROID_HOME = "$env:MEGUMIN_PRESET_DIR\sdk"
$env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
$env:ANDROID_SDK_HOME = $env:HOME
$env:ANDROID_USER_HOME = "$env:HOME\.android"
$env:ANDROID_EMULATOR_HOME = $env:ANDROID_USER_HOME
$env:ANDROID_AVD_HOME = "$env:ANDROID_USER_HOME\avd"
$env:ANDROID_ADB_SERVER_PORT = [string]$AdbPort
$env:ADB_LOCAL_TRANSPORT_MAX_PORT = '5554'
$env:ADB_MDNS_AUTO_CONNECT = '0'
foreach ($name in "ANDROID_SERIAL","ANDROID_ADB_SERVER_ADDRESS","ADB_SERVER_SOCKET","ADB_VENDOR_KEYS","ANDROID_PRODUCT_OUT","MEGUMIN_SANDBOX_DIR","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY") {
    Remove-Item -LiteralPath "Env:\$name" -ErrorAction SilentlyContinue
}
$env:NO_PROXY = 'localhost,127.0.0.1'
$Adb = Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe'
$env:PATH = "$env:ANDROID_HOME\platform-tools;$env:PATH"
foreach ($dir in $env:MEGUMIN_CONFIG_DIR,$env:HOME,$env:APPDATA,$env:LOCALAPPDATA,$env:TEMP,$env:ANDROID_USER_HOME,$env:ANDROID_AVD_HOME) {
    New-Item -ItemType Directory -Path $dir -ErrorAction Stop | Out-Null
}
$base = "http://127.0.0.1:$HttpPort"
function Invoke-LocalTest([string]$Route, [string]$Body, [int]$Timeout = 15) {
    Invoke-RestMethod -NoProxy -Method Post -Uri "$base$Route" -ContentType 'application/json' -Body $Body -TimeoutSec $Timeout
}
function Assert-Owner([int]$Port,[int]$ExpectedId) {
    $ids = @((Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop).OwningProcess)
    if ($ExpectedId -notin $ids -or ($ids | Where-Object {$_ -ne $ExpectedId})) { throw "Unexpected process at test port" }
}
$AdbProcess = $null
$CliProcess = $null
$Device = $null
try {
    $AdbProcess = Start-Process -FilePath $Adb -ArgumentList "-P",$AdbPort,"--one-device","MEGUMIN_QA_NO_USB_9D5E","server","nodaemon" -WorkingDirectory $TestDir -WindowStyle Hidden -PassThru -RedirectStandardOutput "$TestDir\adb.out" -RedirectStandardError "$TestDir\adb.err"
    Start-Sleep -Seconds 2
    Assert-Owner $AdbPort $AdbProcess.Id
    # A direct query fails closed if the child exits. The ADB CLI would start a replacement daemon.
    $connection = [Net.Sockets.TcpClient]::new('127.0.0.1', $AdbPort)
    try {
        $stream = $connection.GetStream()
        $stream.ReadTimeout = 3000
        $query = [Text.Encoding]::ASCII.GetBytes('000chost:devices')
        $stream.Write($query, 0, $query.Length)
        $reply = [byte[]]::new(8)
        $stream.ReadExactly($reply, 0, $reply.Length)
        if ([Text.Encoding]::ASCII.GetString($reply) -ne 'OKAY0000') { throw "ADB is not empty" }
    } finally { $connection.Dispose() }
    $CliProcess = Start-Process -FilePath $Cli -ArgumentList "serve","--host","127.0.0.1","--port",$HttpPort -WorkingDirectory $TestDir -WindowStyle Hidden -PassThru -RedirectStandardOutput "$TestDir\cli.out" -RedirectStandardError "$TestDir\cli.err"
    Start-Sleep -Seconds 1
    Assert-Owner $HttpPort $CliProcess.Id
    $health = Invoke-RestMethod -NoProxy "$base/api/health"
    $health | ConvertTo-Json | Set-Content "$TestDir\health.json"
    "Isolated test HTTP PID $($CliProcess.Id) and empty ADB PID $($AdbProcess.Id)"
    $start = Get-Date
    $run = Invoke-LocalTest "/api/dynamic/quick-launch" '{"target":"preset"}' 240
    $run | Add-Member -NotePropertyName elapsedSeconds -NotePropertyValue ((Get-Date) - $start).TotalSeconds
    $run | ConvertTo-Json -Depth 12 | Tee-Object -FilePath "$TestDir\boot.json"
    if (-not ($run.booted -and $run.owned -and $run.started -and $run.ready -and $run.deviceId -match '^emulator-55[89][02468]$' -and !$run.installed -and !$run.launched -and !$run.proxyPort -and !$run.setup)) { throw 'Unexpected launch status' }
    $Device = $run.deviceId
    $owned = Invoke-LocalTest '/api/tools/emulator.sandbox_status/invoke' '{"args":{"target":"preset"}}'
    $owned | ConvertTo-Json -Depth 12 | Set-Content "$TestDir\owned.json"
    if (!($owned.data.owned -and $owned.data.device.booted -and $owned.data.device.serial -eq $Device)) { throw 'Unexpected status' }
    $reuse = Invoke-LocalTest "/api/dynamic/quick-launch" '{"target":"preset"}' 30
    $reuse | ConvertTo-Json -Depth 12 | Set-Content "$TestDir\reuse.json"
    if (-not ($reuse.owned -and !$reuse.started -and $reuse.deviceId -eq $Device -and $reuse.ready)) { throw 'Unexpected second boot' }
    $Device | Set-Content "$TestDir\ready.txt"
    for ($i=0; $i -lt $HoldSeconds; $i++) {
        if ((Test-Path -LiteralPath "$TestDir\done.flag") -or $CliProcess.HasExited -or $AdbProcess.HasExited) { break }
        Start-Sleep -Seconds 1
    }
} finally {
    if ($CliProcess -and !$CliProcess.HasExited) {
        if ($Device -and !$AdbProcess.HasExited) {
            try {
                Assert-Owner $AdbPort $AdbProcess.Id
                Assert-Owner $HttpPort $CliProcess.Id
                $owned = Invoke-LocalTest '/api/tools/emulator.sandbox_status/invoke' '{"args":{"target":"preset"}}'
                if ($owned.data.owned -and $owned.data.device.serial -eq $Device) {
                    $res = Invoke-LocalTest '/api/tools/emulator.stop/invoke' (@{args=@{deviceId=$Device}} | ConvertTo-Json) 30
                    $res | ConvertTo-Json -Depth 8 | Set-Content "$TestDir\stop.json"
                }
            } catch { Write-Warning "Release guest through its Windows job object" }
        }
        if (!$CliProcess.HasExited) { $CliProcess.Kill(); $CliProcess.WaitForExit() }
    }
    if ($AdbProcess -and !$AdbProcess.HasExited) { $AdbProcess.Kill(); $AdbProcess.WaitForExit() }
    "Released test processes"
}
if (!$res.ok) { throw 'Sandbox stop not confirmed' }
$ports = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
$console = [int]$Device.Split('-')[1]
if ($ports | Where-Object { $_.Port -in $AdbPort,$HttpPort,$console,($console+1) }) {
    throw 'Check leftover listeners'
}
