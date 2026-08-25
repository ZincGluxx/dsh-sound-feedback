// Unit tests for dsh-task-toast pure logic (no sound device, no dsh boot).
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  defaultConfig,
  classifyTurnEnd,
  soundCommand,
  toastCommand,
  speakCommand,
  xmlEscape,
  shq,
  SYSTEM_SOUNDS,
  LINUX_SOUNDS,
  DARWIN_SOUNDS,
  name,
} from '../dist/index.js'

test('plugin name is stable', () => {
  assert.equal(name, 'dsh-task-toast')
})

test('every declared system sound builds a resolving PowerShell command', () => {
  for (const key of Object.keys(SYSTEM_SOUNDS)) {
    const command = soundCommand(key)
    assert.ok(command, `expected a command for "${key}"`)
    assert.ok(command.includes('Media.SoundPlayer'), command)
    assert.ok(command.includes('.PlaySync()'), command)
  }
})

test('registry-backed sounds query AppEvents with media fallbacks', () => {
  const failure = soundCommand('hand')
  assert.ok(failure.includes("$ev='SystemHand'"), failure)
  assert.ok(failure.includes('Windows Foreground.wav'), 'hand fallback')
})

test('media-only sounds (empty event) pick the first existing file', () => {
  const success = soundCommand('chimes')
  assert.ok(!success.includes('$ev='), 'chimes has no AppEvents lookup')
  assert.ok(success.includes('chimes.wav'), success)
  const tada = soundCommand('tada')
  assert.ok(tada.includes('tada.wav'), tada)
})

