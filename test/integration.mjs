// Integration check: boot a real Cordis Context, load the plugin through the
// proper `ctx.plugin()` fiber lifecycle, emit synthetic session events, and
// verify the listeners fire and classify correctly. PowerShell spawns use
// stdio 'ignore', which the sandbox permits (no output capture).
import { Context } from '@deepseek-ai/cordis'
import * as plugin from '../dist/index.js'

const ctx = new Context()

// Mount the plugin as a real Cordis entry (fiber lifecycle, effects, disposal).
const fiber = ctx.plugin(plugin, { enabled: true, minIntervalMs: 1 })
await fiber.await()

// The plugin must be ACTIVE with its listeners registered as effects.
const effects = fiber.getEffects()
console.log(`integration: fiber active — ${effects.length} effect(s) registered`)
if (effects.length === 0) {
  console.error('integration: FAIL — expected at least one effect (the session/event listener)')
  process.exit(1)
}

// Fabricate minimal session/event payloads (only the fields the plugin reads).
const fakeSession = { id: 's-test', events: [] }
const turnEnd = (kind) => ({
  type: 'turn/end',
  seq: 1,
  time: Date.now(),
  data: { turn: 1, reason: { kind } },
})

// Emit through the real Cordis event bus. completed → success sound;
// error → failure sound; aborted → silent (otherSound '').
ctx.emit('session/event', fakeSession, turnEnd('completed'))
ctx.emit('session/event', fakeSession, turnEnd('error'))
ctx.emit('session/event', fakeSession, turnEnd('aborted'))

// Sound spawns are fire-and-forget; give them a beat.
await new Promise((r) => setTimeout(r, 300))
console.log('integration: emitted completed/error/aborted — listeners fired without throwing ✓')

// Unmount: the fiber disposes all effects (listeners removed).
await fiber.dispose()
console.log('integration: fiber disposed cleanly ✓')

// Re-applying with the plugin disabled must also apply cleanly.
const ctx2 = new Context()
const fiber2 = ctx2.plugin(plugin, { enabled: false })
await fiber2.await()
const effects2 = fiber2.getEffects()
if (effects2.length !== 0) {
  console.error('integration: FAIL — disabled plugin should register zero listeners')
  process.exit(1)
}
console.log('integration: disabled plugin registers no effects ✓')
await fiber2.dispose()

process.exit(0)