// Unit tests for dsh-sound-feedback pure logic (no sound device, no dsh boot).
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  defaultConfig,
  classifyTurnEnd,
  soundCommand,
  SYSTEM_SOUNDS,
  name,
} from '../dist/index.js'

test('plugin name is stable', () => {
  assert.equal(name, 'dsh-sound-feedback')
})

test('every declared system sound builds a scheme-resolving PowerShell command', () => {
  for (const key of Object.keys(SYSTEM_SOUNDS)) {
    const command = soundCommand(key)
    assert.ok(command, `expected a command for "${key}"`)
    assert.ok(command.includes('AppEvents\\Schemes'), command)
    assert.ok(command.includes('Media.SoundPlayer'), command)
    assert.ok(command.includes('.PlaySync()'), command)
  }
  // Spot-check the two defaults.
  const success = soundCommand('asterisk')
  assert.ok(success.includes("$ev='SystemAsterisk'"), success)
  assert.ok(success.includes('Windows Background.wav'), 'asterisk fallback')
  const failure = soundCommand('hand')
  assert.ok(failure.includes("$ev='SystemHand'"), failure)
  assert.ok(failure.includes('Windows Foreground.wav'), 'hand fallback')
})

test('a .wav path becomes a SoundPlayer command with escaped quotes', () => {
  const command = soundCommand('C:\\Windows\\Media\\tada.wav')
  assert.equal(command, "(New-Object Media.SoundPlayer 'C:\\Windows\\Media\\tada.wav').PlaySync()")

  const quotey = soundCommand("C:\\sounds\\it's here.wav")
  assert.equal(quotey, "(New-Object Media.SoundPlayer 'C:\\sounds\\it''s here.wav').PlaySync()")
})

test('empty / unnamed specs are rejected', () => {
  assert.equal(soundCommand(''), null)
  assert.equal(soundCommand('   '), null)
  assert.equal(soundCommand(undefined), null)
})

test('turn-end reasons classify correctly', () => {
  assert.equal(classifyTurnEnd('completed'), 'success')
  assert.equal(classifyTurnEnd('error'), 'failure')
  assert.equal(classifyTurnEnd('aborted'), 'other')
  assert.equal(classifyTurnEnd('blocked'), 'other')
  assert.equal(classifyTurnEnd('max-tokens'), 'other')
  assert.equal(classifyTurnEnd('interrupted'), 'other')
  assert.equal(classifyTurnEnd('unknown-future-kinds'), 'other')
})

test('defaults match the documented behavior', () => {
  assert.equal(defaultConfig.enabled, true)
  assert.equal(defaultConfig.mode, 'turn')
  assert.equal(defaultConfig.successSound, 'asterisk')
  assert.equal(defaultConfig.failureSound, 'hand')
  assert.equal(defaultConfig.otherSound, '')
  assert.equal(defaultConfig.minIntervalMs, 1200)
  assert.deepEqual(defaultConfig.ignoreTools, [])
})