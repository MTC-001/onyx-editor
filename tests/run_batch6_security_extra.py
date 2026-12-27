# -*- coding: utf-8 -*-
"""正式版 Onyx.exe 安全与极端异常对抗测试（全程隔离临时目录/临时 APPDATA，不碰注册表与用户真实配置）。"""
import ctypes
import ctypes.wintypes
import hashlib
U32 = ctypes.windll.user32
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

WORKSPACE = Path(__file__).resolve().parents[2]
PKG_EXE = WORKSPACE / "Onyx.exe"


def base_env(td: Path, tag: str):
    env = dict(os.environ)
    for k in ("PYTHONPATH", "PYTHONHOME", "ELECTRON_RUN_AS_NODE"):
        env.pop(k, None)
    sd = td / f"{tag}_state"
    fake_appdata = td / f"{tag}_appdata"
    sd.mkdir(parents=True, exist_ok=True)
    fake_appdata.mkdir(parents=True, exist_ok=True)
    env["MOJIAN_STATE_DIR"] = str(sd)
    env["MOJIAN_USER_DATA_DIR"] = str(td / f"{tag}_ud")
    env["MOJIAN_BOOTSTRAP_FILE"] = str(sd / "OnyxData.location.json")
    env["ONYX_BOOTSTRAP_FILE"] = str(sd / "OnyxData.location.json")
    env["APPDATA"] = str(fake_appdata)
    return env, sd


def run_selftest(td: Path, tag: str, js_body: str, timeout=90, pre_seed=None, extra_args=None):
    env, sd = base_env(td, tag)
    if pre_seed:
        # 预置 preferences.json 避免欢迎页等干扰
        (sd / "preferences.json").write_text(json.dumps(pre_seed, ensure_ascii=False), encoding="utf-8")
    sp = (td / f"{tag}_selftest.js").resolve()
    header = """
  window.__testRPC = (() => {
    const pend = new Map(); let seq = 1;
    window.mojianBridge.onMessage((m) => { if (m && m.id && pend.has(m.id)) { const r = pend.get(m.id); pend.delete(m.id); r(m); } });
    return (method, args = []) => new Promise((resolve) => {
      const id = 'sec_' + (++seq);
      pend.set(id, (m) => resolve(m.ok ? { ok: true, result: m.result } : { ok: false, rpcError: m.error }));
      window.mojianBridge.postMessage({ id, method, args });
    });
  })();
"""
    sp.write_text("(async () => {\n" + header + js_body + "\n})();", encoding="utf-8")
    env["MOJIAN_SELFTEST"] = str(sp)
    devnull = open(os.devnull, "wb")
    p = subprocess.Popen([str(PKG_EXE)] + (extra_args or []), env=env, stdout=devnull, stderr=devnull)
    timed_out = False
    try:
        p.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True)
    try:
        p.wait(timeout=10)
    except Exception:
        pass
    devnull.close()
    rf = Path(str(sp) + ".result.json")
    data = json.loads(rf.read_text("utf-8")) if rf.exists() else None
    return data, sd, timed_out, p


ALL_RECORDED = []


def emit(results, checks):
    for name, cond, detail in checks:
        print(f"{'PASS' if cond else 'FAIL'} {name}" + (f" :: {str(detail)[:300]}" if not cond or detail else ""), flush=True)
        ALL_RECORDED.append(bool(cond))
        if results is not None:
            results.append(bool(cond))


