# -*- coding: utf-8 -*-
"""外部进程级验证「点最后一个标签的叉直接关闭窗口（按关闭设置退出或最小化到托盘），绝不原地刷新出新编号」。

用法：python tests/run_close_last_tab_dec27.py [packaged]
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
PKG_EXE = Path(os.environ.get("ONYX_PKG_EXE") or str(ROOT.parent / "Onyx.exe"))
DEV_ELECTRON = ROOT / "electron_app" / "node_modules" / "electron" / "dist" / "electron.exe"
DEV_MAIN = ROOT / "electron_app" / "main.js"
DEV_BACKEND = ROOT / "backend_dist" / "mojian_backend.exe"


def base_env(td: Path, close_action: str):
    sd = td / "state"
    sd.mkdir(parents=True, exist_ok=True)
    (sd / "preferences.json").write_text(json.dumps({
        "theme": "light", "invisible": False, "auto_backup": True, "fontSize": 14,
        "wrap": False, "seenWelcome": True, "closeAction": close_action,
    }), encoding="utf-8")
    env = dict(os.environ)
    for k in ("PYTHONPATH", "PYTHONHOME", "ELECTRON_RUN_AS_NODE"):
        env.pop(k, None)
    env["MOJIAN_STATE_DIR"] = str(sd)
    env["MOJIAN_USER_DATA_DIR"] = str(td / "ud")
    env["MOJIAN_BOOTSTRAP_FILE"] = str(sd / "OnyxData.location.json")
    env["ONYX_BOOTSTRAP_FILE"] = str(sd / "OnyxData.location.json")
    env["APPDATA"] = str(td / "appdata")
    Path(env["APPDATA"]).mkdir(exist_ok=True)
    return env, sd


def run_case(name, close_action, js_body, timeout=55):
    td = Path(tempfile.mkdtemp(prefix="onyx_close_win_"))
    env, sd = base_env(td, close_action)
    sp = (td / "case.js").resolve()
    script = """(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 100; i++) { if (window.__mojianReady) break; await sleep(100); }
      await sleep(800);
      const report = (obj) => console.log('__RESULT_B64__:' + btoa(unescape(encodeURIComponent(JSON.stringify(obj)))));
      try {
    """ + js_body + """
      } catch (e) { report({ err: String(e && e.stack || e) }); }
    })();"""
    script = script.replace("__SAVE_TARGET__", (sd / "最后标签保存测试.txt").as_posix())
    sp.write_text(script, encoding="utf-8")
    env["MOJIAN_SELFTEST"] = str(sp)
    cmd = [str(PKG_EXE)] if os.environ.get("ONYX_USE_PACKAGED", "1") != "0" else [str(DEV_ELECTRON), str(DEV_MAIN), "--no-sandbox"]
    devnull = open(os.devnull, "wb")
    p = subprocess.Popen(cmd, env=env, stdout=devnull, stderr=devnull)
    return td, sd, sp, p, devnull


def wait_exit(p, timeout_s):
    t0 = time.time()
    try:
        rc = p.wait(timeout=timeout_s)
        return True, round(time.time() - t0, 2), rc
    except subprocess.TimeoutExpired:
        return False, round(time.time() - t0, 2), None


def cleanup_tree(p, td):
    if p.poll() is None:
        subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True)
        try:
            p.wait(timeout=10)
        except Exception:
            pass
    try:
        shutil.rmtree(td, ignore_errors=True)
    except Exception:
        pass


def probe_main_win(sd: Path):
    pr = sd / "ss_probe.json"
    if pr.exists():
        try:
            pr.unlink()
        except Exception:
            pass
    (sd / "cmd_ss_probe.flag").write_text("1", encoding="utf-8")
    for _ in range(20):
        if pr.exists():
            try:
                return json.loads(pr.read_text("utf-8"))
            except Exception:
                pass
        time.sleep(0.15)
    return {}


def main():
    ok = fail = 0

    def check(label, cond, detail=""):
        nonlocal ok, fail
        print(("PASS " if cond else "FAIL ") + label + (f" :: {detail}" if (not cond or detail) else ""), flush=True)
        if cond:
            ok += 1
        else:
            fail += 1

    # A. 纯文本初始空白页（默认新建即 .txt）点唯一标签叉：直接关闭窗口并退出进程
    td, sd, sp, p, devnull = run_case("A", "exit", """
        await sleep(300);
        report({ preTabs: document.querySelectorAll('#tab-items .tab-item').length, preLabel: (document.querySelector('#tab-items .tab-item.active .tab-label')||{}).textContent });
        await sleep(300);
        document.querySelector('#tab-items .tab-item.active .tab-close').click();
    """)
    try:
        rf = Path(str(sp) + ".result.json")
        for _ in range(100):
            if rf.exists():
                break
            time.sleep(0.1)
        exited, dur, rc = wait_exit(p, 30)
        data = json.loads(rf.read_text("utf-8")) if rf.exists() else {}
        check("A1 初始空白标签为干净 .txt 且关闭后窗口/进程直接退出（不原地刷新新标签）",
              exited and rc == 0 and data.get("preLabel") == "未命名.txt" and data.get("preTabs") == 1,
              f"exited={exited} rc={rc} dur={dur}s data={data}")
    finally:
        cleanup_tree(p, td)
        devnull.close()

    # B. 唯一标签有修改：点叉弹确认 → 取消保留窗口 → 再点叉保存（保存到指定路径）→ 窗口关闭退出
    td, sd, sp, p, devnull = run_case("B", "exit", f"""
        const ed = document.getElementById('editor');
        ed.value = 'SAVED_ON_LAST_TAB_CLOSE_9988';
        ed.dispatchEvent(new Event('input', {{ bubbles: true }}));
        await sleep(200);
        document.querySelector('#tab-items .tab-item.active .tab-close').click();
        await sleep(500);
        const modal1Open = document.getElementById('confirm-modal').classList.contains('open');
        const modalTitle = document.getElementById('cm-title').textContent;
        const modalBodyHasParen = document.getElementById('cm-body').textContent.includes('（');
        // 第一次选「取消」：窗口与标签必须保留
        Array.from(document.getElementById('cm-foot').querySelectorAll('button')).find(b => b.textContent.trim() === '取消').click();
        await sleep(500);
        const afterCancelTabs = document.querySelectorAll('#tab-items .tab-item').length;
        const afterCancelVal = ed.value;
        report({{ modal1Open, modalTitle, modalBodyHasParen, afterCancelTabs, afterCancelVal }});
        await sleep(1500);
        // 第二次点叉选「保存」：把保存路径放入队列，落盘后应关闭窗口退出
        console.log('__MOCK_SAVE_AS__:' + encodeURIComponent(JSON.stringify(["__SAVE_TARGET__"])));
        await sleep(300);
        document.querySelector('#tab-items .tab-item.active .tab-close').click();
        await sleep(600);
        const bSave = Array.from(document.getElementById('cm-foot').querySelectorAll('button')).find(b => b.textContent.trim() === '保存');
        if (bSave) bSave.click();
    """)
    try:
        rf = Path(str(sp) + ".result.json")
        for _ in range(150):
            if rf.exists():
                break
            time.sleep(0.1)
        exited, dur, rc = wait_exit(p, 30)
        data = json.loads(rf.read_text("utf-8")) if rf.exists() else {}
        f_saved = sd / "最后标签保存测试.txt"
        content_ok = f_saved.exists() and f_saved.read_text("utf-8") == "SAVED_ON_LAST_TAB_CLOSE_9988"
        check("B1 脏标签首次点叉弹简洁关闭确认（无括号说明）且点「取消」保留窗口与内容",
              data.get("modal1Open") and "关闭确认" in data.get("modalTitle", "") and not data.get("modalBodyHasParen") and data.get("afterCancelTabs") == 1 and data.get("afterCancelVal") == "SAVED_ON_LAST_TAB_CLOSE_9988",
              json.dumps(data, ensure_ascii=False) + (Path(str(sp) + ".err").read_text("utf-8") if Path(str(sp) + ".err").exists() else ""))
        check("B2 再次点叉选「保存」：文件真实落盘且窗口关闭进程退出（不再弹第二次确认或原地重建）",
              exited and rc == 0 and content_ok, f"exited={exited} rc={rc} fileOk={content_ok}")
    finally:
        cleanup_tree(p, td)
        devnull.close()

    # C. closeAction='tray'：最后一个干净标签点叉 → 主窗口销毁、最小化到系统托盘驻留（与右上角×一致）
    td, sd, sp, p, devnull = run_case("C", "tray", """
        await sleep(300);
        document.querySelector('#tab-items .tab-item.active .tab-close').click();
    """)
    try:
        t0 = time.time()
        probe = {}
        while time.time() - t0 < 30:
            probe = probe_main_win(sd)
            if probe.get("mainWinExists") is False:
                break
            time.sleep(0.3)
        check("C1 关闭行为设为最小化托盘时，点最后标签叉进入纯托盘驻留（主窗口已销毁、进程驻留）",
              probe.get("mainWinExists") is False and p.poll() is None, json.dumps(probe))
    finally:
        cleanup_tree(p, td)
        devnull.close()

    print(f"\nCLOSE LAST TAB SUMMARY ok={ok} fail={fail} total={ok+fail}")
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
