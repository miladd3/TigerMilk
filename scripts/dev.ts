// Development: the API server (restarts on change) and Vite (hot reload) together.
import { spawn } from 'node:child_process'

const procs = [
  spawn(process.execPath, ['--env-file-if-exists=factory.env', '--env-file-if-exists=tigermilk.env', '--watch', 'server/main.ts'], { stdio: 'inherit' }),
  spawn('npx', ['vite', 'web', '--port', '5173'], { stdio: 'inherit' }),
]
const stop = () => procs.forEach((p) => p.kill())
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
procs.forEach((p) => p.on('exit', stop))
