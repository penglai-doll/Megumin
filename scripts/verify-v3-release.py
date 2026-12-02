"""Check a Windows distribution and unpack a verified runnable copy next to its manifest."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def digest(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verify(file, item):
    if file.stat().st_size != item["bytes"] or digest(file) != item["sha256"]:
        raise ValueError(f"Release manifest mismatch: {file}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--build", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    base = args.build.resolve(strict=True)
    manifest = json.loads((base / "release-manifest.json").read_text("utf8"))
    archive = next(item for item in manifest if item["path"].endswith(".7z"))
    for item in manifest:
        candidate = (base / item["path"]).resolve()
        if not candidate.is_relative_to(base):
            raise ValueError("Release path escapes profile")
        verify(candidate, item)
    print(f"PASS all {len(manifest)} artifact sizes and SHA-256 digests", flush=True)
    seven = shutil.which("7z")
    if not seven:
        raise FileNotFoundError("7z")
    subprocess.run([seven, "t", base / archive["path"]], check=True, stdout=subprocess.DEVNULL)
    portable = base / "portable"
    portable.mkdir(exist_ok=True)
    subprocess.run([seven, "x", "-aos", "-o" + str(portable), base / archive["path"]],
                   check=True, stdout=subprocess.DEVNULL)
    members = {"desktop/megumin.exe":"Megumin.exe", "desktop/WebView2Loader.dll":"WebView2Loader.dll",
               "cli/megumin.exe":"cli/megumin.exe"}
    for item in manifest:
        if item["path"] in members:
            verify(portable / members[item["path"]], item)
    print("PASS 7-Zip integrity test and extracted executable digests", flush=True)
    summary = {"profile":base.name, "artifacts":manifest, "archiveVerified":True,
               "unpackedExecutablesVerified":True}
    if base.name == "lite":
        desktop = next(row for row in manifest if row["path"]=="desktop/megumin.exe")
        installers = [row for row in manifest if row["path"].startswith(("nsis/","msi/"))]
        assert len(installers)==2
        payloads = []
        tag_prefix = b"TAURI_BUNDLE_TYPE_VAR_"
        standalone = (portable/"Megumin.exe").read_bytes()
        for installer in installers:
            tag = b"NSS" if installer["path"].startswith("nsis/") else b"MSI"
            original_tag = tag_prefix+b"UNK"
            assert standalone.count(original_tag)==1
            expected = hashlib.sha256(standalone.replace(original_tag,tag_prefix+tag,1)).hexdigest()
            package = base / installer["path"]
            listing = subprocess.check_output([seven,"l","-ba","-slt",str(package)]).decode(errors="replace")
            entries = [dict(line.split(" = ",1) for line in block.splitlines() if " = " in line)
                       for block in listing.replace("\r","").split("\n\n")]
            candidates = [entry["Path"] for entry in entries if entry.get("Size")==str(desktop["bytes"])]
            assert candidates, (package,"no desktop payload of expected size")
            with tempfile.TemporaryDirectory(prefix="megumin-installer-") as test_dir:
                payload=Path(test_dir)/"payload.exe"
                for candidate in candidates:
                    with payload.open("wb") as out:
                        subprocess.run([seven,"x","-so",str(package),candidate],stdout=out,check=True)
                    if digest(payload)==expected:break
                else: raise ValueError(f"Installer desktop payload did not match release: {package}")
            payloads.append({"file":installer["path"],"desktopSha256":expected,"bundleTag":tag.decode()})
            print(f"PASS installer desktop matches portable with only its {tag.decode()} bundle tag",flush=True)
        summary["installerPayloadsVerified"]=payloads
    if base.name == "full":
        bundled = json.loads((portable / "sandbox/sandbox-manifest.json").read_text("utf-8-sig"))
        with tempfile.TemporaryDirectory(prefix="megumin-verify-") as isolated:
            env = dict(os.environ, MEGUMIN_CONFIG_DIR=isolated)
            env.pop("MEGUMIN_SANDBOX_DIR", None)
            result = subprocess.run([portable / "cli/megumin.exe", "tool", "run", "emulator.verify"],
                                    env=env, cwd=isolated, capture_output=True, check=True)
            answer = json.loads(result.stdout)
        proof = answer["data"]
        if not answer["ok"] or not proof["verified"] or proof["files"] != len(bundled["files"]):
            raise ValueError(f"Embedded sandbox not verified: {proof}")
        summary["sandbox"] = proof
        summary["components"] = [entry["id"] for entry in bundled["components"]]
        print(f'PASS packaged CLI found and verified {proof["files"]} bundled files ({proof["bytes"]} bytes)', flush=True)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "distribution.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf8")


if __name__ == "__main__":
    main()
