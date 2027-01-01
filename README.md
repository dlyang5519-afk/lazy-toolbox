# 懒人工具箱（Lazy Toolbox）

Windows 11 + 安卓跨端本地效率工具箱。**纯本地、零广告、无需云端账号、开箱即用**，电脑端隐藏在系统托盘，手机端离线照常提醒与压图，同一家里 Wi-Fi 下自动发现并实时同步。

> **安全说明**：桌面端全部基于标准 Win32 API（`koffi`）与 Electron 官方接口实现，**不使用**全局键盘钩子（`SetWindowsHookEx`）、模拟按键（`SendInput`）或混淆脚本，避免安全软件误报。

---

## 核心功能

### 1. 提醒中心（双端原生闹钟 + 统一打卡）
- **吃药提醒**：多时段定时，点一下打卡防重吃；支持「10 分钟后再提醒」。
- **喝水提醒**：按间隔自动提醒，可设每日目标杯数。
- **到期 / 续费提醒**：支持每月固定日或一次性日期，提前 N 天预警。
- **Windows**：右下角非抢焦点弹窗卡片，直接点按钮打卡，无需切回主窗口。
- **Android 原生客户端**：基于 `AlarmManager` + `BootReceiver`，**锁屏、划掉后台、重启手机、电脑关机都准点响**，通知栏直接点「已吃药 / 喝水 +1 / 10 分钟后」，并提供 **4×2 桌面小组件**（一键喝水 +1、吃药打卡、复制/推送最新剪贴板）。

### 2. 跨端无感剪贴板 & 手机最近文件归集
- 电脑 `Ctrl+C`（文字/图片）自动同步到手机剪贴板；手机发来的文字、图片和**任意文件**（`CF_HDROP`）均自动写入电脑剪贴板，电脑直接 `Ctrl+V` 即可粘贴。
- 手机端支持系统分享「发到电脑」「在电脑直接打开」、下拉快捷开关「传剪贴板」，以及可选的**「截图自动同步电脑」**（在家连上电脑时截屏 2 秒自动飞进电脑剪贴板）。
- 电脑发来的文件/链接会在手机弹直达通知（安装包直接拉起安装、文档/链接点一下打开，不用翻手机文件管理器）。
- 电脑端复制的图片自动顺手存入手机相册 `Pictures/懒人工具箱`。
- **手机最近文件归集**（Android）：一键把微信 / 截图 / 下载目录里的最新图片、文档、APK 汇总出来，不用再翻深层文件夹，点一下直接「发电脑」或系统打开。
- 文本自动洗白（去多余空行与追踪参数如 `utm_*`、`spm`、`vd_source`）。
- 局域网 mDNS 自动发现电脑地址，电脑关机时发送的内容自动离线暂存，开机自动补传。

### 3. 桌面原生效率神器（Windows）
- **不废掉的「桌面闪现」（`Alt+D`）**：按一下把当前所有窗口整组收起并记住 Z 序；你去桌面拿完文件或打开新软件后，再按一次精准把刚才那批窗口全还原。
- **当前文件夹 / 桌面直接贴图成文件（`Alt+S`）**：在资源管理器里按 `Alt+S`，直接把剪贴板图片（或文字）存成当前文件夹里的 PNG / TXT；在其他窗口则存桌面。
- **剪贴板图片悬浮贴屏（`Alt+P`）**：把刚截的图或历史图片钉在最上层；滚轮缩放、`Ctrl+滚轮`调透明度、双击/右键/`Esc`关闭。
- **全局快启面板（`Alt+Q` / `Alt+V`）**：拼音首字母秒搜软件、切换打开的窗口（支持置顶/拉回）、搜最近文件（可直拖到微信/浏览器）、算式计算、一句话提醒（如 `20m 关火`）、`喝水`、`常亮`、`贴图`、`贴屏`、`救援`、`闪现`、`暗屏`。
- **侧边小耳朵悬浮窗**：平时缩在屏幕左/右边缘并自动半透明隐身，全屏视频/游戏自动隐藏，悬停 0.25s 或拖文件即刻展开：
  - **Dropover 文件暂存架**：跨多个文件夹收集文件，一键「全拖出」、一键打包中文兼容 **ZIP**、一键「发手机」。
  - **窗口管控**：对当前窗口一键**置顶 / 取消置顶**、循环切换**透明度**、**鼠标穿透**（顶部带一键恢复条，退出自动还原）、**桌面闪现**、**深夜护眼暗屏**（10%–70% 暖暗滤镜，鼠标穿透不挡操作）、一键**拉回跑出屏幕的窗口**。
  - **快捷卡片自选**：最新剪贴板、文件暂存架、窗口管控、拖拽投递、快捷打卡、快捷入口、屏幕常亮，可随时点 `⚙` 自由开关。

