# -*- coding: utf-8 -*-
"""Onyx —— 桌面核心 API（供 Electron 后端子进程通过 JSON-RPC 调用）。

隐私与安全底线：
- 不启动任何 HTTP 服务器、不监听任何端口；前后端进程内桥接通信。
- 无遥测、无自动更新、无账号、无任何外发请求（页面 CSP connect-src 'none'）。
- 文件读写经 core.py 二进制嗅探、后缀黑名单与原子写入保护。
- 不调用页面 eval（严格 CSP 禁用 unsafe-eval）；未保存关闭确认完全由后端原生闭环处理。
"""
from __future__ import annotations

import base64
import binascii
import atexit
import ctypes
import datetime
import json
import os
import secrets
import sys
import threading
import subprocess
import time
import winreg
from pathlib import Path


import core
import largefile
import toolbox

APP_NAME = "Onyx"
_DATA_DIR_LOCK = threading.RLock()
_DATA_FILE_NAMES = ("preferences.json", "keybindings.json", "recent_files.json", "draft_backup.json", "crash_snapshot.json", "recovery_backup.json")
_LEGACY_APPDATA_DIR = Path(os.environ.get("APPDATA") or str(Path.home())) / "Onyx"
_state_env = os.environ.get("ONYX_STATE_DIR") or os.environ.get("MOJIAN_STATE_DIR")


def _onyx_app_dir() -> Path:
    d = os.environ.get("ONYX_APP_DIR")
    if d:
        return Path(d)
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent


def _default_data_dir() -> Path:
    return _onyx_app_dir() / "OnyxData"


def _bootstrap_file() -> Path:
    env_b = os.environ.get("ONYX_BOOTSTRAP_FILE")
    if env_b:
        return Path(env_b)
    return _onyx_app_dir() / "OnyxData.location.json"


def _apply_data_dir(path: Path) -> None:
    global APP_DATA_DIR, DRAFT_FILE, RECENT_FILE, CRASH_SNAP_FILE, PREFS_FILE, RECOVERY_FILE, KEYBINDINGS_FILE
    APP_DATA_DIR = Path(path)
    DRAFT_FILE = APP_DATA_DIR / "draft_backup.json"
    RECENT_FILE = APP_DATA_DIR / "recent_files.json"
    CRASH_SNAP_FILE = APP_DATA_DIR / "crash_snapshot.json"
    PREFS_FILE = APP_DATA_DIR / "preferences.json"
    RECOVERY_FILE = APP_DATA_DIR / "recovery_backup.json"
    KEYBINDINGS_FILE = APP_DATA_DIR / "keybindings.json"


def _dir_writable(p: Path) -> bool:
    try:
        p.mkdir(parents=True, exist_ok=True)
        if not p.is_dir():
            return False
        probe = p / f".onyx_write_test_{os.getpid()}_{secrets.token_hex(3)}"
        probe.write_bytes(b"ok")
        probe.unlink(missing_ok=True)
        return True
    except Exception:  # noqa: BLE001
        return False


def _resolve_initial_data_dir() -> tuple[Path, str | None]:
    if _state_env:
        return Path(_state_env), None
    default_dir = _default_data_dir()
    chosen = default_dir
    try:
        bf = _bootstrap_file()
        if bf.is_file() and bf.stat().st_size < 16384:
            raw = json.loads(bf.read_text("utf-8"))
            cand = raw.get("data_dir") if isinstance(raw, dict) else None
            if isinstance(cand, str) and cand.strip() and "\x00" not in cand and len(cand) < 240:
                p = Path(cand.strip())
                if p.is_absolute():
                    chosen = p
    except Exception:  # noqa: BLE001
        chosen = default_dir
    if os.path.normcase(str(chosen)) != os.path.normcase(str(default_dir)):
        if _dir_writable(chosen):
            return chosen, None
        return default_dir, f"自定义数据目录当前不可用（可能是磁盘未连接或目录无写权限）：{chosen}。本次已安全回退到默认目录：{default_dir}（原目录位置记录未改动，目录恢复可用后下次启动自动使用）。"

    if not _dir_writable(default_dir):
        fallback_legacy = _LEGACY_APPDATA_DIR
        _dir_writable(fallback_legacy)
        return fallback_legacy, f"程序所在目录没有写入权限，本次数据暂存于 {fallback_legacy}。可将 Onyx.exe 移到 D/E 盘可写目录以使用纯便携存储。"

    # 首次切到程序目录便携存储时，把旧版 %APPDATA%\\Onyx 下的配置自动迁移过来并清理 C 盘旧配置（测试隔离模式下不执行）
    if default_dir.is_dir() and (default_dir / "preferences.json").exists():
        return default_dir, None
    if _LEGACY_APPDATA_DIR.is_dir() and _dir_writable(default_dir):
        import shutil
        try:
            for name in _DATA_FILE_NAMES:
                src = _LEGACY_APPDATA_DIR / name
                dst = default_dir / name
                if src.is_file() and not dst.exists():
                    data = src.read_bytes()
                    core.atomic_write_bytes(dst, data)
                    if dst.is_file() and dst.stat().st_size == len(data):
                        src.unlink(missing_ok=True)
            old_imgs = _LEGACY_APPDATA_DIR / "pasted_images"
            new_imgs = default_dir / "pasted_images"
            if old_imgs.is_dir():
                new_imgs.mkdir(parents=True, exist_ok=True)
                for f in old_imgs.iterdir():
                    if f.is_file():
                        shutil.copy2(f, new_imgs / f.name)
                try:
                    old_imgs.rmdir()
                except OSError:
                    pass
        except Exception:  # noqa: BLE001
            pass
    return default_dir, None


_initial_data_dir, DATA_DIR_WARNING = _resolve_initial_data_dir()
_apply_data_dir(_initial_data_dir)
MAX_DRAFT_BYTES = 16 * 1024 * 1024

