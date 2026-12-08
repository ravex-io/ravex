#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, sep } from 'node:path'
import { parseArgs } from 'node:util'

import { planWiring } from './detect.mjs'
import { changedLines } from './edit.mjs'

const managers = {
  npm: { command: 'install', locks: ['package-lock.json', 'npm-shrinkwrap.json'] },
  pnpm: { command: 'add', locks: ['pnpm-lock.yaml', 'pnpm-workspace.yaml'] },
  yarn: { command: 'add', locks: ['yarn.lock'] },
  bun: { command: 'add', locks: ['bun.lock', 'bun.lockb'] },
}

const readManifest = (directory) => {
  const manifest = join(directory, 'package.json')
  if (!lstatSync(manifest, { throwIfNoEntry: false })) return undefined

  try {
    return JSON.parse(readFileSync(manifest, 'utf8'))
  } catch (error) {
    throw new Error(`Could not read ${manifest}`, { cause: error })
  }
}

const detectManager = (directory, manifest) => {
  const declared = manifest?.packageManager ?? manifest?.devEngines?.packageManager?.name
  if (typeof declared === 'string') {
    const [name] = declared.split('@')
    if (!Object.hasOwn(managers, name)) throw new Error(`Unsupported package manager: ${name}`)
    return name
  }

  const matches = Object.keys(managers).filter((name) =>
    managers[name].locks.some((file) =>
      lstatSync(join(directory, file), { throwIfNoEntry: false }),
    ),
  )
  if (matches.length > 1) {
    throw new Error(
      `Multiple package managers found in ${directory}. Set packageManager in package.json.`,
    )
  }
  if (matches.length === 1) return matches[0]

  const parent = dirname(directory)
  return parent === directory ? 'npm' : detectManager(parent, readManifest(parent))
}

const install = (manager, packages) => {
  const args = packages.length > 0 ? [managers[manager].command, ...packages] : ['install']
  console.log(`Installing dependencies with ${manager}`)
  // The executable and arguments come from fixed package manager and dependency lists.
  const result =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/c', manager, ...args], { stdio: 'inherit' })
      : spawnSync(manager, args, { stdio: 'inherit' })

  if (result.error) throw new Error(`Could not run ${manager}: ${result.error.message}`)
  if (result.status !== 0)
    throw new Error(`Installation failed. Fix the ${manager} error and rerun the initializer.`)
}

const isInstalled = (resolve, name) => {
  try {
    resolve(name)
    return true
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    return false
  }
}

const templatePath = (file) => new URL(`../templates/${file}`, import.meta.url)

// Files the user is expected to edit: created when missing, never compared or replaced.
const OWNED_FILES = new Set(['authenticate.mjs', 'authenticate.d.mts'])

const filesToCreate = (directory, files) => {
  const output = lstatSync(directory, { throwIfNoEntry: false })
  if (output && !output.isDirectory()) throw new Error(`${directory} must be a directory.`)

  return files.filter((file) => {
    const destination = join(directory, file)
    const existing = lstatSync(destination, { throwIfNoEntry: false })
    if (!existing) return true
    if (OWNED_FILES.has(file)) return false
    if (existing.isFile() && readFileSync(destination).equals(readFileSync(templatePath(file)))) {
      return false
    }
    throw new Error(
      `${destination} already exists and differs from the starter. Move it before running the initializer.`,
    )
  })
}

const AUTH_HINT =
  'Then verify users in ravex/authenticate.mjs. Until you do, it rejects every connection.'

const LINE_NUMBER_WIDTH = 4

const showEdit = (plan) => {
  console.log(`\n  ${plan.path}`)
  for (const change of changedLines(plan.before, plan.after)) {
    console.log(
      `  ${String(change.line ?? '').padStart(LINE_NUMBER_WIDTH)} ${change.sign} ${change.text}`,
    )
  }
  console.log('')
}

const applyEdit = (directory, plan) => {
  const path = plan.absolutePath
  const root = realpathSync(directory)
  const real = realpathSync(path)
  const stats = lstatSync(path)
  if (real !== path || !real.startsWith(`${root}${sep}`) || !stats.isFile() || stats.nlink > 1) {
    throw new Error(`${plan.path} moved while the initializer was running. Rerun it.`)
  }
  if (readFileSync(path, 'utf8') !== plan.before) {
    throw new Error(`${plan.path} changed while the initializer was running. Rerun it.`)
  }
  // Write a new file and rename it over the old one, so a link swapped in meanwhile is replaced
  // rather than followed.
  const temporary = join(dirname(path), `.${basename(path)}.ravex-${process.pid}`)
  writeFileSync(temporary, plan.after, { flag: 'wx', mode: stats.mode })
  renameSync(temporary, path)
}

