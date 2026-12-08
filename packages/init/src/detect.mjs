// Finds the file where an existing app starts its HTTP server, and plans the edit that attaches
// Ravex there. Read-only: the caller applies the plan.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { analyzeFile, CERTAIN, FALLBACK, LIKELY, SOCKET_IO } from './analyze.mjs'
import { checkSyntax, planEdit, TYPESCRIPT, UnsafeEdit } from './edit.mjs'

const EXTENSIONS = ['.ts', '.mts', '.cts', '.tsx', '.js', '.mjs', '.cjs', '.jsx']
const JS_TO_TS = { '.js': ['.ts', '.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'], '.jsx': ['.tsx'] }
const BUILD_DIRECTORIES = new Set(['dist', 'build', 'out', '.output'])
// Build output only when a matching source file exists.
const MAYBE_BUILD_DIRECTORIES = new Set(['lib'])
const JSX = new Set(['.jsx', '.tsx'])
const SCRIPTS = ['dev', 'start', 'serve', 'server', 'start:dev', 'dev:server', 'start:server']
const CONVENTIONAL = [
  'src/server',
  'src/index',
  'src/main',
  'src/app',
  'server',
  'index',
  'main',
  'app',
]
const MAX_FILES = 300
const MAX_FILE_BYTES = 1_000_000

const FRAMEWORKS = [
  ['express', 'Express'],
  ['koa', 'Koa'],
  ['fastify', 'Fastify'],
  ['@nestjs/core', 'NestJS'],
  ['@hono/node-server', 'Hono'],
]
// Platforms without a long-lived Node HTTP server of the app's own.
const SERVERLESS = [
  ['next', 'Next.js'],
  ['nuxt', 'Nuxt'],
  ['@sveltejs/kit', 'SvelteKit'],
  ['@remix-run/node', 'Remix'],
  ['@react-router/node', 'React Router'],
  ['astro', 'Astro'],
  ['elysia', 'Elysia'],
  ['serverless-http', 'a serverless platform'],
  ['@vercel/node', 'Vercel'],
  ['wrangler', 'Cloudflare Workers'],
  ['hono', 'Hono'],
]
const STANDALONE =
  'run Ravex as its own server with attachRavex(3001, { authenticate }) and point the client at that port'

const isFile = (path) => {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
  } catch {
    return false
  }
}
const toPosix = (path) => path.split(sep).join('/')
const inside = (root, path) => {
  const rel = relative(root, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}
const segments = (root, path) => toPosix(relative(root, path)).split('/')

// Resolves a path the way Node and TypeScript do: exact file, `.js` → `.ts`, an added extension,
// or a directory index.
const resolveSource = (base) => {
  const extension = extname(base)
  const stem = base.slice(0, base.length - extension.length)
  return [
    base,
    ...(JS_TO_TS[extension] ?? []).map((ext) => stem + ext),
    ...EXTENSIONS.map((ext) => base + ext),
    ...EXTENSIONS.map((ext) => join(base, `index${ext}`)),
  ].find(isFile)
}

// The source file for build output such as dist/server.js or packages/api/dist/index.js:
// { build: false } for a source file, { build: true, source } for build output.
const buildSource = (root, real) => {
  const parts = segments(root, real)
  const index = parts.findIndex(
    (part) => BUILD_DIRECTORIES.has(part) || MAYBE_BUILD_DIRECTORIES.has(part),
  )
  if (index === -1 || index === parts.length - 1) return { build: false }
  const prefix = join(root, ...parts.slice(0, index))
  const stem = parts
    .slice(index + 1)
    .join('/')
    .replace(/\.[cm]?jsx?$/u, '')
  const source = [join(prefix, 'src', stem), join(prefix, stem)]
    .flatMap((base) => EXTENSIONS.map((ext) => base + ext))
    .find((candidate) => candidate !== real && isFile(candidate))
  if (MAYBE_BUILD_DIRECTORIES.has(parts[index]) && !source) return { build: false }
  return { build: true, source }
}

// Why a path cannot be read and edited, or { path } with its real path: inside the project,
// outside node_modules, and mapped from build output (dist/server.js) to its source.
const checkProjectFile = (root, path) => {
  if (!path) return { reason: 'does not exist' }
  const real = realpathSync(path)
  if (!inside(root, real)) return { reason: 'is outside this app' }
  if (segments(root, real).includes('node_modules')) return { reason: 'is inside node_modules' }
  const { build, source } = buildSource(root, real)
  if (!build) return { path: real }
  if (!source) return { reason: 'is build output with no matching source file' }
  return checkProjectFile(root, source)
}

const projectFile = (root, path) => checkProjectFile(root, path).path

// Shell words of a script, with quotes removed: `node "src/my server.js"` → node, src/my server.js
const shellWords = (command) =>
  [...command.matchAll(/"([^"]*)"|'([^']*)'|[^\s;&|()'"]+/gu)].map(
    ([word, double, single]) => double ?? single ?? word,
  )

