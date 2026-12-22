param([Parameter(Mandatory)][string]$Destination,[string]$Sdk="$env:LOCALAPPDATA/Android/Sdk")
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $Destination -ErrorAction Stop).FullName
$tools="$Sdk/build-tools/34.0.0"
$lld=(Get-ChildItem "$env:RUSTUP_HOME/toolchains/stable-*/lib/rustlib/x86_64-pc-windows-gnu/bin/rust-lld.exe"|Select-Object -First 1).FullName
New-Item -ItemType Directory -Path "$dir/res/values","$dir/zip/lib/x86_64" |Out-Null
'__attribute__((sysv_abi)) int add_notes(int count, int extra) {return count+extra;}' |Set-Content -Encoding ascii "$dir/demo.c"
gcc.exe -O2 -c "$dir/demo.c" -o "$dir/demo.obj"
if ($LASTEXITCODE){throw 'C'}
objcopy.exe -j .text -O elf64-x86-64 "$dir/demo.obj" "$dir/demo.o"
if ($LASTEXITCODE){throw 'ELF'}
& $lld -flavor gnu -m elf_x86_64 -shared -soname libnotes.so "$dir/demo.o" -o "$dir/zip/lib/x86_64/libnotes.so"
if ($LASTEXITCODE){throw 'link'}
readelf.exe -Ws "$dir/zip/lib/x86_64/libnotes.so"
'<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="dev.megumin.notesarchive"><application android:label="@string/title" android:hasCode="false" android:debuggable="false" /></manifest>'|Set-Content -Encoding utf8 "$dir/AndroidManifest.xml"
'<resources><string name="title">离线资源示例</string></resources>'|Set-Content -Encoding utf8 "$dir/res/values/strings.xml"
& "$tools/aapt2.exe" compile --dir "$dir/res" -o "$dir/res.zip"
if ($LASTEXITCODE){throw 'resources'}
& "$tools/aapt2.exe" link -I "$Sdk/platforms/android-34/android.jar" --manifest "$dir/AndroidManifest.xml" "$dir/res.zip" -o "$dir/NoteArchive.apk"
if ($LASTEXITCODE){throw 'apk'}
python -c "import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]+'/NoteArchive.apk','a');z.write(sys.argv[1]+'/zip/lib/x86_64/libnotes.so','lib/x86_64/libnotes.so');z.close()" $dir
& "$tools/aapt2.exe" dump resources "$dir/NoteArchive.apk"
