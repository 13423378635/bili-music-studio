# BiliMusic Studio

一个 Python 写的 B 站音乐下载 / 播放器：搜索或粘贴链接即可自动获取视频，导出 **MP3** 与 **MP4**，音频可配可视化画面，播放时显示同步歌词。同一套后端同时提供**电脑版**（独立窗口）和**网页版 / 手机版**（局域网浏览器）。

> 仅用于对自己有权保存的内容做个人存档与收听，请勿搬运、传播或商用；转码不会提升源音轨音质。

## ☁️ 固定域名（电脑关机也能用）

**https://13423378635.github.io/bili-music-studio/**

打开这个域名会**自动识别设备**：手机 / 平板进入触摸大按钮的手机版窗口，电脑进入宽屏多栏的电脑版窗口（`?v=m` / `?v=d` 可强制），手机浏览器「添加到主屏幕」后可像 App 一样打开（PWA）。

- 页面、音乐、封面、歌词全部托管在 GitHub Pages，**电脑关机、服务掉线都不影响**。
- 播放、同步歌词、实时频谱、随机 / 循环、曲库搜索都在云端页面里完成。
- 在「发现」输入歌名 / BV 号 / B 站链接提交下载任务，由 **GitHub Actions（`.github/workflows/cloud.yml`）** 在云端解析、下载、转码并回写 `docs/cloud/`，约 1–3 分钟后曲库自动刷新。
  - 提交方式一：打开 GitHub 确认页点一下「Submit new issue」（无需任何配置）。
  - 提交方式二：在「设置」里填入自己的 GitHub 令牌（仅存本机浏览器），即可在本页一键触发。
- 云端下载的清晰度默认 480P / 192k，单次最多 3 条，避免跑满免费额度。境外 runner 抓 B 站网页会被 412 拦截，因此 `scripts/cloud_download.py` 走官方 `playurl` 接口取 DASH 流 + 多 CDN 镜像/Range 重试，实测可完成 MP3 / MP4 下载并自动发布。
- 本机已有的曲库可用 `python scripts/sync_cloud_library.py` 同步上云，或直接双击 **`推送到GitHub.bat`** 一键完成「源码 + 本机曲库 + 媒体」同步（自动改成 ASCII 安全文件名并生成 `docs/cloud/library.json`）。

## 💾 存云端 还是 存本地？两个方向都支持

| 从哪操作 | 存到云端曲库（关机可用） | 存到本机 / 当前设备 |
|---|---|---|
| 固定域名网页 | 「发现」选 **☁️ 存到云端曲库** | 「发现」选 **💾 下载到本机**；曲库每首右侧 `⬇`、播放页「下载本曲」、曲库页「下载当前列表」 |
| 电脑版 / 手机版（本机服务） | 勾选 **☁️ 同时存云端**，本地下载时自动调用 `/api/cloud-submit` 触发 Actions | 默认行为，文件直接落在 `music/` 硬盘目录 |

**「下载到本机」的两条路径**（页面自动判断，无需手动选）：
1. 家里电脑开着且运行了 BiliMusic Studio：在「设置 → 本机服务」填地址（默认 `http://127.0.0.1:8777`，同一 WiFi 可填局域网 IP），探测在线后直接调本机 `/api/resolve` + `/api/download`，文件存进电脑硬盘。
2. 电脑关机 / 用手机：先由云端 Actions 下载，页面轮询到曲库新增后**自动把 MP3/MP4/歌词保存到当前设备的下载目录**（待取任务会显示在「任务」页）。

浏览器从 https 页面直连 `http://127.0.0.1` 可能被混合内容策略拦截；遇到这种情况会自动降级为第 2 条路径，不影响使用。

## 快速开始

### 方式一：EXE（最省事，不用装 Python）
到 Releases 下载 `BiliMusicStudio.exe`，双击即可：自动启动服务、弹出独立桌面窗口，并允许同一 WiFi 的手机访问。

### 方式二：源码运行
```bash
pip install -r requirements.txt
python app.py --lan          # 网页版 / 手机版
python app.py --desktop      # 电脑版独立窗口
```
Windows 也可双击 `启动.bat` 按菜单选择，或直接双击 `电脑版.bat` / `网页版.bat`。

### 手机访问
服务启动后控制台会打印「手机入口」，一般是 `http://<电脑局域网IP>:8777/m`。
电脑端「设置 / 说明」页有二维码可扫；`/m` 强制手机版，根路径按浏览器 UA 自动分流，`?view=desktop` 强制电脑版。手机与电脑需在同一 WiFi，且防火墙允许 8777 端口。

## 功能

| 功能 | 说明 |
|---|---|
| 自动获取 | 关键词搜索、BV 号、完整链接、App 分享文本；多 P / 合集 / 收藏夹 / UP 主列表自动展开 |
| 导出 | MP3（带 ID3 标签与封面）、MP4（H.264，可选 1080 / 720 / 480）；单条或批量、任务进度 |
| 音频配画面 | MP3 + 封面 + 动态波形合成 MP4；播放器内也有实时频谱；同名 MP4 可一键切「看视频」 |
| 歌词 | 本地 `.lrc` → B 站 CC 字幕 → 免费歌词库（lrclib），同步高亮滚动，点歌词行跳转 |
| 播放器 | 曲库、进度拖动、音量、随机 / 循环、封面代理、Range 分片（206） |

清晰度、码率、并发数、自动歌词、自动配画面、保存目录都在设置页可调。

## 目录结构

```
core.py            解析 / 下载 / 歌词 / 可视化 / 任务队列 / 曲库
app.py             标准库 HTTP 服务、REST API、Range 媒体流、UA 分流
exe_main.py        EXE 入口（无控制台、自动开窗、防重复实例）
web/               电脑版与手机版单页界面（本机服务）
docs/              固定域名云端站点：设备分流入口、双布局应用、PWA、cloud/ 曲库
scripts/           本机保活、云端曲库同步与部署脚本
.github/workflows/ GitHub Actions：构建 EXE + 云端下载 + 定时保活心跳
```

成品保存在同目录 `music/`（`mp3/`、`mp4/`、`covers/`），配置写在 `config.json`。

## 打包 EXE

双击 `打包EXE.bat`，或手动：
```bash
python -m PyInstaller BiliMusicStudio.spec
```
GitHub Actions 的「构建 Windows EXE」工作流会在 push 到 main 时自动打包并上传 artifact；打 `v*` 标签会自动发布到 Releases。

## 长期保活

- **本机**：双击 `安装保活.bat`，注册两个 Windows 计划任务——登录自启 + 每 5 分钟健康检查，服务掉线自动重启。日志在 `BiliMusic.keepalive.log`。
- **云端**：`保活心跳` 工作流每 3 天做一次编译自检并写回 `STATUS.md`，避免仓库因长期无活动被 GitHub 停用定时任务。

## 部署到 GitHub

```bash
set GITHUB_TOKEN=你的_PAT
python scripts/deploy_github.py
```
脚本通过 `api.github.com` 创建仓库并上传源码（不需要 github.com 网页或 git 协议，适合受限网络），也可用 `git remote add origin ... && git push -u origin main` 常规推送。

创建 PAT 时勾选 `repo` 权限；令牌只在本机使用，切勿写进代码或提交。
