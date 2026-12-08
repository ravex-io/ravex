// A small JavaScript/TypeScript scanner. It does not parse. It blanks out comments and the
// contents of strings, template literals and regular expressions, so the remaining code can be
// searched with regular expressions without matching text inside them. The masked text keeps
// every offset and newline of the source, and keeps quote characters.

const REGEX_AFTER = new Set('(,=:[!&|?{};+-*%<>~^'.split(''))
const REGEX_AFTER_WORDS = new Set([
  'return',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'delete',
  'void',
  'throw',
  'case',
  'do',
  'else',
  'yield',
  'await',
])
const WORD = /[\w$]/u
// Length of an escape sequence (`\x`) and of the comment delimiters `/*` and `*/`.
const PAIR = 2
// enclosingBrace results.
export const TOP_LEVEL = -1
export const IN_EXPRESSION = -2
const BOM = '﻿'

export const isSpace = (char) =>
  char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === BOM

const blank = (state, from, to) => {
  for (let index = from; index < to; index += 1) {
    if (state.chars[index] !== '\n' && state.chars[index] !== '\r') state.chars[index] = ' '
  }
  state.regions.push([from, to])
}

const skipEscaped = (source, index) => (source[index] === '\\' ? index + PAIR : index + 1)

// Returns the index just past the closing quote.
const scanString = (state, start) => {
  const { source } = state
  const quote = source[start]
  let index = start + 1
  while (index < source.length && source[index] !== quote && source[index] !== '\n') {
    index = skipEscaped(source, index)
  }
  const end = Math.min(index + 1, source.length)
  blank(state, start + 1, end - 1)
  state.regions.push([start, end])
  return end
}

// Returns the index just past the closing backtick. Expressions inside `${}` are scanned as code.
const scanTemplate = (state, start) => {
  const { source } = state
  let index = start + 1
  while (index < source.length && source[index] !== '`') {
    if (source[index] === '$' && source[index + 1] === '{') {
      const saved = [state.previous, state.previousWord]
      state.previous = '{'
      state.previousWord = ''
      // eslint-disable-next-line no-use-before-define -- scanCode and scanTemplate recurse.
      index = scanCode(state, index + PAIR, true) + 1
      ;[state.previous, state.previousWord] = saved
    } else {
      index = skipEscaped(source, index)
    }
  }
  const end = Math.min(index + 1, source.length)
  blank(state, start + 1, end - 1)
  state.regions.push([start, end])
  return end
}

const scanRegex = (state, start) => {
  const { source } = state
  let index = start + 1
  let inClass = false
  while (index < source.length && source[index] !== '\n' && (inClass || source[index] !== '/')) {
    if (source[index] === '[') inClass = true
    else if (source[index] === ']') inClass = false
    index = skipEscaped(source, index)
  }
  blank(state, start + 1, Math.min(index, source.length))
  index += 1
  while (index < source.length && WORD.test(source[index])) index += 1
  const end = Math.min(index, source.length)
  state.regions.push([start, end])
  return end
}

const scanComment = (state, start) => {
  const { source } = state
  const line = source[start + 1] === '/'
  const close = line ? source.indexOf('\n', start) : source.indexOf('*/', start + PAIR)
  let end = source.length
  if (close !== -1) end = line ? close : close + PAIR
  blank(state, start, end)
  return end
}

const regexAllowed = (state) =>
  state.previous === '' ||
  REGEX_AFTER.has(state.previous) ||
  REGEX_AFTER_WORDS.has(state.previousWord)

// Handles a literal or comment starting at index. Returns the index after it, or -1.
const scanLiteral = (state, index) => {
  const char = state.source[index]
  const next = state.source[index + 1]
  if (char === '/' && (next === '/' || next === '*')) return scanComment(state, index)
  let end = -1
  if (char === '"' || char === "'") end = scanString(state, index)
  else if (char === '`') end = scanTemplate(state, index)
  else if (char === '/' && regexAllowed(state)) end = scanRegex(state, index)
  if (end !== -1) {
    state.previous = char
    state.previousWord = ''
  }
  return end
}

