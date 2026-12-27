import shutil
# -*- coding: utf-8 -*-
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

# 强制单测状态目录与引导指针隔离：无论外部环境如何，绝不读写真实 %APPDATA%\Onyx 或项目根目录的偏好文件
_UNIT_BOOT_TMP = Path(tempfile.mkdtemp(prefix="onyx_unit_boot_"))
os.environ["MOJIAN_STATE_DIR"] = str(_UNIT_BOOT_TMP / "state")
os.environ.pop("ONYX_STATE_DIR", None)
os.environ["ONYX_BOOTSTRAP_FILE"] = str(_UNIT_BOOT_TMP / "OnyxData.location.json")
os.environ["ONYX_APP_DIR"] = str(_UNIT_BOOT_TMP / "appdir")

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import core  # noqa: E402
import largefile  # noqa: E402
import toolbox  # noqa: E402


class TestCoreSecurity(unittest.TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmpdir.name)

    def tearDown(self):
        self.tmpdir.cleanup()

    def test_reject_dangerous_write_extensions(self):
        for name in ("evil.exe", "evil.dll", "evil.lnk", "evil.hta", "evil.vbs", "evil.scr", "evil.msi"):
            with self.assertRaises(core.CoreError):
                core.write_text_file(str(self.dir / name), "x=1")
            self.assertFalse((self.dir / name).exists())

    def test_new_script_file_blocked_but_existing_script_editable(self):
        with self.assertRaises(core.CoreError):
            core.write_text_file(str(self.dir / "new.ps1"), "Write-Host 1")
        bat = self.dir / "existing.bat"
        bat.write_text("@echo off\nrem 我的脚本\n", encoding="utf-8")
        res = core.write_text_file(str(bat), "@echo off\nrem 已修改\n")
        self.assertEqual(res["name"], "existing.bat")
        self.assertIn("已修改", bat.read_text("utf-8"))

    def test_binary_and_mz_blocked_on_read(self):
        exe = self.dir / "a.exe"
        exe.write_bytes(b"MZ\x90\x00\x03\x00\x00\x00" + b"\x00" * 200)
        with self.assertRaises(core.CoreError):
            core.read_text_file(str(exe))
        binfile = self.dir / "data.unknownext"
        binfile.write_bytes(b"hello\x00world\x00\x01\x02")
        with self.assertRaises(core.CoreError):
            core.read_text_file(str(binfile))

    def test_custom_text_extension_allowed_to_open_and_save(self):
        f = self.dir / "app.weirdlogext"
        f.write_text("自定义后缀日志内容\n第二行", encoding="utf-8")
        info = core.read_text_file(str(f))
        self.assertIn("自定义后缀日志", info["content"])
        core.write_text_file(str(f), info["content"] + "\n第三行")
        self.assertIn("第三行", f.read_text("utf-8"))

    def test_utf8_crlf_roundtrip_and_atomic_no_temp(self):
        p = self.dir / "note.md"
        p.write_bytes("第一行\r\n第二行 **加粗**\r\n".encode("utf-8"))
        info = core.read_text_file(str(p))
        self.assertEqual(info["encoding"], "utf-8")
        self.assertEqual(info["newline"], "CRLF")
        core.write_text_file(info["path"], info["content"] + "追加\n", info["encoding"], info["newline"])
        self.assertIn(b"\r\n", p.read_bytes())
        leftovers = [x.name for x in self.dir.iterdir() if x.name.startswith(".mojian_tmp_")]
        self.assertEqual(leftovers, [])

    def test_gbk_and_utf8bom_detection(self):
        p = self.dir / "gb.md"
        p.write_text("中文编码测试", encoding="gb18030")
        info = core.read_text_file(str(p))
        self.assertEqual(info["encoding"], "gb18030")
        p2 = self.dir / "bom.md"
        p2.write_bytes(b"\xef\xbb\xbf# hi\n")
        info2 = core.read_text_file(str(p2))
        self.assertEqual(info2["encoding"], "utf-8-sig")
        self.assertFalse(info2["content"].startswith("\ufeff"))

    def test_save_without_ext_appends_md(self):
        res = core.write_text_file(str(self.dir / "无后缀"), "hi")
        self.assertTrue(res["path"].endswith(".md"))

    def test_image_and_url_policies(self):
        png = self.dir / "a.png"
        png.write_bytes(b"\x89PNG\r\n\x1a\nfakebytes")
        uri = core.load_local_image_data_uri(str(self.dir / "doc.md"), "a.png")
        self.assertTrue(uri and uri.startswith("data:image/png;base64,"))
        svg = self.dir / "x.svg"
        svg.write_text("<svg/>", encoding="utf-8")
        self.assertIsNone(core.load_local_image_data_uri(str(self.dir / "doc.md"), "x.svg"))
        self.assertIsNone(core.load_local_image_data_uri(str(self.dir / "doc.md"), "https://evil.com/a.png"))
        self.assertTrue(core.is_safe_external_url("https://example.com/"))
        self.assertFalse(core.is_safe_external_url("javascript:alert(1)"))
        self.assertFalse(core.is_safe_external_url("file:///C:/Windows/System32/cmd.exe"))


