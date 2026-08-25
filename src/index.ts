// dsh-task-toast — a DeepSeek Harness lifecycle/event plugin.
//
// Tells the user how a task went without looking at the screen:
//   - a distinct system sound on success vs failure (longer, more noticeable
//     tracks by default, with optional `repeat` for emphasis);
//   - an optional desktop notification (Windows Toast / Linux notify-send /
//     macOS notification center);
//   - an optional spoken announcement (Windows SAPI / Linux spd-say|espeak /
//     macOS `say`).
//
// Zero runtime npm dependencies: it only uses the `ctx` the host hands it and
// the Node builtin `node:child_process` (PowerShell / sh runs the feedback
// command). Every non-builtin import below is `import type` and erased at
// compile time.
//
// Events used:
//   - `session/event` (emit) — watches `turn/end` records: `completed` plays
//     the success feedback, `error` plays the failure feedback, the remaining
//     end reasons (aborted / blocked / max-tokens / interrupted) are "other".
//   - `tools/result` (emit, optional) — per-tool-call feedback when
//     `mode: 'tool' | 'both'` is configured (sounds only, no toasts).
//
// Supported platforms: Windows, Linux, macOS. Others log a warning and no-op.

import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

// Plugin display name, shown in loader diagnostics and the config tree.
export const name = 'dsh-task-toast'

/** Platforms this plugin can drive. */
export type Platform = 'win32' | 'linux' | 'darwin' | (string & {})

/**
 * Windows sound choices.
 *
 * Each entry maps to (a) the `AppEvents` registry event name under
 * `HKCU\AppEvents\Schemes\Apps\.Default` (empty string = skip the registry —
 * pick the first existing media file directly) and (b) a list of fallback WAVs
 * from `C:\Windows\Media`.
 *
 * Longer / more noticeable defaults:
 *   - `chimes` — the two-tone Windows Chimes bell (clearly longer than a ding)
 *   - `tada` — the classic celebration arpeggio
 *   - `hand` — the "critical stop" error chime
 *   - `ringout` — a phone ring-out
 *   - `notify` — the modern Windows notification sound
 */
export const WINDOWS_SOUNDS: Record<string, { event: string; fallbacks: string[] }> = {
  asterisk: {
    event: 'SystemAsterisk',
    fallbacks: ['Windows Background.wav', 'notify.wav', 'ding.wav'],
  },
  beep: {
    event: 'SystemDefault',
    fallbacks: ['Windows Default.wav', 'ding.wav', 'tada.wav'],
  },
  chimes: {
    event: '',
    fallbacks: ['chimes.wav', 'tada.wav', 'Windows Ding.wav'],
  },
  tada: {
    event: '',
    fallbacks: ['tada.wav', 'chimes.wav', 'notify.wav'],
  },
  notify: {
    event: '',
    fallbacks: ['Windows Notify System Generic.wav', 'notify.wav', 'Windows Ding.wav'],
  },
  ringout: {
    event: '',
    fallbacks: ['Windows Ringout.wav', 'Ring01.wav', 'notify.wav'],
  },
  exclamation: {
    event: 'SystemExclamation',
    fallbacks: ['Windows Background.wav', 'Windows Exclamation.wav', 'notify.wav'],
  },
  hand: {
    event: 'SystemHand',
    fallbacks: ['Windows Foreground.wav', 'Windows Error.wav', 'Windows Critical Stop.wav'],
  },
  question: {
    event: 'SystemQuestion',
    fallbacks: ['Windows Ding.wav', 'notify.wav', 'Windows Background.wav'],
  },
  default: {
    event: 'SystemDefault',
    fallbacks: ['Windows Default.wav', 'ding.wav', 'tada.wav'],
  },
}

/**
 * Linux sound choices — freedesktop sound theme files under
 * `/usr/share/sounds/freedesktop/stereo/`. Same logical names as Windows so
 * config stays portable; each name lists candidates in priority order.
 */
export const LINUX_SOUNDS: Record<string, string[]> = {
  asterisk: ['dialog-information.oga', 'bell.oga', 'message.oga'],
  beep: ['bell.oga', 'dialog-information.oga'],
  chimes: ['complete.oga', 'bell.oga', 'message.oga'],
  tada: ['complete.oga', 'bell.oga', 'message.oga'],
  notify: ['message.oga', 'bell.oga', 'dialog-information.oga'],
  ringout: ['phone.oga', 'bell.oga', 'message.oga'],
  exclamation: ['dialog-warning.oga', 'dialog-information.oga'],
  hand: ['dialog-error.oga', 'dialog-warning.oga', 'bell.oga'],
  question: ['dialog-question.oga', 'bell.oga'],
  default: ['bell.oga', 'dialog-information.oga'],
}

