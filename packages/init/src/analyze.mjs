// Finds the places in one source file where an HTTP server is created or starts listening, and
// describes how Ravex could be attached there. Read-only.
import {
  enclosingBrace,
  IN_EXPRESSION,
  TOP_LEVEL,
  lineEnd,
  lineNumber,
  lineStart,
  mask,
  matchClose,
  matchOpen,
  nextCode,
  previousCode,
  wordBefore,
} from './scan.mjs'

const HTTP = new Set(['http', 'https', 'node:http', 'node:https'])
export const SOCKET_IO = ['socket.io', '@nestjs/platform-socket.io']

// How sure a site is to be the app's main HTTP server.
export const CERTAIN = 3
export const LIKELY = 2
export const FALLBACK = 1

// Chained calls that return the same http.Server they are called on.
const SERVER_CHAIN = new Set(['listen', 'on', 'once', 'setTimeout', 'addListener'])
// Chained calls that return the same Fastify instance.
const FASTIFY_CHAIN = new Set(['withTypeProvider', 'decorate', 'addHook', 'setErrorHandler'])

// After these words a newline does not end the statement.
const NO_ASI_WORDS = new Set([
  'else',
  'do',
  'return',
  'throw',
  'await',
  'yield',
  'typeof',
  'void',
  'delete',
  'new',
  'in',
  'of',
  'instanceof',
  'case',
  'export',
  'default',
  'extends',
])
const CONTROL_WORDS = new Set(['if', 'while', 'for', 'with'])
const BLOCK_WORDS = new Set(['else', 'try', 'finally', 'do', 'static'])
// A line starting with one of these continues the previous statement.
export const CONTINUATION = new Set('.?([`+-*/%&|^,=<>!:'.split(''))
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/u
const LOOKBACK = 300

const escape = (text) => text.replaceAll(/[$.*+?^()[\]{}|\\]/gu, '\\$&')

// --- Imports ---------------------------------------------------------------------------------

const quoteAfter = (masked, from) => {
  const quotes = [masked.indexOf("'", from), masked.indexOf('"', from)].filter(
    (index) => index !== -1,
  )
  return quotes.length === 0 ? -1 : Math.min(...quotes)
}

const parseNamed = (text) =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter((entry) => entry && !entry.startsWith('type '))
    .map((entry) => entry.split(/\s+as\s+|\s*:\s*/u).map((name) => name.trim()))
    .map(([imported, local = imported]) => [imported, local])
    .filter(([imported, local]) => IDENTIFIER.test(imported) && IDENTIFIER.test(local))

// Parses an ESM import clause (`a, { b as c }`, `* as d`) or a require target (`e`, `{ f: g }`).
const parseClause = (clause) => {
  const result = { defaults: [], namespaces: [], named: [] }
  let text = clause.trim()
  if (text.startsWith('type ') || text.startsWith('typeof ')) return result
  const brace = text.indexOf('{')
  if (brace !== -1) {
    const close = text.indexOf('}', brace)
    if (close !== -1) result.named = parseNamed(text.slice(brace + 1, close))
    text = text.slice(0, brace)
  }
  for (const part of text.split(',')) {
    const entry = part.trim()
    const namespace = /^\*\s*as\s+([\w$]+)$/u.exec(entry)
    if (namespace) result.namespaces.push(namespace[1])
    else if (IDENTIFIER.test(entry)) result.defaults.push(entry)
  }
  return result
}

