import { ChatEngine } from '@ravex/server'

// Attach this to your app's HTTP server before it starts listening.
export const attachRavex = (server, options) => {
  if (typeof options?.authenticate !== 'function') {
    throw new TypeError('Pass an authenticate callback that verifies your app’s credentials.')
  }

  return new ChatEngine(server, options)
}
