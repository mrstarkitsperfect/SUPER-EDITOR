// Runs the API server and the Vite dev server together.
import { spawn } from 'node:child_process'

const procs = [
  spawn('npm', ['--prefix', 'server', 'run', 'dev'], { stdio: 'inherit', shell: process.platform === 'win32' }),
  spawn('npm', ['--prefix', 'web', 'run', 'dev'], { stdio: 'inherit', shell: process.platform === 'win32' }),
]
const stop = () => { procs.forEach((p) => p.kill()); process.exit() }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
procs.forEach((p) => p.on('exit', (code) => { if (code) stop() }))