// Where an import statement ends: after the specifier, any `with { ... }`, and a `;` on that line.
const importEnd = (masked, close) => {
  let end = close + 1
  const attributes = /^\s*(?:with|assert)\s*\{/u.exec(masked.slice(end))
  if (attributes) end = matchClose(masked, end + attributes[0].length - 1) + 1
  const next = nextCode(masked, end)
  if (masked[next] === ';' && !masked.slice(end, next).includes('\n')) end = next + 1
  return end
}

const staticImport = (source, masked, match) => {
  const after = match.index + match[0].length
  const next = masked[nextCode(masked, after)]
  const quote = quoteAfter(masked, after)
  if (next === '(' || next === '.' || quote === -1) return null
  const clause = masked.slice(after, quote)
  const fromClause = /^([\s\S]*?)\bfrom\s*$/u.exec(clause)
  const bare = match[1] === 'import' && clause.trim() === ''
  if ((!fromClause && !bare) || (fromClause && /[;=()]/u.test(fromClause[1]))) return null
  const close = masked.indexOf(masked[quote], quote + 1)
  if (close === -1) return null
  return {
    kind: match[1],
    spec: source.slice(quote + 1, close),
    quote: masked[quote],
    start: match.index,
    end: importEnd(masked, close),
    direct: true,
    binding: parseClause(fromClause && match[1] === 'import' ? fromClause[1] : ''),
  }
}

const callImport = (source, masked, match) => {
  const [text, loader, quoteChar] = match
  const quote = match.index + text.length - 1
  const close = masked.indexOf(quoteChar, quote + 1)
  const paren = masked.indexOf('(', match.index)
  const closeParen = matchClose(masked, paren)
  if (close === -1 || closeParen === -1) return null
  const target = /(?:^|[;{}\s])(?:const|let|var)\s+([\w$]+|\{[^}]*\})\s*=\s*$/u.exec(
    masked.slice(Math.max(0, match.index - LOOKBACK), match.index),
  )
  const direct = masked[nextCode(masked, closeParen + 1)] !== '('
  const isRequire = loader === 'require'
  return {
    kind: isRequire ? 'require' : 'dynamic',
    spec: source.slice(quote + 1, close),
    quote: quoteChar,
    start: match.index,
    end: closeParen + 1,
    direct,
    binding: parseClause(isRequire && target && direct ? target[1] : ''),
  }
}

