# BiliMusic Studio

一个 Python 写的 B 站音乐下载 / 播放器：搜索或粘贴链接即可自动获取视频，导出 **MP3** 与 **MP4**，音频可配可视化画面，播放时显示同步歌词。同一套后端同时提供**电脑版**（独立窗口）和**网页版 / 手机版**（局域网浏览器）。

> 仅用于对自己有权保存的内容做个人存档与收听，请勿搬运、传播或商用；转码不会提升源音轨音质。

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
web/               电脑版与手机版单页界面
scripts/           本机保活与部署脚本
.github/workflows/ GitHub Actions：构建 EXE + 定时保活心跳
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