/**
 * macOS sound choices — system sounds under `/System/Library/Sounds`.
 * Same logical names as the other platforms; candidates in priority order.
 */
export const DARWIN_SOUNDS: Record<string, string[]> = {
  asterisk: ['Glass.aiff', 'Ping.aiff', 'Pop.aiff'],
  beep: ['Pop.aiff', 'Tink.aiff'],
  chimes: ['Glass.aiff', 'Hero.aiff', 'Funk.aiff'],
  tada: ['Funk.aiff', 'Hero.aiff', 'Glass.aiff'],
  notify: ['Ping.aiff', 'Pop.aiff', 'Tink.aiff'],
  ringout: ['Funk.aiff', 'Ping.aiff', 'Pop.aiff'],
  exclamation: ['Basso.aiff', 'Blow.aiff'],
  hand: ['Sosumi.aiff', 'Basso.aiff', 'Frog.aiff'],
  question: ['Purr.aiff', 'Tink.aiff'],
  default: ['Pop.aiff', 'Tink.aiff'],
}

/**
 * Per-platform sound table. `SYSTEM_SOUNDS` is kept as an alias to
 * `WINDOWS_SOUNDS` for back-compat with early releases of this plugin.
 */
export const SYSTEM_SOUNDS = WINDOWS_SOUNDS

export const PLATFORM_SOUNDS: Record<string, Record<string, unknown>> = {
  win32: WINDOWS_SOUNDS,
  linux: LINUX_SOUNDS,
  darwin: DARWIN_SOUNDS,
}

export type SystemSoundName = keyof typeof WINDOWS_SOUNDS

/** What a sound spec may be: a system-sound name or a path to an audio file. */
export type SoundSpec = SystemSoundName | string

/** Plugin configuration, passed through `cordis.patch.yml` `config:` or `apply`'s second argument. */
export interface SoundFeedbackConfig {
  /** Master switch. Default `true`. */
  enabled?: boolean
  /**
   * When to play sounds. Default `'turn'`.
   * - `'turn'`: one sound when an agent turn ends (success / failure).
   * - `'tool'`: one sound per tool-call result, no turn-end sounds.
   * - `'both'`: both of the above.
   */
  mode?: 'turn' | 'tool' | 'both'
  /** Sound for a successful outcome. Default `'chimes'` (longer bell). */
  successSound?: string
  /** Sound for a failed outcome. Default `'hand'` (critical stop). */
  failureSound?: string
  /** Sound for aborted / blocked / max-tokens / interrupted turns. Default `''` (silent). */
  otherSound?: string
  /**
   * How many times to play the outcome sound (pause ~300 ms between plays).
   * Set e.g. `2` or `3` for a more noticeable (longer) alert. Default `1`.
   */
  repeat?: number
  /** Show a desktop notification on success / failure. Default `true`. */
  toast?: boolean
  /**
   * Speak the outcome through the platform TTS (Windows SAPI / Linux
   * spd-say|espeak / macOS `say`). Depends on installed voices (Chinese
   * voices need the Chinese language pack). Default `false`.
   */
  speak?: boolean
  /** Minimum gap between two feedback actions (sound/toast/speech), in ms. Default `1200`. */
  minIntervalMs?: number
  /** Tool names never to beep in `tool`/`both` mode. Default `[]`. */
  ignoreTools?: string[]
}

export const defaultConfig: Required<Omit<SoundFeedbackConfig, 'ignoreTools'>> & {
  ignoreTools: string[]
} = {
  enabled: true,
  mode: 'turn',
  successSound: 'chimes',
  failureSound: 'hand',
  otherSound: '',
  repeat: 1,
  toast: true,
  speak: false,
  minIntervalMs: 1200,
  ignoreTools: [],
}

// ---------------------------------------------------------------------------
// Windows helpers (PowerShell 5.1)
// ---------------------------------------------------------------------------

/** Build a PowerShell `1..N | ForEach-Object { … }` loop body playing once. */
function psLoop(inner: string, repeat: number): string {
  return repeat > 1
    ? `1..${repeat} | ForEach-Object { ${inner}; Start-Sleep -Milliseconds 300 }`
    : inner
}

function psPlayOnce(p: string): string {
  return `(New-Object Media.SoundPlayer ${p}).PlaySync()`
}

// ---------------------------------------------------------------------------
// POSIX (Linux / macOS) helpers
// ---------------------------------------------------------------------------

