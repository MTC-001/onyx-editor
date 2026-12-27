# -*- coding: utf-8 -*-
"""第六批全量审查与新增功能 E2E 测试（开发模式与正式打包 Onyx.exe 通用）。

用法：
  python tests/run_batch6_test.py            # 开发 Electron + 最新冻结后端测试
  python tests/run_batch6_test.py packaged   # 根目录正式打包 Onyx.exe 测试
"""
import ctypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
WORKSPACE = ROOT.parent
PKG_EXE = WORKSPACE / "Onyx.exe"
DEV_ELECTRON = ROOT / "electron_app" / "node_modules" / "electron" / "dist" / "electron.exe"
DEV_MAIN = ROOT / "electron_app" / "main.js"
DEV_BACKEND = ROOT / "backend_dist" / "mojian_backend.exe"
SHOTS_DIR = ROOT / "docs_screenshots"

user32 = ctypes.windll.user32
user32.keybd_event.argtypes = [ctypes.c_ubyte, ctypes.c_ubyte, ctypes.c_uint, ctypes.c_void_p]
user32.FindWindowW.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p]
user32.FindWindowW.restype = ctypes.c_void_p
user32.IsWindowVisible.argtypes = [ctypes.c_void_p]
user32.IsWindowVisible.restype = ctypes.c_int

VK_CTRL, VK_SHIFT, VK_ESCAPE, VK_KEY_A = 0x11, 0x10, 0x1B, 0x41


def tap_key(vk, mods=()):
    for m in mods:
        user32.keybd_event(m, 0, 0, None)
    user32.keybd_event(vk, 0, 0, None)
    user32.keybd_event(vk, 0, 2, None)
    for m in reversed(mods):
        user32.keybd_event(m, 0, 2, None)


def find_overlay():
    for _ in range(5):
        hwnd = user32.FindWindowW(None, "OnyxScreenshotOverlay")
        if hwnd:
            return int(hwnd)
        time.sleep(0.1)
    return 0


def clean_env(st_dir: Path, tag: str):
    env = dict(os.environ)
    for k in ("PYTHONPATH", "PYTHONHOME", "ELECTRON_RUN_AS_NODE"):
        env.pop(k, None)
    sd = st_dir / f"{tag}_state"
    sd.mkdir(parents=True, exist_ok=True)
    env["MOJIAN_STATE_DIR"] = str(sd)
    env["MOJIAN_USER_DATA_DIR"] = str(st_dir / f"{tag}_ud")
    env["MOJIAN_BOOTSTRAP_FILE"] = str(sd / "OnyxData.location.json")
    env["ONYX_BOOTSTRAP_FILE"] = str(sd / "OnyxData.location.json")
    if not packaged:
        env["MOJIAN_BACKEND_EXE"] = str(DEV_BACKEND)
    return env


def app_cmd():
    if packaged:
        return [str(PKG_EXE)]
    return [str(DEV_ELECTRON), str(DEV_MAIN), "--no-sandbox"]


def kill_tree(proc):
    try:
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True, timeout=10)
    except Exception:
        pass


def print_checks(data, prefix=""):
    ok = fail = 0
    if not data:
        print(f"[{prefix}] NO RESULT DATA", flush=True)
        return 0, 1
    for r in data:
        cond = bool(r.get("pass"))
        tag = "PASS" if cond else "FAIL"
        label = (prefix + " " if prefix else "") + r.get("name", "")
        print(f"{tag} {label}" + (f" :: {r.get('detail', '')}" if not cond or r.get("detail") else ""), flush=True)
        if cond:
            ok += 1
        else:
            fail += 1
    return ok, fail


packaged = len(sys.argv) > 1 and sys.argv[1] == "packaged"


def run_ui_selftest(td: Path, fold_fixture: Path):
    tag = "ui"
    st_dir = td / f"{tag}_state"
    tpl = (ROOT / "tests/batch6_ui_selftest.js").read_text("utf-8")
    sp = (td / "batch6_ui_run.js").resolve()
    sp.write_text(
        tpl.replace("__OUT_DIR__", str(SHOTS_DIR).replace("\\", "/")).replace("__FOLD_FILE__", json.dumps(str(fold_fixture)))
           .replace('"__FOLD_FILE__"', json.dumps(str(fold_fixture))),
        encoding="utf-8",
    )
    env = clean_env(td, tag)
    env["MOJIAN_SELFTEST"] = str(sp)
    devnull = open(os.devnull, "wb")
    p = subprocess.Popen(app_cmd(), env=env, stdout=devnull, stderr=devnull)
    try:
        p.wait(timeout=180)
    except subprocess.TimeoutExpired:
        kill_tree(p)
    devnull.close()
    rf = Path(str(sp) + ".result.json")
    data = json.loads(rf.read_text("utf-8")) if rf.exists() else None
    return print_checks(data, "UI")


