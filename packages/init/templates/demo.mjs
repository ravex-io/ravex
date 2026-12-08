import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'

import { createRavexClient } from './client.mjs'
import { attachRavex } from './server.mjs'

const TIMEOUT_MS = 5000
const server = createServer()
const aliceToken = randomUUID()
const bobToken = randomUUID()
const users = new Map([
  [aliceToken, { id: 'alice' }],
  [bobToken, { id: 'bob' }],
])
const engine = attachRavex(server, {
  authenticate: ({ auth }) => users.get(auth.token) ?? null,
})
const clients = []

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`
  const connect = async (token) => {
    const client = createRavexClient({ url, getToken: () => token, autoConnect: false })
    clients.push(client)
    const connected = once(client.rawSocket, 'connect', { signal: AbortSignal.timeout(TIMEOUT_MS) })
    client.connect()
    await connected
    return client
  }
  const [alice, bob] = await Promise.all([connect(aliceToken), connect(bobToken)])

  const room = await alice.createRoom({ type: 'group', name: 'Demo', members: ['bob'] })
  const received = once(bob.rawSocket, 'message:new', { signal: AbortSignal.timeout(TIMEOUT_MS) })
  const [, [message]] = await Promise.all([
    alice.sendMessage({ roomId: room.id, content: 'Hello Bob!' }),
    received,
  ])
  assert.equal(message.content, 'Hello Bob!')
  console.log(`Bob received: ${message.content}`)
} finally {
  for (const client of clients) client.disconnect()
  engine.destroy()
  await engine.io.close()
}
