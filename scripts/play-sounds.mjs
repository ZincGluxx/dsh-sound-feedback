// Spawn the two generated sound commands exactly the way the plugin does:
// spawn('powershell.exe', ['-NoProfile','-NonInteractive','-Command', cmd],
//       { windowsHide: true, stdio: 'ignore' }) — no output capture.
import { spawn } from 'node:child_process'
import { soundCommand } from '../dist/index.js'

const play = (spec) =>
  new Promise((resolve, reject) => {
    const command = soundCommand(spec)
    console.log(`\nplaying "${spec}" via: ${command.slice(0, 70)}…`)
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, stdio: 'ignore' },
    )
    child.on('error', reject)
    child.on('exit', (code) => {
      console.log(`  exit code: ${code}`)
      resolve(code)
    })
  })

await play('asterisk') // success default
await play('hand')     // failure default
await play('C:\\Windows\\Media\\tada.wav') // explicit wav path
console.log('\nsound spawn verification complete')
process.exit(0)