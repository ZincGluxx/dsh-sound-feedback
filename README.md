# dsh-task-toast

> 成功/失败提示音 + 桌面通知插件 for DeepSeek Harness (DSH) · Plays long, noticeable system sounds and desktop notifications when a DSH task succeeds or fails — **Windows / Linux / macOS**.

一个 **DSH 事件插件**：监听 agent 回合（`turn/end`）和（可选）工具调用结果（`tools/result`），在**成功**和**失败**时用**不同的、更长更醒目的系统提示音 + 可选的桌面通知 + 可选语音播报**告知当前状态，让你不盯屏幕也知道结果。

A **DSH events plugin**: watches agent turns (`turn/end`) and (optionally) tool-call results (`tools/result`), and on **success vs failure** plays **distinct, longer system sounds** plus optional **desktop notification** and optional **spoken announcement** — know the result without watching the screen.

零运行时 npm 依赖，只使用宿主传入的 `ctx` 与 Node 内建 `node:child_process`。所有 `@deepseek-ai/*` 均为 `import type`，编译期擦除。

Zero runtime npm dependencies: only the host-provided `ctx` and the Node builtin `node:child_process`. All `@deepseek-ai/*` imports are `import type` — erased at compile time.

---

## 功能 / Features

| 场景 / Scenario | 默认提示音 / Default sound | 桌面通知 |
| --- | --- | --- |
| 回合成功 `turn/end` reason=`completed` | `chimes`（更长钟声） | ✅「任务成功」 |
| 回合失败 `turn/end` reason=`error` | `hand`（错误/关键停止音） | ✅「任务失败」 |
| 回合被打断/阻塞/超长 `aborted` `blocked` `max-tokens` `interrupted` | 静音（可配置 `otherSound`） | — |
| 工具调用成功/失败（`mode: 'tool' \| 'both'` 时） | 同上 success/failure 音（不弹通知，避免刷屏） | — |

更醒目可选三件套 / Three levers to make it more noticeable:

1. **换更长的音** — `chimes` / `tada` / `ringout` / `notify`，或任意音频文件路径
2. **重复播放** — `repeat: 2 | 3`，每次间隔 ~300ms，更长更刺耳
3. **通知 + 语音** — `toast: true`（默认）弹桌面通知；`speak: true` 用 TTS 播报结果

---

## 跨平台支持 / Platform support

三个平台使用同一套配置与声音名，各自映射到系统资源：

| 能力 | Windows | Linux | macOS |
| --- | --- | --- | --- |
| 声音来源 | AppEvents 注册表方案 + `C:\Windows\Media\*.wav` | freedesktop 主题 `/usr/share/sounds/freedesktop/stereo/*.oga` | `/System/Library/Sounds/*.aiff` |
| 播放器 | `powershell.exe` + `Media.SoundPlayer` | `paplay` → `aplay` → `mpv` → `ffplay`（自动探测） | `afplay` |
| 桌面通知 | Windows Toast（PowerShell WinRT） | `notify-send` | `osascript display notification` |
| TTS 语音 | SAPI（`SAPI.SpVoice`） | `spd-say` → `espeak-ng` → `espeak`（探测） | `say` |
| repeat 循环 | PowerShell `1..N \| ForEach-Object` | POSIX `while` + `sleep` | POSIX `while` + `sleep` |

声音名跨平台一致（`chimes`/`hand`/`tada`/`notify`/`ringout`/`asterisk`/`beep`/`exclamation`/`question`/`default`），配置可移植。找不到对应系统资源时静默跳过，绝不干扰宿主进程。

---

## 安装教程 / Installation

### 前置要求 / Prerequisites

- **DSH 运行时**：`dsh` CLI（`npm i -g @deepseek-ai/dsh`）或 Oh-DSH Desktop
- **Node.js**：`^22.19.0 || >=24.0.0`（仅从源码构建时需要）
- **平台依赖**（全部可选，缺失时对应功能静默跳过，不影响 DSH）：

