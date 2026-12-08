import type { ChatClient, ChatClientOptions } from '@ravex/client'

export declare const createRavexClient: (
  options: Omit<ChatClientOptions, 'url' | 'auth'> & {
    url: string
    getToken: () => string | Promise<string>
  },
) => ChatClient
