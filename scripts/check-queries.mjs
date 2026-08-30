// Validates the tree-sitter queries in `languages/*/` against the grammar
// pinned in `extension.toml`.
//
// Zed drops an entire `.scm` file if it references a node type or field that
// the grammar does not have, and it only reports that in its log. This catches
// those mistakes up front, and is worth re-running whenever the grammar `rev`
// is bumped.
//
// Usage: node scripts/check-queries.mjs

import { readFileSync, readdirSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cacheDir = join(root, '.grammar-cache');

// --- Locate the pinned grammar ----------------------------------------------

const manifest = readFileSync(join(root, 'extension.toml'), 'utf8');

// Returns the lines belonging to tables whose header starts with `prefix`, so
// the extension's own `repository` key is not mistaken for the grammar's.
function table(source, prefix) {
  let inside = false;
  const lines = [];

  for (const line of source.split(/\r?\n/)) {
    const header = line.match(/^\s*\[(.+?)\]\s*$/);
    if (header) inside = header[1].startsWith(prefix);
    else if (inside) lines.push(line);
  }

  return lines.join('\n');
}

const grammar = table(manifest, 'grammars.');
const repository = grammar.match(/^\s*repository\s*=\s*"(.+?)"/m)?.[1];
const rev = grammar.match(/^\s*rev\s*=\s*"(.+?)"/m)?.[1];

if (!repository || !rev) {
  console.error(
    'could not read the grammar repository/rev from the [grammars.*] table in extension.toml',
  );
  process.exit(1);
}

const slug = new URL(repository).pathname.replace(/^\/|\.git$/g, '');

// --- Fetch (and cache) the grammar's node types ------------------------------

async function nodeTypes() {
  const cached = join(cacheDir, `node-types-${rev}.json`);
  if (existsSync(cached)) return JSON.parse(readFileSync(cached, 'utf8'));

  const url = `https://raw.githubusercontent.com/${slug}/${rev}/src/node-types.json`;
  console.log(`fetching ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);

  const body = await response.text();
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cached, body);
  return JSON.parse(body);
}

const types = await nodeTypes();
const named = new Set();
const anonymous = new Set();
const fields = new Map();

for (const entry of types) {
  (entry.named ? named : anonymous).add(entry.type);
  fields.set(entry.type, new Set(Object.keys(entry.fields ?? {})));
  // A supertype's fields effectively live on its subtypes.
  for (const subtype of entry.subtypes ?? []) named.add(subtype.type);
}

// --- Tokenizer ---------------------------------------------------------------

function tokenize(source) {
  const tokens = [];
  let line = 1;

  for (let i = 0; i < source.length; ) {
    const char = source[i];

    if (char === '\n') {
      line += 1;
      i += 1;
    } else if (/\s/.test(char)) {
      i += 1;
    } else if (char === ';') {
      while (i < source.length && source[i] !== '\n') i += 1;
    } else if (char === '"') {
      let value = '';
      i += 1;
      while (i < source.length && source[i] !== '"') {
        if (source[i] === '\\') {
          // Keep the escape as written; grammar tokens are compared literally.
          value += source[i] + source[i + 1];
          i += 2;
        } else {
          value += source[i];
          i += 1;
        }
      }
      i += 1;
      tokens.push({ kind: 'string', value, line });
    } else if ('()[]'.includes(char)) {
      tokens.push({ kind: char, line });
      i += 1;
    } else if (char === '@' || char === '#') {
      let value = char;
      i += 1;
      while (i < source.length && /[\w.!?_-]/.test(source[i])) value += source[i++];
      tokens.push({ kind: char === '@' ? 'capture' : 'predicate', value, line });
    } else if (/[\w_]/.test(char)) {
      let value = '';
      while (i < source.length && /[\w_.-]/.test(source[i])) value += source[i++];
      if (source[i] === ':') {
        i += 1;
        tokens.push({ kind: 'field', value, line });
      } else {
        tokens.push({ kind: 'identifier', value, line });
      }
    } else {
      // Quantifiers, anchors, negation: `* + ? . !`
      tokens.push({ kind: 'symbol', value: char, line });
      i += 1;
    }
  }

  return tokens;
}

// --- Walker ------------------------------------------------------------------

function check(file, source) {
  const errors = [];
  const tokens = tokenize(source);
  let position = 0;

  const peek = () => tokens[position];
  const next = () => tokens[position++];

  // `parent` is the node type whose children we are reading, or null when the
  // enclosing construct is a group/alternation/wildcard.
  function parseSequence(closer, parent) {
    while (position < tokens.length) {
      const token = peek();
      if (token.kind === closer) {
        next();
        return;
      }

      switch (token.kind) {
        case 'field': {
          next();
          if (parent && fields.has(parent) && !fields.get(parent).has(token.value)) {
            const known = [...fields.get(parent)].sort().join(', ') || 'none';
            errors.push(
              `${file}:${token.line}: node \`${parent}\` has no field ` +
                `\`${token.value}\` (has: ${known})`,
            );
          }
          break;
        }

        case '(': {
          next();
          parseParenthesized(parent);
          break;
        }

        case '[': {
          next();
          // An alternation's members are still children of `parent`.
          parseSequence(']', parent);
          break;
        }

        case 'string': {
          next();
          if (!anonymous.has(token.value) && !named.has(token.value)) {
            errors.push(`${file}:${token.line}: unknown anonymous node "${token.value}"`);
          }
          break;
        }

        case ')':
        case ']':
          // Closing a construct we are not tracking; let the caller handle it.
          return;

        default:
          next();
      }
    }
  }

  function parseParenthesized(parent) {
    const token = peek();
    if (!token) return;

    // A predicate group, e.g. `(#match? @x "^a")`.
    if (token.kind === 'predicate') {
      let depth = 1;
      while (position < tokens.length && depth > 0) {
        const inner = next();
        if (inner.kind === '(') depth += 1;
        else if (inner.kind === ')') depth -= 1;
      }
      return;
    }

    // `(_)` matches any named node, so its children cannot be field-checked.
    if (token.kind === 'identifier' && token.value === '_') {
      next();
      parseSequence(')', null);
      return;
    }

    // A node pattern, e.g. `(class_declaration ...)`.
    if (token.kind === 'identifier') {
      next();
      if (!named.has(token.value)) {
        errors.push(`${file}:${token.line}: unknown node type \`${token.value}\``);
        parseSequence(')', null);
      } else {
        parseSequence(')', token.value);
      }
      return;
    }

    // A string, an alternation or a bare group is a grouping of sibling
    // patterns, which keeps the current parent.
    parseSequence(')', parent);
  }

  parseSequence(null, null);
  return errors;
}

// --- Run ---------------------------------------------------------------------

const languagesDir = join(root, 'languages');
const errors = [];
let checked = 0;

for (const language of readdirSync(languagesDir)) {
  const dir = join(languagesDir, language);
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.scm'))) {
    checked += 1;
    errors.push(...check(join('languages', language, file), readFileSync(join(dir, file), 'utf8')));
  }
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  console.error(`\n${errors.length} problem(s) in ${checked} query file(s)`);
  process.exit(1);
}

console.log(`${checked} query file(s) validated against ${slug}@${rev.slice(0, 7)}`);
