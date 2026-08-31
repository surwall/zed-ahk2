// DAP probe: speaks the Debug Adapter Protocol to our debug adapter and runs
// real AutoHotkey sessions against a live interpreter.
//
// Scenarios:
//   breakpoint     Zed's request order (launch -> setBreakpoints ->
//                  configurationDone), then stack/variables/step/evaluate.
//   early-config   setBreakpoints and configurationDone arrive *before*
//                  launch. Regression test: the run request must survive
//                  `start()` or the session deadlocks at entry.
//   stop-on-entry  stopOnEntry halts before the first statement.
//   first-line     a breakpoint on the script's first executable statement
//                  (the top-level call) must stop before it runs.
//   nested         a breakpoint inside a function is hit on the way in, with
//                  no entry stop (regression: stopping on the call instead).
//   entry-then-bp  stopOnEntry stops on the call, then continue reaches the
//                  breakpoint inside the function.
//
// Usage: node scripts/probe-dap.mjs [scenario|all] [-- path-to-script]
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const repoRoot = resolve(import.meta.dirname, '..');
const argv = process.argv.slice(2);
const scenarioArg = argv.find((a) => !a.startsWith('-')) ?? 'all';
const script = resolve(repoRoot, 'test/debuggee.ahk2');
// Same shape as the user-reported repro: a breakpoint on line 9, inside a
// function called from line 12.
const nestedScript = resolve(repoRoot, 'test/debuggee-nested.ahk2');
const INTERPRETER = 'C:\\Program Files\\AutoHotkey\\v2\\AutoHotkey.exe';

/** Minimal DAP client over stdio: framing, request/response, event waiting. */
class DapClient {
  constructor() {
    this.child = spawn('node', ['debugger/dist/server.js'], {
      cwd: repoRoot,
      env: { ...process.env, AHK2_INTERPRETER_PATH: INTERPRETER },
    });
    this.buf = Buffer.alloc(0);
    this.pending = new Map();
    this.events = [];
    this.seq = 0;
    this.child.stdout.on('data', (d) => this.#onData(d));
    this.child.stderr.on('data', (d) => process.stderr.write(d));
  }

  #onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (true) {
      const idx = this.buf.indexOf('\r\n\r\n');
      if (idx === -1) break;
      const m = /Content-Length: (\d+)/i.exec(this.buf.slice(0, idx).toString());
      if (!m) {
        this.buf = this.buf.slice(idx + 4);
        continue;
      }
      const start = idx + 4;
      const len = +m[1];
      if (this.buf.length < start + len) break;
      const msg = JSON.parse(this.buf.slice(start, start + len).toString());
      this.buf = this.buf.slice(start + len);
      this.#dispatch(msg);
    }
  }

  #dispatch(msg) {
    if (msg.type === 'response') {
      const resolver = this.pending.get(msg.request_seq);
      this.pending.delete(msg.request_seq);
      if (!resolver) return;
      msg.success
        ? resolver.resolve(msg)
        : resolver.reject(
            new Error(`${msg.command} failed: ${msg.message ?? 'unknown'}`),
          );
    } else if (msg.type === 'event') {
      this.events.push(msg);
    } else if (msg.type === 'request') {
      // A server-initiated request: refuse, nothing in our flow needs one.
      this.#write({
        type: 'response',
        seq: ++this.seq,
        request_seq: msg.seq,
        command: msg.command,
        success: false,
        message: 'unsupported',
      });
    }
  }

  #write(msg) {
    const body = JSON.stringify(msg);
    this.child.stdin.write(
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
  }

  /** DAP requests carry `command`/`arguments` (not LSP's `method`/`params`). */
  rpc(command, args) {
    const seq = ++this.seq;
    this.#write({ type: 'request', seq, command, arguments: args });
    return new Promise((resolve, reject) =>
      this.pending.set(seq, { resolve, reject }),
    );
  }

  waitFor(event, timeout = 20000) {
    const deadline = Date.now() + timeout;
    return new Promise((resolve, reject) => {
      const timer = setInterval(() => {
        const i = this.events.findIndex((e) => e.event === event);
        if (i !== -1) {
          clearInterval(timer);
          resolve(this.events.splice(i, 1)[0]);
        } else if (Date.now() > deadline) {
          clearInterval(timer);
          reject(
            new Error(
              `timeout waiting for "${event}"; saw: ${JSON.stringify(
                this.events.map((e) => e.event),
              )}`,
            ),
          );
        }
      }, 25);
    });
  }

  /** Mirrors Zed: 1-based lines and columns. */
  initialize() {
    return this.rpc('initialize', {
      adapterID: 'ahk2-debug',
      clientID: 'zed-probe',
      linesStartAt1: true,
      columnsStartAt1: true,
      pathFormat: 'path',
      supportsVariableType: true,
    });
  }

  launch(overrides = {}) {
    return this.rpc('launch', {
      type: 'autohotkey',
      request: 'launch',
      program: script,
      stopOnEntry: false,
      dbgpSettings: {},
      ...overrides,
    });
  }

  kill() {
    this.child.kill();
  }
}