test('repeat > 1 wraps the play in a PowerShell ForEach loop', () => {
  const once = soundCommand('hand')
  assert.ok(!once.includes('ForEach-Object'), 'repeat 1 must not loop')
  const thrice = soundCommand('hand', 3)
  assert.ok(thrice.includes('1..3 | ForEach-Object'), thrice)
  assert.ok(thrice.includes('Start-Sleep -Milliseconds 300'), thrice)
  // Explicit .wav path with repeat
  const pathLoop = soundCommand('C:\\sounds\\alert.wav', 2)
  assert.ok(pathLoop.includes('1..2 | ForEach-Object'), pathLoop)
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

test('toast command embeds a ToastGeneric XML payload with escaped text', () => {
  const command = toastCommand('任务成功', '完成 <&> "quoted"')
  assert.ok(command.includes('ToastNotificationManager'), command)
  assert.ok(command.includes('ToastGeneric'), command)
  assert.ok(command.includes('任务成功'), command)
  assert.ok(command.includes('&lt;&amp;&gt;'), 'message must be XML-escaped')
  assert.ok(command.includes('&quot;quoted&quot;'), 'quotes must be XML-escaped')
})

test('toast command XML-escapes single quotes (not PowerShell-style)', () => {
  const command = toastCommand("it's done", 'ok')
  assert.ok(command.includes("it&apos;s done"), command)
  assert.ok(!command.includes("it''s done"), command)
})

test('xmlEscape covers the five XML entities', () => {
  assert.equal(xmlEscape(`<a & b> "c" 'd'`), '&lt;a &amp; b&gt; &quot;c&quot; &apos;d&apos;')
})

test('speak command wraps SAPI in a try/catch and escapes quotes', () => {
  const command = speakCommand("任务完成! it's fine")
  assert.ok(command.startsWith('try { (New-Object -ComObject SAPI.SpVoice).Speak('), command)
  assert.ok(command.includes("it''s fine"), command)
  assert.ok(command.includes('} catch { }'), command)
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
  assert.equal(defaultConfig.successSound, 'chimes')
  assert.equal(defaultConfig.failureSound, 'hand')
  assert.equal(defaultConfig.otherSound, '')
  assert.equal(defaultConfig.repeat, 1)
  assert.equal(defaultConfig.toast, true)
  assert.equal(defaultConfig.speak, false)
  assert.equal(defaultConfig.minIntervalMs, 1200)
  assert.deepEqual(defaultConfig.ignoreTools, [])
})

// ---------------------------------------------------------------------------
// Linux / macOS adaptation
// ---------------------------------------------------------------------------

test('linux sounds resolve freedesktop theme files with player probing', () => {
  for (const key of Object.keys(LINUX_SOUNDS)) {
    const command = soundCommand(key, 1, 'linux')
    assert.ok(command, `expected linux command for "${key}"`)
    assert.ok(command.includes('/usr/share/sounds/freedesktop/stereo/'), command)
    assert.ok(command.includes('paplay'), 'linux prefers paplay')
    assert.ok(command.includes('aplay'), 'linux falls back to aplay')
  }
  const hand = soundCommand('hand', 1, 'linux')
  assert.ok(hand.includes('dialog-error.oga'), hand)
})

test('linux sound repeat renders a POSIX while loop', () => {
  const thrice = soundCommand('hand', 3, 'linux')
  assert.ok(thrice.includes('while [ $n -lt 3 ]'), thrice)
  assert.ok(thrice.includes('sleep 0.3'), thrice)
})

test('darwin sounds resolve /System/Library/Sounds with afplay', () => {
  for (const key of Object.keys(DARWIN_SOUNDS)) {
    const command = soundCommand(key, 1, 'darwin')
    assert.ok(command, `expected darwin command for "${key}"`)
    assert.ok(command.includes('/System/Library/Sounds/'), command)
    assert.ok(command.includes('afplay'), command)
  }
  const hand = soundCommand('hand', 1, 'darwin')
  assert.ok(hand.includes('Sosumi.aiff'), hand)
})

test('an explicit audio path works on linux and darwin', () => {
  const linux = soundCommand('/home/u/ding.wav', 1, 'linux')
  assert.ok(linux.includes('/home/u/ding.wav'), linux)
  const darwin = soundCommand('/tmp/ding.aiff', 1, 'darwin')
  assert.ok(darwin.includes('/tmp/ding.aiff'), darwin)
})

test('shq shell-quotes text with the POSIX single-quote trick', () => {
  assert.equal(shq('plain'), "'plain'")
  assert.equal(shq("it's"), `'it'\\''s'`)
  assert.equal(shq(`a "b" c`), `'a "b" c'`)
})

test('linux toast uses notify-send with quoted args', () => {
  const command = toastCommand('任务成功', "it's done", 'linux')
  assert.ok(command.startsWith('notify-send -a dsh-task-toast'), command)
  assert.ok(command.includes("'任务成功'"), command)
  assert.ok(command.includes("'it'\\''s done'"), 'single quotes must be sh-escaped')
})

test('darwin toast uses osascript display notification', () => {
  const command = toastCommand('任务成功', '完成 <&> "quoted"', 'darwin')
  assert.ok(command.startsWith('osascript -e'), command)
  assert.ok(command.includes('display notification'), command)
  assert.ok(command.includes('with title'), command)
  assert.ok(command.includes('任务成功'), command)
  assert.ok(command.includes('&lt;&amp;&gt;'), 'darwin toast XML-escapes too')
})

test('linux speech probes spd-say then espeak', () => {
  const command = speakCommand('任务完成', 'linux')
  assert.ok(command.includes('spd-say'), command)
  assert.ok(command.includes('espeak-ng'), command)
  assert.ok(command.includes('espeak '), command)
})

test('darwin speech uses say with quoted text', () => {
  const command = speakCommand("任务完成! it's", 'darwin')
  assert.ok(command.startsWith('say '), command)
  assert.ok(command.includes("'任务完成! it'\\''s'"), command)
})

test('windows commands unchanged when platform is win32', () => {
  const hand = soundCommand('hand', 1, 'win32')
  assert.ok(hand.includes("$ev='SystemHand'"), hand)
  const toast = toastCommand('ok', 'msg', 'win32')
  assert.ok(toast.includes('ToastNotificationManager'), toast)
  const speak = speakCommand('ok', 'win32')
  assert.ok(speak.includes('SAPI.SpVoice'), speak)
})