/** Shell-quote a string for POSIX `sh` (single-quote technique). */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** POSIX while-loop around a single play (player command already quoted). */
function shLoop(play: string, repeat: number): string {
  if (repeat <= 1) return play
  return `n=0; while [ $n -lt ${repeat} ]; do ${play}; n=$((n+1)); [ $n -lt ${repeat} ] && sleep 0.3; done`
}

/**
 * POSIX snippet that resolves the first existing file among candidates
 * (each candidate already shell-quoted) into `$f`, exiting 0 silently if none
 * exists on this machine (e.g. a theme file missing).
 */
function shPick(candidates: string[]): string {
  if (candidates.length === 0) return 'exit 0'
  let out = `f=${candidates[0]}`
  for (let i = 1; i < candidates.length; i++) {
    out += `; [ -f "$f" ] || f=${candidates[i]}`
  }
  return out + '; [ -f "$f" ] || exit 0'
}

/** Player for one existing file `$f` (Linux). */
function linuxPlayer(): string {
  return [
    `if command -v paplay >/dev/null 2>&1; then PLAY="paplay \\"$f\\""`,
    `elif command -v aplay >/dev/null 2>&1; then PLAY="aplay -q \\"$f\\""`,
    `elif command -v mpv >/dev/null 2>&1; then PLAY="mpv --no-video --really-quiet \\"$f\\""`,
    `elif command -v ffplay >/dev/null 2>&1; then PLAY="ffplay -nodisp -autoexit -loglevel quiet \\"$f\\""`,
    `else exit 0`,
    `fi`,
    `eval "$PLAY"`,
  ].join('; ')
}

/**
 * Build the shell command that plays `spec` `repeat` times, or `null` when the
 * spec is empty. Pure and unit-testable:
 *   - `win32`   → PowerShell 5.1: registry scheme resolution + SoundPlayer.
 *   - `linux`   → POSIX `sh`: freedesktop theme files + paplay/aplay/mpv/ffplay.
 *   - `darwin`  → POSIX `sh`: /System/Library/Sounds + afplay.
 *   - a `.wav`/`.aiff`/`.oga` path is always played directly.
 */
