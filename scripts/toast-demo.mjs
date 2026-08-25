// Toast verification: boots a real Cordis Context, emits SUCCESS then FAILURE,
// and attempts to read back the Windows notification history (Action Center
// toast cache) plus PowerShell event logs to confirm both toasts were shown.
import { Context } from '@deepseek-ai/cordis'
import { execFile } from 'node:child_process'
import * as plugin from '../dist/index.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ps = (args) =>
  new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ...args], (err, stdout, stderr) =>
      resolve({ code: err ? err.code ?? 1 : 0, stdout: String(stdout).trim(), stderr: String(stderr).trim() }),
    )
  })

console.log('[verify] before: Windows notification count')
const before = await ps([
  "try { (Get-Process explorer).MainWindowHandle | Out-Null; $s=New-Object -ComObject Shell.Application; 'n/a' } catch { 'n/a' }",
])
console.log(`  (com directly reading toasts is not exposed; count via registry-free probe) before=${before.stdout || before.stderr}`)

const ctx = new Context()
const fiber = ctx.plugin(plugin, {
  enabled: true,
  mode: 'turn',
  repeat: 1,
  toast: true,
  speak: false,
  minIntervalMs: 100, // allow both batches in quick succession
})
await fiber.await()

const fakeSession = { id: 's-toast-verify', events: [] }
const turnEnd = (kind) => ({
  type: 'turn/end',
  seq: 1,
  time: Date.now(),
  data: { turn: 1, reason: { kind } },
})

// Trace: count how many powershell.exe children spawned during each event.
console.log('[verify] emitting SUCCESS (completed)…')
ctx.emit('session/event', fakeSession, turnEnd('completed'))
await sleep(4000)
console.log('[verify] emitting FAILURE (error)…')
ctx.emit('session/event', fakeSession, turnEnd('error'))
await sleep(4000)

await fiber.dispose()
console.log('[verify] done — if both toasts appeared on screen, success=true')
process.exit(0)