| 平台 | 声音 | 通知 | 语音 |
| --- | --- | --- | --- |
| Windows | 无需（用系统声音方案） | 无需（系统通知） | 需已装 SAPI 语音包（中文语音包可选） |
| Linux | 任一播放器：`paplay`（PulseAudio）/`aplay`/`mpv`/`ffplay` | `notify-send`（libnotify） | `spd-say` / `espeak-ng` / `espeak` |
| macOS | 无需（系统自带 `afplay`） | 无需（`osascript`） | 无需（自带 `say`，含中文语音） |

### 方式 A：dsh CLI 安装（通用，推荐）

```sh
# 1. 获取插件（二选一）
git clone https://github.com/ZincGluxx/dsh-task-toast.git
# 或复制/下载本项目到本地目录

# 2. 安装到 profile —— 注意：在插件的【父目录】执行（相对路径锚定调用目录）
cd <dsh-task-toast 的父目录>
dsh plugin --profile my-profile add ./dsh-task-toast

# 3. 启动并使用
dsh --profile my-profile
```

启动日志中应出现：

```
[dsh-task-toast] active platform=win32 mode=turn success="chimes" failure="hand" ...
```

### 方式 B：Oh-DSH Desktop 桌面端

桌面端 profile 位于 `$DSH_HOME/profiles/desktop`（Windows 默认 `C:\Users\<你>\.ohdsh\profiles\desktop`）。手动添加 bundle 与市场安装机制一致：

```sh
# 1. 把插件放进 sources 目录（目录名带 commit 便于版本管理）
#    $DSH_HOME/profiles/desktop/.oh-dsh/sources/dsh-task-toast-<commit>/
#    （即整个仓库源码，含 dist/ 构建产物）

# 2. 编辑 profile 的 package.json：dependencies 加 link，bundles 加包名
"dependencies": { "dsh-task-toast": "link:.oh-dsh/sources/dsh-task-toast-<commit>" }
"dsh": { "profile": { "bundles": [ "...现有...", "dsh-task-toast" ] } }

# 3. 在 profile 的 node_modules 下建符号链接：
#    node_modules/dsh-task-toast  ->  ..\.oh-dsh\sources\dsh-task-toast-<commit>

# 4. 重启 Oh-DSH Desktop
```

> 插件市场收录后即可在桌面端直接搜索安装；当前版本暂未进市场目录。

### 方式 C：从源码构建（维护者）

```sh
pnpm install
pnpm run build          # tsc -> dist/index.js (pure ESM)
npm test                # 三平台命令断言
```

### 验证安装 / Verify

```sh
# 装配树应包含插件（且只出现一次）
dsh --profile my-profile --dump-config | grep -A2 dsh-task-toast

# 弹一次「成功」+ 一次「失败」通知（注意：会真的播放声音和弹通知）
node scripts/toast-demo.mjs

# 只试听声音
node scripts/play-sounds.mjs
```

### 卸载 / Uninstall

```sh
dsh plugin --profile my-profile remove dsh-task-toast
```

桌面端手动卸载：删除 `package.json` 里的 link 依赖与 bundles 条目、`node_modules/dsh-task-toast` 链接、`.oh-dsh/sources/dsh-task-toast-*` 目录，然后重启。

---

## 配置 / Configuration

默认配置即可用；通过 patch 层覆盖（后层按 `id` 整行替换）：

Defaults work out of the box; override through patch layers (whole-row replace by `id`):

```yaml
# profile 的 cordis.patch.yml (or a later bundle layer)
- insert:
    - id: dsh-task-toast
      name: dsh-task-toast
      config:
        enabled: true          # 总开关 (master switch)
        mode: turn             # turn | tool | both
        successSound: chimes   # 更长的成功音；或任意音频文件路径
        failureSound: hand
        otherSound: ''         # 静音；可设成 exclamation/question 等
        repeat: 2              # 连播次数（间隔 300ms），想更醒目就调大
        toast: true            # 桌面通知（成功/失败）
        speak: false           # TTS 播报（需已装对应语言语音包）
        minIntervalMs: 1200    # 两次动作（声音/通知/语音）最小间隔
        ignoreTools: []        # tool/both 模式下忽略的工具名
```

