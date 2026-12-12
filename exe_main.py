#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""BiliMusic Studio EXE 入口：双击即用，无控制台、自动开窗口、自动允许手机访问。"""
from __future__ import annotations

import json
import os
import sys
import traceback
import urllib.request

BASE = os.path.dirname(os.path.abspath(sys.executable)) if getattr(sys, "frozen", False) \
    else os.path.dirname(os.path.abspath(__file__))
LOG = os.path.join(BASE, "BiliMusic.log")

try:
    _log = open(LOG, "a", encoding="utf-8", errors="replace")
    sys.stdout = sys.stderr = _log
except Exception:
    _log = None


def message(title: str, text: str):
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(0, text, title, 0x40)
    except Exception:
        pass


def running_port(port: int) -> bool:
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/api/ping" % port, timeout=1.5) as r:
            return bool(json.loads(r.read().decode("utf-8", "replace")).get("ok"))
    except Exception:
        return False


def main():
    print("\n" + "=" * 50)
    print("BiliMusic Studio EXE 启动")
    print("=" * 50)
    if running_port(8777):
        import app
        url = "http://127.0.0.1:8777/"
        print("已有实例在运行，直接打开窗口：", url)
        app.open_desktop(url)
        return
    # 无控制台时给默认参数：独立窗口 + 局域网（手机可访问）
    sys.argv = [sys.argv[0], "--desktop", "--lan", "--port", "8777"]
    import app
    app.main()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        if _log:
            _log.flush()
        message("BiliMusic Studio 启动失败", "出错了，详情见同目录的 BiliMusic.log")
        sys.exit(1)
