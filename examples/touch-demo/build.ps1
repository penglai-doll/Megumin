param(
    [Parameter(Mandatory=$true)][string]$OutputDirectory,
    [string]$Sdk = "$env:LOCALAPPDATA\Android\Sdk",
    [string]$Jdk = $env:JAVA_HOME
)
$ErrorActionPreference = 'Stop'
$tools = Join-Path $Sdk 'build-tools\34.0.0'
$platform = Join-Path $Sdk 'platforms\android-34\android.jar'
function Invoke-TouchBuild {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Build failed ($LASTEXITCODE) in $Program" }
}
if (!(Test-Path -LiteralPath $OutputDirectory)) {
    New-Item -ItemType Directory -Path $OutputDirectory | Out-Null
}
$out = (Resolve-Path -LiteralPath $OutputDirectory).Path
if (Get-ChildItem -Force -LiteralPath $out) { throw 'Specify an empty output directory to preserve existing builds.' }
New-Item -ItemType Directory -Path "$out\classes","$out\dex","$out\dex2","$out\tmp" | Out-Null
$java = "$Jdk\bin\java.exe"
$javaTmp = "-Djava.io.tmpdir=$out\tmp"
Invoke-TouchBuild "$tools\aapt2.exe" @('link','-I',$platform,'--manifest',"$PSScriptRoot\AndroidManifest.xml",'-o',"$out\base.apk")
Invoke-TouchBuild "$Jdk\bin\javac.exe" @("-J$javaTmp",'-encoding','UTF-8','-source','8','-target','8','-bootclasspath',$platform,'-d',"$out\classes","$PSScriptRoot\src\TouchDemoActivity.java","$PSScriptRoot\src\LocalNotes.java")
$cls="$out\classes\dev\megumin\localnotes"
Invoke-TouchBuild "$Jdk\bin\jar.exe" @("-J$javaTmp",'cf',"$out\classes.jar",'-C',"$out\classes",'.')
$common=@($javaTmp,'-cp',"$tools\lib\d8.jar",'com.android.tools.r8.D8','--min-api','23','--lib',$platform,'--classpath',"$out\classes.jar")
Invoke-TouchBuild $java ($common + @('--output',"$out\dex") + @((Get-ChildItem -LiteralPath $cls -Filter 'TouchDemoActivity*.class').FullName))
Invoke-TouchBuild $java ($common + @('--output',"$out\dex2","$cls\LocalNotes.class"))
Copy-Item -LiteralPath "$out\dex2\classes.dex" -Destination "$out\dex\classes2.dex"
Invoke-TouchBuild "$Jdk\bin\jar.exe" @("-J$javaTmp",'uf',"$out\base.apk",'-C',"$out\dex",'classes.dex','-C',"$out\dex",'classes2.dex')
Invoke-TouchBuild "$tools\zipalign.exe" @('-p','4',"$out\base.apk","$out\aligned.apk")
# Disposable development identity, stored only beside this test build.
$pass = [guid]::NewGuid().ToString('N')
Invoke-TouchBuild "$Jdk\bin\keytool.exe" @("-J$javaTmp",'-genkeypair','-alias','touchlab','-keyalg','RSA','-keysize','2048','-validity','365','-dname','CN=TouchLab Local Test','-keystore',"$out\local-test.p12",'-storetype','PKCS12','-storepass',$pass)
$apk = "$out\TouchLab.apk"
Invoke-TouchBuild $java @($javaTmp,'-jar',"$tools\lib\apksigner.jar",'sign','--ks',"$out\local-test.p12",'--ks-pass',"pass:$pass",'--v4-signing-enabled','false','--out',$apk,"$out\aligned.apk")
Invoke-TouchBuild $java @($javaTmp,'-jar',"$tools\lib\apksigner.jar",'verify','--verbose',$apk)
Invoke-TouchBuild "$tools\zipalign.exe" @('-c','4',$apk)
Invoke-TouchBuild "$tools\aapt2.exe" @('dump','permissions',$apk)
Invoke-TouchBuild "$tools\aapt2.exe" @('dump','xmltree',$apk,'--file','AndroidManifest.xml')
Get-FileHash -Algorithm SHA256 -LiteralPath $apk | Format-List
