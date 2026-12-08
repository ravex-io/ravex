// Builds the edit that attaches Ravex at a server site, and checks it before anything is written.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, relative, sep } from 'node:path'

import { CONTINUATION } from './analyze.mjs'
import { enclosingBrace, insideLiteral, lineEnd, lineStart, nextCode, TOP_LEVEL } from './scan.mjs'

export const TYPESCRIPT = new Set(['.ts', '.mts', '.cts', '.tsx'])
// Code that starts with one of these would continue a statement that has no semicolon.
const ASI_HAZARD = new Set(['(', '[', '`', '+', '-', '/'])
const REQUIRE_LINE =
  /^\s*(?:(?:const|let|var)\s+(?:[\w$]+|\{[^}]*\})\s*=\s*)?require\s*\(\s*(['"])\s*\1\s*\)[\w$.()'"\s]*;?\s*$/u

export class UnsafeEdit extends Error {}

// File extensions that make `node --check` parse a JavaScript or TypeScript file as each format.
const CHECK_EXTENSIONS = { esm: ['.mjs', '.mts'], commonjs: ['.cjs', '.cts'] }

const moduleFormat = (path, context, manifest) => {
  const extension = extname(path)
  if (extension === '.cjs' || extension === '.cts') return 'commonjs'
  if (extension === '.mjs' || extension === '.mts') return 'esm'
  if (context.imports.some((entry) => entry.kind === 'import' || entry.kind === 'export'))
    return 'esm'
  if (context.imports.some((entry) => entry.kind === 'require')) return 'commonjs'
  return manifest.type === 'module' || TYPESCRIPT.has(extension) ? 'esm' : 'commonjs'
}

const freeName = (masked, names) =>
  names.find((name) => !new RegExp(`(?<![\\w$])${name}(?![\\w$])`, 'u').test(masked))

const usesSemicolons = (masked) => {
  const ends = masked.match(/[;)][ \t]*$/gmu) ?? []
  const semicolons = ends.filter((end) => end.startsWith(';')).length
  return semicolons > 0 && semicolons >= ends.length - semicolons
}

const specifier = (root, path, file) => {
  const rel = relative(dirname(path), join(root, 'ravex', file))
    .split(sep)
    .join('/')
  return rel.startsWith('.') ? rel : `./${rel}`
}

// The first line of code, after a hashbang, byte order mark, comments and directives.
const firstCodeLine = (source, masked) => {
  let cursor = nextCode(masked, 0)
  let directive = /^(['"])\s*\1[ \t]*;?[ \t]*(?:\r?\n|$)/u.exec(masked.slice(cursor))
  while (directive) {
    cursor = nextCode(masked, cursor + directive[0].length)
    directive = /^(['"])\s*\1[ \t]*;?[ \t]*(?:\r?\n|$)/u.exec(masked.slice(cursor))
  }
  const at = lineStart(masked, cursor)
  return { at: at === 0 && source.startsWith('﻿') ? 1 : at, after: false }
}

// ESM: after the last top-level import (on a new line).
const esmPosition = ({ source, masked, imports }) => {
  const last = imports
    .filter((entry) => entry.kind === 'import' && enclosingBrace(masked, entry.start) === TOP_LEVEL)
    .at(-1)
  if (!last) return firstCodeLine(source, masked)
  const end = lineEnd(masked, last.end)
  if (masked.slice(last.end, end).trim() === '') return { at: end, after: true }
  // Code follows the import on its line: go before the import instead.
  const start = lineStart(masked, last.start)
  if (masked.slice(start, last.start).trim() === '') return { at: start, after: false }
  throw new UnsafeEdit('its imports share a line with other code')
}

// CommonJS: after the block of one-line `require` statements at the top of the file, and
// always before the attach call.
const commonjsPosition = ({ source, masked }, siteStart) => {
  let position = firstCodeLine(source, masked)
  let cursor = position.at
  while (cursor < siteStart) {
    const end = lineEnd(masked, cursor)
    const line = masked.slice(cursor, end)
    const blank = line.trim() === ''
    const continued =
      !line.trimEnd().endsWith(';') && CONTINUATION.has(masked[nextCode(masked, end)])
    if (!blank && (!REQUIRE_LINE.test(line) || continued)) break
    if (!blank) position = { at: end, after: true }
    const newline = masked.indexOf('\n', end)
    cursor = newline === -1 ? siteStart : newline + 1
  }
  return position
}

const hazardAfter = (masked, index) => ASI_HAZARD.has(masked[nextCode(masked, index)])

const statementInsertions = ({ context, site, call, semi, newline }) => {
  const { source, masked } = context
  const indent = /^[ \t]*/u.exec(source.slice(lineStart(source, site.at)))[0]
  if (site.edit === 'before') {
    return [
      { at: lineStart(source, site.at), text: `${indent}${call(site.target)}${semi}${newline}` },
    ]
  }
  const insertions = []
  let target = site.target ?? site.name
  if (site.edit === 'capture') {
    target = freeName(masked, ['server', 'httpServer', 'ravexHttpServer'])
    if (!target) throw new UnsafeEdit('it already uses the names Ravex needs')
    insertions.push({ at: site.at, text: `const ${target} = ` })
  }
  const end = site.end.semicolon || hazardAfter(masked, site.end.lineEnd) ? ';' : semi
  insertions.push({ at: site.end.lineEnd, text: `${newline}${indent}${call(target)}${end}` })
  return insertions
}

const importInsertion = ({ context, format, lines, semi, newline, siteStart }) => {
  const { masked } = context
  const position = format === 'esm' ? esmPosition(context) : commonjsPosition(context, siteStart)
  const hazard = format === 'commonjs' && hazardAfter(masked, position.at)
  const end = semi || (hazard ? ';' : '')
  const block = lines.map((line) => `${line}${end}`).join(newline)
  return position.after
    ? { at: position.at, text: `${newline}${block}` }
    : { at: position.at, text: `${block}${newline}` }
}

/** Builds the edited source for a site. Returns { source, notes } or throws UnsafeEdit. */
export const planEdit = ({ root, path, context, site, manifest }) => {
  const { source, masked } = context
  const format = moduleFormat(path, context, manifest)
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const semi = usesSemicolons(masked) ? ';' : ''
  const loader = format === 'esm' ? 'import' : 'require'
  const quote = context.imports.find((entry) => entry.kind === loader)?.quote ?? "'"

  const attach = freeName(masked, ['attachRavex', 'attachRavexServer'])
  const authenticate = freeName(masked, [
    'authenticate',
    'authenticateRavexUser',
    'ravexAuthenticate',
  ])
  if (!attach || !authenticate) throw new UnsafeEdit('it already uses the names Ravex needs')
  const load = (file, name, local) => {
    const spec = `${quote}${specifier(root, path, file)}${quote}`
    if (format === 'esm')
      return `import { ${name === local ? name : `${name} as ${local}`} } from ${spec}`
    return `const { ${name === local ? name : `${name}: ${local}`} } = require(${spec})`
  }
  const lines = [
    load('server.mjs', 'attachRavex', attach),
    load('authenticate.mjs', 'authenticate', authenticate),
  ]
  const options =
    authenticate === 'authenticate' ? '{ authenticate }' : `{ authenticate: ${authenticate} }`
  const call = (target) => `${attach}(${target}, ${options})`

  const insertions = [
    ...statementInsertions({ context, site, call, semi, newline }),
    importInsertion({ context, format, lines, semi, newline, siteStart: site.at }),
  ]
  if (insertions.some(({ at }) => insideLiteral(context.regions, at))) {
    throw new UnsafeEdit('the change would land inside a comment or string')
  }
  const edited = insertions
    .toSorted((a, b) => b.at - a.at)
    .reduce((text, { at, text: insert }) => text.slice(0, at) + insert + text.slice(at), source)
  return { source: edited, format }
}

// Runs `node --check` on source. Returns true when Node accepts the syntax.
const parses = (directory, name, source) => {
  const file = join(directory, name)
  writeFileSync(file, source)
  return spawnSync(process.execPath, ['--check', file], { stdio: 'ignore' }).status === 0
}

/**
 * Checks that the edit keeps the file parseable, when Node can parse the original at all (it
 * cannot parse TypeScript that needs more than type stripping, such as decorators).
 */
export const checkSyntax = ({ path, before, after, format }) => {
  const typescript = TYPESCRIPT.has(extname(path))
  const extension = CHECK_EXTENSIONS[format][typescript ? 1 : 0]
  const directory = mkdtempSync(join(tmpdir(), 'ravex-init-'))
  try {
    if (
      parses(directory, `before${extension}`, before) &&
      !parses(directory, `after${extension}`, after)
    ) {
      throw new UnsafeEdit('the edited file would not parse')
    }
  } finally {
    rmSync(directory, { force: true, recursive: true })
  }
}

// Lines that differ between two versions, for showing an edit. Edits only insert text, so the
// new lines are found by walking both versions.
export const changedLines = (before, after) => {
  const oldLines = before.split(/\r?\n/u)
  const newLines = after.split(/\r?\n/u)
  const changes = []
  let oldIndex = 0
  for (let newIndex = 0; newIndex < newLines.length; newIndex += 1) {
    const text = newLines[newIndex]
    if (oldLines[oldIndex] === text) {
      oldIndex += 1
    } else if (newLines.indexOf(oldLines[oldIndex], newIndex) === -1) {
      // A replaced line: shown without a number, since the numbers are the new file's.
      changes.push({ sign: '-', line: null, text: oldLines[oldIndex] })
      changes.push({ sign: '+', line: newIndex + 1, text })
      oldIndex += 1
    } else {
      changes.push({ sign: '+', line: newIndex + 1, text })
    }
  }
  return changes
}
