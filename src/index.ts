// dsh-sound-feedback — a DeepSeek Harness lifecycle/event plugin.
//
// Tells the user how a task went without looking at the screen:
//   - a distinct Windows system sound on success vs failure (longer, more
//     noticeable tracks by default, with optional `repeat` for emphasis);
//   - an optional Windows Toast notification (success / failure);
//   - an optional spoken announcement through Windows SAPI (TTS).
//
// Zero runtime npm dependencies: it only uses the `ctx` the host hands it and
// the Node builtin `node:child_process` (PowerShell plays the sound / shows the
// toast / speaks). Every non-builtin import below is `import type` and erased
// at compile time.
//
// Events used:
//   - `session/event` (emit) — watches `turn/end` records: `completed` plays
//     the success feedback, `error` plays the failure feedback, the remaining
//     end reasons (aborted / blocked / max-tokens / interrupted) are "other".
//   - `tools/result` (emit, optional) — per-tool-call feedback when
//     `mode: 'tool' | 'both'` is configured (sounds only, no toasts).
//
// Windows-only; on other platforms the plugin logs a warning and no-ops.

import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

// Plugin display name, shown in loader diagnostics and the config tree.
export const name = 'dsh-sound-feedback'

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
export const SYSTEM_SOUNDS: Record<string, { event: string; fallbacks: string[] }> = {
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

export type SystemSoundName = keyof typeof SYSTEM_SOUNDS

/** What a sound spec may be: a system-sound name or a path to a `.wav` file. */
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
  /** Show a Windows Toast notification on success / failure. Default `true`. */
  toast?: boolean
  /**
   * Speak the outcome through Windows SAPI (Text-to-Speech).
   * Depends on an installed TTS voice (Chinese voices need the Chinese
   * language pack). Default `false`.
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

/** Build a PowerShell `1..N | ForEach-Object { … }` loop body playing `spec` once. */
function playOnce(p: string): string {
  return `(New-Object Media.SoundPlayer ${p}).PlaySync()`
}

/**
 * Build the PowerShell command that plays `spec` `repeat` times, or `null`
 * when the spec is empty. Pure and unit-testable:
 *   - A known system-sound name resolves the user's current Windows sound
 *     scheme (registry `HKCU\AppEvents\...\<event>\.current`) when the entry
 *     has an event name, falling back to WAVs shipped in `C:\Windows\Media`;
 *     entries with an empty event name pick the first existing media file.
 *   - Anything else is treated as a `.wav` path and played directly.
 * `PlaySync` keeps the spawned process alive until the sound finishes.
 * The generated script targets Windows PowerShell 5.1 (`powershell.exe`).
 */
export function soundCommand(spec: string | undefined, repeat = 1): string | null {
  if (!spec) return null
  const s = spec.trim()
  if (!s) return null

  const loop = (inner: string) =>
    repeat > 1
      ? `1..${repeat} | ForEach-Object { ${inner}; Start-Sleep -Milliseconds 300 }`
      : inner

  // System-sound name: resolve the scheme's registered WAV, with fallbacks.
  const resolved = SYSTEM_SOUNDS[s]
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
    lines.push(`if($p){ ${loop(playOnce('$p'))} }`)
    return lines.join('; ')
  }

  // Anything else: treat as an explicit .wav path.
  const escaped = s.replace(/'/g, "''")
  return loop(playOnce(`'${escaped}'`))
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
 * Build the PowerShell command that shows a Windows Toast notification.
 * Uses the PowerShell AUMID so the toast is attributed properly.
 * Pure and unit-testable.
 */
export function toastCommand(title: string, message: string): string {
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
 * Build the PowerShell command that speaks `text` through Windows SAPI,
 * swallowing failures (e.g. no TTS voice installed). Pure and unit-testable.
 */
export function speakCommand(text: string): string {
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
    console.log(`[${name}] disabled — no sound feedback`)
    return
  }

  if (process.platform !== 'win32') {
    console.warn(`[${name}] Windows-only plugin — skipping sound feedback on ${process.platform}`)
    return
  }

  // Throttled runner: spawns a detached powershell.exe per command and exits;
  // errors are ignored (missing powershell, muted system, no TTS voice — none
  // of that must hurt DSH). Throttling applies to FEEDBACK BATCHES, not to
  // individual commands: one batch (sound + toast + speech) passes together,
  // the next batch within `minIntervalMs` is dropped.
  let lastBatch = 0
  const run = (command: string | null) => {
    if (!command) return
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
      stdio: 'ignore',
    })
    child.on('error', () => {
      /* never crash the harness over feedback */
    })
  }

  /** Fire a full feedback action: sound (+ repeat) and, on turn outcomes, optional toast / speech. */
  const feedback = (spec: string | undefined, title: string, message: string) => {
    const now = Date.now()
    if (now - lastBatch < config.minIntervalMs) return
    lastBatch = now
    run(soundCommand(spec, config.repeat))
    if (!title) return
    if (config.toast) run(toastCommand(title, message))
    if (config.speak) run(speakCommand(`${title}。${message}`))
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
    run(soundCommand(result.isError ? config.failureSound : config.successSound, config.repeat))
    return undefined
  }

  ctx.on('session/event', onTurnEnd)
  if (config.mode !== 'turn') {
    ctx.on('tools/result', onToolResult)
  }

  console.log(
    `[${name}] active mode=${config.mode} success="${config.successSound}" failure="${config.failureSound}"` +
      ` repeat=${config.repeat} toast=${config.toast} speak=${config.speak}` +
      (config.otherSound ? ` other="${config.otherSound}"` : ' other="(silent)"'),
  )
}