声音名映射（三个平台通用，候选依次回退到第一个存在的文件）：

| 名字 / Name | Windows | Linux (freedesktop) | macOS |
| --- | --- | --- | --- |
| `chimes` ⭐ | chimes.wav → tada.wav → Windows Ding.wav | complete.oga → bell.oga → message.oga | Glass.aiff → Hero.aiff → Funk.aiff |
| `tada` ⭐ | tada.wav → chimes.wav → notify.wav | complete.oga → bell.oga → message.oga | Funk.aiff → Hero.aiff → Glass.aiff |
| `notify` ⭐ | Windows Notify System Generic.wav → notify.wav → Windows Ding.wav | message.oga → bell.oga → dialog-information.oga | Ping.aiff → Pop.aiff → Tink.aiff |
| `ringout` ⭐ | Windows Ringout.wav → Ring01.wav → notify.wav | phone.oga → bell.oga → message.oga | Funk.aiff → Ping.aiff → Pop.aiff |
| `hand` | Windows Foreground.wav → Windows Error.wav → Windows Critical Stop.wav | dialog-error.oga → dialog-warning.oga → bell.oga | Sosumi.aiff → Basso.aiff → Frog.aiff |
| `asterisk` | SystemAsterisk 方案 | dialog-information.oga → bell.oga → message.oga | Glass.aiff → Ping.aiff → Pop.aiff |
| `exclamation` | SystemExclamation 方案 | dialog-warning.oga → dialog-information.oga | Basso.aiff → Blow.aiff |
| `question` | SystemQuestion 方案 | dialog-question.oga → bell.oga | Purr.aiff → Tink.aiff |
| `beep` / `default` | SystemDefault 方案 | bell.oga → dialog-information.oga | Pop.aiff → Tink.aiff |
| 任意音频文件路径 | 直接播放 | 直接播放 | 直接播放 |

⭐ = 更长 / 更醒目选项（推荐成功音用 `chimes` 或 `tada`）

---

## 常见问题 / FAQ

**听不到声音？**
- 检查系统音量 / Windows 声音方案（Win+R → `mmsys.cpl` → 声音 > 声音方案，确认「默认提示音」未设为「无声」）
- Linux 需安装任一播放器：`sudo apt install pulseaudio-utils`（paplay）或 `alsa-utils`（aplay）
- 试试 `node scripts/play-sounds.mjs` 独立排查

**桌面通知不弹？**
- Windows：设置 > 系统 > 通知，允许来自 PowerShell 的通知
- Linux：需要 `libnotify-bin`（`notify-send`）
- macOS：需要在登录的 GUI 会话中运行（SSH 会话无法弹通知）

**语音播报不响？**
- Linux 装 `speech-dispatcher`（spd-say）或 `espeak-ng`
- Windows 需安装中文语音包（设置 > 时间和语言 > 语音）
- macOS 自带 `say`，中文语音默认可用

**每次回合都响太吵？**
- 把 `minIntervalMs` 调大（如 `5000`），或 `mode` 保持 `turn`（只在回合结束响一次）

---

## 开发 / Development

```sh
npm run build                    # tsc -> dist/index.js
npm test                         # 单元测试（三平台命令断言）
node test/integration.mjs        # 真实 Cordis Context 装载 + 事件触发（会真实播放/弹通知）
node scripts/play-sounds.mjs     # 试听默认成功/失败/自定义声音
node scripts/toast-demo.mjs      # 弹一次成功 + 一次失败 Toast
```

生成的 POSIX 命令已用 `sh -n` 语法校验；Windows 命令面向 PowerShell 5.1，Linux/macOS 面向 POSIX `sh`。

---

## License

MIT