### 4. 图片工坊 & 音视频工坊
- **图片工坊**：本地压缩（可指定目标体积）、HEIC / WebP / PNG 一键转 JPG、多图纵向拼长图（离线可用）。
- **音视频工坊**：本机有 `ffmpeg` 时支持音频提取（MP3 / M4A / WAV）、微信发视频压小、制作 ≤ 1 MB 微信表情包 GIF；无 `ffmpeg` 时也可在浏览器端离线提取音频。

### 5. 开源软件库
- 精选常用 Windows 开源神器（如 Arke、PowerToys、WizTree、Twinkle Tray、EarTrumpet、LocalSend、ONLYOFFICE 等），自动拉取 GitHub 最新 Release，支持国内加速镜像切换。

---

## 默认快捷键（Windows）

| 快捷键 | 功能 | 说明 |
| --- | --- | --- |
| `Alt+Q` | 快启面板 | 拼音搜软件/窗口/命令/算式/一句话提醒 |
| `Alt+V` | 剪贴板历史 | 支持置顶、洗白、多选合并、图片直拖与贴屏 |
| `Alt+S` | 贴图/文字成文件 | 在文件夹内直存当前文件夹，否则存桌面 |
| `Alt+P` | 图片悬浮贴屏 | 滚轮缩放、`Ctrl+滚轮`调透明度 |
| `Alt+T` | 窗口一键置顶 | 切换当前活动窗口的置顶状态 |
| `Alt+D` | 桌面闪现 | 整组收起所有窗口，再按一次精准还原刚才那批窗口 |

> 所有快捷键都可在「偏好设置」中自定义或关闭。

---

## 下载与使用

前往本仓库的 [Releases](../../releases) 页面下载最新版本：
- **Windows**：下载 `LazyToolbox-Windows-1.2.1-portable.zip`，解压后双击 `懒人工具箱.exe`（便携绿色版，所有数据保存在同目录 `data/` 下）。
- **Android**：在电脑端点击左下角「手机扫码连接」直接扫码安装，或直接下载 `LazyToolbox-Android-1.2.1.apk`。

首次在安卓端连接电脑时，确保手机和电脑连同一个家里 Wi-Fi，输入电脑局域网地址（例如 `http://192.168.1.100:3838`）或点击「自动搜索局域网电脑」即可完成配对。

---

## 目录结构（模块化可扩展）

```text
lazy-toolbox/
├── src/                      # React + Vite + Tailwind v4 前端（桌面与安卓共用）
│   ├── modules/              # 声明式模块注册表 (registry.ts) 与五大视图
│   ├── components/           # 通用弹窗、侧栏、全局拖拽覆盖层
│   ├── hooks/                # SSE 实时同步与离线队列补传
│   └── lib/                  # 安卓原生桥接、图片/音视频处理、离线存储
├── server/                   # Express 5 + SSE + mDNS 本地后端
│   └── routes/               # 按功能拆分的 API 路由
├── electron/                 # Electron 桌面外壳与无钩子原生模块
│   ├── modules/              # hotkeys / dock / launcher / windows / dimmer / paste-to-file / pin-image / mini-zip / tray / popup / autostart
│   └── scripts/              # get-explorer-path.ps1（Win11 多标签路径读取）
├── android-app/              # Capacitor + Java 原生安卓工程
│   └── android/app/src/main/java/cn/lazytoolbox/app/
│       ├── ReminderAlarmScheduler.java   # 锁屏/杀后台精确闹钟
│       ├── ReminderAlarmReceiver.java    # 高优通知与直打卡按钮
│       ├── ReminderActionReceiver.java   # 通知与小组件动作处理
│       ├── BootReceiver.java             # 开机/改时间自动重排闹钟
│       ├── LazyWidgetProvider.java       # 4×2 桌面小组件
│       ├── RecentPhoneFilesHelper.java   # 手机最近文件归集
│       ├── PcPushOpenActivity.java       # 电脑发来文件/链接通知直开
│       └── ClipboardSyncService.java     # 后台剪贴板/截图同步 + 通知直达 + mDNS 自动发现
└── scripts/                  # 双端打包与自动化校验脚本
```

---

## 本地开发与构建

环境要求：Node.js 20+、npm；安卓构建需要 JDK 21 与 Android SDK。

```bash
# 安装依赖
npm install

# 前端构建
npm run build

# 打包 Windows 绿色便携版（输出到 ../outputs/懒人工具箱-Windows-<version>/）
node scripts/build-windows.mjs

# 打包 Android APK（需提前配置 JAVA_HOME 与 ANDROID_HOME，或通过 -Toolchain 指定）
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-android.ps1 -VersionCode 5 -VersionName 1.2.0
```

## License

[MIT](./LICENSE)