class TestBigFileEngine(unittest.TestCase):
    def test_big_file_index_read_search_convert_export(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "big.log"
            line = ("普通日志 INFO 测试数据行 abcdefghijklmnop 1234567890\n" * 50).encode("utf-8")
            with open(p, "wb") as f:
                for _ in range(600):
                    f.write(line)
            special = "唯一特殊标记ZZZ99"
            with open(p, "ab") as f:
                f.write((special + "\n").encode("utf-8"))

            bf = largefile.BigFile(str(p))
            try:
                info = bf.info()
                self.assertEqual(info["total_lines"], 30001 + 1)
                pg = bf.read_page(5432, 3)
                self.assertEqual(len(pg["lines"]), 3)
                self.assertTrue(pg["lines"][0].startswith("普通日志 INFO"))
                tail = bf.read_page(30001, 2)
                self.assertIn(special, tail["lines"][0])

                t0 = time.time()
                r = bf.search(special)
                self.assertTrue(r["ok"] and r["total_found"] == 1)
                self.assertEqual(r["results"][0]["line"], 30001)
                self.assertLess(time.time() - t0, 15.0)

                r_case = bf.search("abc", case_sensitive=False, max_results=100)
                self.assertEqual(r_case["total_found"], 30000)
                self.assertTrue(r_case["has_more"])

                exp = Path(td) / "export_matches.txt"
                with open(exp, "wb") as ef:
                    r_exp = bf.search(special, export_fp=ef)
                self.assertEqual(r_exp["exported"], 1)
                self.assertIn("30001: " + special, exp.read_text("utf-8"))

                out_gbk = Path(td) / "out_gbk.txt"
                bf.convert_encoding_to(str(out_gbk), "gbk")
                self.assertIn(special, out_gbk.read_bytes().decode("gbk"))
            finally:
                bf.close()


class TestToolbox(unittest.TestCase):
    def test_json_all_actions(self):
        s = '{"name":"中文","list":[1,2,3]}'
        r = toolbox.json_action("format", s)
        self.assertTrue(r["ok"] and "中文" in r["result"])
        self.assertEqual(toolbox.json_action("minify", r["result"])["result"], s)
        bad = toolbox.json_action("format", '{\n  "a": 1,\n}')
        self.assertFalse(bad["ok"])
        self.assertTrue(2 <= bad["line"] <= 3 and bad["col"] > 0)
        self.assertIn("col", bad)
        esc = toolbox.json_action("escape", '第一行\n第二行 "引号"')["result"]
        self.assertTrue(esc.startswith('"') and "\\n" in esc)
        self.assertEqual(toolbox.json_action("unescape", esc)["result"], '第一行\n第二行 "引号"')
        self.assertTrue(toolbox.json_action("validate", s)["ok"])

    def test_xml_format_and_xxe_guard(self):
        r = toolbox.xml_action("format", "<root><a>1</a><b><c/></b></root>")
        self.assertTrue(r["ok"] and "<c/>" in r["result"])
        mini = toolbox.xml_action("minify", r["result"])
        self.assertTrue(mini["ok"] and "\n" not in mini["result"].strip())
        xxe = toolbox.xml_action("format", '<!DOCTYPE r [<!ENTITY e SYSTEM "file:///etc/passwd">]><r>&e;</r>')
        self.assertFalse(xxe["ok"] and "XXE" in xxe["error"])
        self.assertFalse(xxe["ok"])
        bad = toolbox.xml_action("format", "<a><b></a>")
        self.assertFalse(bad["ok"])
        self.assertIn("line", bad)

    def test_encoding_roundtrips(self):
        for act_e, act_d in (
            ("base64_encode", "base64_decode"),
            ("url_encode", "url_decode"),
            ("unicode_escape", "unicode_unescape"),
            ("html_escape", "html_unescape"),
        ):
            text = "中文 😀 & <tag> = 100%\n第二行"
            enc = toolbox.text_action(act_e, text)
            self.assertTrue(enc["ok"], (act_e, enc))
            dec = toolbox.text_action(act_d, enc["result"])
            self.assertTrue(dec["ok"], (act_d, dec))
            self.assertEqual(dec["result"], text, act_d)

    def test_extended_encoding_and_hashes(self):
        b64g = toolbox.text_action("base64_encode_gbk", "中文测试")["result"]
        self.assertEqual(toolbox.text_action("base64_decode_gbk", b64g)["result"], "中文测试")
        hx = toolbox.text_action("hex_encode", "中文A")["result"]
        self.assertEqual(toolbox.text_action("hex_decode", hx)["result"], "中文A")
        self.assertEqual(toolbox.text_action("hex_decode", "e4b8ad e69687")["result"], "中文")
        gbk_hx = "中文GBK".encode("gbk").hex(" ")
        self.assertEqual(toolbox.text_action("hex_decode", gbk_hx)["result"], "中文GBK")
        self.assertFalse(toolbox.text_action("hex_decode", "xyz")["ok"])
        self.assertEqual(toolbox.text_action("url_encode_plus", "a b中")["result"], "a+b%E4%B8%AD")
        self.assertEqual(toolbox.text_action("url_decode_plus", "a+b%E4%B8%AD")["result"], "a b中")
        self.assertEqual(toolbox.text_action("url_decode", "a+b%20c")["result"], "a+b c")
        self.assertEqual(len(toolbox.text_action("md5_hash", "abc")["result"]), 32)
        self.assertEqual(len(toolbox.text_action("sha256_hash", "abc")["result"]), 64)

    def test_charset_save_encodings_and_multitab_close(self):
        import tempfile
        from pathlib import Path
        import app
        with tempfile.TemporaryDirectory() as td:
            for enc in ("gbk", "gb2312", "gb18030", "utf-8-sig", "utf-16"):
                p = Path(td) / ("t_" + enc + ".txt")
                core.write_text_file(str(p), "中文ABC\n第二行", enc, "CRLF")
                back = core.read_text_file(str(p))
                self.assertIn("中文ABC", back["content"])
                self.assertEqual(back["newline"], "CRLF")
            api = app.JsApi(None)
            api.sync_tabs([
                {"key": "1", "path": None, "dirty": True, "content": "新文件内容", "encoding": "utf-8", "newline": "CRLF"},
                {"key": "2", "path": str(Path(td) / "existing.txt"), "dirty": True, "content": "改后的内容", "encoding": "gbk", "newline": "CRLF"},
                {"key": "3", "path": str(Path(td) / "clean.txt"), "dirty": False, "content": "", "encoding": "utf-8", "newline": "CRLF"},
            ])
            st = api.get_close_state()
            self.assertTrue(st["dirty"])
            self.assertEqual(st["dirty_count"], 2)
            self.assertEqual(st["untitled_count"], 1)
            r = api.save_tab_buffer(str(Path(td) / "existing.txt"), "改后的内容", "gbk", "CRLF")
            self.assertTrue(r["ok"])
            self.assertIn("改后的内容", (Path(td) / "existing.txt").read_bytes().decode("gbk"))

    def test_delimiter_control_chars_not_treated_as_binary(self):
        import tempfile
        from pathlib import Path
        # 构造 0x01 字段分隔 + 0x1E 记录分隔（控制字符占比 >10%）的老式分隔文本
        rows = []
        for i in range(300):
            rows.append(f"字段A{i}\x01字段B{i}\x01数值{i}\x01备注{i}\x1e".encode("utf-8"))
        raw = b"".join(rows)
        self.assertFalse(core.is_binary_sample(raw))
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "old_sep.dat"
            p.write_bytes(raw)
            info = core.read_text_file(str(p))
            self.assertIn("字段A0\x01字段B0", info["content"])
        # 真正的可执行文件头与高 NUL 二进制仍拒绝
        self.assertTrue(core.is_binary_sample(b"MZ" + b"\x90" * 5000))
        self.assertTrue(core.is_binary_sample(b"\x00" * 2000 + b"abc" * 100))
        self.assertTrue(core.is_binary_sample(bytes(range(256)) * 40))

    def test_untitled_path_never_falls_back_to_old_file(self):
        import tempfile
        from pathlib import Path
        import app
        with tempfile.TemporaryDirectory() as td:
            old_file = Path(td) / "existing.md"
            old_file.write_bytes(b"ORIGINAL_CONTENT")
            api = app.JsApi(None)
            # 先模拟在旧文件上编辑，再同步为未命名标签（path=None）
            api.sync_state(True, "旧文件内容", str(old_file), "utf-8", "CRLF")
            api.sync_state(True, "未命名标签的新内容", None, "utf-8", "CRLF")
            self.assertIsNone(api._current_path)
            # save(None) 绝不能写到任何已有文件
            r = api.save(None, "未命名内容覆盖尝试")
            self.assertFalse(r["ok"])
            self.assertTrue(r.get("need_save_as"))
            self.assertEqual(old_file.read_bytes(), b"ORIGINAL_CONTENT")
            # 草稿路径也不应带上旧文件路径
            old_draft = app.DRAFT_FILE
            tmp_draft = Path(td) / "draft.json"
            app.DRAFT_FILE = tmp_draft
            try:
                api.save_draft_now()
                d = api.get_draft()
                self.assertIsNotNone(d)
                self.assertIsNone(d["path"])
                self.assertEqual(d["content"], "未命名标签的新内容")
                # 当前标签干净（无 dirty）时不生成草稿
                tmp_draft.unlink()
                api.sync_state(False, "已保存干净内容", str(old_file), "utf-8", "CRLF")
                api._open_tabs = []
                api.save_draft_now()
                self.assertFalse(tmp_draft.exists())
            finally:
                app.DRAFT_FILE = old_draft

    def test_external_mtime_check_and_crash_snapshot(self):
        import tempfile
        from pathlib import Path
        import app
        with tempfile.TemporaryDirectory() as td:
            f = Path(td) / "w.md"
            f.write_text("原始", encoding="utf-8")
            api = app.JsApi(None)
            mt = f.stat().st_mtime
            self.assertFalse(api.check_external_change(str(f), mt)["changed"])
            import os
            os.utime(f, (mt + 10, mt + 10))
            chk = api.check_external_change(str(f), mt)
            self.assertTrue(chk["changed"] and not chk["missing"])
            f.unlink()
            self.assertTrue(api.check_external_change(str(f), mt)["missing"])

            old_snap = app.CRASH_SNAP_FILE
            tmp_snap = Path(td) / "snap.json"
            app.CRASH_SNAP_FILE = tmp_snap
            try:
                r = api.save_crash_snapshot([
                    {"path": None, "content": "未保存AAA", "encoding": "utf-8", "newline": "CRLF"},
                    {"path": "C:/x/b.md", "content": "未保存BBB", "encoding": "utf-8", "newline": "CRLF"},
                    {"path": None, "content": "", "encoding": "utf-8", "newline": "CRLF"},
                ])
                self.assertTrue(r["ok"] and r["count"] == 2)
                got = api.get_crash_snapshot()
                self.assertEqual(len(got["tabs"]), 2)
                self.assertIsNone(got["tabs"][0]["path"])
                api.clear_crash_snapshot()
                self.assertIsNone(api.get_crash_snapshot())
                self.assertFalse(tmp_snap.exists())
            finally:
                app.CRASH_SNAP_FILE = old_snap

    def test_every_frontend_rpc_method_in_backend_allowlist(self):
        """防遗漏回归：前端所有 api().xxx 调用必须已登记在 backend_server.ALLOWED_METHODS 或主进程本地处理。"""
        import re
        from pathlib import Path
        import backend_server
        src = (Path(__file__).resolve().parent.parent / "web" / "app.js").read_text("utf-8")
        called = set(re.findall(r"api\(\)\.([a-zA-Z0-9_]+)\s*\(", src))
        main_local = {
            "open_dialog", "save_as", "export_html", "browse_image",
            "big_export_search", "big_convert_encoding", "open_external",
            "create_desktop_shortcut", "open_data_folder", "pick_compare_file", "start_screenshot", "pick_data_folder",
        }
        main_src = (Path(__file__).resolve().parent.parent / "electron_app" / "main.js").read_text("utf-8")
        missing_local = [m for m in main_local if f"method === '{m}'" not in main_src]
        self.assertEqual(missing_local, [], f"主进程未实现声明为本地处理的方法：{missing_local}")
        blocked = [m for m in called if m not in backend_server.ALLOWED_METHODS and m not in main_local and not m.startswith("_")]
        self.assertEqual(blocked, [], f"前端调用了但未在后端 ALLOWED_METHODS 登记的方法：{blocked}")
        # 同步核验 Electron 主进程直接通过 callBackend('xxx') 调后端的方法也全部在白名单（曾漏 save_tab_buffer 导致保存退出被拒）
        main_calls = set(re.findall(r"callBackend\(\s*'([a-zA-Z0-9_]+)'", main_src))
        blocked_main = [m for m in main_calls if m not in backend_server.ALLOWED_METHODS]
        self.assertEqual(blocked_main, [], f"主进程 callBackend 调用了未在后端 ALLOWED_METHODS 登记的方法：{blocked_main}")



    def test_auto_backup_off_writes_zero_document_content(self):
        """隐私底线测试：关闭自动备份后，草稿/快照/恢复副本全部不写盘；关闭瞬间立即清除已有备份文件。"""
        import tempfile
        from pathlib import Path
        import app as app_mod

        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            orig = (app_mod.APP_DATA_DIR, app_mod.DRAFT_FILE, app_mod.CRASH_SNAP_FILE, app_mod.PREFS_FILE, app_mod.RECOVERY_FILE)
            try:
                app_mod.APP_DATA_DIR = d
                app_mod.DRAFT_FILE = d / "draft_backup.json"
                app_mod.CRASH_SNAP_FILE = d / "crash_snapshot.json"
                app_mod.PREFS_FILE = d / "preferences.json"
                app_mod.RECOVERY_FILE = d / "recovery_backup.json"
                api = app_mod.JsApi(None)

                # 默认开启时先产生草稿与恢复副本
                api.sync_state(True, "敏感内容ALPHA", None, "utf-8", "CRLF")
                api.save_draft_now()
                self.assertTrue(app_mod.DRAFT_FILE.exists())
                rb = api.save_recovery_backup([{"path": None, "content": "未保存秘密正文BETA"}])
                self.assertTrue(rb["ok"] and app_mod.RECOVERY_FILE.exists())
                self.assertIsNotNone(api.get_recovery_backup())

                # 关闭自动备份：已有备份文件立即被删除
                r = api.set_pref("auto_backup", False)
                self.assertTrue(r["ok"])
                self.assertFalse(app_mod.DRAFT_FILE.exists(), "关闭自动备份后残留旧草稿文件")
                self.assertFalse(app_mod.RECOVERY_FILE.exists(), "关闭自动备份后残留旧恢复副本")

                # 再触发各种备份接口：均不得写任何正文到磁盘
                api.save_draft_now()
                snap = api.save_crash_snapshot([{"content": "秘密正文GAMMA"}])
                self.assertTrue(snap.get("disabled"))
                rb2 = api.save_recovery_backup([{"content": "秘密正文DELTA"}])
                self.assertFalse(rb2["ok"])
                self.assertIsNone(api.get_draft())
                self.assertIsNone(api.get_crash_snapshot())
                self.assertIsNone(api.get_recovery_backup())
                self.assertFalse(app_mod.DRAFT_FILE.exists())
                self.assertFalse(app_mod.CRASH_SNAP_FILE.exists())
                self.assertFalse(app_mod.RECOVERY_FILE.exists())

                # 重新开启恢复副本读写正常
                api.set_pref("auto_backup", True)
                self.assertTrue(api.save_recovery_backup([{"content": "找回我"}])["ok"])
                self.assertEqual(api.get_recovery_backup()["tabs"][0]["content"], "找回我")
                api.clear_local_traces()
                self.assertIsNone(api.get_recovery_backup())
            finally:
                (app_mod.APP_DATA_DIR, app_mod.DRAFT_FILE, app_mod.CRASH_SNAP_FILE, app_mod.PREFS_FILE, app_mod.RECOVERY_FILE) = orig

    def test_read_for_compare_does_not_pollute_state(self):
        import tempfile
        from pathlib import Path
        import app as app_mod
        with tempfile.TemporaryDirectory() as td:
            fp = Path(td) / "side.json"
            fp.write_text('{"fromDisk": 1}', encoding="utf-8")
            api = app_mod.JsApi(None)
            api._current_path = "C:/untouched.md"
            r = api.read_for_compare(str(fp))
            self.assertTrue(r["ok"] and r["file"]["content"].strip() == '{"fromDisk": 1}')
            self.assertEqual(api._current_path, "C:/untouched.md")
            self.assertEqual(api.get_recent(), [])



    def test_hotkeys_and_welcome_pref_and_paste_image_security(self):
        import base64
        import io
        import tempfile
        from pathlib import Path
        from PIL import Image
        import app as app_mod

        with tempfile.TemporaryDirectory() as td:
            d = Path(td)
            orig = (app_mod.APP_DATA_DIR, app_mod.PREFS_FILE, app_mod.KEYBINDINGS_FILE)
            try:
                app_mod.APP_DATA_DIR = d
                app_mod.PREFS_FILE = d / "preferences.json"
                app_mod.KEYBINDINGS_FILE = d / "keybindings.json"
                api = app_mod.JsApi(None)

                self.assertFalse(api.get_prefs()["seenWelcome"])
                api.set_pref("seenWelcome", True)
                self.assertTrue(api.get_prefs()["seenWelcome"])

                bad = api.save_hotkeys({"file.save": "Ctrl+Shift+P", "badKey": 12345, "k" * 200: "Ctrl+X"})
                self.assertTrue(bad["ok"])
                hk = api.get_hotkeys()
                self.assertEqual(hk, {"file.save": "Ctrl+Shift+P"})

                buf = io.BytesIO()
                Image.new("RGBA", (40, 20), (30, 100, 200, 255)).save(buf, format="PNG")
                b64 = base64.b64encode(buf.getvalue()).decode("ascii")
                doc = d / "note.md"
                doc.write_text("# hi", encoding="utf-8")
                r1 = api.save_pasted_image(b64, str(doc))
                self.assertTrue(r1["ok"])
                self.assertTrue(r1["rel"].startswith("images/OnyxShot_"))
                self.assertTrue(Path(r1["path"]).is_file())
                self.assertTrue(r1["data_uri"].startswith("data:image/png;base64,"))
                r2 = api.save_pasted_image(base64.b64encode(b"MZ\x90\x00 executable fake").decode("ascii"), str(doc))
                self.assertFalse(r2["ok"])
            finally:
                app_mod.APP_DATA_DIR, app_mod.PREFS_FILE, app_mod.KEYBINDINGS_FILE = orig


    def test_inv_display_and_format_detail_options(self):
        import app as app_mod
        import toolbox as tb
        r = app_mod.JsApi(None).set_pref("inv_display", {"spaceTab": True, "newline": False, "nonPrint": True, "ctrlUnicode": False})
        self.assertTrue(r["ok"])
        self.assertEqual(r["prefs"]["inv_display"]["nonPrint"], True)
        self.assertEqual(r["prefs"]["inv_display"]["ctrlUnicode"], False)
        self.assertTrue(r["prefs"]["invisible"])
        # 只更新部分键时不覆盖其它已勾选项
        r2 = app_mod.JsApi(None).set_pref("inv_display", {"spaceTab": False})
        self.assertEqual(r2["prefs"]["inv_display"]["nonPrint"], True)
        self.assertFalse(r2["prefs"]["inv_display"]["spaceTab"])
        self.assertTrue(r2["prefs"]["invisible"])
        self.assertFalse(app_mod.JsApi(None).set_pref("inv_display", {"bad_key": True})["ok"])

        j4 = tb.json_action("format", '{"b":1,"a":{"c":2}}', indent=4, sort_keys=True)
        self.assertTrue(j4["ok"] and j4["result"].index('"a"') < j4["result"].index('"b"') and '    "c": 2' in j4["result"])
        jt = tb.json_action("format", '{"a":1}', indent="\t")
        self.assertTrue(jt["ok"] and '\t"a": 1' in jt["result"])
        x4 = tb.xml_action("format", "<root><a>1</a><b><c/></b></root>", indent="    ")
        self.assertTrue(x4["ok"] and '    <a>1</a>' in x4["result"] and '        <c/>' in x4["result"])

    def test_change_data_dir_migration_pointer_and_restore_default(self):
        import json as js
        import os
        from pathlib import Path
        import app as app_mod

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            dir_a = root / "dirA"
            dir_b = root / "dirB"
            dir_def = root / "appdir" / "OnyxData"
            bf = root / "OnyxData.location.json"
            for d in (dir_a, dir_def):
                d.mkdir(parents=True, exist_ok=True)
            old_globals_dir = app_mod.APP_DATA_DIR
            old_env = {k: os.environ.get(k) for k in ("ONYX_APP_DIR", "ONYX_BOOTSTRAP_FILE")}
            old_state_env = app_mod._state_env
            old_warn = app_mod.DATA_DIR_WARNING
            try:
                os.environ["ONYX_APP_DIR"] = str(root / "appdir")
                os.environ["ONYX_BOOTSTRAP_FILE"] = str(bf)
                app_mod._state_env = None  # 模拟正常便携启动（非测试固定目录）
                app_mod.DATA_DIR_WARNING = None
                app_mod._apply_data_dir(dir_a)
                api = app_mod.JsApi(None)
                api.set_pref("theme", "dark")
                api.save_hotkeys({"shot.region": "Ctrl+Alt+Z"})
                (dir_a / "recent_files.json").write_text('["D:\\\\a.md"]', encoding="utf-8")

                # 1) 拒绝父子嵌套目录
                nested = api.change_data_dir(str(dir_a / "sub"), True)
                self.assertFalse(nested["ok"])

                # 2) 迁移并切换到 B：文件复制到 B，指针记录 B，原目录 A 保留备份
                r = api.change_data_dir(str(dir_b), True)
                self.assertTrue(r["ok"], r)
                self.assertEqual(app_mod.APP_DATA_DIR.resolve(), dir_b.resolve())
                self.assertTrue((dir_b / "preferences.json").is_file())
                self.assertTrue((dir_b / "keybindings.json").is_file())
                self.assertTrue((dir_a / "preferences.json").is_file(), "原目录应保留备份不自动删除")
                ptr = js.loads(bf.read_text("utf-8"))
                self.assertEqual(Path(ptr["data_dir"]).resolve(), dir_b.resolve())
                self.assertEqual(api.get_hotkeys(), {"shot.region": "Ctrl+Alt+Z"})
                api.set_pref("theme", "light")
                self.assertTrue((dir_b / "preferences.json").read_text("utf-8").find("light") >= 0)
                self.assertIn("dark", (dir_a / "preferences.json").read_text("utf-8"))

                # 3) 模拟重启：_resolve_initial_data_dir 通过指针文件找到 B
                resumed, warn = app_mod._resolve_initial_data_dir()
                self.assertIsNone(warn)
                self.assertEqual(resumed.resolve(), dir_b.resolve())

                # 4) 指针指向不可用的盘符目录时安全回退默认目录并给出警告，不崩溃
                js_ptr = js.loads(bf.read_text("utf-8"))
                if not Path("Z:/").exists():
                    bf.write_text(js.dumps({"data_dir": "Z:/nonexistent_onyx_test_dir"}), encoding="utf-8")
                    fb_dir, fb_warn = app_mod._resolve_initial_data_dir()
                    self.assertEqual(fb_dir.resolve(), dir_def.resolve())
                    self.assertIsNotNone(fb_warn)
                    bf.write_text(js.dumps(js_ptr), encoding="utf-8")

                # 5) 恢复默认目录：复制数据回去并删除位置指针文件
                r_def = api.change_data_dir(str(dir_def), True)
                self.assertTrue(r_def["ok"])
                self.assertEqual(app_mod.APP_DATA_DIR.resolve(), dir_def.resolve())
                self.assertFalse(bf.exists(), "恢复默认目录后不应残留位置指针文件")
            finally:
                app_mod._apply_data_dir(old_globals_dir)
                app_mod._state_env = old_state_env
                app_mod.DATA_DIR_WARNING = old_warn
                for k, v in old_env.items():
                    if v is None:
                        os.environ.pop(k, None)
                    else:
                        os.environ[k] = v



class TestBatch6SecurityAndResilience(unittest.TestCase):
    def setUp(self):
        import app as app_mod
        self.app_mod = app_mod
        self.tmpdir = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmpdir.name)
        self._apis = []
        self._orig_jsapi_init = app_mod.JsApi.__init__
        outer_self = self

        def _track_init(api_self, *a, **kw):
            outer_self._orig_jsapi_init(api_self, *a, **kw)
            outer_self._apis.append(api_self)

        app_mod.JsApi.__init__ = _track_init

    def tearDown(self):
        import time as _t
        self.app_mod.JsApi.__init__ = self._orig_jsapi_init
        for api in self._apis:
            try:
                api._shutdown_search_workers()
                api._close_all_big()
            except Exception:
                pass
        # 给 OS 毫秒级释放文件句柄后重试清理临时目录
        for _ in range(10):
            try:
                self.tmpdir.cleanup()
                break
            except PermissionError:
                _t.sleep(0.15)
        else:
            self.tmpdir.cleanup()

    def test_windows_dangerous_paths_rejected(self):
        bad = [
            r"\\evil.com\share\a.txt",
            "//evil.com/share/a.txt",
            str(self.dir / "CON.md"),
            str(self.dir / "nul.txt"),
            str(self.dir / "COM1.log"),
            str(self.dir / "LPT9.txt"),
            str(self.dir / "evil.txt:hidden"),
            str(self.dir / "a.txt") + ":",
            str(self.dir / "evil.exe.") ,
            str(self.dir / "evil.exe ") ,
            str(self.dir / "a<b.md"),
            str(self.dir / "a>b.md"),
            str(self.dir / "a|b.md"),
            str(self.dir / "a?b.md"),
            "https://example.com/a.txt",
        ]
        for bp in bad:
            with self.assertRaises(core.CoreError, msg=bp):
                core._check_path_str(bp)
            with self.assertRaises(core.CoreError, msg=bp):
                core.write_text_file(bp, "hello")
        # 正常中文与特殊字符文件名仍可正常写入
        ok = core.write_text_file(str(self.dir / "正常 文件-测试(1).md"), "你好世界")
        self.assertTrue(Path(ok["path"]).is_file())

    def test_unc_image_and_link_blocked(self):
        doc = self.dir / "a.md"
        doc.write_text("x", encoding="utf-8")
        self.assertIsNone(core.load_local_image_data_uri(str(doc), r"\\evil.com\share\p.png"))
        self.assertIsNone(core.load_local_image_data_uri(str(doc), "//evil.com/share/p.png"))
        self.assertIsNone(core.load_local_image_data_uri(str(doc), "file://evil.com/share/p.png"))
        self.assertIsNone(core.load_local_image_data_uri(str(doc), "data:image/svg+xml;base64,PHN2Zz4="))  # SVG 脚本矢量图拒绝
        with self.assertRaises(core.CoreError):
            core.resolve_local_md_link(str(doc), r"\\evil.com\share\secret.txt")
        with self.assertRaises(core.CoreError):
            core.resolve_local_md_link(str(doc), "file://evil.com/share/secret.txt")

    def test_external_url_strict_validation(self):
        self.assertTrue(core.is_safe_external_url("https://example.com/path?q=1#top"))
        for bad in [
            "https://example.com@evil.com/x",
            "https://user:pw@example.com",
            " https://example.com",
            r"https://example.com/a\evil",
            "javascript:alert(1)",
            "file:///C:/Windows/win.ini",
            r"https://example.com\@evil.com",
            "http:\\example.com",
            "https://",
        ]:
            self.assertFalse(core.is_safe_external_url(bad), bad)

    def test_json_and_xml_deep_nesting_graceful_error(self):
        deep_json = "[" * 5000 + "1" + "]" * 5000
        rj = toolbox.json_action("format", deep_json)
        self.assertFalse(rj["ok"])
        self.assertIn("嵌套", rj["error"])
        deep_xml = "<a>" * 3000 + "x" + "</a>" * 3000
        rx = toolbox.xml_action("format", deep_xml)
        self.assertFalse(rx["ok"])
        # XXE / DTD 注入拦截
        xxe = '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///C:/Windows/win.ini">]><foo>&xxe;</foo>'
        rxxe = toolbox.xml_action("format", xxe)
        self.assertFalse(rxxe["ok"])
        self.assertIn("安全策略拦截", rxxe["error"])

    def test_prefs_uizoom_and_outline_width_validation(self):
        api = self.app_mod.JsApi(None)
        self.assertTrue(api.set_pref("uiZoom", 1.25)["ok"])
        self.assertEqual(api.get_prefs()["uiZoom"], 1.25)
        self.assertFalse(api.set_pref("uiZoom", 3.0)["ok"])
        self.assertFalse(api.set_pref("uiZoom", True)["ok"])
        self.assertTrue(api.set_pref("outlineWidth", 300)["ok"])
        self.assertEqual(api.get_prefs()["outlineWidth"], 300)
        self.assertFalse(api.set_pref("outlineWidth", 999)["ok"])

    def test_data_dir_unc_system_dir_and_rollback_pointer(self):
        api = self.app_mod.JsApi(None)
        old_dir = self.app_mod.APP_DATA_DIR
        old_bf = self.app_mod._bootstrap_file()
        old_bf_content = old_bf.read_bytes() if old_bf.exists() else None
        try:
            r_unc = api.change_data_dir(r"\\evil.com\share\dir", True)
            self.assertFalse(r_unc["ok"])
            r_sys = api.change_data_dir(str(Path(os.environ.get("SystemRoot", "C:\\Windows")) / "OnyxTest"), True)
            self.assertFalse(r_sys["ok"])
            # 模拟迁移目标写入失败（指向一个同名普通文件而非目录），验证原位置指针原样保留
            blocker = self.dir / "blocker_file"
            blocker.write_bytes(b"not a dir")
            r_fail = api.change_data_dir(str(blocker), True)
            self.assertFalse(r_fail["ok"])
            if old_bf_content is not None:
                self.assertTrue(old_bf.exists())
                self.assertEqual(old_bf.read_bytes(), old_bf_content)
            else:
                self.assertFalse(old_bf.exists())
            self.assertEqual(self.app_mod.APP_DATA_DIR, old_dir)
        finally:
            self.app_mod._apply_data_dir(old_dir)

    def test_big_search_isolated_worker_timeout_cancel_and_no_oom(self):
        # 造 9MB 大文件，其中含超长 2MB 连续 a 的灾难回溯测试行
        big = self.dir / "big_re dos.txt".replace(" ", "")
        part = ("普通日志行 alpha beta gamma\n" * 3000).encode("utf-8")
        payload = bytearray()
        while len(payload) < 9 * 1024 * 1024:
            payload.extend(part)
        payload.extend(b"a" * 30000 + b"b\n")  # 触发 (a+)+$ 指数级回溯
        big.write_bytes(bytes(payload))

        api = self.app_mod.JsApi(None)
        r_open = api.open_path(str(big))
        self.assertTrue(r_open["ok"] and r_open["mode"] == "big")
        sid = r_open["big"]["session_id"]

        # 正常搜索在隔离子进程中完成并返回精确行号
        r_norm = api.big_search(sid, "普通日志行", False, True, 50)
        self.assertTrue(r_norm["ok"], r_norm)
        self.assertGreater(r_norm["total_found"], 100)
        self.assertGreaterEqual(r_norm["results"][0]["line"], 1)

        # 灾难正则超时强杀：主后端翻页在搜索前后均立即可用，绝不占锁卡死
        t0 = time.time()
        r_to = api._run_isolated_search(sid, r"(a+)+$", True, True, 50, timeout=3)
        dt = time.time() - t0
        self.assertLess(dt, 12, f"超时强杀未及时返回: {dt}s")
        if not r_to.get("ok"):
            self.assertIn("超时", r_to["error"])
        t1 = time.time()
        pg = api.big_page(sid, 1, 10)
        self.assertTrue(pg["ok"] and time.time() - t1 < 1.5, "灾难正则后翻页应保持即时响应")

        # 后台发起慢搜索后立即取消：取消接口快速返回且进程被杀干净
        import threading
        out_holder = {}
        th = threading.Thread(target=lambda: out_holder.setdefault("r", api._run_isolated_search(sid, r"(a+)+$", True, True, 50, timeout=30)), daemon=True)
        th.start()
        time.sleep(1.2)
        tc0 = time.time()
        api.big_cancel_search(sid)
        th.join(timeout=8)
        self.assertFalse(th.is_alive(), "取消后搜索线程应立即结束")
        self.assertLess(time.time() - tc0, 3.0, "取消强杀过程本身耗时不应过长")
        self.assertTrue(out_holder.get("r", {}).get("ok") or out_holder.get("r", {}).get("canceled") or "中断" in str(out_holder.get("r", {}).get("error", "")))

        # 无换行巨行流式扫描内存恒定测试（构造 24MB 无换行单行 + 结尾标记行，tracemalloc 峰值远低于原文大小）
        import tracemalloc
        giant = self.dir / "giant_line.log"
        giant.write_bytes(b"z" * (24 * 1024 * 1024) + b"\nTAIL_MARKER_LINE\n")
        bf_g = largefile.BigFile(str(giant))
        try:
            tracemalloc.start()
            lines = list(bf_g._iter_lines())
            _, peak24 = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            self.assertEqual(len(lines), 2, "24MB 无换行超长行后应仍有第 2 行且行号精确")
            self.assertEqual(lines[1][0], 2)
            self.assertEqual(lines[1][1].decode("utf-8"), "TAIL_MARKER_LINE")
        finally:
            tracemalloc.stop()
            bf_g.close()
        giant12 = self.dir / "giant12.log"
        giant12.write_bytes(b"z" * (12 * 1024 * 1024) + b"\nTAIL_MARKER_LINE\n")
        bf12 = largefile.BigFile(str(giant12))
        try:
            tracemalloc.start()
            lines12 = list(bf12._iter_lines())
            _, peak12 = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            self.assertEqual(len(lines12), 2)
        finally:
            tracemalloc.stop()
            bf12.close()
        self.assertLess(abs(peak24 - peak12), 3 * 1024 * 1024, f"扫描峰值随文件长度增长异常：peak12={peak12}, peak24={peak24}")
        self.assertLess(peak24, 24 * 1024 * 1024)
        api.close_big(sid)

    def test_backend_server_malformed_requests_always_answered(self):
        import json as js, subprocess
        env = dict(os.environ)
        for k in ("PYTHONPATH", "PYTHONHOME", "ELECTRON_RUN_AS_NODE"):
            env.pop(k, None)
        env["MOJIAN_STATE_DIR"] = str(self.dir / "srv_state")
        cmd = [sys.executable, "-u", str(Path(__file__).resolve().parents[1] / "backend_server.py")]
        reqs = b"\n".join([
            b'{"id":"r1","method":[1,2],"args":[]}',
            b'{"id":"r2","method":{"x":1},"args":[]}',
            b'{"id":"r3","method":"open_path","args":"notalist"}',
            b'{"id":"r4","method":"__init__","args":[]}',
            b'{"id":"r5","method":"save","args":[1]}',
            b'{"id":"r6","method":"get_prefs","args":[]}',
        ]) + b"\n"
        p = subprocess.run(cmd, input=reqs, capture_output=True, timeout=20, env=env)
        self.assertEqual(p.returncode, 0, p.stderr.decode("utf-8", "ignore")[:500])
        msgs = [js.loads(ln) for ln in p.stdout.decode("utf-8").splitlines() if ln.strip()]
        by_id = {m.get("id"): m for m in msgs if isinstance(m, dict) and "id" in m}
        for rid in ("r1", "r2", "r3", "r4", "r5", "r6"):
            self.assertIn(rid, by_id, f"请求 {rid} 必须收到响应，绝不挂起: {msgs}")
        self.assertFalse(by_id["r1"]["ok"])
        self.assertFalse(by_id["r4"]["ok"])  # 非白名单双下划线内部属性不可调用
        self.assertTrue(by_id["r6"]["ok"])

    def test_local_image_data_uri_windows_absolute_paths(self):
        import base64 as _b64
        core = self.app_mod.core if hasattr(self.app_mod, "core") else __import__("core")
        # 1x1 红色 PNG
        png_bytes = _b64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=")
        td = Path(tempfile.mkdtemp(prefix="onyx_img_unit_"))
        try:
            img = td / "绝对路径图片_测试.png"
            img.write_bytes(png_bytes)
            p_fwd = str(img).replace("\\", "/")
            p_bs = str(img)
            for src in (p_fwd, p_bs, "file:///" + p_fwd):
                uri = core.load_local_image_data_uri("", src)
                self.assertTrue(bool(uri and uri.startswith("data:image/png;base64,")), f"本地图片应加载成功: {src}")
            # 非图片扩展、不存在文件仍拒绝
            self.assertIsNone(core.load_local_image_data_uri("", str(td).replace("\\", "/") + "/missing.png"))
            bad_ext = td / "x.exe"
            bad_ext.write_bytes(b"MZ")
            self.assertIsNone(core.load_local_image_data_uri("", str(bad_ext).replace("\\", "/")))
        finally:
            shutil.rmtree(td, ignore_errors=True)

    def test_launcher_validation_blocks_backend_and_temp_paths(self):
        api = self.app_mod.JsApi(None, launcher_exe=r"C:\nonexistent\mojian_backend.exe")
        self.assertIsNone(api._valid_launcher())
        self.assertFalse(api.set_context_menu(True)["ok"])
        api2 = self.app_mod.JsApi(None, launcher_exe=sys.executable)  # python.exe 文件名虽非 electron，但测试禁止非法不存在路径场景已测；验证真实存在 exe 时返回命令格式
        cmd_ok = api2._valid_launcher()
        if cmd_ok:
            self.assertTrue(api2.command_str().endswith('"%1"'))


if __name__ == "__main__":
    unittest.main(verbosity=2)
