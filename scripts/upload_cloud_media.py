#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 docs/cloud/ 下的音乐 / 封面 / 歌词通过 GitHub Contents API 上传到仓库。

GitHub Pages 直接发布 main 分支的 /docs，因此上传完成 = 固定域名上能播。
与 deploy_github.py 一样只走 api.github.com，不需要 git 协议。
"""
from __future__ import annotations

import base64
import glob
import hashlib
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(ROOT, "docs")
CLOUD = os.path.join(DOCS, "cloud")
API = "https://api.github.com"
OWNER, REPO = "13423378635", "bili-music-studio"


def token() -> str:
    for k in ("GITHUB_TOKEN", "GH_TOKEN"):
        if os.environ.get(k):
            return os.environ[k].strip()
    f = os.path.join(os.path.expanduser("~"), ".bili-music-github-token")
    return open(f, encoding="utf-8").read().strip() if os.path.isfile(f) else ""


TOK = token()
HEADERS = {"Authorization": "Bearer " + TOK, "Accept": "application/vnd.github+json",
           "User-Agent": "BiliMusicStudio-Cloud/1.0", "Content-Type": "application/json",
           "X-GitHub-Api-Version": "2022-11-28"}


def req(method, path, payload=None, timeout=240):
    data = json.dumps(payload).encode() if payload is not None else None
    r = urllib.request.Request(API + path, data=data, method=method, headers=HEADERS)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            body = resp.read()
            return resp.status, (json.loads(body) if body else {})
    except urllib.error.HTTPError as e:
        b = e.read()
        try:
            return e.code, json.loads(b)
        except Exception:
            return e.code, b.decode("utf-8", "replace")
    except Exception as e:
        return 0, str(e)


def git_sha(data: bytes) -> str:
    h = hashlib.sha1()
    h.update(b"blob " + str(len(data)).encode() + b"\0")
    h.update(data)
    return h.hexdigest()


def main() -> int:
    if not TOK:
        print("缺少 GitHub 令牌")
        return 2
    # --pull：先把云端最新的 library.json 拉回本机，避免本机同步覆盖云端新增的歌
    if "--pull" in sys.argv:
        code, cur = req("GET", "/repos/%s/%s/contents/docs/cloud/library.json" % (OWNER, REPO))
        if code == 200 and isinstance(cur, dict) and cur.get("content"):
            data = json.dumps(json.loads(base64.b64decode(cur["content"])),
                              ensure_ascii=False, indent=1).encode("utf-8")
            open(LIB, "wb").write(data)
            print("已拉取云端曲库索引：", len(json.loads(data)["items"]), "条")
        else:
            print("云端暂无曲库索引，跳过拉取")
        if "--only" in sys.argv:
            return 0
    files = sorted(glob.glob(os.path.join(CLOUD, "**", "*"), recursive=True))
    files = [p for p in files if os.path.isfile(p)]
    ok = skip = fail = 0
    for p in files:
        rel = os.path.relpath(p, ROOT).replace("\\", "/")
        size = os.path.getsize(p)
        data = open(p, "rb").read()
        path = "/repos/%s/%s/contents/%s" % (OWNER, REPO, urllib.parse.quote(rel, safe="/"))
        code, cur = req("GET", path)
        if code == 200 and isinstance(cur, dict) and cur.get("sha") == git_sha(data):
            skip += 1
            print("  =", rel)
            continue
        payload = {"message": "cloud: " + rel, "content": base64.b64encode(data).decode("ascii")}
        if code == 200 and isinstance(cur, dict):
            payload["sha"] = cur["sha"]
        code, res = req("PUT", path, payload)
        if code in (200, 201):
            ok += 1
            print("  ✓", rel, "%.1f MB" % (size / 1048576))
        else:
            fail += 1
            msg = res.get("message") if isinstance(res, dict) else res
            print("  ✗", rel, code, msg)
    print("\n云端媒体：上传 %d，未变化 %d，失败 %d" % (ok, skip, fail))
    return 0 if fail == 0 else 5


if __name__ == "__main__":
    sys.exit(main())