def run_screenshot_advanced_and_esc(td: Path):
    print("\n=== 截图高级工具 + 渲染崩溃防黑屏 + OS 全局 Esc 兜底测试 ===", flush=True)
    ok = fail = 0

    # 阶段 1：全部新图形与崩溃恢复
    tag = "ssadv"
    st_dir = td / f"{tag}_state"
    trig = td / "ss_adv_trigger.js"
    trig.write_text("""(async () => {
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 80; i++) { if (window.__mojianReady) break; await sleep(100); }
      await sleep(800);
      window.mojianBridge.onMessage((m) => { if (m && m.type === 'ss_advanced_done') console.log('__QUIT_TEST__'); });
      console.log('__RUN_SS_ADVANCED_TEST__');
    })();""", encoding="utf-8")
    env = clean_env(td, tag)
    env["MOJIAN_SELFTEST"] = str(trig)
    devnull = open(os.devnull, "wb")
    p = subprocess.Popen(app_cmd(), env=env, stdout=devnull, stderr=devnull)
    try:
        p.wait(timeout=120)
    except subprocess.TimeoutExpired:
        kill_tree(p)
    devnull.close()
    res_file = st_dir / "ss_advanced_result.json"
    data = json.loads(res_file.read_text("utf-8")) if res_file.exists() else None
    cks = (data or {}).get("checks", [])
    o, f = print_checks(cks, "SS")
    ok += o; fail += f
    # 保存画布截图证据到 docs_screenshots
    cv_src = st_dir / "ss_all_tools_canvas.png"
    if cv_src.exists():
        SHOTS_DIR.mkdir(parents=True, exist_ok=True)
        shutil.copy2(cv_src, SHOTS_DIR / "b6_ss_all_tools_canvas.png")
    else:
        print("FAIL SS 画布实拍证据文件缺失", flush=True)
        fail += 1

    # 阶段 2：全局快捷键行为测试（锁屏会话下验证安全降级不产生黑窗；已解锁桌面验证真实抓屏+OS Esc）
    tag2 = "ssesc"
    st_dir = td / f"{tag2}_state"
    real_cap_ok = bool((data or {}).get("realCaptureOk"))
    if real_cap_ok:
        esc_js = td / "ss_esc_trigger.js"
        esc_js.write_text("""(async () => {
          const sleep = (ms) => new Promise(r => setTimeout(r, ms));
          for (let i = 0; i < 80; i++) { if (window.__mojianReady) break; await sleep(100); }
          await sleep(2500);
          console.log('__MINIMIZE_MAIN__');
          await sleep(600);
          setInterval(() => { try { console.log('__REPORT_GLOBAL_SHOT__'); } catch (_) {} }, 500);
          setTimeout(() => console.log('__QUIT_TEST__'), 120000);
        })();""", encoding="utf-8")
        env2 = clean_env(td, tag2)
        env2["MOJIAN_SELFTEST"] = str(esc_js)
        devnull2 = open(os.devnull, "wb")
        p2 = subprocess.Popen(app_cmd(), env=env2, stdout=devnull2, stderr=devnull2)
        try:
            # 轮询等待「主窗口确实已最小化且全局截图热键已注册」，避免冷启动慢时固定 sleep 盲按
            t_wait_min = time.time()
            ready_min = False
            while time.time() - t_wait_min < 35:
                gf = st_dir / 'global_shot_status.json'
                if gf.exists():
                    try:
                        gs = json.loads(gf.read_text('utf-8'))
                        if gs.get('mainWinMinimized') and gs.get('isRegistered'):
                            ready_min = True
                            break
                    except Exception:
                        pass
                time.sleep(0.25)
            if not ready_min:
                print('FAIL 前置等待超时：主窗口未在限定时间内完成最小化或全局热键未注册', flush=True)
            time.sleep(1.5)
            esc_cycle_ok = 0
            details = []
            for cycle in range(3):
                tap_key(VK_KEY_A, (VK_CTRL, VK_SHIFT))
                ov = 0
                t0 = time.time()
                while time.time() - t0 < 15:
                    ov = find_overlay()
                    if ov:
                        time.sleep(0.9)
                        break
                    time.sleep(0.2)
                ov_vis_before = bool(ov and user32.IsWindowVisible(ov))
                tap_key(VK_ESCAPE)
                t1 = time.time()
                closed = False
                while time.time() - t1 < 4:
                    h = find_overlay()
                    if not h or not user32.IsWindowVisible(h):
                        closed = True
                        break
                    time.sleep(0.15)
                details.append(f"cycle{cycle+1}:opened={ov_vis_before},escClosed={closed}")
                if ov_vis_before and closed:
                    esc_cycle_ok += 1
                time.sleep(1.2)
            good = esc_cycle_ok == 3
            print(f"{'PASS' if good else 'FAIL'} OS 全局快捷键最小化触发截图 + 会话级全局 Esc 连续 3 轮开启/关闭无残留 :: {'; '.join(details)}", flush=True)
            if good:
                ok += 1
            else:
                fail += 1
        finally:
            kill_tree(p2)
            try:
                p2.wait(timeout=10)
            except Exception:
                pass
            devnull2.close()
    else:
        # 锁屏/安全桌面：全局快捷键收到请求后由于 OS 禁止抓屏，必须安全报错且不生成任何置顶覆盖黑窗
        esc_js = td / "ss_lock_safe_trigger.js"
        esc_js.write_text("""(async () => {
          const sleep = (ms) => new Promise(r => setTimeout(r, ms));
          for (let i = 0; i < 80; i++) { if (window.__mojianReady) break; await sleep(100); }
          await sleep(2500);
          console.log('__MINIMIZE_MAIN__');
          setTimeout(() => console.log('__QUIT_TEST__'), 16000);
        })();""", encoding="utf-8")
        env2 = clean_env(td, tag2)
        env2["MOJIAN_SELFTEST"] = str(esc_js)
        devnull2 = open(os.devnull, "wb")
        p2 = subprocess.Popen(app_cmd(), env=env2, stdout=devnull2, stderr=devnull2)
        try:
            time.sleep(8.5)
            for _ in range(3):
                tap_key(VK_KEY_A, (VK_CTRL, VK_SHIFT))
                time.sleep(1.0)
            time.sleep(3.5)
            ov_any = find_overlay()
            alive = p2.poll() is None
            cond = alive and not ov_any
            print(f"{'PASS' if cond else 'FAIL'} 系统锁屏/安全桌面期间连按全局截图键不弹黑屏覆盖窗且进程健康存活（已验证安全降级，待解锁后可复测真实抓屏） :: overlay={ov_any}, alive={alive}", flush=True)
            if cond:
                ok += 1
            else:
                fail += 1
        finally:
            kill_tree(p2)
            try:
                p2.wait(timeout=10)
            except Exception:
                pass
            devnull2.close()

    # 确保测试结束后没有残留覆盖层置顶窗口
    leftover = find_overlay()
    no_leftover = not leftover
    print(f"{'PASS' if no_leftover else 'FAIL'} 全部截图测试结束后桌面无任何残留置顶覆盖窗口", flush=True)
    if no_leftover:
        ok += 1
    else:
        fail += 1
        user32.PostMessageW(ctypes.c_void_p(leftover), 0x0010, 0, 0)
    return ok, fail


