# -*- coding: utf-8 -*-
"""Onyx Python 核心后端子进程（stdin/stdout JSON 行 RPC，二进制 UTF-8 读写防编码问题）。

由 Electron 主进程启动；不加载任何窗口/WebView 组件，纯业务逻辑执行。
安全与稳定性约束：
- 接口白名单校验；严格类型校验，任何非法请求都返回结构化错误，绝不静默挂起；
- 固定大小工作线程池（16 线程 + 有界队列），杜绝请求洪峰无限创建线程耗尽内存/CPU；
- 单行 RPC 长度上限保护，异常二进制流不撑爆内存；
- 独立大文件搜索工作模式（--onyx-search-worker）：供父进程隔离执行可能耗时的正则/流式搜索。
"""
from __future__ import annotations

import json
import os
import queue
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

MAX_RPC_LINE_BYTES = 160 * 1024 * 1024
WORKER_COUNT = 16
QUEUE_MAX = 256

ALLOWED_METHODS = {
    "get_initial", "sync_state", "close_big",
    "open_path", "save", "get_close_state",
    "get_draft", "clear_draft", "get_recent", "clear_recent",
    "export_html_to", "browse_image_for",
    "big_page", "big_set_encoding", "big_search", "big_cancel_search",
    "big_export_search_to", "big_convert_to",
    "tool_json", "tool_xml", "tool_text",
    "resolve_image", "open_relative_link",
    "assoc_status", "set_context_menu", "set_default_md",
    "sync_tabs", "check_external_change",
    "save_crash_snapshot", "clear_crash_snapshot",
    "get_prefs", "set_pref", "clear_local_traces", "read_for_compare",
    "save_recovery_backup", "get_recovery_backup", "clear_recovery_backup",
    "get_hotkeys", "save_hotkeys", "save_pasted_image", "release_all_documents", "change_data_dir", "save_tab_buffer",
}


def run_search_worker() -> int:
    """独立大文件搜索进程入口：读一行参数 JSON，输出一行结果 JSON 后退出。"""
    import largefile
    try:
        raw = sys.stdin.buffer.readline(8 * 1024 * 1024 + 1)
        if not raw or len(raw) > 8 * 1024 * 1024:
            out = {"ok": False, "error": "搜索参数无效或过大"}
        else:
            req = json.loads(raw.decode("utf-8"))
            if not isinstance(req, dict):
                out = {"ok": False, "error": "搜索参数格式错误"}
            else:
                out = largefile.run_standalone_search(req)
    except Exception as exc:  # noqa: BLE001
        out = {"ok": False, "error": f"搜索子进程执行异常：{exc}"}
    data = json.dumps(out, ensure_ascii=False).encode("utf-8", errors="replace") + b"\n"
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()
    return 0


def main() -> None:
    initial_path = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] != "-" else None
    launcher_exe = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] != "-" else None

    from app import JsApi  # 延迟到非 worker 模式导入，减少搜索子进程内存与启动开销

    api = JsApi(initial_path, launcher_exe=launcher_exe)
    write_lock = threading.Lock()
    out_buf = sys.stdout.buffer
    in_buf = sys.stdin.buffer

    def write_msg(obj: dict) -> None:
        try:
            data = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8", errors="replace") + b"\n"
        except Exception:
            data = '{"ok":false,"error":"响应序列化失败"}\n'.encode("utf-8")
        with write_lock:
            try:
                out_buf.write(data)
                out_buf.flush()
            except Exception:  # noqa: BLE001
                # 父进程管道已关闭时安静退出，不输出堆栈
                os._exit(0)

    def handle(req: dict) -> None:
        rid = req.get("id")
        method = req.get("method")
        args = req.get("args", [])
        if not isinstance(method, str) or method not in ALLOWED_METHODS:
            write_msg({"id": rid, "ok": False, "error": f"禁止或未知的接口：{str(method)[:80]}"})
            return
        if not isinstance(args, list) or len(args) > 32:
            write_msg({"id": rid, "ok": False, "error": "接口参数格式不正确"})
            return
        try:
            result = getattr(api, method)(*args)
            write_msg({"id": rid, "ok": True, "result": result})
        except TypeError as exc:
            write_msg({"id": rid, "ok": False, "error": f"参数个数或类型不匹配：{exc}"})
        except Exception as exc:  # noqa: BLE001
            write_msg({"id": rid, "ok": False, "error": str(exc)})

    task_q: queue.Queue = queue.Queue(maxsize=QUEUE_MAX)
    stop_sentinel = object()

    def worker_loop() -> None:
        while True:
            item = task_q.get()
            try:
                if item is stop_sentinel:
                    return
                handle(item)
            except Exception:  # noqa: BLE001
                try:
                    write_msg({"id": (item or {}).get("id"), "ok": False, "error": "内部调度异常"})
                except Exception:  # noqa: BLE001
                    pass
            finally:
                task_q.task_done()

    workers = [threading.Thread(target=worker_loop, daemon=False, name=f"onyx-rpc-{i}") for i in range(WORKER_COUNT)]
    for t in workers:
        t.start()

    write_msg({"type": "backend_ready"})

    # 主线程逐行读取 stdin：有界读取防止无换行巨行撑爆内存
    while True:
        try:
            raw_line = in_buf.readline(MAX_RPC_LINE_BYTES + 1)
        except Exception:  # noqa: BLE001
            break
        if not raw_line:
            break  # stdin EOF：父进程已退出，后端随之退出
        if len(raw_line) > MAX_RPC_LINE_BYTES and not raw_line.endswith(b"\n"):
            # 丢弃该行剩余部分直到换行或 EOF，避免把畸形数据拆成多条命令执行
            while True:
                chunk = in_buf.readline(MAX_RPC_LINE_BYTES + 1)
                if not chunk or chunk.endswith(b"\n"):
                    break
            write_msg({"id": None, "ok": False, "error": "单条 RPC 请求超过长度上限，已安全丢弃"})
            continue
        line = raw_line.strip()
        if not line:
            continue
        try:
            req = json.loads(line.decode("utf-8"))
        except Exception:
            continue  # 无法解析出 id，静默忽略损坏行（主进程超时机制兜底）
        if not isinstance(req, dict):
            continue
        rid = req.get("id")
        if not isinstance(rid, (str, int, type(None))) or isinstance(rid, bool):
            rid = None
            req["id"] = None
        try:
            task_q.put(req, timeout=15)
        except queue.Full:
            write_msg({"id": rid, "ok": False, "error": "后端任务队列繁忙（当前请求未执行），请稍后重试"})

    # stdin 关闭：按 FIFO 顺序在已入队请求之后放入退出哨兵，有界等待在途请求写完回复后退出
    for _ in workers:
        try:
            task_q.put(stop_sentinel, timeout=2)
        except queue.Full:
            break
    deadline = time.time() + 4.0
    for t in workers:
        remain = max(0.0, deadline - time.time())
        if remain <= 0:
            break
        t.join(timeout=remain)
    try:
        out_buf.flush()
    except Exception:  # noqa: BLE001
        pass
    os._exit(0)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--onyx-search-worker":
        raise SystemExit(run_search_worker())
    main()