const scriptEntries = (root, command) =>
  shellWords(command)
    .map((token) => token.replace(/^--?[\w-]+=/u, ''))
    .filter((value) => /^[\w./@ -]+$/u.test(value) && !value.startsWith('-'))
    .filter((value) => ['', ...EXTENSIONS].includes(extname(value)))
    .map((value) => resolveSource(resolve(root, value)))

// Candidate entry files, most likely first.
export const findEntries = (root, manifest) => {
  const scripts = manifest.scripts ?? {}
  const declared = [
    ...SCRIPTS.filter((name) => typeof scripts[name] === 'string').flatMap((name) =>
      scriptEntries(root, scripts[name]),
    ),
    ...['main', 'module']
      .filter((field) => typeof manifest[field] === 'string')
      .map((field) => resolveSource(resolve(root, manifest[field]))),
  ]
  const candidates = declared.some(Boolean)
    ? declared
    : CONVENTIONAL.map((name) => resolveSource(join(root, name)))
  return [...new Set(candidates.map((path) => projectFile(root, path)).filter(Boolean))]
}

const entryFile = (root, entry) => {
  if (!entry) throw new Error('--entry needs a file path.')
  const requested = resolve(root, entry)
  const found = resolveSource(requested)
  const checked = found
    ? checkProjectFile(root, found)
    : { reason: existsSync(requested) ? 'has no index file' : 'does not exist' }
  if (!checked.path) throw new Error(`--entry ${entry} ${checked.reason}.`)
  return checked.path
}

// Follows relative imports from the entries and analyzes each file it reaches.
const crawl = ({ root, entries, frameworks, follow }) => {
  const files = []
  const queue = [...entries]
  const seen = new Set(queue)
  while (queue.length > 0 && files.length < MAX_FILES) {
    const path = queue.shift()
    if (statSync(path).size <= MAX_FILE_BYTES) {
      const source = readFileSync(path, 'utf8')
      const analysis = analyzeFile(source, frameworks)
      files.push({ path, display: toPosix(relative(root, path)), analysis })
      const imported = follow
        ? analysis.context.imports
            .filter((entry) => entry.spec.startsWith('.'))
            .map((entry) => projectFile(root, resolveSource(resolve(dirname(path), entry.spec))))
            .filter((found) => found && !seen.has(found))
        : []
      for (const found of imported) seen.add(found)
      queue.push(...imported)
    }
  }
  return { files, truncated: queue.length > 0 }
}

// The sites that could be the app's server, after removing duplicates of the same server.
const candidateSites = (root, files) => {
  const all = files.flatMap((file) => file.analysis.sites.map((site) => ({ ...site, file })))
  const primary = all.filter((site) => site.rank !== FALLBACK)
  const sites = primary.length > 0 ? primary : all
  // `export const server = http.createServer(app)` in one file, and `server.listen()` in a file
  // that imports it from there: the same server.
  const created = new Set(
    sites
      .filter((site) => site.rank === CERTAIN && site.name)
      .map((site) => `${site.file.path}#${site.name}`),
  )
  return sites.filter((site) => {
    if (site.rank !== LIKELY || !site.receiverSpec) return true
    const from = projectFile(
      root,
      resolveSource(resolve(dirname(site.file.path), site.receiverSpec)),
    )
    return !created.has(`${from}#${site.receiver}`)
  })
}

const notesFor = (plan, { path, manifest, site }) => {
  const notes = []
  const typescript = TYPESCRIPT.has(extname(path))
  if (
    plan.format === 'commonjs' ||
    (typescript && manifest.type !== 'module' && !path.endsWith('.mts'))
  ) {
    notes.push(
      `${plan.format === 'commonjs' ? 'This file loads' : 'If this file compiles to CommonJS, it loads'} ravex/server.mjs with require(), which needs Node.js 20.19+ or 22.12+.`,
    )
  }
  const scripts = Object.values(manifest.scripts ?? {})
  if (typescript && scripts.some((script) => /\btsc\b/u.test(script))) {
    notes.push(
      'If you compile TypeScript into another folder, check that the ravex/ imports still resolve from there.',
    )
  }
  if (site.hostless) {
    notes.push(
      `Give ${site.receiver}.listen() an explicit host, such as '0.0.0.0'. With the default 'localhost', Fastify also opens a second server for 127.0.0.1 that Ravex is not attached to.`,
    )
  }
  return notes
}

// TypeScript's `"module": "node16"` refuses to import ES modules from CommonJS files.
const node16CommonJs = (root, path, manifest) => {
  const config = join(root, 'tsconfig.json')
  return (
    TYPESCRIPT.has(extname(path)) &&
    !path.endsWith('.mts') &&
    manifest.type !== 'module' &&
    isFile(config) &&
    /"module"\s*:\s*"node16"/iu.test(readFileSync(config, 'utf8'))
  )
}

// Reasons not to edit the file at all, before planning the edit.
const fileProblem = (root, path, manifest) => {
  if (JSX.has(extname(path))) return 'the initializer does not edit JSX files'
  if (statSync(path).nlink > 1) return 'it is a hard link shared with another file'
  if (node16CommonJs(root, path, manifest)) {
    return 'TypeScript\'s "module": "node16" setting cannot import ravex/*.mjs from CommonJS'
  }
  return null
}

