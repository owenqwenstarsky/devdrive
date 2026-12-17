// Sites service entry (pnpm sites): listens on SITES_PORT (default 3100) until SIGTERM. In Compose
// the port is published on host loopback only, where the host's Tailscale client proxies the
// svc:sites Tailscale Service to it.
import { createServer } from 'node:http'
import { db } from '../../../packages/database/src/client'
import { sitesHandler } from './server'

export function start(port = Number(process.env.SITES_PORT) || 3100) {
  const server = createServer(sitesHandler())
  server.listen(port)
  process.on('SIGTERM', () => {
    server.close(() => void db.$disconnect().finally(() => process.exit(0)))
  })
  return server
}
start()