class JsApi:
    """所有内部字段均使用下划线前缀；所有公开可调用方法须经 backend_server.ALLOWED_METHODS 白名单放行。"""

    _CTX_EXTS = (".md", ".markdown", ".txt", ".json", ".log", ".xml", ".py", ".js", ".yaml")
    _PROGID = "Onyx.md"
    _CLASSES = r"Software\Classes"

    def __init__(self, initial_path: str | None, launcher_exe: str | None = None):
        self._launcher_exe: str | None = launcher_exe
        self._current_path: str | None = None
        self._encoding: str = "utf-8"
        self._newline: str = "CRLF"
        self._dirty = False
        self._buffer: str = ""
        self._open_tabs: list[dict] = []
        self._pref_lock = threading.RLock()
        self._initial_path = initial_path
        self._big_files: dict[str, largefile.BigFile] = {}
        self._big_order: list[str] = []
        self._big_lock = threading.Lock()
        self._search_procs: dict[str, subprocess.Popen] = {}
        self._search_lock = threading.Lock()
        self._search_cancelled: set[str] = set()
        self._closed_all = False
        atexit.register(self._shutdown_search_workers)

    # ---------- 初始化 / 生命周期 ----------
    # ---------- 用户界面偏好（仅存偏好布尔值，不含任何文件正文） ----------
    _INV_OPT_KEYS = ("spaceTab", "newline", "nonPrint", "ctrlUnicode")

    def get_prefs(self) -> dict:
        with _DATA_DIR_LOCK:
            prefs = {"theme": "light", "invisible": False, "auto_backup": True, "fontSize": 14, "wrap": False, "seenWelcome": False, "closeAction": "exit", "inv_display": None, "uiZoom": 1.0, "outlineWidth": 232}
            try:
                if PREFS_FILE.is_file():
                    raw = json.loads(PREFS_FILE.read_text("utf-8"))
                    if isinstance(raw, dict):
                        if raw.get("theme") in ("light", "dark"):
                            prefs["theme"] = raw["theme"]
                        if isinstance(raw.get("invisible"), bool):
                            prefs["invisible"] = raw["invisible"]
                        if isinstance(raw.get("auto_backup"), bool):
                            prefs["auto_backup"] = raw["auto_backup"]
                        if isinstance(raw.get("fontSize"), int) and not isinstance(raw.get("fontSize"), bool) and 12 <= raw["fontSize"] <= 24:
                            prefs["fontSize"] = raw["fontSize"]
                        if isinstance(raw.get("wrap"), bool):
                            prefs["wrap"] = raw["wrap"]
                        if isinstance(raw.get("seenWelcome"), bool):
                            prefs["seenWelcome"] = raw["seenWelcome"]
                        if raw.get("closeAction") in ("exit", "tray"):
                            prefs["closeAction"] = raw["closeAction"]
                        uz = raw.get("uiZoom")
                        if isinstance(uz, (int, float)) and not isinstance(uz, bool) and 0.8 <= float(uz) <= 1.6:
                            prefs["uiZoom"] = round(float(uz), 2)
                        ow = raw.get("outlineWidth")
                        if isinstance(ow, int) and not isinstance(ow, bool) and 160 <= ow <= 480:
                            prefs["outlineWidth"] = ow
                        if isinstance(raw.get("inv_display"), dict):
                            inv_raw = raw["inv_display"]
                            if all(isinstance(inv_raw.get(k), bool) for k in self._INV_OPT_KEYS):
                                prefs["inv_display"] = {k: inv_raw[k] for k in self._INV_OPT_KEYS}
                                prefs["invisible"] = any(inv_raw[k] for k in self._INV_OPT_KEYS)
            except Exception:  # noqa: BLE001
                pass
            prefs["data_dir"] = str(APP_DATA_DIR)
            prefs["default_data_dir"] = str(_default_data_dir())
            prefs["data_dir_warning"] = DATA_DIR_WARNING
            return prefs

    def set_pref(self, key: str, value) -> dict:
        with self._pref_lock, _DATA_DIR_LOCK:
            prefs = self.get_prefs()
            if key not in ("theme", "invisible", "auto_backup", "fontSize", "wrap", "seenWelcome", "closeAction", "inv_display", "uiZoom", "outlineWidth"):
                return {"ok": False, "error": "不支持的偏好键"}
            if key == "theme" and value not in ("light", "dark"):
                return {"ok": False, "error": "主题取值无效"}
            if key in ("invisible", "auto_backup", "wrap", "seenWelcome") and not isinstance(value, bool):
                return {"ok": False, "error": "偏好值必须为布尔值"}
            if key == "closeAction" and value not in ("exit", "tray"):
                return {"ok": False, "error": "关闭行为取值无效"}
            if key == "fontSize" and (not isinstance(value, (int, float)) or isinstance(value, bool) or not 12 <= int(value) <= 24):
                return {"ok": False, "error": "字号取值需在 12-24 之间"}
            if key == "fontSize":
                value = int(value)
            if key == "inv_display":
                if not isinstance(value, dict):
                    return {"ok": False, "error": "显示选项格式无效"}
                base = prefs.get("inv_display") or {k: False for k in self._INV_OPT_KEYS}
                merged = dict(base)
                for k, v in value.items():
                    if k not in self._INV_OPT_KEYS or not isinstance(v, bool):
                        return {"ok": False, "error": "显示选项包含无效字段"}
                    merged[k] = v
                value = merged
                prefs["invisible"] = any(merged.values())
            if key == "uiZoom":
                if not isinstance(value, (int, float)) or isinstance(value, bool) or not 0.8 <= float(value) <= 1.6:
                    return {"ok": False, "error": "界面缩放需在 80%–160% 之间"}
                value = round(float(value), 2)
            if key == "outlineWidth":
                if not isinstance(value, int) or isinstance(value, bool) or not 160 <= value <= 480:
                    return {"ok": False, "error": "大纲宽度需在 160–480 像素之间"}
            prefs[key] = value
            if key == "invisible":
                # 兼容旧布尔开关：同时同步所有子选项
                prefs["inv_display"] = {k: value for k in self._INV_OPT_KEYS}
            clean = {k: prefs[k] for k in ("theme", "invisible", "auto_backup", "fontSize", "wrap", "seenWelcome", "closeAction", "uiZoom", "outlineWidth")}
            if prefs.get("inv_display") is not None:
                clean["inv_display"] = prefs["inv_display"]
            APP_DATA_DIR.mkdir(parents=True, exist_ok=True)
            core.atomic_write_bytes(PREFS_FILE, json.dumps(clean, ensure_ascii=False).encode("utf-8"))
            # 若用户关闭了自动备份，立即把已有的恢复草稿/快照文件从磁盘删除，绝不残留正文
            if key == "auto_backup" and value is False:
                self.clear_draft()
                self.clear_crash_snapshot()
                self.clear_recovery_backup()
            return {"ok": True, "prefs": self.get_prefs()}

    def change_data_dir(self, target_dir: str, migrate: bool = True) -> dict:
        """切换本地偏好/快捷键/恢复副本保存目录：默认在 Onyx.exe 同级 OnyxData，可自定义迁移并跨重启记忆。"""
        global DATA_DIR_WARNING
        if not isinstance(target_dir, str) or not target_dir.strip() or "\x00" in target_dir or len(target_dir) > 240:
            return {"ok": False, "error": "目标目录路径无效或过长"}
        raw_target = target_dir.strip()
        if raw_target.startswith(("\\", "//")):
            return {"ok": False, "error": "数据目录不支持 UNC 网络共享路径（防凭据泄露），请选择本地磁盘目录"}
        with self._pref_lock, _DATA_DIR_LOCK:
            try:
                target = Path(raw_target).resolve()
            except Exception as exc:  # noqa: BLE001
                return {"ok": False, "error": f"目标路径解析失败：{exc}"}
            default_dir = _default_data_dir().resolve()
            for sys_root in (os.environ.get("SystemRoot") or r"C:\Windows", os.environ.get("ProgramFiles") or r"C:\Program Files"):
                try:
                    target.relative_to(Path(sys_root).resolve())
                    return {"ok": False, "error": f"为保护系统安全，数据目录不能放在系统目录内：{sys_root}"}
                except ValueError:
                    pass
            old_dir = Path(APP_DATA_DIR).resolve()
            if target == old_dir:
                return {"ok": True, "unchanged": True, "data_dir": str(old_dir), "prefs": self.get_prefs()}
            # 禁止父子嵌套目录，避免迁移复制时自我递归
            try:
                target.relative_to(old_dir)
                return {"ok": False, "error": "新目录不能位于当前数据目录内部（请选择独立目录）"}
            except ValueError:
                pass
            try:
                old_dir.relative_to(target)
                return {"ok": False, "error": "新目录不能包含当前数据目录（请选择独立目录）"}
            except ValueError:
                pass
            if not _dir_writable(target):
                return {"ok": False, "error": f"目标目录无法创建或没有写入权限：{target}"}

            is_default = target == default_dir
            bf = _bootstrap_file()
            prev_ptr_bytes = bf.read_bytes() if bf.is_file() else None
            # 先写/删位置指针记录，成功后再切换运行目录，确保下次启动与本次运行绝不指向两个地方
            try:
                if is_default:
                    if bf.exists():
                        bf.unlink()
                else:
                    bf.parent.mkdir(parents=True, exist_ok=True)
                    core.atomic_write_bytes(bf, json.dumps({"data_dir": str(target)}, ensure_ascii=False).encode("utf-8"))
            except Exception as exc:  # noqa: BLE001
                return {"ok": False, "error": f"无法保存数据目录位置记录（程序所在目录需可写，或将 Onyx.exe 移到可写目录）：{exc}"}

            try:
                if migrate:
                    import shutil
                    target.mkdir(parents=True, exist_ok=True)
                    for name in _DATA_FILE_NAMES:
                        src = old_dir / name
                        if src.is_file():
                            data = src.read_bytes()
                            dst = target / name
                            core.atomic_write_bytes(dst, data)
                            if not dst.is_file() or dst.stat().st_size != len(data):
                                raise OSError(f"迁移校验失败：{name}")
                    old_imgs = old_dir / "pasted_images"
                    if old_imgs.is_dir():
                        new_imgs = target / "pasted_images"
                        new_imgs.mkdir(parents=True, exist_ok=True)
                        for f in old_imgs.iterdir():
                            if f.is_file():
                                shutil.copy2(f, new_imgs / f.name)
            except Exception as exc:  # noqa: BLE001
                # 回滚指针文件到切换前的精确原状态（无论恢复到默认目录还是切到自定义目录）
                try:
                    if prev_ptr_bytes is not None:
                        core.atomic_write_bytes(bf, prev_ptr_bytes)
                    elif bf.exists():
                        bf.unlink()
                except Exception:  # noqa: BLE001
                    pass
                return {"ok": False, "error": f"迁移数据失败，已保留在原目录：{exc}"}

            _apply_data_dir(target)
            DATA_DIR_WARNING = None
            return {
                "ok": True,
                "data_dir": str(target),
                "default_data_dir": str(default_dir),
                "migrated": bool(migrate),
                "old_dir": str(old_dir),
                "prefs": self.get_prefs(),
            }


    def clear_local_traces(self) -> dict:
        """一键清除本机最近打开列表、恢复草稿与崩溃快照（不影响磁盘上的原文件）。"""
        self.clear_recent()
        self.clear_draft()
        self.clear_crash_snapshot()
        self.clear_recovery_backup()
        return {"ok": True}

    def get_initial(self) -> dict:
        prefs = self.get_prefs()
        draft = self.get_draft() if prefs["auto_backup"] else None
        recovery_bak = self.get_recovery_backup() if prefs["auto_backup"] else None
        crash_snap = self.get_crash_snapshot() if prefs["auto_backup"] else None
        if not self._initial_path:
            return {"file": None, "big": None, "error": None, "draft": draft, "crashSnapshot": crash_snap, "recoveryBackup": recovery_bak, "prefs": prefs}
        try:
            res = self.open_path(self._initial_path, skip_dirty_flag=True)
            return {
                "file": res.get("file") if res.get("mode") == "edit" else None,
                "big": res.get("big") if res.get("mode") == "big" else None,
                "error": res.get("error") if not res.get("ok") else None,
                "draft": draft,
                "crashSnapshot": crash_snap,
                "recoveryBackup": recovery_bak,
                "prefs": prefs,
            }
        except Exception as exc:  # noqa: BLE001
            return {"file": None, "big": None, "error": f"无法打开启动文件：{exc}", "draft": draft, "crashSnapshot": crash_snap, "recoveryBackup": recovery_bak, "prefs": prefs}

    def check_external_change(self, path: str, known_mtime) -> dict:
        """检查磁盘文件自打开以来是否被外部修改/删除（基于 mtime）。"""
        try:
            if not isinstance(path, str) or not path:
                return {"ok": False, "changed": False}
            p = core._check_path_str(path)
            if not p.exists():
                return {"ok": True, "changed": True, "missing": True, "mtime": None}
            mtime = p.stat().st_mtime
            if not isinstance(known_mtime, (int, float)) or known_mtime <= 0:
                return {"ok": True, "changed": False, "missing": False, "mtime": mtime}
            return {"ok": True, "changed": abs(mtime - known_mtime) > 1e-4, "missing": False, "mtime": mtime}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "changed": False, "error": str(exc)}

    def save_crash_snapshot(self, items) -> dict:
        """定时快照所有未保存标签到本地 crash_snapshot.json（仅当用户开启自动备份偏好时）。"""
        if not self.get_prefs()["auto_backup"]:
            self.clear_crash_snapshot()
            return {"ok": True, "disabled": True, "count": 0}
        if not isinstance(items, list):
            return {"ok": False}
        cleaned = []
        total_bytes = 0
        for it in items[:60]:
            if not isinstance(it, dict):
                continue
            content = it.get("content")
            if not isinstance(content, str) or not content:
                continue
            b_len = len(content.encode("utf-8", errors="ignore"))
            if b_len > core.MAX_EDIT_BYTES or total_bytes + b_len > 48 * 1024 * 1024:
                continue
            total_bytes += b_len
            p = it.get("path")
            cleaned.append({
                "path": p if isinstance(p, str) and len(p) < 4096 else None,
                "content": content,
                "encoding": it.get("encoding") if isinstance(it.get("encoding"), str) else "utf-8",
                "newline": it.get("newline") if it.get("newline") in ("CRLF", "LF") else "CRLF",
            })
        if not cleaned:
            self.clear_crash_snapshot()
            return {"ok": True, "count": 0}
        payload = json.dumps({"ts": time.time(), "tabs": cleaned}, ensure_ascii=False).encode("utf-8")
        core.atomic_write_bytes(CRASH_SNAP_FILE, payload)
        return {"ok": True, "count": len(cleaned)}

    def get_crash_snapshot(self) -> dict | None:
        if not self.get_prefs()["auto_backup"]:
            return None
        try:
            if CRASH_SNAP_FILE.is_file() and CRASH_SNAP_FILE.stat().st_size < 100 * 1024 * 1024:
                data = json.loads(CRASH_SNAP_FILE.read_text("utf-8"))
                if isinstance(data, dict) and isinstance(data.get("tabs"), list) and data["tabs"]:
                    # 超过 30 天的快照视为过期清理
                    if time.time() - float(data.get("ts", 0)) < 30 * 86400:
                        return data
                    self.clear_crash_snapshot()
        except Exception:  # noqa: BLE001
            pass
        return None

    def clear_crash_snapshot(self) -> dict:
        try:
            if CRASH_SNAP_FILE.exists():
                CRASH_SNAP_FILE.unlink()
        except OSError:
            pass
        return {"ok": True}

    def sync_state(self, dirty: bool, content: str, path: str | None, encoding: str, newline: str) -> None:
        """前端节流同步当前活动标签编辑缓冲，供关闭确认直接保存。

        注意：path 为 None（未命名标签）时必须清空 _current_path，绝不可回退保留上一个文件路径，
        否则草稿备份或保存可能误把未命名内容关联到旧文件上。
        """
        self._dirty = bool(dirty)
        if path is None or path == "":
            self._current_path = None
        elif isinstance(path, str) and len(path) < 4096 and "\x00" not in path:
            self._current_path = path
        self._encoding = encoding or "utf-8"
        self._newline = newline if newline in ("CRLF", "LF") else "CRLF"
        if isinstance(content, str) and len(content) < core.MAX_TEXT_BYTES // 2:
            self._buffer = content

    def save_draft_now(self) -> None:
        self._write_draft_backup()

    def _write_draft_backup(self) -> None:
        if not self.get_prefs()["auto_backup"]:
            return
        try:
            draft_path = self._current_path if self._dirty else None
            draft_text = self._buffer if self._dirty else ""
            # 多标签下若当前活动标签已干净，但其它标签有未保存修改，则优先备份第一个未保存标签
            if not draft_text and self._open_tabs:
                for t in self._open_tabs:
                    if t.get("dirty") and t.get("content"):
                        draft_text = t["content"]
                        draft_path = t.get("path")
                        break
            if not draft_text or len(draft_text.encode("utf-8")) > MAX_DRAFT_BYTES:
                return
            payload = json.dumps(
                {"path": draft_path, "content": draft_text, "ts": time.time()},
                ensure_ascii=False,
            ).encode("utf-8")
            core.atomic_write_bytes(DRAFT_FILE, payload)
        except Exception:  # noqa: BLE001
            pass

    def get_draft(self) -> dict | None:
        if not self.get_prefs()["auto_backup"]:
            return None
        try:
            if DRAFT_FILE.is_file() and DRAFT_FILE.stat().st_size < MAX_DRAFT_BYTES * 2:
                data = json.loads(DRAFT_FILE.read_text("utf-8"))
                if isinstance(data, dict) and isinstance(data.get("content"), str):
                    return data
        except Exception:  # noqa: BLE001
            pass
        return None

    def clear_draft(self) -> None:
        try:
            if DRAFT_FILE.exists():
                DRAFT_FILE.unlink()
        except OSError:
            pass

    def get_recent(self) -> list[str]:
        try:
            if RECENT_FILE.is_file():
                arr = json.loads(RECENT_FILE.read_text("utf-8"))
                if isinstance(arr, list):
                    raw_items = [str(x) for x in arr if isinstance(x, str)][:12]
                    # 自动剔除已被移动或删除的文件路径，保持最近列表干净可用
                    items = [p for p in raw_items if Path(p).is_file()]
                    if items != raw_items:
                        core.atomic_write_bytes(RECENT_FILE, json.dumps(items, ensure_ascii=False).encode("utf-8"))
                    return items
        except Exception:  # noqa: BLE001
            pass
        return []

    def save_recovery_backup(self, items) -> dict:
        """用户明确选择「不存原文件」关闭/退出时，把全部未保存标签统一存为独立恢复副本 recovery_backup.json。

        与定时崩溃快照不同：恢复副本不会被正常关窗或定时器自动清除，仅当用户恢复或手动忽略时删除。
        若用户在设置中关闭了自动备份，则拒绝写入并返回明确提示。
        """
        if not self.get_prefs()["auto_backup"]:
            return {"ok": False, "disabled": True, "error": "已在设置中关闭自动备份，未生成本地副本"}
        if not isinstance(items, list):
            return {"ok": False, "error": "备份数据格式无效"}
        cleaned = []
        total_bytes = 0
        for it in items[:60]:
            if not isinstance(it, dict):
                continue
            content = it.get("content")
            if not isinstance(content, str) or not content:
                continue
            b_len = len(content.encode("utf-8", errors="ignore"))
            if b_len > core.MAX_EDIT_BYTES or total_bytes + b_len > 64 * 1024 * 1024:
                continue
            total_bytes += b_len
            p = it.get("path")
            cleaned.append({
                "path": p if isinstance(p, str) and len(p) < 4096 else None,
                "content": content,
                "encoding": it.get("encoding") if isinstance(it.get("encoding"), str) else "utf-8",
                "newline": it.get("newline") if it.get("newline") in ("CRLF", "LF") else "CRLF",
            })
        if not cleaned:
            return {"ok": True, "count": 0}
        payload = json.dumps({"ts": time.time(), "tabs": cleaned}, ensure_ascii=False).encode("utf-8")
        core.atomic_write_bytes(RECOVERY_FILE, payload)
        return {"ok": True, "count": len(cleaned)}

    def get_recovery_backup(self) -> dict | None:
        if not self.get_prefs()["auto_backup"]:
            return None
        try:
            if RECOVERY_FILE.is_file() and RECOVERY_FILE.stat().st_size < 140 * 1024 * 1024:
                data = json.loads(RECOVERY_FILE.read_text("utf-8"))
                if isinstance(data, dict) and isinstance(data.get("tabs"), list) and data["tabs"]:
                    return data
        except Exception:  # noqa: BLE001
            pass
        return None

    def clear_recovery_backup(self) -> dict:
        try:
            if RECOVERY_FILE.exists():
                RECOVERY_FILE.unlink()
        except OSError:
            pass
        return {"ok": True}

    def release_all_documents(self) -> dict:
        """最小化到托盘驻留前调用：关闭所有标签对应的大文件 mmap、清空所有缓冲与启动文件路径并回收内存。

        保证之后重新点开托盘图标打开的是全新空白界面，且驻留期间后端不持有任何文档缓存。
        """
        import gc
        with self._search_lock:
            sids = list(self._search_procs.keys())
        for sid in sids:
            self.big_cancel_search(sid)
        with self._big_lock:
            for bf in list(self._big_files.values()):
                try:
                    bf.close()
                except Exception:  # noqa: BLE001
                    pass
            self._big_files.clear()
            self._big_order.clear()
        self._open_tabs = []
        self._buffer = ""
        self._dirty = False
        self._current_path = None
        self._initial_path = None
        self._encoding = "utf-8"
        self._newline = "CRLF"
        self.clear_draft()
        self.clear_crash_snapshot()
        gc.collect()
        return {"ok": True}

    # ---------- 自定义快捷键持久化（仅存组合键字符串，无正文） ----------
    def get_hotkeys(self) -> dict:
        try:
            if KEYBINDINGS_FILE.is_file() and KEYBINDINGS_FILE.stat().st_size < 256 * 1024:
                data = json.loads(KEYBINDINGS_FILE.read_text("utf-8"))
                if isinstance(data, dict):
                    out = {}
                    for k, v in data.items():
                        if isinstance(k, str) and 1 <= len(k) <= 64 and isinstance(v, str) and len(v) <= 64:
                            out[k] = v
                    return out
        except Exception:  # noqa: BLE001
            pass
        return {}

    def save_hotkeys(self, mapping) -> dict:
        if not isinstance(mapping, dict):
            return {"ok": False, "error": "快捷键配置格式无效"}
        clean = {}
        for k, v in mapping.items():
            if not isinstance(k, str) or not (1 <= len(k) <= 64):
                continue
            if not isinstance(v, str) or len(v) > 64 or "\x00" in v:
                continue
            clean[k] = v
        try:
            APP_DATA_DIR.mkdir(parents=True, exist_ok=True)
            core.atomic_write_bytes(KEYBINDINGS_FILE, json.dumps(clean, ensure_ascii=False).encode("utf-8"))
            return {"ok": True, "count": len(clean)}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"保存快捷键配置失败：{exc}"}

    def save_pasted_image(self, b64_data: str, doc_path: str | None) -> dict:
        """把剪贴板图片安全保存为本地 PNG/JPG 文件，返回插入相对路径与 data URI（供立即预览）。"""
        try:
            if not isinstance(b64_data, str) or len(b64_data) > 32 * 1024 * 1024:
                return {"ok": False, "error": "图片数据无效或超过大小限制"}
            payload = b64_data
            if payload.startswith("data:"):
                comma = payload.find(",")
                if comma == -1:
                    return {"ok": False, "error": "图片 DataURL 格式无效"}
                payload = payload[comma + 1:]
            raw = base64.b64decode(payload, validate=True)
            if not raw or len(raw) > core.MAX_IMAGE_BYTES:
                return {"ok": False, "error": "图片为空或超过 20MB 限制"}
            if raw.startswith(b"\x89PNG\r\n\x1a\n"):
                ext = ".png"
            elif raw.startswith(b"\xff\xd8\xff"):
                ext = ".jpg"
            else:
                return {"ok": False, "error": "仅支持粘贴 PNG / JPEG 图片"}

            stamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
            fname = f"OnyxShot_{stamp}_{secrets.token_hex(2)}{ext}"
            abs_doc = None
            if isinstance(doc_path, str) and doc_path.strip():
                try:
                    p_doc = core._check_path_str(doc_path)
                    if p_doc.parent.is_dir():
                        abs_doc = str(p_doc.resolve())
                except Exception:  # noqa: BLE001
                    abs_doc = None
            if abs_doc:
                save_dir = Path(abs_doc).parent / "images"
                rel_ref = f"images/{fname}"
            else:
                save_dir = APP_DATA_DIR / "pasted_images"
                rel_ref = ""
            save_dir.mkdir(parents=True, exist_ok=True)
            target = save_dir / fname
            core.atomic_write_bytes(target, raw)
            b64_back = base64.b64encode(raw).decode("ascii")
            mime = "image/png" if ext == ".png" else "image/jpeg"
            return {
                "ok": True,
                "path": str(target.resolve()),
                "rel": rel_ref,
                "data_uri": f"data:{mime};base64,{b64_back}",
            }
        except (binascii.Error, ValueError) as exc:
            return {"ok": False, "error": f"图片解码失败：{exc}"}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"保存剪贴板图片失败：{exc}"}

    def read_for_compare(self, path: str) -> dict:
        """差异对比专用只读读取：不修改当前路径、打开标签、大文件会话或最近列表。"""
        try:
            p = core._check_path_str(path)
            if not p.exists() or not p.is_file():
                return {"ok": False, "error": "文件不存在或不是普通文件"}
            if p.stat().st_size > core.MAX_EDIT_BYTES:
                return {"ok": False, "error": "差异对比仅支持 8MB 以内的文本文件"}
            info = core.read_text_file(str(p))
            return {"ok": True, "file": info}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    def clear_recent(self) -> None:
        try:
            if RECENT_FILE.exists():
                RECENT_FILE.unlink()
        except OSError:
            pass

    def _push_recent(self, path: str) -> None:
        try:
            items = [p for p in self.get_recent() if p.lower() != path.lower()]
            items.insert(0, path)
            core.atomic_write_bytes(RECENT_FILE, json.dumps(items[:12], ensure_ascii=False).encode("utf-8"))
        except Exception:  # noqa: BLE001
            pass

    # ---------- 文件打开（自动分流普通编辑 / 大文件模式） ----------
    def _load_path(self, path: str) -> dict:
        p = core._check_path_str(path)
        if not p.exists() or not p.is_file():
            raise core.CoreError("文件不存在或不是普通文件。")
        size = p.stat().st_size
        if size > core.MAX_EDIT_BYTES:
            bf = largefile.BigFile(str(p))
            sid = secrets.token_hex(8)
            bf.session_id = sid
            with self._big_lock:
                self._big_files[sid] = bf
                self._big_order.append(sid)
                # 多标签并存：不关闭其它已打开的大文件会话，仅最多保留最近 6 个会话防句柄耗尽
                while len(self._big_order) > 6:
                    oldest = self._big_order.pop(0)
                    old_bf = self._big_files.pop(oldest, None)
                    if old_bf is not None:
                        try:
                            old_bf.close()
                        except Exception:  # noqa: BLE001
                            pass
            self._current_path = bf.path
            self._dirty = False
            self._buffer = ""
            self._push_recent(bf.path)
            return {"ok": True, "mode": "big", "big": bf.info(), "file": None}
        info = core.read_text_file(str(p))
        self._current_path = info["path"]
        self._encoding = info["encoding"]
        self._newline = info["newline"]
        self._dirty = False
        self._buffer = info["content"]
        self._push_recent(info["path"])
        return {"ok": True, "mode": "edit", "file": info, "big": None}

    def export_html_to(self, target_path: str, html_text: str) -> dict:
        try:
            info = core.write_html_file(target_path, html_text)
            return {"ok": True, "file": info}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    def browse_image_for(self, full_path: str) -> dict:
        full = Path(full_path).resolve()
        if self._current_path:
            base = Path(self._current_path).resolve().parent
            try:
                return {"path": full.relative_to(base).as_posix()}
            except ValueError:
                try:
                    rel = os.path.relpath(full, base)
                    if rel.count("..") <= 2:
                        return {"path": rel.replace("\\", "/")}
                except ValueError:
                    pass
        return {"path": str(full)}

    def big_export_search_to(self, session_id: str, query: str, use_regex: bool, case_sensitive: bool, target_path: str) -> dict:
        try:
            core._check_path_str(target_path)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}
        final_path = target_path if target_path.lower().endswith(".txt") else target_path + ".txt"
        tmp_path = final_path + ".partial"
        try:
            res = self._run_isolated_search(session_id, query, bool(use_regex), bool(case_sensitive), 3000, export_to=final_path, timeout=180)
            if not res.get("ok") or res.get("canceled"):
                if os.path.exists(tmp_path):
                    try:
                        os.remove(tmp_path)
                    except OSError:
                        pass
            return res
        except Exception as exc:  # noqa: BLE001
            try:
                if os.path.exists(tmp_path):
                    os.remove(tmp_path)
            except OSError:
                pass
            return {"ok": False, "error": str(exc)}

    def big_convert_to(self, session_id: str, target_encoding: str, target_path: str) -> dict:
        bf = self._big_files.get(session_id)
        if bf is None:
            return {"ok": False, "error": "大文件会话已失效。"}
        try:
            codec = "utf-8" if target_encoding == "utf-8" else "gb18030"
            info = bf.convert_encoding_to(target_path, codec)
            return {"ok": True, "file": info}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    def sync_tabs(self, tabs_list) -> None:
        """接收前端所有打开的普通/大文件标签状态快照，供多标签退出保存检查。"""
        if not isinstance(tabs_list, list):
            return
        cleaned = []
        for item in tabs_list[:60]:
            if not isinstance(item, dict):
                continue
            content = item.get("content")
            cleaned.append({
                "key": str(item.get("key", ""))[:40],
                "path": item.get("path") if isinstance(item.get("path"), str) else None,
                "dirty": bool(item.get("dirty")),
                "encoding": item.get("encoding") if isinstance(item.get("encoding"), str) else "utf-8",
                "newline": item.get("newline") if item.get("newline") in ("CRLF", "LF") else "CRLF",
                "content": content if isinstance(content, str) and len(content) < core.MAX_TEXT_BYTES else "",
            })
        self._open_tabs = cleaned

    def get_close_state(self) -> dict:
        dirty_tabs = [t for t in self._open_tabs if t.get("dirty")] if self._open_tabs else []
        has_dirty = bool(dirty_tabs) or (self._dirty and not self._open_tabs)
        untitled_count = sum(1 for t in dirty_tabs if not t["path"])
        return {
            "dirty": has_dirty,
            "path": self._current_path,
            "encoding": self._encoding,
            "newline": self._newline,
            "buffer": self._buffer if self._dirty else "",
            "dirty_count": len(dirty_tabs) if self._open_tabs else (1 if has_dirty else 0),
            "untitled_count": untitled_count,
            "dirty_tabs": [
                {
                    "key": t.get("key", ""),
                    "path": t["path"], "encoding": t["encoding"],
                    "newline": t["newline"], "content": t["content"],
                }
                for t in dirty_tabs
            ],
        }

    def save_tab_buffer(self, target_path: str, content: str, encoding: str = "utf-8", newline: str = "CRLF") -> dict:
        try:
            info = core.write_text_file(target_path, content, encoding or "utf-8", newline or "CRLF")
            return {"ok": True, "file": info}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    def _valid_launcher(self) -> str | None:
        lp = self._launcher_exe
        if not lp or not isinstance(lp, str) or '"' in lp:
            return None
        try:
            p = Path(lp)
            if p.name.lower() in ("mojian_backend.exe", "electron.exe") or p.suffix.lower() != ".exe":
                return None
            if not p.is_file():
                return None
            return str(p.resolve())
        except Exception:  # noqa: BLE001
            return None

    def command_str(self) -> str:
        launcher = self._valid_launcher()
        if not launcher:
            raise core.CoreError("未检测到有效的 Onyx.exe 启动器（当前为开发环境或后端程序），已拒绝写入可能失效的文件关联。请双击正式版 Onyx.exe 后开启此选项。")
        return f'"{launcher}" "%1"' 

    def open_path(self, path: str, skip_dirty_flag: bool = True) -> dict:
        try:
            return self._load_path(path)
        except core.CoreError as exc:
            return {"ok": False, "error": str(exc)}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"打开失败：{exc}"}

    def save(self, path: str | None, content: str, encoding: str = "utf-8", newline: str = "CRLF") -> dict:
        # 安全防线：绝不在显式传入空路径时回退使用旧的 _current_path，防止未命名标签覆盖上一个文件
        if not path or not isinstance(path, str):
            return {"ok": False, "need_save_as": True, "error": "当前标签页尚未保存到磁盘，请使用「另存为」选择保存位置。"}
        target = path
        try:
            res = core.write_text_file(target, content, encoding, newline)
            self._current_path = res["path"]
            self._encoding = encoding
            self._newline = newline
            self._dirty = False
            self._buffer = content
            self._push_recent(res["path"])
            self.clear_draft()
            return {"ok": True, "file": res}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    def _get_big(self, session_id: str) -> largefile.BigFile:
        bf = self._big_files.get(session_id)
        if bf is None:
            raise core.CoreError("大文件会话已失效（可能已关闭或切换了文档），请重新打开文件。")
        return bf

    def close_big(self, session_id: str | None = None) -> None:
        if session_id is None:
            self._close_all_big()
            return
        self.big_cancel_search(session_id)
        with self._big_lock:
            bf = self._big_files.pop(session_id, None)
            if session_id in self._big_order:
                self._big_order.remove(session_id)
        if bf is not None:
            bf.close()

    def _close_all_big(self) -> None:
        with self._search_lock:
            sids = list(self._search_procs.keys())
        for sid in sids:
            self.big_cancel_search(sid)
        with self._big_lock:
            items = list(self._big_files.values())
            self._big_files.clear()
            self._big_order.clear()
        for bf in items:
            try:
                bf.close()
            except Exception:  # noqa: BLE001
                pass

    def big_page(self, session_id: str, start_line: int, count: int = 2000) -> dict:
        try:
            return {"ok": True, **self._get_big(session_id).read_page(start_line, count)}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    def big_set_encoding(self, session_id: str, encoding: str) -> dict:
        try:
            return {"ok": True, "big": self._get_big(session_id).set_encoding(encoding)}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    # Windows Job Object：子进程及其所有子进程随句柄关闭/终止被系统整树强杀，绝不残留孤儿进程
    @staticmethod
    def _attach_kill_job(proc: subprocess.Popen) -> int | None:
        if os.name != "nt":
            return None
        try:
            from ctypes import wintypes as wt

            class BASIC_LIMIT(ctypes.Structure):
                _fields_ = [
                    ("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                    ("LimitFlags", wt.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t), ("MaximumWorkingSetSize", ctypes.c_size_t),
                    ("ActiveProcessLimit", wt.DWORD), ("Affinity", ctypes.c_size_t), ("PriorityClass", wt.DWORD), ("SchedulingClass", wt.DWORD),
                ]

            class EXT_LIMIT(ctypes.Structure):
                _fields_ = [
                    ("BasicLimitInformation", BASIC_LIMIT), ("IoInfo", ctypes.c_uint64 * 6),
                    ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t),
                ]

            k32 = ctypes.windll.kernel32
            h_job = k32.CreateJobObjectW(None, None)
            if not h_job:
                return None
            info = EXT_LIMIT()
            info.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not k32.SetInformationJobObject(h_job, 9, ctypes.byref(info), ctypes.sizeof(info)):
                k32.CloseHandle(h_job)
                return None
            if not k32.AssignProcessToJobObject(h_job, proc._handle):
                k32.CloseHandle(h_job)
                return None
            return h_job
        except Exception:  # noqa: BLE001
            return None

    @staticmethod
    def _kill_worker_proc(proc: subprocess.Popen) -> None:
        h_job = getattr(proc, "_onyx_job", None)
        try:
            if h_job:
                ctypes.windll.kernel32.CloseHandle(h_job)  # 触发整树终止
                proc._onyx_job = None
        except Exception:  # noqa: BLE001
            pass
        try:
            if proc.poll() is None:
                proc.kill()
        except Exception:  # noqa: BLE001
            pass

    def _close_worker_job_only(self, proc: subprocess.Popen) -> None:
        # 进程正常结束：KILL_ON_JOB_CLOSE 在句柄关闭时只会杀仍活着的子进程，先确保主进程已退出
        h_job = getattr(proc, "_onyx_job", None)
        if h_job:
            try:
                ctypes.windll.kernel32.CloseHandle(h_job)
            except Exception:  # noqa: BLE001
                pass
            proc._onyx_job = None

    def _shutdown_search_workers(self) -> None:
        with self._search_lock:
            procs = list(self._search_procs.values())
            self._search_procs.clear()
        for pr in procs:
            self._kill_worker_proc(pr)

    def _run_isolated_search(self, session_id: str, query: str, use_regex: bool, case_sensitive: bool,
                             max_results: int = 3000, export_to: str | None = None, timeout: int = 60) -> dict:
        try:
            bf = self._get_big(session_id)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}
        req_payload = {
            "path": bf.path, "encoding": bf.encoding, "query": query,
            "use_regex": bool(use_regex), "case_sensitive": bool(case_sensitive),
            "max_results": max_results,
        }
        if export_to:
            req_payload["export_to"] = export_to
        # 同一大文件会话开始新搜索前，先终止上一次未完成的搜索，避免并发争抢磁盘
        self.big_cancel_search(session_id)
        with self._search_lock:
            self._search_cancelled.discard(session_id)

        frozen = getattr(sys, "frozen", False)
        cmd = [sys.executable, "--onyx-search-worker"] if frozen else [
            sys.executable, "-u", str(Path(__file__).resolve().parent / "backend_server.py"), "--onyx-search-worker"
        ]
        env = dict(os.environ)
        for k in ("PYTHONPATH", "PYTHONHOME", "ELECTRON_RUN_AS_NODE"):
            env.pop(k, None)
        env["PYTHONIOENCODING"] = "utf-8"
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        proc = None
        timed_out = False
        try:
            proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                    env=env, creationflags=creationflags)
            job = self._attach_kill_job(proc)
            if job:
                proc._onyx_job = job
            with self._search_lock:
                self._search_procs[session_id] = proc
            raw_out, _ = proc.communicate(
                input=(json.dumps(req_payload, ensure_ascii=False) + "\n").encode("utf-8"),
                timeout=timeout,
            )
            lines = [ln for ln in (raw_out or b"").decode("utf-8", errors="replace").splitlines() if ln.strip()]
            res = None
            for ln in reversed(lines):
                try:
                    cand = json.loads(ln)
                    if isinstance(cand, dict):
                        res = cand
                        break
                except Exception:  # noqa: BLE001
                    continue
            if res is not None and proc.returncode == 0:
                return res
            with self._search_lock:
                was_cancelled = session_id in self._search_cancelled
                self._search_cancelled.discard(session_id)
            if was_cancelled:
                return {"ok": True, "canceled": True, "total_found": 0, "exported": 0 if export_to else None, "results": [], "has_more": False}
            return {"ok": False, "error": "大文件搜索进程已中断（已保护主界面与其它功能正常运行），请重试。"}
        except subprocess.TimeoutExpired:
            timed_out = True
            return {"ok": False, "error": f"大文件搜索超过 {timeout} 秒未完成（可能遇到极复杂正则回溯或磁盘繁忙），已自动强杀搜索进程以保护系统资源，主界面与翻页仍可正常使用。"}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"启动隔离搜索失败：{exc}"}
        finally:
            if proc is not None:
                self._kill_worker_proc(proc) if (timed_out or proc.poll() is None) else self._close_worker_job_only(proc)
                with self._search_lock:
                    if self._search_procs.get(session_id) is proc:
                        self._search_procs.pop(session_id, None)

    def big_search(self, session_id: str, query: str, use_regex: bool, case_sensitive: bool, max_results: int = 3000) -> dict:
        try:
            return self._run_isolated_search(session_id, query, bool(use_regex), bool(case_sensitive), max_results)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    def big_cancel_search(self, session_id: str) -> None:
        with self._search_lock:
            proc = self._search_procs.pop(session_id, None)
            if proc is not None:
                self._search_cancelled.add(session_id)
        if proc is not None:
            self._kill_worker_proc(proc)
        bf = self._big_files.get(session_id)
        if bf is not None:
            bf.cancel_search()

    def tool_json(self, action: str, text: str, indent=2, sort_keys=False) -> dict:
        return toolbox.json_action(action, text, indent, bool(sort_keys))

    def tool_xml(self, action: str, text: str, indent: str = "  ") -> dict:
        return toolbox.xml_action(action, text, indent)

    def tool_text(self, action: str, text: str) -> dict:
        return toolbox.text_action(action, text)

    # ---------- 预览联动 / 链接 ----------
    def resolve_image(self, src: str, base_path: str | None = None) -> str | None:
        try:
            base = base_path if isinstance(base_path, str) and base_path else (self._current_path or "")
            return core.load_local_image_data_uri(base, src)
        except Exception:  # noqa: BLE001
            return None

    def open_relative_link(self, href: str, base_path: str | None = None) -> dict:
        try:
            base = base_path if isinstance(base_path, str) and base_path else (self._current_path or "")
            info = core.resolve_local_md_link(base, href)
            return self.open_path(info["path"], skip_dirty_flag=True)
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    # ---------- Windows 右键菜单与 .md 默认关联（仅 HKCU，无需管理员） ----------
    def _cmd_key_path(self, ext: str) -> str:
        return rf"{self._CLASSES}\SystemFileAssociations\{ext}\shell\Onyx\command"

    def assoc_status(self) -> dict:
        ctx = False
        default_md = False
        try:
            for ext in self._CTX_EXTS:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, self._cmd_key_path(ext)) as k:
                    val = winreg.QueryValueEx(k, None)[0]
                    if "Onyx" in val or (self._launcher_exe and self._launcher_exe.lower() in val.lower()):
                        ctx = True
                        break
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, rf"{self._CLASSES}\.md") as k:
                default_md = winreg.QueryValueEx(k, None)[0] == self._PROGID
        except OSError:
            pass
        return {"context_menu": ctx, "default_md": default_md}

    def set_context_menu(self, enable: bool) -> dict:
        if enable and not self._valid_launcher():
            return {"ok": False, "error": "未检测到正式 Onyx.exe 启动器路径，未修改右键菜单（防止写入失效路径）。"}
        try:
            # 顺带清理历史版本的旧菜单键，避免残留指向旧文件名的右键项
            for ext in self._CTX_EXTS:
                self._delete_tree(winreg.HKEY_CURRENT_USER, rf"{self._CLASSES}\SystemFileAssociations\{ext}\shell\MojianEditor")
            launcher = self._launcher_exe
            for ext in self._CTX_EXTS:
                key_path = rf"{self._CLASSES}\SystemFileAssociations\{ext}\shell\Onyx"
                if enable:
                    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key_path) as k:
                        winreg.SetValueEx(k, "MUIVerb", 0, winreg.REG_SZ, "用 Onyx 打开")
                        if launcher and Path(launcher).is_file():
                            winreg.SetValueEx(k, "Icon", 0, winreg.REG_SZ, f'"{launcher}"')
                    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key_path + r"\command") as k:
                        winreg.SetValueEx(k, None, 0, winreg.REG_SZ, self.command_str())
                else:
                    self._delete_tree(winreg.HKEY_CURRENT_USER, key_path)
            self._notify_assoc()
            return {"ok": True, **self.assoc_status()}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"设置右键菜单失败：{exc}"}

    def set_default_md(self, enable: bool) -> dict:
        if enable and not self._valid_launcher():
            return {"ok": False, "error": "未检测到正式 Onyx.exe 启动器路径，未修改默认打开方式。"}
        try:
            if enable:
                backup_key = rf"{self._CLASSES}\{self._PROGID}\Backup"
                try:
                    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, rf"{self._CLASSES}\.md") as cur:
                        prev = winreg.QueryValueEx(cur, None)[0]
                    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, backup_key) as bk:
                        try:
                            winreg.QueryValueEx(bk, "prev")
                        except FileNotFoundError:
                            winreg.SetValueEx(bk, "prev", 0, winreg.REG_SZ, prev)
                except OSError:
                    pass
                prog = rf"{self._CLASSES}\{self._PROGID}"
                with winreg.CreateKey(winreg.HKEY_CURRENT_USER, prog) as k:
                    winreg.SetValueEx(k, None, 0, winreg.REG_SZ, "Markdown 文档")
                    winreg.SetValueEx(k, "FriendlyAppName", 0, winreg.REG_SZ, APP_NAME)
                if self._launcher_exe and Path(self._launcher_exe).is_file():
                    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, prog + r"\DefaultIcon") as k:
                        winreg.SetValueEx(k, None, 0, winreg.REG_SZ, f'"{self._launcher_exe}",0')
                with winreg.CreateKey(winreg.HKEY_CURRENT_USER, prog + r"\shell\open\command") as k:
                    winreg.SetValueEx(k, None, 0, winreg.REG_SZ, self.command_str())
                with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"{self._CLASSES}\.md") as k:
                    winreg.SetValueEx(k, None, 0, winreg.REG_SZ, self._PROGID)
            else:
                try:
                    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, rf"{self._CLASSES}\.md") as cur:
                        cur_val = winreg.QueryValueEx(cur, None)[0]
                    if cur_val == self._PROGID:
                        restore_to = None
                        try:
                            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, rf"{self._CLASSES}\{self._PROGID}\Backup") as bk:
                                restore_to = winreg.QueryValueEx(bk, "prev")[0]
                        except OSError:
                            pass
                        if restore_to and restore_to != self._PROGID:
                            with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"{self._CLASSES}\.md") as k:
                                winreg.SetValueEx(k, None, 0, winreg.REG_SZ, restore_to)
                        else:
                            self._delete_tree(winreg.HKEY_CURRENT_USER, rf"{self._CLASSES}\.md")
                except OSError:
                    pass
                self._delete_tree(winreg.HKEY_CURRENT_USER, rf"{self._CLASSES}\{self._PROGID}")
            self._notify_assoc()
            return {"ok": True, **self.assoc_status()}
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"设置默认打开方式失败：{exc}"}

    @staticmethod
    def _delete_tree(root, subkey: str) -> None:
        try:
            with winreg.OpenKey(root, subkey, 0, winreg.KEY_ALL_ACCESS) as k:
                while True:
                    try:
                        child = winreg.EnumKey(k, 0)
                        JsApi._delete_tree(root, subkey + "\\" + child)
                    except OSError:
                        break
            winreg.DeleteKey(root, subkey)
        except OSError:
            pass

    @staticmethod
    def _notify_assoc() -> None:
        try:
            ctypes.windll.shell32.SHChangeNotify(0x08000000, 0, None, None)
        except Exception:  # noqa: BLE001
            pass


