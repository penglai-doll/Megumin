"""Stage a clean Windows Megumin-Lab for local tests from a verified SDK inventory.

No downloads, prior guest state, optional modules or device communication.
Files are copied (never linked) and verified before exposing the new directory.
"""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil
import tempfile

PROFILE = "profiles/Megumin-Lab.avd/config.ini"
IMAGE = "sdk/system-images/android-30/google_apis/x86_64/"
COMPONENTS = {"emulator", "platform-tools", "image"}
IMAGE_FILES = {
    "advancedFeatures.ini", "build.prop", "data/local.prop",
    "data/misc/apns/apns-conf.xml", "data/misc/emulator/config/radioconfig.xml",
    "data/misc/gceconfigs/gpu.config", "data/misc/wifi/WifiConfigStore.xml",
    "data/system/display_settings_freeform.xml", "encryptionkey.img",
    "kernel-ranchu", "NOTICE.txt", "ramdisk.img", "source.properties",
    "system.img", "userdata.img", "vendor.img", "VerifiedBootParams.textproto",
}


def sha256(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def allowed(name):
    path = PurePosixPath(name)
    if (path.is_absolute() or ".." in path.parts or "\\" in name or ":" in name
            or path.as_posix() != name or any(p.rstrip(" .") != p for p in path.parts)):
        raise ValueError(f"invalid entry {name}")
    return (name == PROFILE or name.startswith(("sdk/emulator/", "sdk/platform-tools/", "sdk/licenses/"))
            or name in {IMAGE + item for item in IMAGE_FILES})


def stage(source, output):
    source = source.resolve(strict=True)
    output = output.resolve()
    if output.exists() or output.is_relative_to(source):
        raise ValueError("select a new directory outside the source")
    manifest = json.loads((source / "sandbox-manifest.json").read_text(encoding="utf-8-sig"))
    if (manifest.get("schemaVersion"), manifest.get("profile"), manifest.get("abi")) != (
            1, "Megumin-Lab", "x86_64"):
        raise ValueError("expected Megumin-Lab x86_64 schema 1")
    files = [item for item in manifest["files"] if allowed(item["path"])]
    components = [c for c in manifest["components"] if c["id"] in COMPONENTS]
    names = {item["path"] for item in files}
    if len({n.casefold() for n in names}) != len(files):
        raise ValueError("duplicate paths")
    required = {PROFILE, "sdk/emulator/emulator.exe", "sdk/platform-tools/adb.exe",
                IMAGE + "system.img", IMAGE + "ramdisk.img", IMAGE + "kernel-ranchu",
                IMAGE + "build.prop", IMAGE + "vendor.img", IMAGE + "userdata.img", IMAGE + "NOTICE.txt"}
    if not required <= names or {c["id"] for c in components} != COMPONENTS:
        raise ValueError("incomplete Android SDK or image")
    total = sum(item["bytes"] for item in files)
    output.parent.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(output.parent).free < total:
        raise ValueError("insufficient free space for a separate copy")
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".megumin-stage-") as tmp:
        dest = Path(tmp) / "sandbox"
        for item in files:
            name = item["path"]
            original = (source / name).resolve(strict=True)
            if not original.is_relative_to(source) or original.stat().st_size != item["bytes"]:
                raise ValueError(f"bad source {name}")
            copy = dest / name
            copy.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(original, copy)
            if sha256(copy) != item["sha256"].lower():
                raise ValueError(f"checksum mismatch {name}")
        result = dict(schemaVersion=1, profile="Megumin-Lab", abi="x86_64",
                      components=components, files=files)
        (dest / "sandbox-manifest.json").write_text(
            json.dumps(result, indent=2), encoding="utf-8")
        dest.rename(output)
    print(f"Verified {len(files)} files ({sum(item['bytes'] for item in files)} bytes) "
          f"in {output}. Guest boot untested.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    stage(args.source, args.output)
