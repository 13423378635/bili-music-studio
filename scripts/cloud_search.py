#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""云端搜索：在 GitHub Actions 上解析 B 站关键词 / 链接，结果写成 JSON 供网页勾选。

环境变量：
  CLOUD_QUERY  搜索词 / BV 号 / 链接
  CLOUD_TOKEN  本次任务 id（网页生成，用来定位结果文件）
输出：docs/cloud/search/<token>.json
"""
from __future__ import annotations

import datetime
import json
import os
import re
import sys
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import core  # noqa: E402

OUT_DIR = os.path.join(ROOT, "docs", "cloud", "search")
os.makedirs(OUT_DIR, exist_ok=True)


def log(*a):
    print("[cloud-search]", *a, flush=True)


def slim(items: list) -> list:
    """只保留网页需要展示 / 提交下载用的字段，避免把大 JSON 推上 Pages。"""
    out = []
    for it in items[:30]:
        if not isinstance(it, dict):
            continue
        bvid = it.get("bvid") or ""
        if not bvid:
            m = core.BV_RE.search(str(it.get("url") or ""))
            bvid = m.group(0) if m else ""
        if not bvid and not it.get("url"):
            continue
        out.append({
            "bvid": bvid,
            "title": str(it.get("title") or ""),
            "author": str(it.get("author") or ""),
            "cover": str(it.get("cover") or ""),
            "url": str(it.get("url") or ("https://www.bilibili.com/video/" + bvid if bvid else "")),
            "duration": int(it.get("duration") or 0),
            "duration_text": str(it.get("duration_text") or ""),
            "page": int(it.get("page") or 0),
        })
    return out


def main() -> int:
    query = (os.environ.get("CLOUD_QUERY") or "").strip()
    token = re.sub(r"[^A-Za-z0-9_-]", "", os.environ.get("CLOUD_TOKEN") or "")[:64] or "latest"
    payload = {"query": query, "token": token,
               "updated": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
               "items": [], "error": ""}
    if query:
        try:
            items = core.resolve(query)
            if not items and not core.BV_RE.search(query) and "bilibili.com" not in query and "b23.tv" not in query:
                items = core.search(query, 30)
            payload["items"] = slim(items)
            log("解析到", len(payload["items"]), "条")
        except Exception as e:
            payload["error"] = str(e)[:200]
            log("解析失败:", e)
            traceback.print_exc()
    path = os.path.join(OUT_DIR, token + ".json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    log("已写入", os.path.relpath(path, ROOT), os.path.getsize(path), "字节")
    return 0 if payload["items"] or not query else 1


if __name__ == "__main__":
    sys.exit(main())
