# Ravex

**Plug-and-play chat for Node.js**

Rooms, presence, typing, reactions and read receipts, attached to the server and login you already have.

[Documentation](https://ravex-io.github.io/docs) | [npm](https://www.npmjs.com/org/ravex) | [Changelog](./CHANGELOG.md) | [Report a problem](https://github.com/ravex-io/ravex/issues)

## Add Ravex to an existing app

There are two ways: give your coding agent a prompt, or follow the five steps yourself.

### Copy the prompt

Open your app in Claude Code, Cursor, Codex or a similar tool and paste this prompt. It has the agent install Ravex, connect it to your server and login, and test it. Review the change before you ship it, above all the login check.

<details>
<summary><strong>Show the prompt</strong> (then use the copy button in its top right corner)</summary>

<!-- A copy of app/lib/setup-prompt.ts in ravex-io/ravex-io.github.io. Change it there first. -->

```text
Add Ravex real-time chat to this app.

Ravex has two packages: @ravex/server attaches a chat engine to a Node.js HTTP server, and @ravex/client connects to it from the frontend. Read the documentation at https://ravex-io.github.io/llms-full.txt before you write code, and don't guess at APIs.

1. Look at the project first. Find where the HTTP server starts, how users log in (session cookie, JWT or something else), and where the frontend lives. If the project already uses a Ravex version below 0.2, upgrade it first.

2. In the directory of the backend's package.json, run the command that fits the app (in a pnpm project, use "pnpm dlx" instead of "npx --yes"):
   - Most Node.js servers: npx --yes @ravex/init --apply
   - Backend and frontend in separate packages: npx --yes @ravex/init --server-only --apply in the backend, then npx --yes @ravex/init --client-only in the frontend.
   - Next.js, a serverless platform, or an app that already uses Socket.IO: npx --yes @ravex/init, then run Ravex as a separate Node.js process that calls attachRavex(3001, { authenticate }). Add a package.json script for it. It doesn't load the framework's .env files, so pass them with --env-file, and run it with tsx if it imports TypeScript.
   The initializer installs the packages and writes setup files in ravex/. With --apply it also attaches Ravex to the server.
   - If it exits with code 1, it prints the reason. When it couldn't find or edit the server, nothing was changed: try again with --entry <file>, or run it without --apply and call attachRavex yourself.
   - If it exits with code 0, follow any notes it prints. A Fastify app needs an explicit host in app.listen: use "127.0.0.1" if it had none.
   - Don't edit or reformat the generated files in ravex/, except authenticate.mjs.

3. If ravex/demo.mjs exists, run: node ravex/demo.mjs
   It must print "Bob received: Hello Bob!".

4. Write the authenticate function. The generated ravex/authenticate.mjs rejects every connection until you do. In a TypeScript backend, write it in the app's own source instead, import it where attachRavex is called, and delete the unused ravex/authenticate.mjs and ravex/authenticate.d.mts.
   - Reuse the app's existing login check. Read a token from handshake.auth.token, or a session cookie from handshake.headers.cookie. With cookies, also reject a handshake.headers.origin that is missing or isn't where the app's frontend is served.
   - In a separate process, framework helpers such as cookies() from next/headers don't work. Call the function that verifies the token or session directly.
   - Return { id, username } for a signed-in user, with id as a non-empty string, and null for anyone else.
   - Never trust user details sent by the client, and don't use insecureTrustClientUser.
   - If the app has no login, stop and ask me how to identify users.

5. If there is a frontend, connect it with createRavexClient({ url, getToken }) from ravex/client.mjs.
   - Connect after the user signs in, not when a module loads, and call client.disconnect() when they sign out. A rejected client doesn't retry, and an open connection keeps acting as the same user.
   - Take the url from the frontend's configuration, or use location.origin when the same server serves the page. With cookies, pass getToken: () => "".
   - Log connection failures with client.rawSocket.on("connect_error", ...), because nothing else reports them.
   - If the frontend has no bundler, follow "Without a bundler" in the documentation.

6. Get room ids from createRoom. The server generates them, so a made-up id such as "general" fails. If it isn't clear which rooms the app needs, create them only in your test and ask me at the end.

7. Test the real app, not only the demo: two signed-in users exchange a message in a room, and a connection without a valid login is rejected. With cookie login, a Node.js test must send the cookie and origin itself; see "Testing from Node.js" in the documentation. Then run the project's own checks.

Follow the project's conventions and keep the change small. Don't build a chat UI unless I ask for one. When you're done, tell me what you changed, how you tested it, and what is left. Also tell me that rooms are lost when the server restarts, that messages aren't stored without a persistence adapter, and that signing out doesn't close chat connections open in other tabs or devices unless the server does it.
```

</details>

You can also copy it with one click [from the documentation](https://ravex-io.github.io/docs/getting-started#set-up-with-a-coding-agent).

### Or do it yourself

You need Node.js 20 or newer and an app with a Node.js HTTP server: Express, Koa, Fastify, Hono, NestJS or `node:http`. For Next.js, serverless platforms and apps that already use Socket.IO, see [running Ravex as its own process](https://ravex-io.github.io/docs/add-to-existing-app#serverless-platforms-and-socketio-apps).

#### 1. Install Ravex

Run this in the folder with your `package.json`:

```sh
npx @ravex/init
node ravex/demo.mjs
```

The first command installs both packages and writes setup files in `ravex/`. The second sends a message between two test users and prints `Bob received: Hello Bob!`.

If your backend and frontend have separate `package.json` files, run `npx @ravex/init --server-only` in the backend and `npx @ravex/init --client-only` in the frontend instead. There is no demo in that case, and in step 2 you run `npx @ravex/init --server-only --apply` in the backend.

#### 2. Connect it to your server

```sh
npx @ravex/init --apply
```

This finds where your app starts its HTTP server and attaches Ravex there. An Express app then looks like this:

```js
import express from 'express'
import { attachRavex } from './ravex/server.mjs'
import { authenticate } from './ravex/authenticate.mjs'

const app = express()

const server = app.listen(3000)
attachRavex(server, { authenticate })
```

If it can't edit your server safely, it says why and changes nothing. The [initializer guide](./packages/init/README.md) shows how to connect each framework by hand.

#### 3. Check who is connecting

Ravex rejects every connection until you verify your users. Replace the contents of `ravex/authenticate.mjs` with your app's own login check:

```js
// verifySession stands for your app's session or token check
import { verifySession } from '../auth.js'

export const authenticate = async (handshake) => {
  const session = await verifySession(handshake.auth.token)
  return session ? { id: String(session.userId), username: session.username } : null
}
```

In a TypeScript app, [write this function in your own source](https://ravex-io.github.io/docs/add-to-existing-app#typescript-apps) instead.

If your app uses a login cookie instead of a token, also check the origin, as shown in the [authentication guide](https://ravex-io.github.io/docs/guides/authentication#using-cookies).

#### 4. Connect your frontend

Do this after the user signs in, and call `chat.disconnect()` when they sign out. `getSessionToken` stands for your app's code that returns the user's login token. With a login cookie, use `getToken: () => ''`, because the browser sends the cookie itself.

Change the import path to match your file. If you don't use a bundler such as Vite, see [Without a bundler](https://ravex-io.github.io/docs/add-to-existing-app#without-a-bundler).

```js
import { createRavexClient } from './ravex/client.mjs'

const chat = createRavexClient({
  url: 'http://localhost:3000',
  getToken: () => getSessionToken(),
})

chat.onMessage((message) => {
  console.log(message.senderName, message.content)
})

chat.rawSocket.on('connect_error', (error) => {
  console.error('Chat could not connect:', error.message)
})
```

#### 5. Send a message

To try it, add `window.chat = chat` after the code from step 4, and remove it when you're done. Sign in to your app as two users in two different browsers, and keep both open. Then run this in the first browser's console:

```js
// 'bob' is the second user's id, the one that authenticate returns for them
const room = await chat.createRoom({ type: 'group', name: 'General', members: ['bob'] })
await chat.sendMessage({ roomId: room.id, content: 'Hello Bob!' })
```

The message appears in the console of both browsers, because `onMessage` runs for everyone in the room, including the sender. The server generates the room id, so use the one `createRoom` returns.

### Next steps

| To do this | Read |
|---|---|
| Save messages and load history | [Persistence](https://ravex-io.github.io/docs/guides/persistence) |
| Create, join and manage rooms | [Rooms](https://ravex-io.github.io/docs/client/rooms) |
| Show who is online or typing | [Presence and typing](https://ravex-io.github.io/docs/client/presence-typing) |
| Allow editing and deleting, change limits or turn on moderation | [Server configuration](https://ravex-io.github.io/docs/server/configuration) |
| Fix a connection that fails | [When it doesn't connect](https://ravex-io.github.io/docs/client/quick-start#when-it-doesnt-connect) |

## Features

- **Messages:** send, react and see read receipts. Editing and deleting are off until you turn them on.
- **Rooms:** direct and group chats that users can create, join and leave.
- **Presence:** see who is online, away or typing.
- **Your own login:** your server decides who can connect.
- **Abuse protection:** rate limits are on by default. You can also block abusive messages with TypeSafe AI, an outside service that needs your own API key.
- **TypeScript:** the server and client share the same types.

### What's not included

- **A chat interface.** Ravex handles the messaging, and you build the screens.
- **Saved messages.** Messages aren't stored unless you [connect a database](https://ravex-io.github.io/docs/guides/persistence).
- **Saved rooms.** Rooms are kept in memory and lost when the server restarts. After that, Ravex can't load their old messages, even from your database.

## Packages

| Package | What it does |
|---|---|
| [`@ravex/server`](./packages/server/README.md) | Runs the chat on your Node.js server. |
| [`@ravex/client`](./packages/client/README.md) | Connects your frontend to the chat. |
| [`@ravex/init`](./packages/init/README.md) | Adds both to an app you already have. |

## Contributing

Contributions are welcome. [CONTRIBUTING.md](./CONTRIBUTING.md) explains how to set up the project, run the tests and open a pull request.

## License

MIT © [gs-rumana](https://gs-rumana.com)