const shellQuote = (value) =>
  /^[\w./@:-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`

// The command that applies the shown edit, with the options this run was given.
const applyCommand = ({ client, entry }) =>
  [
    'npx @ravex/init',
    client ? '' : '--server-only',
    '--apply',
    entry === undefined ? '' : `--entry ${shellQuote(entry)}`,
  ]
    .filter(Boolean)
    .join(' ')

const authenticateUnchanged = (directory) => {
  const path = join(directory, 'ravex', 'authenticate.mjs')
  return (
    lstatSync(path, { throwIfNoEntry: false })?.isFile() &&
    readFileSync(path).equals(readFileSync(templatePath('authenticate.mjs')))
  )
}

const reportWiring = (directory, plan, options) => {
  if (plan.status === 'wired') {
    console.log(`Ravex is already attached in ${plan.path}.`)
    if (authenticateUnchanged(directory)) console.log(AUTH_HINT.replace('Then verify', 'Verify'))
    return
  }
  if (plan.status !== 'ready') {
    console.log(`Ravex is not connected to your server yet. ${plan.message}`)
    return
  }
  const where = `your ${plan.framework} server in ${plan.path}:${plan.line}`
  if (options.apply) {
    console.log(`Connected Ravex to ${where}:`)
  } else {
    console.log(`Found ${where}.`)
    console.log(
      `Run ${applyCommand(options)} to connect Ravex there, or make this change yourself:`,
    )
  }
  showEdit(plan)
  console.log(options.apply ? `Review the change. ${AUTH_HINT}` : AUTH_HINT)
  for (const note of plan.notes) console.log(note)
}

// Plans the edit before anything is installed, so --apply fails without side effects.
const planServer = (directory, manifest, { apply, entry }) => {
  let plan = { status: 'none', message: '' }
  try {
    plan = planWiring({ root: directory, manifest, entry })
  } catch (error) {
    if (apply || entry !== undefined) throw error
    plan.message = `Could not inspect your app: ${error.message}`
  }
  if (apply && plan.status !== 'ready' && plan.status !== 'wired') throw new Error(plan.message)
  return plan
}

const setupFiles = ({ server, client }) => [
  ...(server ? ['server.mjs', 'server.d.mts', 'authenticate.mjs', 'authenticate.d.mts'] : []),
  ...(client ? ['client.mjs', 'client.d.mts'] : []),
  ...(server && client ? ['demo.mjs'] : []),
]

const init = (options) => {
  const { server, client, apply } = options
  const directory = process.cwd()
  const manifest = readManifest(directory)
  if (!manifest)
    throw new Error('Run this command from an existing app directory with a package.json.')

  const output = join(directory, 'ravex')
  const pending = filesToCreate(output, setupFiles(options))
  const plan = server ? planServer(directory, manifest, options) : undefined

  const dependencies = [...(server ? ['@ravex/server'] : []), ...(client ? ['@ravex/client'] : [])]
  const packages = dependencies
    .filter((name) => !Object.hasOwn(manifest.dependencies ?? {}, name))
    .map((name) => `${name}@~0.2.0`)
  const { resolve } = createRequire(join(directory, 'package.json'))
  if (packages.length > 0 || dependencies.some((name) => !isInstalled(resolve, name))) {
    install(detectManager(directory, manifest), packages)
  }

  // Check again: installing may have changed what is at ravex/.
  filesToCreate(output, setupFiles(options))
  mkdirSync(output, { recursive: true })
  if (realpathSync(output) !== join(realpathSync(directory), 'ravex')) {
    throw new Error(`${output} must be a directory inside this app.`)
  }
  for (const file of pending) {
    copyFileSync(templatePath(file), join(output, file), constants.COPYFILE_EXCL)
    console.log(`Created ravex/${file}`)
  }

  if (apply && plan.status === 'ready') applyEdit(directory, plan)

  if (server && client) console.log('Try it locally with node ravex/demo.mjs')
  if (server) reportWiring(directory, plan, options)
  if (client)
    console.log('Use ravex/client.mjs with your chat server URL and login token provider.')
}

try {
  const { values } = parseArgs({
    options: {
      help: { type: 'boolean', short: 'h' },
      'server-only': { type: 'boolean' },
      'client-only': { type: 'boolean' },
      apply: { type: 'boolean' },
      entry: { type: 'string' },
    },
  })

  if (values.help) {
    console.log(`Usage: npx @ravex/init [--server-only | --client-only] [--apply] [--entry <file>]

  --server-only    Set up only the server SDK (for a backend package)
  --client-only    Set up only the client SDK (for a frontend package)
  --apply          Edit the file that starts your HTTP server to attach Ravex
  --entry <file>   Look for your HTTP server in this file instead of detecting it`)
  } else {
    if (values['server-only'] && values['client-only']) {
      throw new Error('Choose either --server-only or --client-only.')
    }
    if ((values.apply || values.entry !== undefined) && values['client-only']) {
      throw new Error(
        '--apply and --entry set up the server, so they cannot be used with --client-only.',
      )
    }
    init({
      server: !values['client-only'],
      client: !values['server-only'],
      apply: values.apply ?? false,
      entry: values.entry,
    })
  }
} catch (error) {
  console.error(`Ravex init: ${error.message}`)
  process.exitCode = 1
}