const readyPlan = ({ root, site, manifest }) => {
  const { file } = site
  try {
    const problem = fileProblem(root, file.path, manifest)
    if (problem) throw new UnsafeEdit(problem)
    const plan = planEdit({ root, path: file.path, context: file.analysis.context, site, manifest })
    const before = file.analysis.context.source
    checkSyntax({ path: file.path, before, after: plan.source, format: plan.format })
    return {
      status: 'ready',
      framework: site.framework,
      path: file.display,
      absolutePath: file.path,
      line: site.line,
      before,
      after: plan.source,
      notes: notesFor(plan, { path: file.path, manifest, site }),
    }
  } catch (error) {
    if (!(error instanceof UnsafeEdit)) throw error
    return {
      status: 'unsafe',
      message: `Found your ${site.framework} server in ${file.display}:${site.line}, but could not edit it safely because ${error.message}. Attach Ravex there by hand.`,
    }
  }
}

const ambiguousPlan = (sites, entry) => {
  const files = new Set(sites.map((site) => site.file.display))
  if (files.size === 1 || entry) {
    const lines = sites.map((site) => site.line).join(', ')
    return {
      status: 'ambiguous',
      message: `Found more than one server in ${[...files].join(', ')} (lines ${lines}). Attach Ravex by hand to the one your chat clients connect to.`,
    }
  }
  const places = sites.map((site) => `${site.file.display}:${site.line}`).join(', ')
  return {
    status: 'ambiguous',
    message: `Found more than one server (${places}). Rerun with --entry <file> to choose one.`,
  }
}

const missingPlan = ({ files, truncated, dependencies, unsupported }) => {
  const runtime = files.find((file) => file.analysis.runtime)?.analysis.runtime
  const serverless = Object.hasOwn(dependencies, '@hono/node-server')
    ? undefined
    : SERVERLESS.find(([name]) => Object.hasOwn(dependencies, name))?.[1]
  if ((runtime || serverless) && unsupported.length === 0) {
    return {
      status: 'serverless',
      message: `Your app runs on ${runtime ?? serverless}, which has no Node.js HTTP server for Ravex to attach to. Instead, ${STANDALONE}.`,
    }
  }
  if (files.length === 0) {
    return {
      status: 'none',
      message: 'Could not find your app’s entry file. Rerun with --entry <file>.',
    }
  }
  const searched = truncated ? ` in the first ${MAX_FILES} files` : ''
  const hint =
    unsupported.length > 0
      ? `Server code at ${unsupported.join(', ')} is not in a form the initializer can edit, so attach Ravex there by hand.`
      : `Pass your Node HTTP server to attachRavex by hand, or, if your app is serverless, ${STANDALONE}.`
  return {
    status: 'none',
    message: `Could not find where your app starts its HTTP server${searched}. ${hint}`,
  }
}

/**
 * Plans how to attach Ravex to an existing app. Returns { status, ... }:
 *  - 'ready': { framework, path, absolutePath, line, before, after, notes }
 *  - 'wired': { path }, Ravex is already attached
 *  - 'conflict', 'unsafe', 'ambiguous', 'serverless', 'none': { message }
 */
export const planWiring = ({ root: directory, manifest, entry }) => {
  const root = realpathSync(directory)
  const dependencies = {
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
    ...manifest.optionalDependencies,
    ...manifest.dependencies,
  }
  const frameworks = new Set(
    FRAMEWORKS.filter(([name]) => Object.hasOwn(dependencies, name)).map(([, label]) => label),
  )
  const entries = entry === undefined ? findEntries(root, manifest) : [entryFile(root, entry)]
  const { files, truncated } = crawl({ root, entries, frameworks, follow: entry === undefined })

  const wired = files.find((file) => file.analysis.wired)
  if (wired) return { status: 'wired', path: wired.display }

  const sites = candidateSites(root, files)
  const unsupported = files.flatMap((file) =>
    file.analysis.unsupported.map((line) => `${file.display}:${line}`),
  )
  const socketIo =
    SOCKET_IO.find((name) => Object.hasOwn(dependencies, name)) ??
    files.find((file) => file.analysis.socketIo)?.analysis.socketIo
  if (sites.length > 0 && socketIo) {
    return {
      status: 'conflict',
      message: `Your app already uses ${socketIo}, and Ravex would answer the same /socket.io/ path on its server. Instead, ${STANDALONE}.`,
    }
  }
  if (sites.length === 1 && unsupported.length > 0) {
    const [site] = sites
    return {
      status: 'ambiguous',
      message: `Found a server in ${site.file.display}:${site.line}, and more server code at ${unsupported.join(', ')} that the initializer cannot edit. Attach Ravex by hand to the server your chat clients connect to.`,
    }
  }
  if (sites.length === 1) return readyPlan({ root, site: sites[0], manifest })
  if (sites.length > 1) return ambiguousPlan(sites, entry)
  return missingPlan({ files, truncated, dependencies, unsupported })
}
