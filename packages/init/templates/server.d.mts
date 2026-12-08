import type { Authenticate, ChatEngine, ChatEngineOptions } from '@ravex/server'

export declare const attachRavex: (
  server: ConstructorParameters<typeof ChatEngine>[0],
  options: ChatEngineOptions & { authenticate: Authenticate },
) => ChatEngine