// Scans code until the end, or until an unmatched `}` when inTemplate is true.
// Returns the index of that `}` (or the source length).
const scanCode = (state, start, inTemplate) => {
  const { source } = state
  let index = start
  let depth = 0
  while (index < source.length) {
    const char = source[index]
    const literalEnd = scanLiteral(state, index)
    if (literalEnd !== -1) {
      index = literalEnd
    } else if (WORD.test(char)) {
      let end = index
      while (end < source.length && WORD.test(source[end])) end += 1
      state.previousWord = source.slice(index, end)
      state.previous = source[end - 1]
      index = end
    } else {
      if (char === '}' && inTemplate && depth === 0) return index
      if (char === '{') depth += 1
      if (char === '}') depth -= 1
      if (!isSpace(char)) {
        state.previous = char
        state.previousWord = ''
      }
      index += 1
    }
  }
  return source.length
}

/**
 * Masks a source file. Returns { masked, regions }, where regions are the [start, end) ranges of
 * comments, strings, template literals and regular expressions.
 */
export const mask = (source) => {
  // UTF-16 code units, so indexes match the source string's.
  const state = { source, chars: source.split(''), regions: [], previous: '', previousWord: '' }
  let begin = 0
  // A hashbang line is a comment.
  if (source.startsWith('#!')) {
    const end = source.indexOf('\n')
    begin = end === -1 ? source.length : end
    blank(state, 0, begin)
  }
  scanCode(state, begin, false)
  return { masked: state.chars.join(''), regions: state.regions }
}

/** True when index falls strictly inside a comment, string, template literal or regex. */
export const insideLiteral = (regions, index) =>
  regions.some(([start, end]) => start < index && index < end)

const OPEN = { '(': ')', '[': ']', '{': '}' }
const CLOSE = { ')': '(', ']': '[', '}': '{' }

const FORWARD = { step: 1, pairs: OPEN, closers: CLOSE }
const BACKWARD = { step: -1, pairs: CLOSE, closers: OPEN }

// Index of the bracket that matches the one at `from`, searching in `direction`, or -1.
const match = (masked, from, { step, pairs, closers }) => {
  const stack = []
  for (let index = from; index >= 0 && index < masked.length; index += step) {
    const char = masked[index]
    if (pairs[char]) stack.push(pairs[char])
    else if (closers[char]) {
      if (stack.pop() !== char) return -1
      if (stack.length === 0) return index
    }
  }
  return -1
}

// Index of the bracket that closes the one at `open`, or -1.
export const matchClose = (masked, open) => match(masked, open, FORWARD)

// Index of the bracket that opens the one at `close`, or -1.
export const matchOpen = (masked, close) => match(masked, close, BACKWARD)

// Index of the `{` that encloses index, TOP_LEVEL, or IN_EXPRESSION inside `(` or `[`.
export const enclosingBrace = (masked, index) => {
  let depth = 0
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const char = masked[cursor]
    if (CLOSE[char]) depth += 1
    else if (OPEN[char]) {
      if (depth === 0) return char === '{' ? cursor : IN_EXPRESSION
      depth -= 1
    }
  }
  return TOP_LEVEL
}

// Index of the previous non-whitespace character before index, or -1.
export const previousCode = (masked, index) => {
  let cursor = index - 1
  while (cursor >= 0 && isSpace(masked[cursor])) cursor -= 1
  return cursor
}

// Index of the next non-whitespace character at or after index, or masked.length.
export const nextCode = (masked, index) => {
  let cursor = index
  while (cursor < masked.length && isSpace(masked[cursor])) cursor += 1
  return cursor
}

export const wordBefore = (masked, end) => {
  let start = end
  while (start > 0 && WORD.test(masked[start - 1])) start -= 1
  return masked.slice(start, end)
}

export const lineStart = (text, index) => text.lastIndexOf('\n', index - 1) + 1

// Index of the end of the line containing index (before `\r\n` or `\n`), or text.length.
export const lineEnd = (text, index) => {
  const newline = text.indexOf('\n', index)
  if (newline === -1) return text.length
  return text[newline - 1] === '\r' ? newline - 1 : newline
}

export const lineNumber = (text, index) => text.slice(0, index).split('\n').length