def main():
    SHOTS_DIR.mkdir(parents=True, exist_ok=True)
    td = Path(tempfile.mkdtemp(prefix="onyx_batch6_"))
    fold_fixture = td / "fold_sample.js"
    fold_fixture.write_text(
        "\n".join([
            "function alphaModule(input) {",
            "  const msg = \"braces { in string }\"; // comment with {",
            "  const emptyBox = {};",
            "  if (input > 0) {",
            "    const hiddenStepA = 'inner value 1';",
            f"    const SECRET_HIDDEN_TOKEN_42 = 424242;",
            "    return input * 2;",
            "  }",
            "  return input - 1;",
            "}",
            "const emptyTwoLines = {",
            "};",
            "function betaModule() {",
            "  // 只含注释的占位块不折叠",
            "}",
            "const plainTail = 'end of module';",
        ]) + "\n",
        encoding="utf-8",
    )

    total_ok = total_fail = 0
    try:
        u_ok, u_fail = run_ui_selftest(td, fold_fixture)
        total_ok += u_ok; total_fail += u_fail

        s_ok, s_fail = run_screenshot_advanced_and_esc(td)
        total_ok += s_ok; total_fail += s_fail
    finally:
        shutil.rmtree(td, ignore_errors=True)

    summary = {"packaged": packaged, "pass": total_ok, "fail": total_fail}
    out_sum = ROOT / "tests" / ("batch6_summary_pkg.json" if packaged else "batch6_summary_dev.json")
    out_sum.write_text(json.dumps(summary, ensure_ascii=False), encoding="utf-8")
    print(f"\nBATCH6 SUMMARY ({'PACKAGED' if packaged else 'DEV'}): {total_ok} PASS / {total_fail} FAIL", flush=True)
    sys.exit(1 if total_fail else 0)


if __name__ == "__main__":
    main()
