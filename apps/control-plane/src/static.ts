import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FastifyInstance } from 'fastify'

// Register only the exact compiled files, never a user-controlled path.
export function mountWeb(app: FastifyInstance) {
  const dir = fileURLToPath(new URL('../../web/dist', import.meta.url))
  const html = readFileSync(join(dir, 'index.html'))
  app.get('/', async (_req, reply) =>
    reply
      .type('text/html; charset=utf-8')
      .header(
        'Content-Security-Policy',
        "default-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      )
      .send(html),
  )
  for (const name of readdirSync(join(dir, 'assets'))) {
    if (!/^[a-zA-Z0-9_-]+\.(js|css)$/.test(name)) continue
    const type = name.endsWith('.js') ? 'text/javascript' : 'text/css'
    const file = readFileSync(join(dir, 'assets', name))
    app.get('/assets/' + name, async (_req, reply) =>
      reply
        .type(type + '; charset=utf-8')
        .header('Cache-Control', 'public,max-age=31536000,immutable')
        .send(file),
    )
  }
}
