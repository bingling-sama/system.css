import { watch } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import build from './build.js'

const root = fileURLToPath(new URL('.', import.meta.url))
await build()
const server = await createServer({
  configFile: false,
  root: fileURLToPath(new URL('./dist', import.meta.url)),
  server: { host: '127.0.0.1', port: 3000, strictPort: true },
})
await server.listen()
server.printUrls()

let rebuilding = Promise.resolve()
const watchers = ['style.css', 'docs', 'fonts', 'icon'].map((source) =>
  watch(path.join(root, source), { recursive: source !== 'style.css' }, () => {
    rebuilding = rebuilding
      .then(() => build())
      .then(() => server.ws.send({ type: 'full-reload' }))
      .catch((error) => console.error(error))
  }),
)

async function close() {
  for (const watcher of watchers) watcher.close()
  await rebuilding
  await server.close()
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