const findImports = (source, masked) =>
  [
    ...[...masked.matchAll(/(?<![\w$.])(import|export)\b/gu)].map((match) =>
      staticImport(source, masked, match),
    ),
    ...[...masked.matchAll(/(?<![\w$.])(require|import)\s*\(\s*(['"])/gu)].map((match) =>
      callImport(source, masked, match),
    ),
  ]
    .filter(Boolean)
    .sort((a, b) => a.start - b.start)

const bindings = (imports, specs) => {
  const result = { defaults: [], namespaces: [], named: new Map(), imported: false }
  for (const entry of imports.filter((candidate) => specs.has(candidate.spec))) {
    result.imported = true
    result.defaults.push(...entry.binding.defaults)
    result.namespaces.push(...entry.binding.namespaces)
    for (const [imported, local] of entry.binding.named) {
      result.named.set(imported, [...(result.named.get(imported) ?? []), local])
    }
  }
  return result
}

// Regex sources for calling `name` from a module: `ns.name(`, a named import, or the default.
const callees = (binding, name, callableDefault = false) => [
  ...[...binding.defaults, ...binding.namespaces].map(
    (local) => `${escape(local)}\\s*\\.\\s*${escape(name)}`,
  ),
  ...(binding.named.get(name) ?? []).map(escape),
  ...(callableDefault
    ? [...binding.defaults, ...(binding.named.get('default') ?? [])].map(escape)
    : []),
]

export const createContext = (source) => {
  const { masked, regions } = mask(source)
  return { source, masked, regions, imports: findImports(source, masked) }
}

// --- Statements -----------------------------------------------------------------------------

// Words that start a statement or declaration other than a class.
const HEADER_STOP = new Set([
  'function',
  'const',
  'let',
  'var',
  'if',
  'for',
  'while',
  'return',
  'import',
])

// Steps back over one token of a class header. Returns the next cursor, or a boolean verdict.
const classHeaderStep = (masked, cursor, state) => {
  const char = masked[cursor]
  if (char === ')' || char === ']' || (char === '}' && state.angle > 0)) {
    return matchOpen(masked, cursor) - 1
  }
  if (';{}(['.includes(char)) return false
  if (char === '>' && masked[cursor - 1] !== '=') state.angle += 1
  if (char === '<') state.angle = Math.max(0, state.angle - 1)
  if (!/[\w$]/u.test(char)) return cursor - 1
  const word = wordBefore(masked, cursor + 1)
  if (word === 'class') return true
  if (HEADER_STOP.has(word)) return false
  return cursor - word.length
}

// True when the `{` at brace opens a class body, e.g. `class A extends B<{ c: 1 }> implements D {`.
const opensClassBody = (masked, brace) => {
  const state = { angle: 0 }
  let cursor = brace - 1
  while (typeof cursor === 'number' && cursor >= 0) cursor = classHeaderStep(masked, cursor, state)
  return cursor === true
}

// The `{` enclosing index opens a block of statements (not a class body or object literal).
const inStatementBlock = (masked, index) => {
  const brace = enclosingBrace(masked, index)
  if (brace === TOP_LEVEL) return true
  if (brace === IN_EXPRESSION) return false
  const before = masked.slice(Math.max(0, brace - LOOKBACK), brace)
  if (opensClassBody(masked, brace)) return false
  const previous = previousCode(masked, brace)
  if (previous < 0) return true
  const char = masked[previous]
  if (';{})>'.includes(char)) return true
  // A TypeScript return type: `function f(): void {`
  if (/\)\s*:\s*[^{};=()]*$/u.test(before)) return true
  return BLOCK_WORDS.has(wordBefore(masked, previous + 1))
}

// After a newline, does the previous code allow a new statement to start (ASI)?
const asiAllows = (masked, previous) => {
  const char = masked[previous]
  if (char === ')') {
    const open = matchOpen(masked, previous)
    return open !== -1 && !CONTROL_WORDS.has(wordBefore(masked, previousCode(masked, open) + 1))
  }
  if (/[\w$]/u.test(char)) return !NO_ASI_WORDS.has(wordBefore(masked, previous + 1))
  return char === ']' || char === "'" || char === '"' || char === '`'
}

// True when index begins a statement in a block, where a declaration may be placed.
const isStatementStart = ({ masked }, index) => {
  if (!inStatementBlock(masked, index)) return false
  const previous = previousCode(masked, index)
  if (previous < 0 || ';{}'.includes(masked[previous])) return true
  return masked.slice(previous + 1, index).includes('\n') && asiAllows(masked, previous)
}

// The code before index on its line is only indentation.
const startsLine = ({ masked }, index) =>
  masked.slice(lineStart(masked, index), index).trim() === ''

// Follows `.name(...)` / `.name<T>(...)` chains after the call closing at `close`.
// Returns { close, names } or null when the chain cannot be followed.
const followChain = (masked, close) => {
  const names = []
  let end = close
  let dot = nextCode(masked, end + 1)
  while (masked[dot] === '.') {
    const nameStart = nextCode(masked, dot + 1)
    const name = /^[\w$]+/u.exec(masked.slice(nameStart))?.[0]
    let open = name ? nextCode(masked, nameStart + name.length) : -1
    if (masked[open] === '<') open = nextCode(masked, masked.indexOf('>', open) + 1)
    end = masked[open] === '(' ? matchClose(masked, open) : -1
    if (end === -1) return null
    names.push(name)
    dot = nextCode(masked, end + 1)
  }
  return { close: end, names }
}

// The statement ending with the expression closed at `close` must end on that line.
// Returns { semicolon, lineEnd } or null.
const statementEnd = ({ masked }, close) => {
  let cursor = close + 1
  while (masked[cursor] === ' ' || masked[cursor] === '\t') cursor += 1
  const semicolon = masked[cursor] === ';'
  if (semicolon) cursor += 1
  const end = lineEnd(masked, cursor)
  if (masked.slice(cursor, end).trim() !== '') return null
  if (!semicolon && CONTINUATION.has(masked[nextCode(masked, end)])) return null
  return { semicolon, lineEnd: end }
}

// Looks back from a call for `const name =`, `let name: T =`, or `name =` (each with optional
// `await`). Returns { name, start } when that declaration begins a statement.
const declarationBefore = (context, callStart) => {
  const windowStart = Math.max(0, callStart - LOOKBACK)
  const before = context.masked.slice(windowStart, callStart)
  const declaration =
    /(?<![\w$.])((?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::[^=;{}()]+)?=\s*(?:await\s+)?)$/u.exec(
      before,
    ) ?? /(?<![\w$.=!<>])(([\w$]+)\s*=\s*(?:await\s+)?)$/u.exec(before)
  if (!declaration) return null
  const start = windowStart + declaration.index
  const [, , name] = declaration
  return isStatementStart(context, start) ? { name, start } : null
}

const unsupported = (context, index) => ({ unsupported: lineNumber(context.source, index) })

/**
 * A site for a call whose result is the HTTP server:
 *  - `const s = call(...)` → attach `s` after the statement
 *  - `call(...)` as a whole statement → capture it in a new const, then attach it
 */
const serverCallSite = (context, call, { chain: chainNames, ...details }) => {
  const { masked } = context
  const close = matchClose(masked, call.open)
  const chain = close === -1 ? null : followChain(masked, close)
  const end =
    chain?.names.every((name) => chainNames.has(name)) && statementEnd(context, chain.close)
  if (!end) return unsupported(context, call.index)
  const declaration = declarationBefore(context, call.index)
  if (declaration)
    return { ...details, edit: 'after', name: declaration.name, at: declaration.start, end }
  const awaited = wordBefore(masked, previousCode(masked, call.index) + 1) === 'await'
  if (!awaited && isStatementStart(context, call.index))
    return { ...details, edit: 'capture', at: call.index, end }
  return unsupported(context, call.index)
}

// A site that inserts `attachRavex(target)` on its own line before the statement at index.
const beforeSite = (context, index, details) => {
  const { masked } = context
  const previous = previousCode(masked, index)
  const awaited = wordBefore(masked, previous + 1) === 'await'
  // `const address = await app.listen()` goes before the whole declaration.
  const start =
    declarationBefore(context, index)?.start ?? (awaited ? previous - 'await'.length + 1 : index)
  if (!isStatementStart(context, start) || !startsLine(context, start))
    return unsupported(context, index)
  return { ...details, edit: 'before', at: start }
}

const calls = (context, alternatives, prefix = '') => {
  if (alternatives.length === 0) return []
  const pattern = new RegExp(
    `(?<![\\w$.])${prefix}(?:${alternatives.join('|')})\\s*(?:<[^>]*>\\s*)?\\(`,
    'gu',
  )
  return [...context.masked.matchAll(pattern)].map((match) => ({
    index: match.index,
    open: match.index + match[0].length - 1,
    declaration: declarationBefore(context, match.index),
  }))
}

// A Fastify listen() call whose options do not name a host.
const hostless = ({ masked }, call) => {
  const close = matchClose(masked, call.open)
  return close === -1 || !/\bhost\b/u.test(masked.slice(call.open, close))
}

const listenCalls = (context, name) => calls(context, [`${escape(name)}\\s*\\.\\s*listen`])

// --- Finders, one per framework ----------------------------------------------------------------

// `const server = http.createServer(app)`, or `http.createServer(app).listen()` as a statement.
const httpSites = (context) => {
  const http = bindings(context.imports, HTTP)
  const inline = context.imports
    .filter((entry) => entry.kind === 'require' && HTTP.has(entry.spec))
    .map((entry) => ({
      entry,
      match: /^\s*\.\s*createServer\s*\(/u.exec(context.masked.slice(entry.end)),
    }))
    .filter(({ match }) => match)
    .map(({ entry, match }) => ({ index: entry.start, open: entry.end + match[0].length - 1 }))
  return [...calls(context, callees(http, 'createServer')), ...inline]
    .map((call) => ({
      call,
      site: serverCallSite(context, call, {
        chain: SERVER_CHAIN,
        framework: 'Node HTTP',
        rank: CERTAIN,
      }),
    }))
    .filter(
      ({ call, site }) =>
        site.edit !== 'capture' ||
        /\.\s*listen\s*\(/u.test(context.masked.slice(call.open, site.end.lineEnd)),
    )
    .map(({ site }) => site)
}

// Hono on Node: `serve({ fetch: app.fetch })` returns the http.Server.
const honoSites = (context) => {
  const hono = bindings(context.imports, new Set(['@hono/node-server']))
  return ['serve', 'createAdaptorServer'].flatMap((name) =>
    calls(context, callees(hono, name)).map((call) =>
      serverCallSite(context, call, { chain: SERVER_CHAIN, framework: 'Hono', rank: CERTAIN }),
    ),
  )
}

// NestJS: `const app = await NestFactory.create(AppModule)`; attach before `await app.listen()`.
const nestSites = (context, handled) => {
  const nest = bindings(context.imports, new Set(['@nestjs/core']))
  const factories = (nest.named.get('NestFactory') ?? []).map(
    (name) => `${escape(name)}\\s*\\.\\s*create`,
  )
  return calls(context, factories).flatMap((call) => {
    const name = call.declaration?.name
    const listens = name ? listenCalls(context, name) : []
    if (listens.length === 0) return [unsupported(context, call.index)]
    handled.add(name)
    return listens.map((listen) =>
      beforeSite(context, listen.index, {
        framework: 'NestJS',
        rank: CERTAIN,
        target: `${name}.getHttpServer()`,
        receiver: name,
      }),
    )
  })
}

// Fastify: attach `app.server` before `app.listen()`, or else after the instance is created.
const fastifySites = (context, handled) => {
  const fastify = bindings(context.imports, new Set(['fastify']))
  // `const app = require('fastify')({ logger: true })`
  const required = context.imports
    .filter((entry) => entry.kind === 'require' && entry.spec === 'fastify' && !entry.direct)
    .map((entry) => ({
      index: entry.start,
      open: nextCode(context.masked, entry.end),
      declaration: declarationBefore(context, entry.start),
    }))
  return [...calls(context, callees(fastify, 'fastify', true)), ...required]
    .filter((call) => call.declaration)
    .flatMap((call) => {
      const { name } = call.declaration
      handled.add(name)
      const details = { framework: 'Fastify', target: `${name}.server`, receiver: name }
      const listens = listenCalls(context, name)
      if (listens.length > 0) {
        return listens.map((listen) =>
          beforeSite(context, listen.index, {
            ...details,
            rank: CERTAIN,
            hostless: hostless(context, listen),
          }),
        )
      }
      const site = serverCallSite(context, call, {
        chain: FASTIFY_CHAIN,
        ...details,
        rank: FALLBACK,
      })
      return site.edit === 'after' ? [site] : []
    })
}

// Express and Koa apps declared in this file: name → framework.
// The name an app is assigned to: `const app = express()`, or `, app = express()` in a list.
const appName = (context, call) => {
  if (call.declaration) return call.declaration.name
  const before = context.masked.slice(Math.max(0, call.index - LOOKBACK), call.index)
  return /,\s*([\w$]+)\s*=\s*$/u.exec(before)?.[1]
}

const localApps = (context) => {
  const apps = new Map()
  const express = bindings(context.imports, new Set(['express']))
  const koa = bindings(context.imports, new Set(['koa']))
  const found = [
    ...calls(context, callees(express, 'express', true)).map((call) => [call, 'Express']),
    ...calls(context, callees(koa, 'Koa', true), 'new\\s+').map((call) => [call, 'Koa']),
  ]
  for (const [call, framework] of found) {
    const name = appName(context, call)
    if (name) apps.set(name, framework)
  }
  return apps
}

// `app.listen()` on an Express or Koa app returns the http.Server. For an app imported from
// another file, the framework is taken from package.json.
// Local names bound by imports and requires in this file: name → module specifier.
const importedNames = (imports) => {
  const names = new Map()
  for (const { spec, binding } of imports) {
    for (const local of [...binding.defaults, ...binding.namespaces]) names.set(local, spec)
    for (const [, local] of binding.named) names.set(local, spec)
  }
  return names
}

// `app.listen()` on an Express or Koa app returns the http.Server. For an app imported from
// another file, the framework is taken from package.json.
const listenSites = (context, frameworks, handled) => {
  const apps = localApps(context)
  const imported = importedNames(context.imports)
  const otherServer = ['fastify', '@nestjs/core', '@hono/node-server'].some((spec) =>
    context.imports.some((entry) => entry.spec === spec),
  )
  const guessed = ['Express', 'Koa', 'Fastify', 'NestJS'].filter((name) => frameworks.has(name))
  const guessable = !otherServer && guessed.length === 1 && guessed[0] !== 'NestJS'
  return [...context.masked.matchAll(/(?<![\w$.])([\w$]+)\s*\.\s*listen\s*\(/gu)]
    .filter((match) => !handled.has(match[1]))
    .flatMap((match) => {
      const receiver = match[1]
      const call = { index: match.index, open: match.index + match[0].length - 1 }
      const local = apps.get(receiver)
      if (local) {
        const details = { chain: SERVER_CHAIN, framework: local, rank: CERTAIN, receiver }
        return [serverCallSite(context, call, details)]
      }
      if (!guessable) return []
      // Only an app imported from another file: a local object may be a wrapper class or a
      // non-HTTP server whose listen() returns something else.
      const receiverSpec = imported.get(receiver)
      if (!receiverSpec?.startsWith('.')) return [unsupported(context, match.index)]
      const [framework] = guessed
      const details = { framework, rank: LIKELY, receiver, receiverSpec }
      return framework === 'Fastify'
        ? [
            beforeSite(context, match.index, {
              ...details,
              target: `${receiver}.server`,
              hostless: hostless(context, call),
            }),
          ]
        : [serverCallSite(context, call, { chain: SERVER_CHAIN, ...details })]
    })
}

/**
 * Analyzes one file. `frameworks` is the set of server frameworks in package.json, used when a
 * file starts a server that it imported from another file.
 */
export const analyzeFile = (source, frameworks) => {
  const context = createContext(source)
  const { masked, imports } = context
  const result = {
    context,
    sites: [],
    unsupported: [],
    wired: false,
    runtime: null,
    socketIo: null,
  }

  result.wired =
    /(?<![\w$.])attachRavex\s*\(/u.test(masked) ||
    imports.some(
      (entry) =>
        entry.spec === '@ravex/server' || /(?:^|\/)ravex\/server(?:\.mjs)?$/u.test(entry.spec),
    )
  if (result.wired) return result
  if (/(?<![\w$.])(?:Bun|Deno)\s*\.\s*serve\s*\(/u.test(masked)) result.runtime = 'Bun or Deno'
  result.socketIo = SOCKET_IO.find((name) => imports.some((entry) => entry.spec === name)) ?? null

  const handled = new Set()
  const http = httpSites(context)
  for (const site of http) if (site.name) handled.add(site.name)
  const found = [
    ...http,
    ...honoSites(context),
    ...nestSites(context, handled),
    ...fastifySites(context, handled),
  ]
  found.push(...listenSites(context, frameworks, handled))

  for (const site of found) {
    if (site.unsupported) result.unsupported.push(site.unsupported)
    else result.sites.push({ ...site, line: lineNumber(context.source, site.at) })
  }
  return result
}
