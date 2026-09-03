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

## Requirements

- **AutoHotkey v2** installed. The language server shells out to
  `AutoHotkey.exe` to read the `A_*` built-in variables, so most of its
  intelligence depends on finding a real interpreter.
- Windows, realistically. The server runs elsewhere but with degraded behaviour.

If AutoHotkey is not at the default location: `C:\\Program Files\\AutoHotkey\\v2\\AutoHotkey.exe`, point the extension at it:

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

## Running Scripts

1. Open Command Palette → "zed: open tasks"

2. Add two tasks into the `tasks.json`

   ```json
   [
     {
       "label": "Run AHK v2 Script",
       "shell": {
         "program": "cmd.exe"
       },
       "command": "\"C:\\Program Files\\AutoHotkey\\v2\\AutoHotkey.exe\"",
       "args": ["$ZED_FILE"]
     },
     {
       "label": "Compile AHK v2 Script",
       "shell": {
         "program": "cmd.exe"
       },
       "command": "\"C:\\Program Files\\AutoHotkey\\Compiler\\Ahk2Exe.exe\"",
       "args": [
         "/gui",
         "/in",
         "$ZED_FILE",
         "/out",
         "$ZED_DIRNAME/$ZED_STEM.exe"
       ]
     }
   ]
   ```

   

## Configuration

More LSP options are documented at [AutoHotKey v2 LSP](https://github.com/thqby/vscode-autohotkey2-lsp#sublime-text4).

```json
{
  "lsp": {
    "ahk2-lsp": {
      "initialization_options": {
        "CompleteFunctionParens": true,
      }
    }
  }
}
```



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
[
    
  {
    "label": "Debug active AHK v2 file",
    "adapter": "ahk2-debug",
    "program": "$ZED_FILE",
    "request": "launch",
  }
    
]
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
