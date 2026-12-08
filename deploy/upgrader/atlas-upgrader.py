#!/usr/bin/env python3
"""Atlas 宿主机升级代理。

只监听本机 Unix Socket，只接受 upgrade.apply 一种命令。Atlas 容器只挂载这个
Socket，不挂载 /var/run/docker.sock；真正的镜像加载、迁移、健康检查与回滚由
同目录的 upgrade.sh 在宿主机执行。
"""

from __future__ import annotations

import base64
import grp
import hashlib
import json
import os
import re
import socketserver
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

SOCKET_PATH = Path(os.environ.get("ATLAS_UPGRADER_SOCKET", "/run/atlas-upgrader.sock"))
ATLAS_DIR = Path(os.environ.get("ATLAS_DIR", "/opt/atlas")).resolve()
UPGRADE_DIR = Path(os.environ.get("ATLAS_UPGRADE_DIR", str(ATLAS_DIR / "data" / "upgrades"))).resolve()
CONTAINER_UPGRADE_DIR = os.environ.get("ATLAS_CONTAINER_UPGRADE_DIR", "/data/upgrades").rstrip("/")
JOBS_DIR = UPGRADE_DIR / "jobs"
UPGRADE_SCRIPT = Path(os.environ.get("ATLAS_UPGRADE_SCRIPT", str(ATLAS_DIR / "scripts" / "upgrade.sh"))).resolve()
PUBLIC_KEY = Path(os.environ.get("ATLAS_UPGRADE_PUBLIC_KEY_FILE", "/etc/atlas/atlas-upgrade-public.pem")).resolve()
SOCKET_GROUP = os.environ.get("ATLAS_SOCKET_GROUP", "atlas")
MAX_REQUEST_BYTES = 64 * 1024
JOB_ID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)
TERMINAL = {"succeeded", "failed", "rolled_back"}
APP_UID = int(os.environ.get("ATLAS_APP_UID", "10001"))


def socket_gid() -> int | None:
    try:
        return grp.getgrnam(SOCKET_GROUP).gr_gid
    except KeyError:
        return None


def log(message: str) -> None:
    print(f"[atlas-upgrader] {message}", file=sys.stderr, flush=True)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def atomic_status(job_id: str, status: str, stage: str, message: str) -> None:
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    target = JOBS_DIR / f"{job_id}.json"
    payload = {"status": status, "stage": stage, "message": message[:2000]}
    with tempfile.NamedTemporaryFile("w", dir=JOBS_DIR, delete=False, encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False)
        handle.write("\n")
        temp_name = handle.name
    os.chmod(temp_name, 0o640)
    gid = socket_gid()
    if gid is not None:
        os.chown(temp_name, 0, gid)
    os.replace(temp_name, target)


def host_package_path(raw: object) -> Path:
    if not isinstance(raw, str) or not raw.startswith("/"):
        raise ValueError("packagePath 必须是绝对路径")
    if raw == CONTAINER_UPGRADE_DIR or raw.startswith(CONTAINER_UPGRADE_DIR + "/"):
        candidate = UPGRADE_DIR / raw[len(CONTAINER_UPGRADE_DIR) + 1 :]
    else:
        candidate = Path(raw)
    candidate = candidate.resolve()
    if UPGRADE_DIR not in candidate.parents:
        raise ValueError("packagePath 必须位于 Atlas 升级目录")
    if candidate.is_symlink() or not candidate.is_file():
        raise ValueError("升级包不存在或不是普通文件")
    if candidate.stat().st_uid not in (0, APP_UID):
        raise ValueError("升级包所有者必须是 root 或 Atlas 应用用户")
    if candidate.stat().st_mode & 0o022:
        raise ValueError("升级包不允许组或其他用户写入")
    return candidate


