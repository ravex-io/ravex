# @ravex/init

Run this from an existing app directory with a `package.json` and Node.js 20 or newer.

```sh
npx @ravex/init
node ravex/demo.mjs
```

The first command installs the Ravex server and client, writes their setup files under `ravex/`, and shows how to connect Ravex to your existing server. The demo starts a temporary server on your machine and prints `Bob received: Hello Bob!` when a message makes the full trip.

For separate backend and frontend packages, run `npx @ravex/init --server-only` in the backend and `npx @ravex/init --client-only` in the frontend. The demo is included when both SDKs are initialized together. Use `yarn node ravex/demo.mjs` in a Yarn Plug'n'Play project.

The initializer uses the package manager declared in `package.json` or indicated by the lockfile, with npm as the fallback. It preserves existing Ravex dependency ranges and refuses to overwrite custom files under `ravex/`. The generated files use APIs from Ravex 0.2.0 and include TypeScript declarations. If you already depend on an older version, upgrade it first.

## Connect to your app

The initializer looks for the file where your app starts its HTTP server. It follows your `dev`, `start` and `main` entries, and the local files they import. It recognizes Express, Koa, Fastify, Hono on Node (`@hono/node-server`), NestJS and plain `node:http` servers, then prints the change that connects Ravex there. To make that change for you, run:

```sh
npx @ravex/init --apply
```

It adds two imports and one `attachRavex` call, and leaves the rest of the file as it was. If it can't find your server, point it at the file with `--entry src/server.ts`. `--apply` only edits code it can change safely: one clearly identified server, in a JavaScript or TypeScript file inside your app (not JSX, build output or `node_modules`), with an edit that still parses. Otherwise it explains why and stops before installing anything. Then connect Ravex by hand as shown below.

To connect it by hand, call `attachRavex` with your Node HTTP server:

```js
import { attachRavex } from './ravex/server.mjs'
import { authenticate } from './ravex/authenticate.mjs'

attachRavex(httpServer, { authenticate })
```

| Framework | HTTP server to pass |
| --- | --- |
| Express, Koa | the return value of `app.listen(...)` |
| Fastify | `app.server` |
| Hono on Node | the return value of `serve(...)` |
| NestJS | `app.getHttpServer()`, before `await app.listen(...)` |
| `node:http` | the server from `createServer(...)` |

Next.js, Bun, Deno, Cloudflare Workers and other serverless platforms have no long-lived Node server to attach to. On those, run Ravex as its own process with `attachRavex(3001, { authenticate })`. Do the same if your app already uses Socket.IO, so the two don't share the `/socket.io/` path.

Next, open `ravex/authenticate.mjs`. It rejects every connection until you change it. Validate the token from `handshake.auth.token` with your app's existing session or token check. Return a user with a string `id` when it is valid, or `null` to reject the connection. Rerunning the initializer never overwrites this file.

On your frontend, pass the chat server URL and a function that returns the current user's login token. Ravex calls that function again when reconnecting.

```js
import { createRavexClient } from './ravex/client.mjs'

const chat = createRavexClient({ url: chatServerUrl, getToken })
```

For separate origins, configure your server to accept connections from your frontend origin. Use the [server documentation](https://github.com/ravex-io/ravex/blob/main/packages/server/README.md#authentication) for authentication options and the [client documentation](https://github.com/ravex-io/ravex/blob/main/packages/client/README.md#rooms-promise-based) for room and message APIs.
