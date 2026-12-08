import { ChatClient } from '@ravex/client'

// getToken is called on every connection, including reconnects.
export const createRavexClient = ({ url, getToken, ...options }) =>
  new ChatClient({
    ...options,
    url: url.replace(/\/+$/, ''),
    auth: async () => ({ token: await getToken() }),
  })
