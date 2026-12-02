[CmdletBinding()]
param(
    [Alias('Profile')][ValidateSet('lite','full')][string]$DistributionProfile = 'lite',
    [string]$SandboxDir,
    [string]$NativeEngineDir,
    [string]$OutputRoot,
    [switch]$NoBundle,
    [string]$ToolchainHome
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
function Invoke-BuildStep([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command exited with $LASTEXITCODE" }
}
$originalPath = $env:Path
$originalCargo = $env:CARGO_HOME
$originalRustup = $env:RUSTUP_HOME
Push-Location -LiteralPath $root
try {
    $extraPaths = @()
    if ($ToolchainHome) {
        $toolchain = (Resolve-Path -LiteralPath $ToolchainHome).Path
        $env:CARGO_HOME = Join-Path $toolchain 'cargo'
        $env:RUSTUP_HOME = Join-Path $toolchain 'rustup'
        $extraPaths += Join-Path $env:CARGO_HOME 'bin'
    }
    $scoopRoot = $env:SCOOP
    if (!$scoopRoot) {
        $gitCommand = Get-Command git.exe -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($gitCommand) {
            $gitBin = Split-Path -Parent $gitCommand.Source
            if ((Split-Path -Leaf $gitBin) -eq 'shims') { $scoopRoot = Split-Path -Parent $gitBin }
        }
    }
    if ($scoopRoot) {
        foreach ($entry in @(@('node.exe','apps/nodejs/current'), @('gcc.exe','apps/gcc/current/bin'))) {
            $dir = Join-Path $scoopRoot $entry[1]
            if (!(Get-Command $entry[0] -ErrorAction SilentlyContinue) -and (Test-Path -LiteralPath (Join-Path $dir $entry[0]))) { $extraPaths += $dir }
        }
    }
    $env:Path = (@($extraPaths) + $originalPath) -join [IO.Path]::PathSeparator
    $cargo = (Get-Command cargo -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
    $npx = (Get-Command npx.cmd -ErrorAction Stop).Source
    $npmCache = if ($env:npm_config_cache) { $env:npm_config_cache } else { Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'npm-cache' }
    Push-Location -LiteralPath (Join-Path $root 'frontend')
    try {
        if (!(Test-Path -LiteralPath 'node_modules/.bin/tsc.cmd')) { Invoke-BuildStep $npm @('--cache', $npmCache, 'ci') }
        Invoke-BuildStep $npm @('run', 'build')
    } finally { Pop-Location }
    Invoke-BuildStep $cargo @('build', '--locked', '--release', '-p', 'megumin-cli','--features','wasm-runtime')
    $cliTarget = (& $cargo metadata --format-version 1 --no-deps | ConvertFrom-Json).target_directory
    $desktopTarget = (& $cargo metadata --format-version 1 --no-deps --manifest-path 'src-tauri/Cargo.toml' | ConvertFrom-Json).target_directory
    $version = (Get-Content -Raw -LiteralPath (Join-Path $root 'src-tauri/tauri.conf.json') | ConvertFrom-Json).version
    if (!$OutputRoot) { $OutputRoot=Join-Path (Join-Path $root 'dist/windows') ("v"+$version) }
    $out = Join-Path $OutputRoot $DistributionProfile
    $cli = New-Item -ItemType Directory -Path (Join-Path $out 'cli') -Force
    $desktop = New-Item -ItemType Directory -Path (Join-Path $out 'desktop') -Force
    Copy-Item -LiteralPath (Join-Path $cliTarget 'release/megumin.exe') -Destination $cli.FullName
    if (!$NativeEngineDir -and $SandboxDir -and (Test-Path -LiteralPath (Join-Path $SandboxDir 'engines/rizin/rizin.exe'))) {
        $NativeEngineDir = Join-Path $SandboxDir 'engines/rizin'
    }
    if (!$NativeEngineDir) {
        $candidates = @(
            Get-ChildItem -LiteralPath (Join-Path $root 'dist/windows') -Directory -ErrorAction SilentlyContinue |
                ForEach-Object { Join-Path $_.FullName 'verified/full/portable/sandbox/engines/rizin' } |
                Where-Object { Test-Path -LiteralPath (Join-Path $_ 'rizin.exe') } |
                Sort-Object { (Get-Item -LiteralPath $_).LastWriteTimeUtc } -Descending
        )
        if ($candidates.Count -gt 0) {
            $NativeEngineDir = $candidates[0]
        } else {
            $NativeEngineDir = Join-Path $root 'dist/windows/v0.1.1/verified/full/portable/sandbox/engines/rizin'
        }
    }
    $engine = (Resolve-Path -LiteralPath $NativeEngineDir).Path
    foreach ($required in 'rizin.exe','lib/rizin/plugins/core_ghidra.dll','lib/rizin/plugins/rz_ghidra_sleigh','licenses','upstream.json') {
        if (!(Test-Path -LiteralPath (Join-Path $engine $required))) { throw "Native engine missing $required" }
    }
    # Map the complete runtime directory into the Windows installer resource directory.
    $resources = @{}
    $resources[$engine] = 'engines/rizin'
    $config = Join-Path ([IO.Path]::GetTempPath()) ('megumin-bundle-' + [guid]::NewGuid() + '.json')
    $tauriArgs = @('--cache',$npmCache,'--yes','--package','@tauri-apps/cli@2.13.0','tauri','build','--features','wasm-runtime')
    if ($NoBundle -or $DistributionProfile -eq 'full') { $tauriArgs += '--no-bundle' }
    try {
        [IO.File]::WriteAllText($config,(@{bundle=@{resources=$resources}} | ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
        $tauriArgs += @('--config',$config)
        Invoke-BuildStep $npx $tauriArgs
    } finally { Remove-Item -LiteralPath $config -Force }
    $desktopEngines = New-Item -ItemType Directory -Force -Path (Join-Path $desktop.FullName 'engines')
    $desktopEngine = New-Item -ItemType Directory -Force -Path (Join-Path $desktopEngines.FullName 'rizin')
    Get-ChildItem -LiteralPath $engine -Force | Copy-Item -Destination $desktopEngine.FullName -Recurse -Force
    Copy-Item -LiteralPath (Join-Path $desktopTarget 'release/megumin.exe') -Destination $desktop.FullName
    $loader = Join-Path $desktopTarget 'release/WebView2Loader.dll'
    if (Test-Path -LiteralPath $loader) { Copy-Item -LiteralPath $loader -Destination $desktop.FullName }
    if (!$NoBundle -and $DistributionProfile -eq 'lite') {
        $bundle = Join-Path $desktopTarget 'release/bundle'
        foreach ($type in 'nsis','msi') {
            $folder = New-Item -ItemType Directory -Force -Path (Join-Path $out $type)
            $ext = if ($type -eq 'nsis') {'exe'} else {'msi'}
            $artifact = @(Get-ChildItem -LiteralPath (Join-Path $bundle $type) -File | Where-Object { $_.Name -like "*_$($version)_*.$ext" })
            if ($artifact.Count -ne 1) { throw "Expected one $type installer for $version" }
            $name = "Megumin_$($version)_x64-lite-setup.$ext"
            Copy-Item -LiteralPath $artifact[0].FullName -Destination (Join-Path $folder.FullName $name) -Force
        }
    }
    $seven = (Get-Command 7z.exe -ErrorAction Stop).Source
    $stem = "Megumin_$($version)_x64-$DistributionProfile-portable"
    $stage = New-Item -ItemType Directory -Path (Join-Path $out ('.stage-' + [guid]::NewGuid()))
    try {
        Copy-Item -LiteralPath (Join-Path $desktop.FullName 'megumin.exe') -Destination (Join-Path $stage.FullName 'Megumin.exe')
        if (Test-Path -LiteralPath (Join-Path $desktop.FullName 'WebView2Loader.dll')) {
            Copy-Item -LiteralPath (Join-Path $desktop.FullName 'WebView2Loader.dll') -Destination $stage.FullName
        }
        Copy-Item -LiteralPath $desktopEngines.FullName -Destination (Join-Path $stage.FullName 'engines') -Recurse
        Copy-Item -LiteralPath $cli.FullName -Destination (Join-Path $stage.FullName 'cli') -Recurse
        if ($DistributionProfile -eq 'full') {
            if (!$SandboxDir) { throw 'Full requires -SandboxDir with a verified offline SDK and image' }
            $source = (Resolve-Path -LiteralPath $SandboxDir).Path
            $manifest = Get-Content -LiteralPath (Join-Path $source 'sandbox-manifest.json') -Raw | ConvertFrom-Json
            foreach ($id in 'image','emulator','platform-tools','frida','magisk','lsposed') {
                if ($id -notin $manifest.components.id) { throw "Full profile is missing $id" }
            }
            $prevSandbox = $env:MEGUMIN_SANDBOX_DIR
            $prevConfig = $env:MEGUMIN_CONFIG_DIR
            try {
                $env:MEGUMIN_SANDBOX_DIR = $source
                $env:MEGUMIN_CONFIG_DIR = (New-Item -ItemType Directory -Force -Path (Join-Path $out '.verify')).FullName
                Invoke-BuildStep (Join-Path $cli.FullName 'megumin.exe') @('tool','run','emulator.verify')
            } finally { $env:MEGUMIN_SANDBOX_DIR = $prevSandbox; $env:MEGUMIN_CONFIG_DIR = $prevConfig }
            $sb = New-Item -ItemType Directory -Path (Join-Path $stage.FullName 'sandbox')
            Copy-Item -LiteralPath (Join-Path $source 'sandbox-manifest.json') -Destination $sb.FullName
            foreach ($item in $manifest.files) {
                $origin = [IO.Path]::GetFullPath((Join-Path $source $item.path))
                $target = [IO.Path]::GetFullPath((Join-Path $sb.FullName $item.path))
                if (!$origin.StartsWith($source + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase) -or !$target.StartsWith($sb.FullName + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe manifest path' }
                [void](New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target))
                try { [void](New-Item -ItemType HardLink -Path $target -Target $origin -ErrorAction Stop) }
                catch { Copy-Item -LiteralPath $origin -Destination $target }
            }
            if ('rizin' -notin $manifest.components.id) {
                $engine=(Resolve-Path -LiteralPath $NativeEngineDir).Path
                $upstream=Get-Content -LiteralPath (Join-Path $engine 'upstream.json') -Raw | ConvertFrom-Json
                foreach ($required in 'rizin.exe','lib/rizin/plugins/core_ghidra.dll','lib/rizin/plugins/rz_ghidra_sleigh') {
                    if (!(Test-Path -LiteralPath (Join-Path $engine $required))) { throw "Native engine missing $required" }
                }
                $nativeFiles=@(foreach ($file in Get-ChildItem -LiteralPath $engine -Recurse -File) {
                    $rel='engines/rizin/'+$file.FullName.Substring($engine.Length+1).Replace([IO.Path]::DirectorySeparatorChar,'/')
                    $dst=Join-Path $sb.FullName $rel
                    [void](New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst))
                    try { [void](New-Item -ItemType HardLink -Path $dst -Target $file.FullName -ErrorAction Stop) } catch {Copy-Item -LiteralPath $file.FullName -Destination $dst}
                    [ordered]@{path=$rel;bytes=$file.Length;sha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $dst).Hash.ToLowerInvariant()}
                })
                $manifest.files=@($manifest.files)+$nativeFiles
                $manifest.components=@($manifest.components)+@([ordered]@{id='rizin';source=$upstream.source;version=$upstream.rizin;archiveSha256=$upstream.sha256;license='See engines/rizin/licenses'})
                [IO.File]::WriteAllText((Join-Path $sb.FullName 'sandbox-manifest.json'),($manifest | ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
                $previousSandbox=$env:MEGUMIN_SANDBOX_DIR
                $previousConfig=$env:MEGUMIN_CONFIG_DIR
                try {
                    $env:MEGUMIN_SANDBOX_DIR=$sb.FullName
                    $env:MEGUMIN_CONFIG_DIR=(New-Item -ItemType Directory -Force -Path (Join-Path $out '.verify')).FullName
                    Invoke-BuildStep (Join-Path $cli.FullName 'megumin.exe') @('tool','run','emulator.verify')
                } finally { $env:MEGUMIN_SANDBOX_DIR=$previousSandbox; $env:MEGUMIN_CONFIG_DIR=$previousConfig }
            }
        }
        $tmpArchive = Join-Path $out ('.' + [guid]::NewGuid() + '.7z')
        Push-Location -LiteralPath $stage.FullName
        try { Invoke-BuildStep $seven @('a','-t7z','-mx=1','-mmt=4',$tmpArchive,'.') }
        finally { Pop-Location }
        Invoke-BuildStep $seven @('t',$tmpArchive)
        Move-Item -LiteralPath $tmpArchive -Destination (Join-Path $out "$stem.7z") -Force
    } finally {
        $resolvedStage = (Resolve-Path -LiteralPath $stage.FullName).Path
        if ((Split-Path -Parent $resolvedStage) -eq (Resolve-Path -LiteralPath $out).Path -and (Split-Path -Leaf $resolvedStage) -match '^\.stage-[a-f0-9-]+$') {
            [Environment]::CurrentDirectory = (Resolve-Path -LiteralPath $root).Path
            for ($retry=0; $retry -lt 8; $retry++) {
                try { Remove-Item -Recurse -Force -LiteralPath $resolvedStage -ErrorAction Stop; break }
                catch { if ($retry -eq 7) { Write-Warning "Temporary staging directory still in use: $resolvedStage" } else { Start-Sleep -Milliseconds 300 } }
            }
        }
    }
    $folders = @('cli','desktop')
    if (!$NoBundle -and $DistributionProfile -eq 'lite') { $folders += @('msi','nsis') }
    $artifacts = @((Get-Item -LiteralPath (Join-Path $out ("$stem.7z")))) + @(foreach ($sub in $folders) { $folder=Join-Path $out $sub; if (Test-Path -LiteralPath $folder) { Get-ChildItem -LiteralPath $folder -File | Where-Object { $_.Extension -in '.exe','.msi','.dll' } } })
    $summary = @($artifacts | ForEach-Object { [ordered]@{path=$_.FullName.Substring($out.Length+1).Replace([IO.Path]::DirectorySeparatorChar,'/');bytes=$_.Length;sha256=(Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()} })
    [IO.File]::WriteAllText((Join-Path $out 'release-manifest.json'),(ConvertTo-Json -InputObject $summary -Depth 4),[Text.UTF8Encoding]::new($false))
    $artifacts | Select-Object FullName,Length
} finally {
    $env:Path = $originalPath
    $env:CARGO_HOME = $originalCargo
    $env:RUSTUP_HOME = $originalRustup
    Pop-Location
}
