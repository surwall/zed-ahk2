// Temporary LSP probe: asks the installed AutoHotkey server (the exact build
// Zed is using) what it returns for `textDocument/definition` on the symbols in
// test/sample.ahk2. Spoken over stdio with a minimal JSON-RPC client.
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const localAppData = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
const extRoot = join(localAppData, 'Zed', 'extensions', 'work', 'autohotkey2');
const versions = readdirSync(extRoot).filter((n) => n.startsWith('ahk2-lsp-'));
const SERVER = join(extRoot, versions.sort().pop(), 'extension', 'server', 'dist', 'server.js');

const child = spawn('node', [SERVER, '--stdio'], { stdio: ['pipe', 'pipe', 'pipe'] });
let buf = Buffer.alloc(0);
const pending = new Map();
let seq = 0;

child.stdout.on('data', (d) => {
  if (process.env.PROBE_RAW) process.stderr.write(`[stdout raw] ${d.length} bytes: ${d.slice(0, 200).toString()}\n`);
  buf = Buffer.concat([buf, d]);
  while (true) {
    const idx = buf.indexOf('\r\n\r\n');
    if (idx === -1) break;
    const header = buf.slice(0, idx).toString();
    const m = /Content-Length: (\d+)/i.exec(header);
    if (!m) {
      buf = buf.slice(idx + 4);
      continue;
    }
    const len = +m[1];
    const start = idx + 4;
    if (buf.length < start + len) break;
    const msg = JSON.parse(buf.slice(start, start + len).toString());
    buf = buf.slice(start + len);

    if (msg.method && msg.id !== undefined) {
      // A server-initiated request (e.g. window/showMessageRequest): answer null.
      const body = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: null });
      child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    } else if (msg.id !== undefined) {
      pending.get(msg.id)?.[msg.error ? 'reject' : 'resolve'](
        msg.error ?? msg.result,
      );
      pending.delete(msg.id);
    } else if (msg.method === 'window/logMessage' || msg.method === 'window/showMessage') {
      console.log(`[server ${msg.params?.type}] ${msg.params?.message}`);
    }
  }
});
child.stderr.on('data', (d) => process.stderr.write(d));
child.on('exit', (code, signal) => console.error(`--- server exited: code=${code} signal=${signal}`));
child.on('error', (err) => console.error('--- server spawn error:', err));

function send(method, params, id) {
  const msg = { jsonrpc: '2.0', method, params, ...(id !== undefined && { id }) };
  const body = JSON.stringify(msg);
  child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  if (id !== undefined)
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
const rpc = (method, params) => send(method, params, ++seq);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function posAt(text, offset) {
  const before = text.slice(0, offset);
  const line = before.split('\n').length - 1;
  return { line, character: offset - before.lastIndexOf('\n') - 1 };
}

const timer = setTimeout(() => {
  console.error(`probe timed out; buffered ${buf.length} bytes`);
  if (process.env.PROBE_RAW) console.error(`[buffered] ${buf.slice(0, 500).toString()}`);
  child.kill();
  process.exit(1);
}, 45000);

try {
  await rpc('initialize', {
    processId: null,
    rootUri: 'file:///F:/zed-ahkv2-lsp/',
    capabilities: {},
    workspaceFolders: null,
    initializationOptions: {
      locale: 'en-us',
      InterpreterPath: 'C:\\Program Files\\AutoHotkey\\v2\\AutoHotkey.exe',
    },
  });
  console.log('--- initialize: ok');
  send('initialized', {});

  const text = readFileSync('test/sample.ahk2', 'utf8');
  const uri = 'file:///F:/zed-ahkv2-lsp/test/sample.ahk2';
  send('textDocument/didOpen', {
    textDocument: { uri, languageId: 'ahk2', version: 1, text },
  });
  await sleep(4000); // let the server lex + run the interpreter probe

  for (const name of ['A_IsCompiled', 'A_ScriptDir', 'CONFIG', 'OutputDebug', 'Greeter']) {
    const idx = text.indexOf(name);
    const pos = posAt(text, idx + Math.floor(name.length / 2));
    const res = await rpc('textDocument/definition', {
      textDocument: { uri },
      position: pos,
    });
    console.log(`--- definition ${name} @ ${JSON.stringify(pos)}`);
    console.log(JSON.stringify(res, null, 2));
  }

  for (const name of ['A_IsCompiled', 'A_ScriptDir']) {
    const idx = text.indexOf(name);
    const pos = posAt(text, idx + Math.floor(name.length / 2));
    const hover = await rpc('textDocument/hover', {
      textDocument: { uri },
      position: pos,
    });
    console.log(`--- hover ${name}: ${hover?.contents ? String(hover.contents.value ?? '').slice(0, 80) : hover}`);
  }

  for (const query of ['A_IsCompiled', 'A_ScriptDir']) {
    const syms = await rpc('workspace/symbol', { query });
    console.log(`--- workspace/symbol ${query}`);
    console.log(JSON.stringify(syms, null, 2));
  }
} catch (err) {
  console.error('probe failed:', err);
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  child.kill();
}
