# AutoHotkey v2 for Zed

A [Zed](https://zed.dev) extension adding AutoHotkey v2 support:

- Syntax highlighting, brackets, indentation, outline, text objects and comment
  toggling, via the [`tree-sitter-autohotkey`](https://github.com/holy-tao/tree-sitter-autohotkey)
  grammar.
- Completions, hover, diagnostics, go-to-definition, references, rename,
  signature help, inlay hints, formatting and workspace symbols, via
  [thqby/vscode-autohotkey2-lsp](https://github.com/thqby/vscode-autohotkey2-lsp).
- **Debugging** (breakpoints, stepping, variables, call stack), via a DAP ↔ DBGp
  adapter vendored from [AHK++](https://github.com/mark-wiemer/ahkpp) (MIT).

The language server is downloaded automatically on first use — you don't need to
install it, or Node, yourself. The debug adapter is bundled with the extension
(`debugger/dist/server.js`); nothing is downloaded for debugging.

> **Status:** first pass. It has been built and run end-to-end: the grammar
> compiles, the language server downloads and connects over stdio, and the
> server successfully reads the AutoHotkey interpreter version. The current
> query files were machine-validated (see `scripts/check-queries.mjs`) but have
> not yet been eyeballed in the editor after the last fix — run
> **zed: reload extensions** and open `test/sample.ahk2` to see them.

## Requirements

- **AutoHotkey v2** installed. The language server shells out to
  `AutoHotkey.exe` to read the `A_*` built-in variables, so most of its
  intelligence depends on finding a real interpreter.
- Windows, realistically. The server runs elsewhere but with degraded behaviour.

If AutoHotkey is not at the default location, point the extension at it:

```json
{
  "lsp": {
    "ahk2-lsp": {
      "initialization_options": {
        "InterpreterPath": "D:\\Tools\\AutoHotkey\\v2\\AutoHotkey.exe"
      }
    }
  }
}
```

## Installing

Until this is published to the extension registry, install it as a dev
extension:

1. `zed: extensions` → **Install Dev Extension**
2. Pick this directory.

Zed builds the Rust extension to WebAssembly and compiles the grammar. The first
build takes a couple of minutes: the grammar's generated `parser.c` is ~18 MB.

## Configuration

Any setting from thqby's VS Code extension works here, with the `AutoHotkey2.`
prefix removed, under `lsp.ahk2-lsp.initialization_options`:

```json
{
  "lsp": {
    "ahk2-lsp": {
      "initialization_options": {
        "InterpreterPath": "C:\\Program Files\\AutoHotkey\\v2\\AutoHotkey.exe",
        "AutoLibInclude": "All",
        "Warn": { "VarUnset": true, "LocalSameAsGlobal": false },
        "FormatOptions": { "brace_style": "One True Brace", "indent_string": "    " },
        "InlayHints": { "ParameterNames": true }
      }
    }
  }
}
```

Defaults supplied by the extension are `locale` and `InterpreterPath`; anything
you set is merged over them, key by key.

To run a server you built yourself instead of the released one:

```json
{
  "lsp": {
    "ahk2-lsp": {
      "binary": {
        "path": "node",
        "arguments": ["C:\\src\\vscode-autohotkey2-lsp\\server\\dist\\server.js", "--stdio"]
      }
    }
  }
}
```

## Debugging

Add a `debug.json` to the project root (or `.zed/debug.json`):

```json
{
  "scenarios": [
    {
      "name": "Debug current script",
      "adapter": "ahk2-debug",
      "config": {
        "type": "autohotkey",
        "request": "launch",
        "program": "${file}"
      }
    }
  ]
}
```

Then set a breakpoint and start the scenario. Supported options (see
`debug_adapter_schemas/ahk2-debug.json`):

- `program` (required) — the script to debug.
- `runtime` / `runtime_v2` — override the interpreter; defaults to the
  `InterpreterPath` setting from the LSP section above.
- `stopOnEntry` — break on the script's first statement instead of running to
  the first breakpoint. With this on, the session stops on the top-level line
  (e.g. the `Main()` call) before any breakpoint inside a function is reached;
  press Continue to run on to your breakpoint. Leave it `false` if you want the
  script to run straight to a breakpoint.
- `args` / `cwd` / `env` — arguments, working directory (defaults to the
  script's folder) and extra environment variables for the debuggee.
- `dbgpSettings.maxChildren` / `maxData` — DBGp variable limits.

If a session stops somewhere unexpected, check Zed's log (`zed: open log`) for
the adapter's `Starting debug session: ... (stopOnEntry=...)` line, which shows
the interpreter, script, working directory and entry-stop setting actually in
effect. Set `AHK2_DEBUG_LOG=trace` in the environment to log every DBGp command
and response.

The debugger is a DAP ↔ DBGp bridge: Zed → `node debugger/dist/server.js`
(DAP over stdio) → `AutoHotkey.exe /debug=127.0.0.1:<port>` (DBGp over TCP,
loopback only). It supports launch, line breakpoints, pause, step over/into/out,
locals and call-stack inspection, and reading/assigning variables from the watch
pane. AutoHotkey's debug interface has no expression evaluator, so watches accept
variables and property paths (`obj.items`, `arr[1]`) and assignments
(`name := value`), but not arbitrary expressions. Attach is not supported yet.

## Layout

```
extension.toml                     manifest: grammar rev + language server + debug adapter
src/autohotkey2.rs                 launches the language server; resolves the debug adapter
languages/autohotkey2/config.toml  language metadata, brackets, comments, debuggers
languages/autohotkey2/*.scm        tree-sitter queries
debugger/                          vendored AHK++ DAP <-> DBGp adapter (MIT) + built bundle
scripts/build-debugger.mjs         bundles debugger/src -> debugger/dist/server.js
scripts/check-queries.mjs          validates the queries against the grammar
scripts/probe-dap.mjs              end-to-end debug session probe (breakpoints, stepping, variables)
test/sample.ahk2                   exercises the constructs the queries cover
test/debuggee.ahk2                the script the DAP probe debugs
NOTES.md                           design notes, findings, open questions
```

## Development

```sh
# Verify the extension compiles to wasm
cargo build --release --target wasm32-wasip1

# Verify every node type and field used by the queries exists in the grammar
node scripts/check-queries.mjs

# Rebuild the debug adapter bundle after touching debugger/src (dev-time only;
# npm install happens in debugger/)
node scripts/build-debugger.mjs

# Run a real debug session against the adapter (launch -> breakpoint -> terminate)
node scripts/probe-dap.mjs
```

Run the query check after bumping the grammar `rev` in `extension.toml`. Zed
discards an entire `.scm` file that references an unknown node, and only says so
in its log, so this check is the difference between "highlighting is subtly
missing" and a clear error.

After changing anything, use **zed: reload extensions**, then open
`test/sample.ahk2` to eyeball the result.

## Credits and licensing

This extension is a thin wrapper. The real work belongs to:

- [holy-tao/tree-sitter-autohotkey](https://github.com/holy-tao/tree-sitter-autohotkey) — grammar, Unlicense.
- [thqby/vscode-autohotkey2-lsp](https://github.com/thqby/vscode-autohotkey2-lsp) — language server, LGPL-3.0. It is downloaded at runtime, not redistributed here.
- [mark-wiemer/ahkpp](https://github.com/mark-wiemer/ahkpp) — debug adapter (originally by Weijan Chen), MIT, vendored into `debugger/`.

See `THIRD_PARTY_NOTICES.md` for the full attribution and license texts.