def verify_package(package: Path) -> dict:
    meta_path = package.parent / "verified.json"
    if not meta_path.is_file():
        raise ValueError("缺少 verified.json，升级包尚未在 Atlas 内验签")
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    if meta.get("verified") is not True:
        raise ValueError("升级包未通过 Atlas 验签")
    if Path(str(meta.get("packagePath", ""))).name != package.name:
        raise ValueError("verified.json 与升级包不匹配")
    expected = str(meta.get("sha256", "")).lower()
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        raise ValueError("verified.json 缺少有效 SHA-256")
    actual = sha256_file(package)
    if actual != expected:
        raise ValueError("升级包 SHA-256 与验签记录不一致")

    signature = meta.get("signature")
    if not isinstance(signature, str) or not signature:
        raise ValueError("verified.json 缺少 Ed25519 签名")
    if not PUBLIC_KEY.is_file():
        raise ValueError(f"缺少升级公钥 {PUBLIC_KEY}")
    try:
        signature_bytes = base64.b64decode(signature, validate=True)
    except Exception as exc:  # noqa: BLE001
        raise ValueError("升级签名不是合法 Base64") from exc

    with tempfile.TemporaryDirectory(dir=UPGRADE_DIR) as temp_dir:
        hash_file = Path(temp_dir) / "sha256.txt"
        sig_file = Path(temp_dir) / "signature.bin"
        hash_file.write_bytes(actual.encode("utf-8"))
        sig_file.write_bytes(signature_bytes)
        result = subprocess.run(
            [
                "openssl",
                "pkeyutl",
                "-verify",
                "-pubin",
                "-inkey",
                str(PUBLIC_KEY),
                "-rawin",
                "-in",
                str(hash_file),
                "-sigfile",
                str(sig_file),
            ],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if result.returncode != 0:
            raise ValueError("升级包 Ed25519 签名校验失败")
    return meta


class Handler(socketserver.StreamRequestHandler):
    def handle(self) -> None:
        raw = self.rfile.readline(MAX_REQUEST_BYTES + 1)
        if len(raw) > MAX_REQUEST_BYTES:
            self.reply({"accepted": False, "message": "请求过大"})
            return
        try:
            request = json.loads(raw.decode("utf-8"))
        except Exception:  # noqa: BLE001
            self.reply({"accepted": False, "message": "非法 JSON"})
            return
        if not isinstance(request, dict) or request.get("command") != "upgrade.apply":
            self.reply({"accepted": False, "message": "仅支持 upgrade.apply"})
            return
        job_id = request.get("jobId")
        if not isinstance(job_id, str) or not JOB_ID_RE.fullmatch(job_id):
            self.reply({"accepted": False, "message": "jobId 非法"})
            return
        try:
            package = host_package_path(request.get("packagePath"))
            meta = verify_package(package)
        except Exception as exc:  # noqa: BLE001
            log(f"拒绝 job={job_id}: {exc}")
            atomic_status(job_id, "failed", "verify_failed", str(exc))
            self.reply({"accepted": False, "message": str(exc)})
            return

        status_path = JOBS_DIR / f"{job_id}.json"
        if status_path.is_file():
            try:
                current = json.loads(status_path.read_text(encoding="utf-8"))
                if current.get("status") in TERMINAL:
                    self.reply({"accepted": False, "message": "该升级任务已结束"})
                    return
            except Exception:  # noqa: BLE001
                pass

        atomic_status(job_id, "queued", "accepted", "宿主机升级代理已接单")
        self.reply({"accepted": True, "message": "宿主机升级代理已接单"})
        threading.Thread(
            target=run_upgrade,
            args=(job_id, package, str(meta.get("version") or "")),
            daemon=True,
        ).start()

    def reply(self, payload: dict) -> None:
        self.wfile.write((json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"))
        self.wfile.flush()


def run_upgrade(job_id: str, package: Path, version: str) -> None:
    env = os.environ.copy()
    env.update(
        {
            "ATLAS_DIR": str(ATLAS_DIR),
            "JOB_ID": job_id,
            "JOB_STATUS_FILE": str(JOBS_DIR / f"{job_id}.json"),
            "PACKAGE_PATH": str(package),
            "UPGRADE_VERSION": version,
        }
    )
    atomic_status(job_id, "running", "starting", "开始执行宿主机升级")
    try:
        result = subprocess.run(
            [str(UPGRADE_SCRIPT)], env=env, cwd=str(ATLAS_DIR), timeout=60 * 60, check=False
        )
        if result.returncode != 0:
            try:
                current = json.loads((JOBS_DIR / f"{job_id}.json").read_text(encoding="utf-8"))
            except Exception:  # noqa: BLE001
                current = {}
            if current.get("status") not in TERMINAL:
                atomic_status(job_id, "failed", "upgrade_failed", f"upgrade.sh 退出码 {result.returncode}")
        elif not (JOBS_DIR / f"{job_id}.json").is_file():
            atomic_status(job_id, "succeeded", "done", "升级完成")
    except Exception as exc:  # noqa: BLE001
        log(f"job={job_id} 执行异常: {exc}")
        atomic_status(job_id, "failed", "upgrade_failed", str(exc))


class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True
    allow_reuse_address = True


def main() -> None:
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(JOBS_DIR, 0o750)
    gid = socket_gid()
    if gid is not None:
        os.chown(JOBS_DIR, 0, gid)
    UPGRADE_SCRIPT.chmod(0o750)
    if SOCKET_PATH.exists() or SOCKET_PATH.is_symlink():
        SOCKET_PATH.unlink()
    SOCKET_PATH.parent.mkdir(parents=True, exist_ok=True)
    server = Server(str(SOCKET_PATH), Handler)
    os.chmod(SOCKET_PATH, 0o660)
    gid = socket_gid()
    if gid is None:
        log(f"警告：系统组 {SOCKET_GROUP} 不存在，Socket 仅 root 可访问")
    else:
        os.chown(SOCKET_PATH, 0, gid)
    log(f"监听 {SOCKET_PATH}，升级目录 {UPGRADE_DIR}")
    server.serve_forever()


if __name__ == "__main__":
    main()