const failures = [];
const check = (label, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(
    `    ${ok ? 'PASS' : 'FAIL'} ${label}: ${JSON.stringify(actual)}` +
      (ok ? '' : ` (expected ${JSON.stringify(expected)})`),
  );
  if (!ok) failures.push(label);
};

/** Asserts a request is rejected, and reports the adapter's message. */
const expectError = async (label, promise) => {
  try {
    const res = await promise;
    console.log(
      `    FAIL ${label}: expected an error, got ${JSON.stringify(res.body)}`,
    );
    failures.push(label);
  } catch (err) {
    console.log(`    PASS ${label}: rejected (${err.message})`);
  }
};

/** Top frame's 1-based line number. */
const topLine = async (client) => {
  const stack = await client.rpc('stackTrace', {
    threadId: 1,
    startFrame: 0,
    levels: 20,
  });
  return stack.body?.stackFrames?.[0]?.line;
};

const localsOf = async (client) => {
  const scopes = await client.rpc('scopes', { frameId: 0 });
  const ref = scopes.body?.scopes?.find((s) => s.name === 'Local')
    ?.variablesReference;
  const vars = await client.rpc('variables', { variablesReference: ref });
  return Object.fromEntries(
    (vars.body?.variables ?? []).map((v) => [v.name, v.value]),
  );
};

/** Zed's real ordering, plus stepping, variables and evaluate. */
async function breakpointScenario(client) {
  await client.initialize();
  await client.waitFor('initialized');
  await client.launch();
  const bp = await client.rpc('setBreakpoints', {
    source: { path: script },
    breakpoints: [{ line: 5 }],
  });
  check('breakpoint verified', bp.body?.breakpoints?.[0]?.verified, true);
  check('breakpoint line', bp.body?.breakpoints?.[0]?.line, 5);

  await client.rpc('configurationDone', {});
  const stopped = await client.waitFor('stopped');
  check('stop reason', stopped.body?.reason, 'breakpoint');
  check('stopped at line', await topLine(client), 5);
  // Stopped *before* line 5 runs, so x is set and y is not.
  const locals = await localsOf(client);
  check('locals.x', locals.x, '40');
  check('locals.y before step', locals.y, 'undefined');

  await client.rpc('next', { threadId: 1 });
  const stepped = await client.waitFor('stopped');
  check('step reason', stepped.body?.reason, 'step');
  check('line after step over', await topLine(client), 6);
  check('locals.y after step', (await localsOf(client)).y, '2');

  // AHK's DBGp has no `eval`, so variables resolve and expressions are
  // rejected rather than reported as "null".
  const evaluated = await client.rpc('evaluate', {
    expression: 'y',
    frameId: 0,
    context: 'watch',
  });
  check('evaluate y', evaluated.body?.result, '2');
  await expectError(
    'evaluate x + y',
    client.rpc('evaluate', {
      expression: 'x + y',
      frameId: 0,
      context: 'watch',
    }),
  );
  await expectError(
    'evaluate undefined name',
    client.rpc('evaluate', {
      expression: 'nope',
      frameId: 0,
      context: 'hover',
    }),
  );
  const assigned = await client.rpc('evaluate', {
    expression: 'y := 7',
    frameId: 0,
    context: 'repl',
  });
  check('evaluate assignment', assigned.body?.result, '7');
  check('locals.y after assignment', (await localsOf(client)).y, '7');

  await client.rpc('continue', { threadId: 1 });
  await client.waitFor('terminated', 30000);
  console.log('    PASS terminated');
}

/**
 * Configuration before launch. The adapter must buffer both the breakpoints
 * and the run request; dropping either leaves the interpreter halted at entry
 * (the symptom: breakpoints "verified" but the script never stops or exits).
 */
async function earlyConfigScenario(client) {
  await client.initialize();
  await client.waitFor('initialized');
  const bp = await client.rpc('setBreakpoints', {
    source: { path: script },
    breakpoints: [{ line: 5 }],
  });
  check('pre-launch breakpoint verified', bp.body?.breakpoints?.[0]?.verified, true);
  await client.rpc('configurationDone', {});
  await client.launch();

  const stopped = await client.waitFor('stopped');
  check('stop reason', stopped.body?.reason, 'breakpoint');
  check('stopped at line', await topLine(client), 5);
  await client.rpc('continue', { threadId: 1 });
  await client.waitFor('terminated', 30000);
  console.log('    PASS terminated');
}