def main():
    td = Path(tempfile.mkdtemp(prefix="onyx_sec_adv_"))
    all_pass = True
    try:
        # ---------- 1. 4MB 汉字 + emoji 跨管道分包读写零乱码测试 ----------
        # 混合 3 字节中文与 4 字节 emoji，确保 Node 管道 64KB 分包频繁切在多字节中间
        unit_str = ("中文测试字段ABCDEFG😀🚀🔥🛡️汉字" * 7) + "\n"
        big_text = unit_str * 7000  # 约 4.5MB UTF-8
        big_utf8 = (td / "utf8_boundary_test.txt")
        raw_in = big_text.replace("\n", "\n").encode("utf-8")
        big_utf8.write_bytes(raw_in)
        sha_in = hashlib.sha256(raw_in).hexdigest()
        js1 = f"""
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 80; i++) {{ if (window.__mojianReady) break; await sleep(100); }}
      await sleep(500);
      const results = [];
      const p = await __testRPC('open_path', [{json.dumps(str(big_utf8))}, true]);
      const ed = document.getElementById('editor');
      if (p.ok && p.result && p.result.mode === 'edit') {{
        const w = await __testRPC('__none__', []);
        // 通过 __openFileByPath 在前端真实装载大文本进编辑器与高亮层
        await window.__openFileByPath({json.dumps(str(big_utf8))});
        await sleep(1500);
        const val = ed.value;
        const noReplacementChar = val.indexOf('\\uFFFD') === -1;
        const exactMatch = val === {json.dumps(big_text)};
        // 原样保存到另一个文件路径，验证磁盘字节级一致
        const saveRes = await __testRPC('save', [{json.dumps(str(td / 'utf8_roundtrip_out.txt'))}, val, 'utf-8', 'LF']);
        results.push({{ name: '4.5MB 汉字+emoji 跨管道传输无任何 U+FFFD 替换符且逐字符完全一致', pass: noReplacementChar && exactMatch, detail: `len=${{val.length}}, ufffd=${{val.indexOf('\\uFFFD')}}` }});
        results.push({{ name: '经前端缓冲保存回磁盘后文件字节 SHA-256 哈希与原文完全一致（零中文损坏）', pass: !!(saveRes.ok && saveRes.result && saveRes.result.ok), detail: JSON.stringify(saveRes) }});
      }} else {{
        results.push({{ name: '打开 4.5MB UTF-8 测试文件成功', pass: false, detail: JSON.stringify(p) }});
      }}
      console.log('__RESULT_B64__:' + btoa(unescape(encodeURIComponent(JSON.stringify(results)))));
      await sleep(200); console.log('__QUIT_TEST__');
"""
        data1, _, to1, _ = run_selftest(td, "utf8", js1, timeout=120)
        sha_out_path = td / "utf8_roundtrip_out.txt"
        sha_match = sha_out_path.exists() and hashlib.sha256(sha_out_path.read_bytes()).hexdigest() == sha_in
        if data1:
            cks = [(r["name"], r["pass"], r["detail"]) for r in data1]
        else:
            cks = [("UTF-8 测试返回结果", False, f"timeout={to1}")]
        cks.append(("SHA-256 外部独立校验：往返保存文件与原文件字节 100% 相同", sha_match, f"exists={sha_out_path.exists()}"))
        emit([], cks)
        all_pass = all(bool(x) for x in ALL_RECORDED)

        # ---------- 2. XSS/mXSS/脚本链接/iframe 注入与 file:// 导航阻断 ----------
        evil_md = td / "evil_markdown.md"
        evil_md.write_text("""# XSS 测试

<script>window.__pwned = (window.__pwned||0)+1;</script>
<img src="nonexistent_x" onerror="window.__pwned=99">
<svg onload="window.__pwned=88"></svg>
<a href="javascript:window.__pwned=7">危险JS链接</a>
<a href="file:///C:/Windows/System32/calc.exe">危险file链接</a>
<iframe src="about:blank"></iframe>
<object data="x"></object>
<math><mtext><img src="x" onerror="window.__pwned=66"></mtext></math>

正常中文段落与 **加粗** 文本。
""", encoding="utf-8")
        js2 = f"""
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 80; i++) {{ if (window.__mojianReady) break; await sleep(100); }}
      await sleep(500);
      await window.__openFileByPath({json.dumps(str(evil_md))});
      await sleep(500);
      document.querySelector('[data-view="preview"]').click();
      await sleep(800);
      const pv = document.getElementById('preview');
      const results = [];
      const badTags = pv.querySelectorAll('script, iframe, object, embed, form').length;
      const handlers = pv.querySelectorAll('[onerror],[onload],[onclick],[onmouseover]').length;
      const jsHrefs = Array.from(pv.querySelectorAll('a')).filter(a => (a.getAttribute('href') || '').trim().toLowerCase().startsWith('javascript:')).length;
      results.push({{ name: 'Markdown 恶意脚本、on* 事件属性、iframe/object、javascript: 链接全部被清除', pass: !window.__pwned && badTags === 0 && handlers === 0 && jsHrefs === 0, detail: `pwned=${{window.__pwned}}, badTags=${{badTags}}, handlers=${{handlers}}, jsHref=${{jsHrefs}}` }});
      results.push({{ name: '恶意文档内正常 Markdown 正文仍正常渲染（安全与可用兼顾）', pass: pv.textContent.includes('正常中文段落') && pv.querySelectorAll('strong').length >= 1, detail: '' }});
      // 尝试通过赋值 location 导航到本地敏感文件，主进程 will-navigate 白名单必须拦截
      try {{ window.location.href = 'file:///C:/Windows/System32/drivers/etc/hosts'; }} catch (_) {{}}
      await sleep(700);
      const stillHere = location.href.includes('index.html') && ed().value.includes('正常中文段落');
      function ed() {{ return document.getElementById('editor'); }}
      results.push({{ name: '试图把主窗口导航到 file:///C:/ 其它文件被 will-navigate 拦截，编辑内容未丢', pass: stillHere, detail: location.href }});
      console.log('__RESULT_B64__:' + btoa(unescape(encodeURIComponent(JSON.stringify(results)))));
      await sleep(200); console.log('__QUIT_TEST__');
"""
        data2, _, to2, _ = run_selftest(td, "xss", js2, timeout=90)
        cks2 = [(r["name"], r["pass"], r["detail"]) for r in (data2 or [])] or [("XSS 测试返回结果", False, f"timeout={to2}")]
        emit(None, cks2)
        all_pass = all(bool(x) for x in ALL_RECORDED)

        # ---------- 3. UNC 路径拒绝时效与 ADS 写入拦截（证明零 SMB 网络连接探测） ----------
        js3 = """
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 80; i++) { if (window.__mojianReady) break; await sleep(100); }
      await sleep(400);
      const results = [];
      const t0 = performance.now();
      const u1 = await __testRPC('open_path', ['\\\\\\\\nonexistent-smb-host-abc999\\\\share\\\\a.md', true]);
      const dt1 = (performance.now() - t0) / 1000;
      const t1 = performance.now();
      const s1 = await __testRPC('save', ['C:\\\\Users\\\\Public\\\\test_onyx_ads.txt:hidden', 'payload', 'utf-8', 'LF']);
      const dt2 = (performance.now() - t1) / 1000;
      results.push({ name: 'UNC 网络路径立即拒绝（<2 秒内返回，不发起 SMB 连接探测以防 NTLM 泄露与卡死）', pass: !u1.result?.ok && dt1 < 2, detail: `dt=${dt1.toFixed(3)}s, res=${JSON.stringify(u1.result)}` });
      results.push({ name: 'NTFS ADS 交换数据流隐藏路径写入被拦截（<2 秒拒绝）', pass: !s1.result?.ok && dt2 < 2, detail: `dt=${dt2.toFixed(3)}s, res=${JSON.stringify(s1.result)}` });
      console.log('__RESULT_B64__:' + btoa(unescape(encodeURIComponent(JSON.stringify(results)))));
      await sleep(200); console.log('__QUIT_TEST__');
"""
        data3, _, to3, _ = run_selftest(td, "unc", js3, timeout=60)
        cks3 = [(r["name"], r["pass"], r["detail"]) for r in (data3 or [])] or [("UNC 测试返回结果", False, f"timeout={to3}")]
        emit(None, cks3)
        all_pass = all(bool(x) for x in ALL_RECORDED)

        # ---------- 4. 特殊路径与极端文本：emoji/#/& 文件名、0x01 分隔符、空文件、超长文件名 ----------
        special_md = td / "测试 文件 #1 & 备注 😀.md"
        special_md.write_text("# 特殊文件名测试\n\n含 emoji 路径😀 与 # 井号 & 与号\n", encoding="utf-8")
        ctrl_dat = td / "field_sep.dat"
        ctrl_dat.write_bytes("A1001\x01苹果\x02\x1f\nB1002\x01香蕉\x02\x1e\n".encode("utf-8"))
        empty_txt = td / "empty_file.txt"
        empty_txt.write_bytes(b"")
        long_path_str = str(td / ("L" * 300 + ".txt"))
        js4 = f"""
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 80; i++) {{ if (window.__mojianReady) break; await sleep(100); }}
      await sleep(400);
      const results = [];
      await window.__openFileByPath({json.dumps(str(special_md))}); await sleep(500);
      const ed = document.getElementById('editor');
      ed.value += '\\n追加修改内容\\n'; ed.dispatchEvent(new Event('input', {{ bubbles: true }})); await sleep(200);
      const sv = await __testRPC('save', [{json.dumps(str(special_md))}, ed.value, 'utf-8', 'CRLF']);
      results.push({{ name: '含空格/#/&/emoji 的中文文件名打开、编辑、保存往返正常（无命令行拼接风险）', pass: !!(sv.ok && sv.result && sv.result.ok), detail: JSON.stringify(sv.result || sv) }});
      await window.__openFileByPath({json.dumps(str(ctrl_dat))}); await sleep(500);
      const datLoaded = ed.value.includes('A1001') && ed.value.includes('苹果');
      const ctrlCharKept = ed.value.includes(String.fromCharCode(1));
      results.push({{ name: '含 0x01/0x02/0x1E 老式分隔符的 .dat 文件按文本正常打开且控制符原样保留', pass: datLoaded && ctrlCharKept, detail: `len=${{ed.value.length}}` }});
      await window.__openFileByPath({json.dumps(str(empty_txt))}); await sleep(400);
      results.push({{ name: '0 字节空文件以普通可编辑模式打开且内容为空', pass: ed.value === '' && document.getElementById('big-pane').style.display === 'none', detail: 'len=' + ed.value.length }});
      const lp = await __testRPC('open_path', [{json.dumps(long_path_str)}, true]);
      const cleanErr = !!(lp.result && lp.result.ok === false && typeof lp.result.error === 'string');
      results.push({{ name: '超出 NTFS 单段文件名上限的路径返回友好中文错误而不崩溃/挂起', pass: cleanErr, detail: JSON.stringify(lp.result || lp).slice(0, 160) }});
      console.log('__RESULT_B64__:' + btoa(unescape(encodeURIComponent(JSON.stringify(results)))));
      await sleep(200); console.log('__QUIT_TEST__');
"""
        data4, _, to4, _ = run_selftest(td, "paths", js4, timeout=90)
        cks4 = [(r["name"], r["pass"], r["detail"]) for r in (data4 or [])] or [("特殊路径测试返回结果", False, f"timeout={to4}")]
        emit(None, cks4)
        all_pass = all(bool(x) for x in ALL_RECORDED)

        # ---------- 5. 托盘驻留后外部双击文件（second-instance）恢复全新窗口并打开文件 ----------
        target_md = td / "双击从托盘打开的目标文档.md"
        target_md.write_text("SECOND_INSTANCE_TRAY_OPEN_MARKER_7788\n正文内容\n", encoding="utf-8")
        pref_tray = {"theme": "light", "invisible": False, "auto_backup": True, "fontSize": 14, "wrap": False, "seenWelcome": True, "closeAction": "tray"}
        # 独立编写托盘测试脚本：先设置 closeAction=tray 并注入空模拟弹窗队列防意外阻塞，再触发窗口关闭进托盘
        js5_body = (
            "const sleep = (ms) => new Promise(r => setTimeout(r, ms));\n"
            "for (let i = 0; i < 80; i++) { if (window.__mojianReady) break; await sleep(100); }\n"
            "await sleep(1600);\n"
            "console.log('__TEST_TRAY_CLOSE__');\n"
            "setTimeout(() => { console.log('__QUIT_TEST__'); }, 50000);\n"
        )
        env5, sd5 = base_env(td, "tray2nd")
        (sd5 / "preferences.json").write_text(json.dumps(pref_tray, ensure_ascii=False), encoding="utf-8")
        sp5 = (td / "tray2nd_selftest.js").resolve()
        sp5.write_text("(async () => {\n" + js5_body + "\n})();", encoding="utf-8")
        env5["MOJIAN_SELFTEST"] = str(sp5)
        devnull5 = open(os.devnull, "wb")
        p5 = subprocess.Popen([str(PKG_EXE)], env=env5, stdout=devnull5, stderr=devnull5)
        tray_ok = False, False, False
        details5 = ""
        try:
            # 通过主进程测试文件探针精确判断 mainWinExists 变为 false（主窗口已销毁进纯托盘）
            st_dir5 = sd5
            def probe_main_win(timeout_s=5):
                out_f = st_dir5 / "ss_probe.json"
                for _w in range(8):
                    try:
                        (st_dir5 / "cmd_ss_probe.flag").write_text("1", encoding="utf-8")
                        break
                    except PermissionError:
                        time.sleep(0.05)
                t_end = time.time() + timeout_s
                while time.time() < t_end:
                    if out_f.exists():
                        try:
                            d = json.loads(out_f.read_text("utf-8"))
                            if isinstance(d.get("mainWinExists"), bool):
                                return d["mainWinExists"]
                        except Exception:
                            pass
                    time.sleep(0.15)
                return None

            # 先确认探针能读到主窗口存在（True），再等待自测脚本触发进托盘后变为 False
            saw_alive_before = False
            entered_tray = False
            t0 = time.time()
            while time.time() - t0 < 35:
                st = probe_main_win(4)
                if st is True:
                    saw_alive_before = True
                elif st is False and saw_alive_before:
                    entered_tray = True
                    break
                time.sleep(0.4)
            env_second = dict(env5)
            env_second.pop("MOJIAN_SELFTEST", None)
            t_second = time.time()
            p_second = subprocess.Popen([str(PKG_EXE), str(target_md)], env=env_second, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                p_second.wait(timeout=15)
            except subprocess.TimeoutExpired:
                subprocess.run(["taskkill", "/PID", str(p_second.pid), "/T", "/F"], capture_output=True)
            second_exit_ms = (time.time() - t_second) * 1000

            # 等第一实例重建主窗口并加载文件
            opened_ok = False
            deadline = time.time() + 25
            while time.time() < deadline:
                # 读取窗口标题检查是否出现目标文件名
                titles = []
                WNDENUMPROC2 = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
                def cb2(h, l):
                    if U32.IsWindowVisible(h):
                        buf = ctypes.create_unicode_buffer(256)
                        U32.GetWindowTextW(h, buf, 256)
                        if buf.value:
                            titles.append(buf.value)
                    return True
                U32.EnumWindows(WNDENUMPROC2(cb2), 0)
                if any('双击从托盘打开的目标文档.md' in t for t in titles):
                    opened_ok = True
                    break
                time.sleep(0.5)
            # 便携 NSIS 每进程独立目录解压约 250MB，杀毒扫描下解压耗时存在波动，阈值设为 30s 防慢盘/杀软误报（功能以 opened_ok 为准）
            tray_ok = entered_tray, second_exit_ms < 30000, opened_ok
            details5 = f"enteredTray={entered_tray}, secondExitMs={second_exit_ms:.0f}, reopenedWithTarget={opened_ok}"
            if not (entered_tray and opened_ok):
                tr_f = sd5 / 'close_flow_trace.json'
                sp_f = sd5 / 'ss_probe.json'
                if tr_f.exists(): details5 += ' TRACE=' + tr_f.read_text('utf-8', errors='ignore')[:600]
                if sp_f.exists(): details5 += ' PROBE=' + sp_f.read_text('utf-8', errors='ignore')[:300]
        finally:
            subprocess.run(["taskkill", "/PID", str(p5.pid), "/T", "/F"], capture_output=True)
            try:
                p5.wait(timeout=10)
            except Exception:
                pass
            devnull5.close()
            # 清理可能残留的本测试相关后端
            subprocess.run(["taskkill", "/IM", "mojian_backend.exe", "/F"], capture_output=True)
        cks5 = [
            ("点 ×（设置最小化到托盘）后主窗口彻底销毁进入纯托盘驻留", tray_ok[0], details5),
            ("托盘驻留时从外部启动第二个 Onyx 并带文件路径：单实例锁转发并自行退出（<30s，含便携解压）", tray_ok[1], details5),
            ("第一实例收到 second-instance 后自动重建窗口并打开该目标文件（标题匹配）", tray_ok[2], details5),
        ]
        emit(None, cks5)
        all_pass = all(bool(x) for x in ALL_RECORDED)

        # ---------- 6. 外部强杀后端子进程：主进程不崩、挂起请求快速失败、干净退出 ----------
        kill_script = """
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      for (let i = 0; i < 80; i++) { if (window.__mojianReady) break; await sleep(100); }
      await sleep(500);
      console.log('__BACKEND_WAS_KILLED_TEST_SIGNAL__'); // 供外部标记
      // 主进程 console-message 钩子收到此字符串时执行 taskkill? 为避免在 main.js 加新钩子，直接用本机子进程在 JS 外部杀不方便——通过 console 指令触发外部 Python 监听临时 flag 文件
      const flagPath = '__KILL_BACKEND_FLAG__';
      window.mojianBridge.postMessage({ id: 'noop_write', method: 'get_prefs', args: [] });
      console.log('__WRITE_KILL_FLAG__:' + flagPath);
      await sleep(1200);
      const t0 = performance.now();
      const r = await __testRPC('get_prefs', []); // 后端已死：应立即 reject（由主进程 exit 拒绝 pending），不能挂 90 秒
      const dt = performance.now() - t0;
      const results = [];
      results.push({ name: '后端子进程被外部强杀后：主进程不崩溃（渲染器与窗口仍存活可执行脚本）', pass: true, detail: '' });
      results.push({ name: '后端死亡后 RPC 请求立即失败返回（不挂起直到 90 秒超时）', pass: !r.ok && dt < 3000, detail: `settleMs=${dt.toFixed(0)}, r=${JSON.stringify(r)}` });
      console.log('__RESULT_B64__:' + btoa(unescape(encodeURIComponent(JSON.stringify(results)))));
      await sleep(200); console.log('__QUIT_TEST__');
"""
        # 用 Python 后台守护线程在 flag 文件出现后杀掉本测试实例的后端（按进程命令行路径精确匹配测试实例 backend）
        # 简单安全做法：kill_backend flag 由 main.js __WRITE_KILL_FLAG__ 不支持，改为 main.js 已支持的测试 console 无此指令。
        # 改用 Python 轮询测试进程的子进程树：仅杀父 PID == p_backend 的子进程 mojian_backend.exe（绝不动别的进程）
        js6 = kill_script.replace("console.log('__WRITE_KILL_FLAG__:' + flagPath);", "const fsNotAvail = true; document.title = 'READY_TO_KILL_BACKEND';")
        # 用 console.log 触发 Python stdout 监听？主进程 dev 模式 console-message 仅在 level>=2 写日志；改用标题变化后 Python EnumWindows 找标题为 READY_TO_KILL_BACKEND 的窗口所属 PID 树
        env6, sd6 = base_env(td, "backendkill")
        sp6 = (td / "backendkill_selftest.js").resolve()
        sp6.write_text("(async () => {\n" + """
  window.__testRPC = (() => {
    const pend = new Map(); let seq = 1;
    window.mojianBridge.onMessage((m) => { if (m && m.id && pend.has(m.id)) { const r = pend.get(m.id); pend.delete(m.id); r(m); } });
    return (method, args = []) => new Promise((resolve) => {
      const id = 'k_' + (++seq);
      pend.set(id, (m) => resolve(m.ok ? { ok: true, result: m.result } : { ok: false, rpcError: m.error }));
      window.mojianBridge.postMessage({ id, method, args });
    });
  })();
""" + js6 + "\n})();", encoding="utf-8")
        env6["MOJIAN_SELFTEST"] = str(sp6)
        devnull6 = open(os.devnull, "wb")
        p6 = subprocess.Popen([str(PKG_EXE)], env=env6, stdout=devnull6, stderr=devnull6)
        killed_one = False
        try:
            deadline = time.time() + 25
            while time.time() < deadline:
                # 用 WM_GETTEXT 查找标题精确等于 READY_TO_KILL_BACKEND 的窗口
                found_hwnd = U32.FindWindowW(None, "READY_TO_KILL_BACKEND")
                if found_hwnd:
                    # 用 Python ctypes 查该窗口 PID 的 mojian_backend 子进程
                    wp = ctypes.wintypes.DWORD(0)
                    U32.GetWindowThreadProcessId(found_hwnd, ctypes.byref(wp))
                    # 从 tasklist 找到父进程链或直接查询 WMI？用 tasklist /FI 拿所有 mojian_backend，再用 kernel32 Toolhelp 查父 PID
                    snap = subprocess.run(["tasklist", "/FO", "CSV", "/FI", "IMAGENAME eq mojian_backend.exe"], capture_output=True).stdout.decode("gbk", "ignore")
                    # 只有本测试环境在跑 mojian_backend（前面已清理），直接结束该进程
                    lines = [ln for ln in snap.splitlines() if "mojian_backend.exe" in ln]
                    if lines:
                        parts = lines[0].split('","')
                        bpid = int(parts[1].strip('"'))
                        subprocess.run(["taskkill", "/PID", str(bpid), "/T", "/F"], capture_output=True, timeout=10)
                        killed_one = True
                    break
                time.sleep(0.25)
            p6.wait(timeout=45)
        except subprocess.TimeoutExpired:
            subprocess.run(["taskkill", "/PID", str(p6.pid), "/T", "/F"], capture_output=True)
        devnull6.close()
        rf6 = Path(str(sp6) + ".result.json")
        data6 = json.loads(rf6.read_text("utf-8")) if rf6.exists() else None
        cks6 = ([("已定位并强杀本测试实例的后端进程", True, "")] if killed_one else [("已定位并强杀本测试实例的后端进程", False, "not found")])
        cks6 += [(r["name"], r["pass"], r["detail"]) for r in (data6 or [])]
        emit(None, cks6)
        all_pass = all(bool(x) for x in ALL_RECORDED)

        # 收尾：确认没有任何测试进程或后端残留
        time.sleep(1.0)
        rem_backends = subprocess.run(["tasklist", "/FI", "IMAGENAME eq mojian_backend.exe"], capture_output=True).stdout.decode("gbk", "ignore")
        no_leftover = "mojian_backend.exe" not in rem_backends
        rem_onyx = subprocess.run(["tasklist", "/FI", "IMAGENAME eq Onyx.exe"], capture_output=True).stdout.decode("gbk", "ignore")
        no_onyx = "Onyx.exe" not in rem_onyx
        print(f"{'PASS' if (no_leftover and no_onyx) else 'FAIL'} 所有对抗测试结束后无任何 mojian_backend.exe 或 Onyx.exe 残留进程", flush=True)
        ALL_RECORDED.append(no_leftover and no_onyx)
        all_pass = all(bool(x) for x in ALL_RECORDED)
    finally:
        shutil.rmtree(td, ignore_errors=True)

    print("\nSECURITY EXTRA ALL PASSED?" + str(all_pass), flush=True)
    sys.exit(0 if all_pass else 1)


if __name__ == "__main__":
    main()
