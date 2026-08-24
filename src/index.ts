// dsh-sound-feedback — a DeepSeek Harness lifecycle/event plugin.
//
// Plays distinct Windows system sounds when a task (agent turn) succeeds or
// fails, so the user knows the current state without looking at the screen.
// Zero runtime npm dependencies: it only uses the `ctx` the host hands it and
// the Node builtin `node:child_process` (PowerShell plays the sound). Every
// non-builtin import below is `import type` and erased at compile time.
//
// Events used:
//   - `session/event` (emit) — watches `turn/end` records: `completed` plays
//     the success sound, `error` plays the failure sound, the remaining end
//     reasons (aborted / blocked / max-tokens / interrupted) are "other".
//   - `tools/result` (emit, optional) — per-tool-call feedback when
//     `mode: 'tool' | 'both'` is configured.
//
// Sound engine: Windows `System.Media.SystemSounds` (Asterisk, Hand, …) or any
// `.wav` path, played synchronously through a detached `powershell.exe`.
// Windows-only; on other platforms the plugin logs a warning and no-ops.

import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { ToolExecution, ToolExecutionResult } from '@deepseek-ai/dsh-tools'

// Plugin display name, shown in loader diagnostics and the config tree.
export const name = 'dsh-sound-feedback'

/**
 * Windows system-sound events, mapped to (a) the `AppEvents` registry event
 * name under `HKCU\AppEvents\Schemes\Apps\.Default` and (b) a fallback WAV
 * from `C:\Windows\Media` when the current sound scheme leaves the event
 * unset (or the registry entry is missing). `hand` is the classic "critical
 * stop" error chime; `asterisk` is the default notification ding.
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
  /** Sound for a successful outcome. Default `'asterisk'`. */
  successSound?: string
  /** Sound for a failed outcome. Default `'hand'` (critical stop). */
  failureSound?: string
  /** Sound for aborted / blocked / max-tokens / interrupted turns. Default `''` (silent). */
  otherSound?: string
  /** Minimum gap between two sounds, in ms, to avoid spam. Default `1200`. */
  minIntervalMs?: number
  /** Tool names never to beep in `tool`/`both` mode. Default `[]`. */
  ignoreTools?: string[]
}

export const defaultConfig: Required<Omit<SoundFeedbackConfig, 'ignoreTools'>> & {
  ignoreTools: string[]
} = {
  enabled: true,
  mode: 'turn',
  successSound: 'asterisk',
  failureSound: 'hand',
  otherSound: '',
  minIntervalMs: 1200,
  ignoreTools: [],
}

/**
 * Build the PowerShell command that plays `spec`, or `null` when the spec is
 * empty. Pure and unit-testable:
 *   - A known system-sound name resolves the user's current Windows sound
 *     scheme (registry `HKCU\AppEvents\...\<event>\.current`), falling back to
 *     WAVs shipped in `C:\Windows\Media` when the scheme leaves the event
 *     unset, then plays the resolved file synchronously.
 *   - Anything else is treated as a `.wav` path and played directly.
 * `PlaySync` keeps the spawned process alive until the sound finishes.
 * The generated script targets Windows PowerShell 5.1 (`powershell.exe`).
 */
export function soundCommand(spec: string | undefined): string | null {
  if (!spec) return null
  const s = spec.trim()
  if (!s) return null

  // System-sound name: resolve the scheme's registered WAV, with fallbacks.
  const resolved = SYSTEM_SOUNDS[s]
  if (resolved) {
    const event = resolved.event
    const fallbackList = resolved.fallbacks
      .map((f) => `'C:\\Windows\\Media\\${f}'`)
      .join(', ')
    const lines = [
      `$ev='${event}'`,
      `$p=(Get-ItemProperty "HKCU:\\AppEvents\\Schemes\\Apps\\.Default\\$ev\\.current" -ErrorAction SilentlyContinue).'(default)'`,
      `if(-not $p -or -not (Test-Path $p)){`,
      `  foreach($c in @(${fallbackList})){ if(Test-Path $c){ $p = $c; break } }`,
      `}`,
      `if($p){ (New-Object Media.SoundPlayer $p).PlaySync() }`,
    ]
    return lines.join('; ')
  }

  // Anything else: treat as an explicit .wav path.
  const escaped = s.replace(/'/g, "''")
  return `(New-Object Media.SoundPlayer '${escaped}').PlaySync()`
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

  // Throttled player. Every play spawns a detached powershell.exe that plays
  // the sound synchronously and exits; errors are ignored (e.g. missing
  // powershell, muted system, killed process — none of that must hurt DSH).
  let lastPlay = 0
  const play = (spec: string | undefined) => {
    const command = soundCommand(spec)
    if (!command) return
    const now = Date.now()
    if (now - lastPlay < config.minIntervalMs) return
    lastPlay = now
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true,
      stdio: 'ignore',
    })
    child.on('error', () => {
      /* never crash the harness over a sound */
    })
  }

  const onTurnEnd = (_session: Session, event: SessionEvent) => {
    if (event.type !== 'turn/end') return
    if (config.mode === 'tool') return
    const kind = classifyTurnEnd(event.data.reason.kind)
    if (kind === 'success') play(config.successSound)
    else if (kind === 'failure') play(config.failureSound)
    else play(config.otherSound)
  }

  const onToolResult = (exec: Readonly<ToolExecution>, result: Readonly<ToolExecutionResult>): undefined => {
    if (config.mode === 'turn') return
    if (config.ignoreTools.includes(exec.name)) return
    play(result.isError ? config.failureSound : config.successSound)
    return undefined
  }

  ctx.on('session/event', onTurnEnd)
  if (config.mode !== 'turn') {
    ctx.on('tools/result', onToolResult)
  }

  console.log(
    `[${name}] active mode=${config.mode} success="${config.successSound}" failure="${config.failureSound}"` +
      (config.otherSound ? ` other="${config.otherSound}"` : ' other="(silent)"'),
  )
}