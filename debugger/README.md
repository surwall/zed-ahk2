# Debug adapter

A Debug Adapter Protocol (DAP) server that debugs AutoHotkey v2 scripts by
bridging DAP (what Zed speaks, over stdio) to DBGp (what AutoHotkey's built-in
debugger speaks, over TCP).

```
Zed --DAP/stdio--> server.js --DBGp/TCP--> AutoHotkey.exe /debug=localhost:<port>
```

Run it:

```sh
node debugger/dist/server.js
```

## Provenance

The adapter is vendored from [`mark-wiemer/ahkpp`](https://github.com/mark-wiemer/ahkpp)
tag `v6.7.4` (MIT), where it lives as `src/debugger/`. It is originally the
work of Weijan Chen (autohotkey-plus) and Mark Wiemer. See `THIRD_PARTY_NOTICES.md`
at the repo root for attribution and license text.

Differences from upstream:

- `log.ts` — replacement for AHK++'s `common/log.ts` (which used a VS Code
  output channel): writes to stderr, since DAP owns stdout. `info` and above
  always log; `debug`/`trace` require `AHK2_DEBUG_LOG`. Set
  `AHK2_DEBUG_LOG=trace` to log every DBGp command and response.
- `interpreter.ts` — replacement for AHK++'s `service/runnerService.ts` +
  `common/global.ts` (which read VS Code settings): resolves the interpreter
  from the launch config (`runtime`/`runtime_v2`), else `AHK2_INTERPRETER_PATH`,
  else the default install location.
- `getFreePort.ts` — replacement for the `get-port` dependency.
- `debugDispatcher.ts` — v1 support removed (this extension is v2 only),
  `RunnerService`/`Global` references replaced, `restart()` relaunches the
  program instead of asking VS Code. Upstream ran the script as soon as the
  interpreter connected; execution now waits for the client's
  `configurationDone` (see below), `stopOnEntry` is implemented with
  `step_into`, the script's `args`/`cwd`/`env` from the launch config are
  forwarded to the interpreter (upstream ignored them and always ran from the
  script's folder), and a missing interpreter reports to the debug console
  instead of crashing on an unstarted server.
- `handler/breakpointHandler.ts` — the verified check read `sourceLines[line]`
  with a 1-based line, i.e. the line *after* the breakpoint, so a breakpoint
  above a comment was reported unverified. Adds `hasBreakPoint` for the startup
  check described below.
- `debugSession.ts` — advertises `supportsConfigurationDoneRequest` and
  declares 1-based lines/columns (DBGp's own base, and line numbers are passed
  through unconverted). Stop reasons are mapped to DAP (`pause`, `step`,
  `entry`, `breakpoint`) rather than always reporting `breakpoint`.
  `evaluateRequest` no longer splits on `=` (which misread `==`, `!=` and `<=`
  as assignments); it reads variables and property paths, handles
  `name := value`, and rejects real expressions, which AHK's DBGp cannot
  evaluate.
- `debugDispatcher.utils.ts` — adds `dbgpFilenameToPath`: AHK reports
  `file:///F%3A/x.ahk`, while DBGp commands need `F:\x.ahk`.
- `handler/StackHandler.ts` — tolerates a `stack_get` response with no frames
  (the interpreter has no call stack until the first statement runs).
- The remaining files (`debugServer.ts`, `handler/`, `struct/`, `util/`) are
  vendored unchanged except import paths and trace logging.

### Startup ordering

Zed sends `launch` first, then `setBreakpoints`, then `configurationDone`, and
it only sends the last one if the adapter advertises support. Two buffers keep
that race safe, because the interpreter's TCP connection can land anywhere in
that sequence:

- breakpoints that arrive before `launch` are held and sent when the
  interpreter connects;
- the `configurationDone` "you may run now" signal survives `launch`, and
  whichever of the two completes last sends `run`.

Dropping either one leaves the script halted at entry with breakpoints marked
verified but never hit. `scripts/probe-dap.mjs` covers both orderings.

### The startup step

AutoHotkey attaches *already halted* on the script's first executable
statement, and DBGp `run` resumes without re-evaluating a breakpoint on the
statement it is sitting on — so upstream's plain `run` silently skipped a
breakpoint placed on the script's first line (typically the top-level call).

Execution therefore begins with `step_into` rather than `run`. That break is
swallowed by the adapter, which then asks for the current position and decides:
stay put if `stopOnEntry` is set or a breakpoint is registered on that line,
otherwise `run`. This also means the interpreter always has a real call stack
by the time a stop is reported (`stack_get` returns nothing at the initial
halt). Covered by the `first-line` scenario.

## Rebuilding

```sh
npm run build   # in debugger/, or: node scripts/build-debugger.mjs
```

`dist/server.js` is committed; end users never install anything. The Rust
extension embeds that file in its wasm, so rebuild the bundle before reloading
the extension.

## Testing

```sh
node scripts/probe-dap.mjs            # all scenarios
node scripts/probe-dap.mjs breakpoint # one scenario
```

This drives the adapter over real DAP against a real AutoHotkey install:
breakpoint hit, stepping, variables, evaluate, the pre-launch configuration
ordering, `stopOnEntry`, a breakpoint on the script's first statement, and a
breakpoint inside a function called from the top level.

## Configuration

The launch configuration is the same shape as AHK++'s `ahk2` debugger:

```json
{
  "type": "autohotkey",
  "request": "launch",
  "program": "${file}",
  "stopOnEntry": false,
  "dbgpSettings": { "maxChildren": 300, "maxData": 131072 }
}
```

plus the optional `runtime` / `runtime_v2` interpreter overrides.