/** stopOnEntry halts before the first statement, with no breakpoints set. */
async function stopOnEntryScenario(client) {
  await client.initialize();
  await client.waitFor('initialized');
  await client.launch({ stopOnEntry: true });
  await client.rpc('setBreakpoints', {
    source: { path: script },
    breakpoints: [],
  });
  await client.rpc('configurationDone', {});

  const stopped = await client.waitFor('stopped');
  check('stop reason', stopped.body?.reason, 'entry');
  // Execution has not entered Main() yet, so it stops on the call itself.
  check('stopped at line', await topLine(client), 9);
  await client.rpc('continue', { threadId: 1 });
  await client.waitFor('terminated', 30000);
  console.log('    PASS terminated');
}

/**
 * A breakpoint inside a function, reached from a call further down the file.
 * Without stopOnEntry the first stop must be the breakpoint itself — not the
 * line that calls the function.
 */
async function nestedScenario(client) {
  await client.initialize();
  await client.waitFor('initialized');
  await client.launch({ program: nestedScript });
  await client.rpc('setBreakpoints', {
    source: { path: nestedScript },
    breakpoints: [{ line: 9 }],
  });
  await client.rpc('configurationDone', {});

  const stopped = await client.waitFor('stopped');
  check('first stop reason', stopped.body?.reason, 'breakpoint');
  check('first stop line', await topLine(client), 9);
  check('locals.z', (await localsOf(client)).z, '42');
  // Disconnect instead of continuing: MsgBox would block on a dialog.
  await client.rpc('disconnect', {});
}

/** With stopOnEntry, continuing from the entry stop must reach the breakpoint. */
async function entryThenBreakpointScenario(client) {
  await client.initialize();
  await client.waitFor('initialized');
  await client.launch({ program: nestedScript, stopOnEntry: true });
  await client.rpc('setBreakpoints', {
    source: { path: nestedScript },
    breakpoints: [{ line: 9 }],
  });
  await client.rpc('configurationDone', {});

  const entry = await client.waitFor('stopped');
  check('entry stop reason', entry.body?.reason, 'entry');
  check('entry stop line', await topLine(client), 12);

  await client.rpc('continue', { threadId: 1 });
  const hit = await client.waitFor('stopped');
  check('second stop reason', hit.body?.reason, 'breakpoint');
  check('second stop line', await topLine(client), 9);
  await client.rpc('disconnect', {});
}

/**
 * A breakpoint on the script's first executable statement. AutoHotkey is
 * already halted on that statement when the debugger attaches, so a plain
 * `run` resumes straight past it unless the adapter checks first.
 */
async function firstLineScenario(client) {
  await client.initialize();
  await client.waitFor('initialized');
  await client.launch();
  const bp = await client.rpc('setBreakpoints', {
    source: { path: script },
    breakpoints: [{ line: 9 }],
  });
  check('breakpoint verified', bp.body?.breakpoints?.[0]?.verified, true);
  await client.rpc('configurationDone', {});

  const stopped = await client.waitFor('stopped');
  check('stop reason', stopped.body?.reason, 'breakpoint');
  check('stopped at line', await topLine(client), 9);
  await client.rpc('continue', { threadId: 1 });
  await client.waitFor('terminated', 30000);
  console.log('    PASS terminated');
}

const scenarios = {
  breakpoint: breakpointScenario,
  'early-config': earlyConfigScenario,
  'stop-on-entry': stopOnEntryScenario,
  'first-line': firstLineScenario,
  nested: nestedScenario,
  'entry-then-bp': entryThenBreakpointScenario,
};

const selected =
  scenarioArg === 'all' ? Object.keys(scenarios) : [scenarioArg];
for (const name of selected) {
  if (!scenarios[name]) {
    console.error(
      `unknown scenario "${name}"; expected one of: ${Object.keys(scenarios).join(', ')}, all`,
    );
    process.exit(2);
  }
}

for (const name of selected) {
  console.log(`--- scenario: ${name}`);
  const client = new DapClient();
  const guard = setTimeout(() => {
    console.error(`    FAIL ${name}: hard timeout`);
    client.kill();
    process.exit(1);
  }, 60000);
  try {
    await scenarios[name](client);
  } catch (err) {
    console.error(`    FAIL ${name}: ${err.message}`);
    failures.push(name);
  } finally {
    clearTimeout(guard);
    client.kill();
  }
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(', ')}`);
  process.exitCode = 1;
} else {
  console.log('\nall checks passed');
}