export function soundCommand(
  spec: string | undefined,
  repeat = 1,
  platform: Platform = process.platform,
): string | null {
  if (!spec) return null
  const s = spec.trim()
  if (!s) return null

  if (platform === 'linux') {
    const files = LINUX_SOUNDS[s]
    const candidates = files ? files.map((f) => `'/usr/share/sounds/freedesktop/stereo/${f}'`) : [shq(s)]
    const body = `${shPick(candidates)}; ${linuxPlayer()}`
    return shLoop(body, repeat)
  }

  if (platform === 'darwin') {
    const files = DARWIN_SOUNDS[s]
    const candidates = files ? files.map((f) => `'/System/Library/Sounds/${f}'`) : [shq(s)]
    const body = `${shPick(candidates)}; afplay "$f"`
    return shLoop(body, repeat)
  }

  // win32 (and any unknown platform falls back to Windows syntax)
  const resolved = WINDOWS_SOUNDS[s]
  if (resolved) {
    const { event, fallbacks } = resolved
    const fallbackList = fallbacks.map((f) => `'C:\\Windows\\Media\\${f}'`).join(', ')
    const lines: string[] = []
    if (event) {
      lines.push(
        `$ev='${event}'`,
        `$p=(Get-ItemProperty "HKCU:\\AppEvents\\Schemes\\Apps\\.Default\\$ev\\.current" -ErrorAction SilentlyContinue).'(default)'`,
      )
    } else {
      lines.push(`$p=$null`)
    }
    lines.push(`if(-not $p -or -not (Test-Path $p)){`, `  foreach($c in @(${fallbackList})){ if(Test-Path $c){ $p = $c; break } }`, `}`)
    lines.push(`if($p){ ${psLoop(psPlayOnce('$p'), repeat)} }`)
    return lines.join('; ')
  }

  // Anything else: treat as an explicit audio file path.
  const escaped = s.replace(/'/g, "''")
  return psLoop(psPlayOnce(`'${escaped}'`), repeat)
}

/** XML-escape text so it is safe inside a Toast XML payload. */
export function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * Build the notification command for `title` / `message`. Pure and testable:
 *   - `win32`  → Windows Toast via PowerShell WinRT (PowerShell AUMID).
 *   - `linux`  → `notify-send -a dsh-task-toast`.
 *   - `darwin` → `osascript -e 'display notification … with title …'`.
 */
export function toastCommand(
  title: string,
  message: string,
  platform: Platform = process.platform,
): string {
  if (platform === 'linux') {
    return `notify-send -a dsh-task-toast -u normal ${shq(title)} ${shq(message)}`
  }
  if (platform === 'darwin') {
    const t = xmlEscape(title)
    const m = xmlEscape(message)
    return `osascript -e 'display notification "${m}" with title "${t}"'`
  }
  // win32 (and unknown fallback)
  const t = xmlEscape(title)
  const m = xmlEscape(message)
  return [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
    '$xml=[Windows.Data.Xml.Dom.XmlDocument]::new()',
    `$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>${t}</text><text>${m}</text></binding></visual></toast>")`,
    '$toast=[Windows.UI.Notifications.ToastNotification]::new($xml)',
    `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($toast)`,
  ].join('; ')
}

/**
 * Build the speech command for `text`. Pure and testable:
 *   - `win32`  → Windows SAPI via PowerShell (errors swallowed).
 *   - `linux`  → spd-say → espeak-ng → espeak (first found wins).
 *   - `darwin` → `say`.
 */
export function speakCommand(text: string, platform: Platform = process.platform): string {
  if (platform === 'linux') {
    return [
      `if command -v spd-say >/dev/null 2>&1; then spd-say ${shq(text)}`,
      `elif command -v espeak-ng >/dev/null 2>&1; then espeak-ng ${shq(text)}`,
      `elif command -v espeak >/dev/null 2>&1; then espeak ${shq(text)}`,
      `fi`,
    ].join('; ')
  }
  if (platform === 'darwin') {
    return `say ${shq(text)}`
  }
  // win32 (and unknown fallback)
  const escaped = text.replace(/'/g, "''")
  return `try { (New-Object -ComObject SAPI.SpVoice).Speak('${escaped}') } catch { }`
}

/** Which feedback bucket a turn-end reason belongs to. */
export type TurnFeedback = 'success' | 'failure' | 'other'

/** Pure: classify a `turn/end` reason kind. */
export function classifyTurnEnd(reason: string): TurnFeedback {
  switch (reason) {
    case 'completed':
      return 'success'
    case 'error':
      return 'failure'
    default:
      return 'other'
  }
}

/**
 * The plugin body. Registers the event listeners; everything is an effect —
 * unplugging the plugin removes the listeners automatically.
 */
export function apply(ctx: Context, rawConfig: SoundFeedbackConfig = {}) {
  const config = { ...defaultConfig, ...rawConfig }
  if (!config.enabled) {
    console.log(`[${name}] disabled — no feedback`)
    return
  }

  const platform: Platform = process.platform
  // Spawn one detached interpreter per command; errors are ignored (missing
  // binary, muted system, no TTS voice — none of that must hurt DSH).
  const run = (command: string | null) => {
    if (!command) return
    const child =
      platform === 'linux' || platform === 'darwin'
        ? spawn('sh', ['-c', command], { stdio: 'ignore' })
        : spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
            windowsHide: true,
            stdio: 'ignore',
          })
    child.on('error', () => {
      /* never crash the harness over feedback */
    })
  }

  /** Fire a full feedback action: sound (+ repeat), then optional toast / speech. */
  const feedback = (spec: string | undefined, title: string, message: string) => {
    run(soundCommand(spec, config.repeat, platform))
    if (!title) return
    if (config.toast) run(toastCommand(title, message, platform))
    if (config.speak) run(speakCommand(`${title}。${message}`, platform))
  }

  const onTurnEnd = (_session: Session, event: SessionEvent) => {
    if (event.type !== 'turn/end') return
    if (config.mode === 'tool') return
    const kind = classifyTurnEnd(event.data.reason.kind)
    if (kind === 'success') feedback(config.successSound, 'DeepSeek Harness 任务成功', '本回合执行完成')
    else if (kind === 'failure') feedback(config.failureSound, 'DeepSeek Harness 任务失败', '本回合执行出错，请查看会话')
    else feedback(config.otherSound, '', '')
  }

  const onToolResult = (exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): undefined => {
    if (config.mode === 'turn') return
    if (config.ignoreTools.includes(exec.name)) return
    run(soundCommand(result.isError ? config.failureSound : config.successSound, config.repeat, platform))
    return undefined
  }

  ctx.on('session/event', onTurnEnd)
  if (config.mode !== 'turn') {
    ctx.on('tools/result', onToolResult)
  }

  console.log(
    `[${name}] active platform=${platform} mode=${config.mode} success="${config.successSound}" failure="${config.failureSound}"` +
      ` repeat=${config.repeat} toast=${config.toast} speak=${config.speak}` +
      (config.otherSound ? ` other="${config.otherSound}"` : ' other="(silent)"'),
  )
}