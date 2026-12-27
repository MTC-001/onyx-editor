# -*- coding: utf-8 -*-
"""12-27 用户反馈修复专项 E2E（开发模式 / packaged 正式包通用）。

覆盖：
1) 格式化/JSON/XML 菜单去重与括号说明精简；
2) 新建默认 .txt、切换语法未保存标签保持 .txt、保存对话框建议后缀与首过滤器一致并真实落盘；
3) 按语言注释规范（Java //、Python #、SQL --、CSS /* */、TXT/JSON 禁用等）；
4) 括号自动配对、Enter 缩进、Tab 光标位置等语言相关行为。
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parent
PKG_EXE = WORKSPACE / "Onyx.exe"
DEV_ELECTRON = ROOT / "electron_app" / "node_modules" / "electron" / "dist" / "electron.exe"
DEV_MAIN = ROOT / "electron_app" / "main.js"
DEV_BACKEND = ROOT / "backend_dist" / "mojian_backend.exe"
SHOTS_DIR = ROOT / "docs_screenshots"


def main():
    packaged = len(sys.argv) > 1 and sys.argv[1] == "packaged"
    td = Path(tempfile.mkdtemp(prefix="onyx_fb_dec27_"))
    sd = td / "state"
    sd.mkdir(parents=True, exist_ok=True)
    (sd / "preferences.json").write_text(json.dumps({
        "theme": "light", "invisible": False, "auto_backup": True, "fontSize": 14,
        "wrap": False, "seenWelcome": True, "closeAction": "exit",
    }), encoding="utf-8")

    save_dir = td / "saved_files"
    save_dir.mkdir()
    shot_dir = ROOT / "docs_screenshots"
    shot_dir.mkdir(exist_ok=True)

    tpl = (ROOT / "tests" / "feedback_dec27_selftest.js").read_text("utf-8")
    sp = (td / "run_fb.js").resolve()
    sp.write_text(tpl.replace("__SHOT_DIR__", str(shot_dir).replace("\\", "/")).replace("__SAVE_DIR__", str(save_dir).replace("\\", "/")), encoding="utf-8")

    env = dict(os.environ)
    for k in ("PYTHONPATH", "PYTHONHOME", "ELECTRON_RUN_AS_NODE"):
        env.pop(k, None)
    env["MOJIAN_STATE_DIR"] = str(sd)
    env["MOJIAN_USER_DATA_DIR"] = str(td / "ud")
    env["MOJIAN_BOOTSTRAP_FILE"] = str(sd / "OnyxData.location.json")
    env["ONYX_BOOTSTRAP_FILE"] = str(sd / "OnyxData.location.json")
    env["APPDATA"] = str(td / "appdata")
    Path(env["APPDATA"]).mkdir(exist_ok=True)
    if not packaged:
        env["MOJIAN_BACKEND_EXE"] = str(DEV_BACKEND)

    cmd = [str(PKG_EXE)] if packaged else [str(DEV_ELECTRON), str(DEV_MAIN), "--no-sandbox"]
    env["MOJIAN_SELFTEST"] = str(sp)

    devnull = open(os.devnull, "wb")
    p = subprocess.Popen(cmd, env=env, stdout=devnull, stderr=devnull)
    try:
        p.wait(timeout=180)
    except subprocess.TimeoutExpired:
        subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True)
    finally:
        devnull.close()

    ok = fail = 0
    rf = Path(str(sp) + ".result.json")
    data = json.loads(rf.read_text("utf-8")) if rf.exists() else None
    if data is None:
        print("FAIL 未生成测试结果", rf, Path(str(sp) + ".err").read_text("utf-8") if Path(str(sp) + ".err").exists() else "")
        return 1
    for r in data:
        tag = "PASS" if r["pass"] else "FAIL"
        print(f"{tag} {r['name']}" + (f" :: {r['detail']}" if (not r["pass"] or r.get("detail")) else ""))
        ok, fail = (ok + 1, fail) if r["pass"] else (ok, fail + 1)

    # 核对主进程记录的每次另存对话框建议后缀与首个保存类型过滤器严格一致
    hist_file = sd / "save_as_opts_history.jsonl"
    hist = [json.loads(l) for l in hist_file.read_text("utf-8").splitlines() if l.strip()] if hist_file.exists() else []
    exp_hist = [("未命名.json", "json"), ("未命名.txt", "txt"), ("note_plain.txt", "txt")]
    hist_ok = len(hist) == len(exp_hist)
    details = []
    if hist_ok:
        for entry, (exp_def, exp_ext) in zip(hist, exp_hist):
            f0 = (entry.get("filters") or [{}])[0]
            exts = f0.get("extensions") or []
            details.append({"defaultPath": entry.get("defaultPath"), "f0": f0})
            if Path(entry.get("defaultPath", "")).name != exp_def or exts != [exp_ext]:
                hist_ok = False
    print(("PASS" if hist_ok else "FAIL") + f" 另存对话框建议名与保存类型首项逐次一致（共 {len(hist)} 次，期望 {len(exp_hist)} 次）", json.dumps(details, ensure_ascii=False) if not hist_ok else "")
    if hist_ok:
        ok += 1
    else:
        fail += 1

    # 核对真实落盘文件后缀与内容
    f_json = save_dir / "config_out.json"
    f_txt = save_dir / "note_plain.txt"
    disk_ok = f_json.exists() and f_txt.exists() and json.loads(f_json.read_text("utf-8")) == {"hello": 7} and f_txt.read_text("utf-8") == "纯文本内容 abc" and not (save_dir / "config_out").exists()
    print(("PASS" if disk_ok else "FAIL") + " 落盘文件真实后缀与内容精确匹配（.json / .txt）", "" if disk_ok else str(list(save_dir.iterdir())))
    if disk_ok:
        ok += 1
    else:
        fail += 1

    print(f"\nSUMMARY ok={ok} fail={fail} total={ok+fail} dir={td}")
    try:
        shutil.rmtree(td)
    except Exception:
        pass
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
