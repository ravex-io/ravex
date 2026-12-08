import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { ChatClient } from '@ravex/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const initializer = fileURLToPath(new URL('../../init/src/index.mjs', import.meta.url))
const RAVEX_DEPENDENCIES = { '@ravex/server': '0.2.0', '@ravex/client': '0.2.0' }

describe('Ravex initializer', () => {
  let app: string

  beforeEach(() => {
    app = mkdtempSync(join(tmpdir(), 'ravex-init-test-'))
  })

  afterEach(() => {
    rmSync(app, { force: true, recursive: true })
  })

  const write = (files: Record<string, string>) => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(app, file)), { recursive: true })
      writeFileSync(join(app, file), content)
    }
  }

  // An app that already depends on the local Ravex packages, so the initializer installs nothing.
  const existingApp = (manifest: Record<string, unknown>, files: Record<string, string> = {}) => {
    const dependencies = { ...RAVEX_DEPENDENCIES, ...(manifest.dependencies as object) }
    write({
      'package.json': JSON.stringify({ name: 'existing-app', ...manifest, dependencies }),
      ...files,
    })
    const scope = join(app, 'node_modules', '@ravex')
    mkdirSync(scope, { recursive: true })
    for (const name of ['server', 'client']) {
      const workspace = fileURLToPath(new URL(`../../${name}`, import.meta.url))
      symlinkSync(workspace, join(scope, name), 'junction')
    }
  }

  const run = (...args: string[]) =>
    spawnSync(process.execPath, args, { cwd: app, encoding: 'utf8', timeout: 8000 })
  const read = (file: string) => readFileSync(join(app, file), 'utf8')

  it('adds a runnable demo to an existing app and can be rerun', () => {
    existingApp({}, { 'index.js': 'console.log("Existing app")' })
    const manifest = read('package.json')

    const setup = run(initializer)
    expect(setup.status, setup.stderr).toBe(0)
    const demo = run('ravex/demo.mjs')
    expect(demo.status, demo.stderr).toBe(0)
    expect(demo.stdout).toContain('Bob received: Hello Bob!')
    const retry = run(initializer)
    expect(retry.status, retry.stderr).toBe(0)
    expect(retry.stdout).not.toContain('Created')
    expect(read('package.json')).toBe(manifest)
    expect(read('index.js')).toBe('console.log("Existing app")')
  })

  it('stops before installing dependencies if a setup file would be overwritten', () => {
    write({
      'package.json': '{"name":"existing-app"}',
      'ravex/server.mjs': 'export const existing = true',
    })

    const result = run(initializer)

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('already exists and differs from the starter')
    expect(read('package.json')).toBe('{"name":"existing-app"}')
    expect(read('ravex/server.mjs')).toBe('export const existing = true')
  })

  it('keeps an edited authenticate.mjs when rerun', () => {
    existingApp({})
    expect(run(initializer).status).toBe(0)
    write({ 'ravex/authenticate.mjs': 'export const authenticate = () => ({ id: "me" })' })

    const retry = run(initializer)

    expect(retry.status, retry.stderr).toBe(0)
    expect(read('ravex/authenticate.mjs')).toBe('export const authenticate = () => ({ id: "me" })')
  })

  describe('connecting to an existing server', () => {
    it('attaches Ravex to a node:http server that then carries chat messages', async () => {
      const server = [
        "import { createServer } from 'node:http'",
        '',
        "const server = createServer((req, res) => res.end('home'))",
        // eslint-disable-next-line no-template-curly-in-string -- Source code of the fixture app.
        'server.listen(0, () => console.log(`port ${server.address().port}`))',
        '',
      ].join('\n')
      existingApp({ type: 'module', scripts: { start: 'node server.js' } }, { 'server.js': server })

      const setup = run(initializer, '--apply')

      expect(setup.status, setup.stderr).toBe(0)
      expect(setup.stdout).toContain('Connected Ravex to your Node HTTP server in server.js:3')
      expect(read('server.js')).toBe(
        [
          "import { createServer } from 'node:http'",
          "import { attachRavex } from './ravex/server.mjs'",
          "import { authenticate } from './ravex/authenticate.mjs'",
          '',
          "const server = createServer((req, res) => res.end('home'))",
          'attachRavex(server, { authenticate })',
          // eslint-disable-next-line no-template-curly-in-string -- Source code of the fixture app.
          'server.listen(0, () => console.log(`port ${server.address().port}`))',
          '',
        ].join('\n'),
      )

      // Stand in for the app's own login check.
      write({
        'ravex/authenticate.mjs': [
          'const users = new Map([["alice-token", { id: "alice" }], ["bob-token", { id: "bob" }]])',
          'export const authenticate = ({ auth }) => users.get(auth.token) ?? null',
        ].join('\n'),
      })
      const child = spawn(process.execPath, ['server.js'], { cwd: app })
      const clients: ChatClient[] = []
      try {
        let output = ''
        while (!/port \d+/u.test(output)) {
          // eslint-disable-next-line no-await-in-loop -- Wait for the app to print its port.
          const [chunk] = await once(child.stdout, 'data')
          output += String(chunk)
        }
        const port = /port (\d+)/u.exec(output)?.[1]
        const url = `http://127.0.0.1:${port}`
        expect(await (await fetch(url)).text()).toBe('home')

        const connect = async (token: string) => {
          const client = new ChatClient({ url, auth: { token }, autoConnect: false })
          clients.push(client)
          const connected = new Promise<void>((resolve) => {
            client.rawSocket.once('connect', resolve)
          })
          client.connect()
          await connected
          return client
        }
        const [alice, bob] = await Promise.all([connect('alice-token'), connect('bob-token')])
        const room = await alice.createRoom({ type: 'group', name: 'Init', members: ['bob'] })
        const received = new Promise<{ content: string }>((resolve) => {
          bob.rawSocket.once('message:new', resolve)
        })
        await alice.sendMessage({ roomId: room.id, content: 'Hello from init' })
        const message = await received
        expect(message.content).toBe('Hello from init')
      } finally {
        for (const client of clients) client.disconnect()
        child.kill()
      }
    })

    it('captures the server returned by an Express listen call in CommonJS', () => {
      existingApp(
        { scripts: { start: 'node server.js' }, dependencies: { express: '^5.0.0' } },
        {
          'server.js': [
            "const express = require('express');",
            'const app = express();',
            '',
            'app.listen(3000, () => {',
            "  console.log('Listening');",
            '});',
            '',
          ].join('\n'),
        },
      )

      const setup = run(initializer, '--server-only', '--apply')

      expect(setup.status, setup.stderr).toBe(0)
      expect(read('server.js')).toBe(
        [
          "const express = require('express');",
          "const { attachRavex } = require('./ravex/server.mjs');",
          "const { authenticate } = require('./ravex/authenticate.mjs');",
          'const app = express();',
          '',
          'const server = app.listen(3000, () => {',
          "  console.log('Listening');",
          '});',
          'attachRavex(server, { authenticate });',
          '',
        ].join('\n'),
      )
      expect(run('--check', 'server.js').status).toBe(0)
    })

    it('follows the dev script to a Hono TypeScript entry', () => {
      existingApp(
        {
          type: 'module',
          scripts: { dev: 'tsx watch src/index.ts', start: 'node dist/index.js' },
          dependencies: { hono: '^4.0.0', '@hono/node-server': '^1.0.0' },
        },
        {
          'src/index.ts': [
            "import { serve } from '@hono/node-server'",
            "import { Hono } from 'hono'",
            '',
            'const app = new Hono()',
            '',
            'serve({ fetch: app.fetch, port: 3000 })',
            '',
          ].join('\n'),
        },
      )

      const setup = run(initializer, '--server-only', '--apply')

      expect(setup.status, setup.stderr).toBe(0)
      expect(read('src/index.ts')).toBe(
        [
          "import { serve } from '@hono/node-server'",
          "import { Hono } from 'hono'",
          "import { attachRavex } from '../ravex/server.mjs'",
          "import { authenticate } from '../ravex/authenticate.mjs'",
          '',
          'const app = new Hono()',
          '',
          'const server = serve({ fetch: app.fetch, port: 3000 })',
          'attachRavex(server, { authenticate })',
          '',
        ].join('\n'),
      )
    })

    it('attaches to the Fastify and NestJS servers before they listen', () => {
      existingApp(
        {
          scripts: { 'start:dev': 'nest start --watch' },
          dependencies: { '@nestjs/core': '^11.0.0' },
        },
        {
          'src/main.ts': [
            "import { NestFactory } from '@nestjs/core';",
            "import { AppModule } from './app.module';",
            '',
            'async function bootstrap() {',
            '  const app = await NestFactory.create(AppModule);',
            '  await app.listen(3000);',
            '}',
            'bootstrap();',
            '',
          ].join('\n'),
          'src/app.module.ts': 'export class AppModule {}\n',
        },
      )

      expect(run(initializer, '--server-only', '--apply').status).toBe(0)
      expect(read('src/main.ts')).toContain(
        '  attachRavex(app.getHttpServer(), { authenticate });\n  await app.listen(3000);',
      )

      write({
        'package.json': JSON.stringify({
          name: 'fastify-app',
          type: 'module',
          main: 'app.js',
          dependencies: { ...RAVEX_DEPENDENCIES, fastify: '^5.0.0' },
        }),
        'app.js': [
          "import Fastify from 'fastify'",
          'const fastify = Fastify()',
          'await fastify.listen({ port: 3000 })',
          '',
        ].join('\n'),
      })
      expect(run(initializer, '--server-only', '--apply').status).toBe(0)
      expect(read('app.js')).toContain(
        'attachRavex(fastify.server, { authenticate })\nawait fastify.listen({ port: 3000 })',
      )
    })

    it('shows the change without editing the file unless --apply is passed', () => {
      const server = "const http = require('http')\nhttp.createServer(() => {}).listen(3000)\n"
      existingApp({ main: 'server.js' }, { 'server.js': server })

      const setup = run(initializer, '--server-only')

      expect(setup.status, setup.stderr).toBe(0)
      expect(setup.stdout).toContain('Found your Node HTTP server in server.js:2.')
      expect(setup.stdout).toContain('+ const server = http.createServer(() => {}).listen(3000)')
      expect(read('server.js')).toBe(server)
    })

    it('reports an app that is already connected and leaves it unchanged', () => {
      const server = [
        "import { createServer } from 'node:http'",
        "import { attachRavex } from './ravex/server.mjs'",
        "import { authenticate } from './ravex/authenticate.mjs'",
        'const server = createServer()',
        'attachRavex(server, { authenticate })',
        'server.listen(3000)',
        '',
      ].join('\n')
      existingApp({ type: 'module', main: 'server.js' }, { 'server.js': server })

      const setup = run(initializer, '--apply')

      expect(setup.status, setup.stderr).toBe(0)
      expect(setup.stdout).toContain('Ravex is already attached in server.js.')
      expect(read('server.js')).toBe(server)
    })

    it('refuses --apply before installing anything when it cannot edit safely', () => {
      const cases: Record<string, string>[] = [
        // No Node HTTP server to attach to.
        { 'package.json': JSON.stringify({ name: 'app', dependencies: { next: '15.0.0' } }) },
        // Two servers: the initializer cannot know which one should carry chat.
        {
          'package.json': JSON.stringify({ name: 'app', main: 'index.js' }),
          'index.js':
            "const http = require('http')\nconst a = http.createServer()\nconst b = http.createServer()\n",
        },
        // A braceless if body cannot hold a new declaration.
        {
          'package.json': JSON.stringify({
            name: 'app',
            main: 'index.js',
            dependencies: { express: '5' },
          }),
          'index.js':
            "const app = require('express')()\nif (require.main === module) app.listen(3000)\n",
        },
        // The attach call would land inside a block comment.
        {
          'package.json': JSON.stringify({
            name: 'app',
            main: 'index.js',
            dependencies: { express: '5' },
          }),
          'index.js':
            "const app = require('express')()\nconst server = app.listen(3000) /* keep\n   alive */\n",
        },
        // A class field is not a statement.
        {
          'package.json': JSON.stringify({ name: 'app', main: 'index.js' }),
          'index.js':
            "const http = require('http')\nclass App {\n  server = http.createServer()\n  start() { this.server.listen(3000) }\n}\n",
        },
        // A metrics server next to the app's own: the initializer cannot tell which is the app.
        {
          'package.json': JSON.stringify({
            name: 'app',
            main: 'index.js',
            dependencies: { express: '5' },
          }),
          'index.js': "const app = require('./app')\nrequire('./metrics')\napp.listen(3000)\n",
          'app.js': "module.exports = require('express')()\n",
          'metrics.js': "const metrics = require('http').createServer()\nmetrics.listen(9100)\n",
        },
        // A wrapper class whose own listen() does not return the HTTP server.
        {
          'package.json': JSON.stringify({
            name: 'app',
            main: 'index.js',
            dependencies: { express: '5' },
          }),
          'index.js': "const { App } = require('./app')\nconst app = new App()\napp.listen()\n",
          'app.js':
            "const express = require('express')\nexports.App = class { listen() { express().listen(3000) } }\n",
        },
        // Socket.IO already answers /socket.io/ on this server.
        {
          'package.json': JSON.stringify({
            name: 'app',
            main: 'index.js',
            dependencies: { express: '5' },
          }),
          'index.js':
            "const { Server } = require('socket.io')\nconst app = require('express')()\nconst io = new Server(app.listen(3000))\nconst server = app.listen(3001)\n",
        },
      ]
      for (const files of cases) {
        rmSync(app, { force: true, recursive: true })
        mkdirSync(app)
        write(files)

        const result = run(initializer, '--apply')

        expect(result.status, result.stdout).toBe(1)
        expect(result.stderr).toMatch(/Ravex init: /u)
        expect(existsSync(join(app, 'ravex'))).toBe(false)
        expect(existsSync(join(app, 'node_modules'))).toBe(false)
      }
    })

    it('never edits files outside the app', () => {
      const outside = mkdtempSync(join(tmpdir(), 'ravex-init-outside-'))
      const server =
        "const http = require('http')\nconst server = http.createServer()\nserver.listen(3000)\n"
      try {
        writeFileSync(join(outside, 'server.js'), server)
        existingApp({ scripts: { start: 'node lib/server.js' } })
        symlinkSync(outside, join(app, 'lib'), 'junction')

        for (const args of [
          [],
          ['--entry', join(outside, 'server.js')],
          ['--entry', 'lib/server.js'],
        ]) {
          const result = run(initializer, '--server-only', '--apply', ...args)
          expect(result.status, result.stdout).toBe(1)
        }
        expect(readFileSync(join(outside, 'server.js'), 'utf8')).toBe(server)
      } finally {
        rmSync(outside, { force: true, recursive: true })
      }
    })
  })
})
