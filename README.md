# AutoHotkey v2 for Zed

A [Zed](https://zed.dev) extension adding AutoHotkey v2 support:

- Syntax highlighting, brackets, indentation, outline, text objects and comment
  toggling, via the [`tree-sitter-autohotkey`](https://github.com/holy-tao/tree-sitter-autohotkey)
  grammar.
- Completions, hover, diagnostics, go-to-definition, references, rename,
  signature help, inlay hints, formatting and workspace symbols, via
  [thqby/vscode-autohotkey2-lsp](https://github.com/thqby/vscode-autohotkey2-lsp).

The language server is downloaded automatically on first use — you don't need to
install it, or Node, yourself.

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

## Layout

```
extension.toml                     manifest: grammar rev + language server
src/autohotkey2.rs                 downloads and launches the language server
languages/autohotkey2/config.toml  language metadata, brackets, comments
languages/autohotkey2/*.scm        tree-sitter queries
scripts/check-queries.mjs          validates the queries against the grammar
test/sample.ahk2                   exercises the constructs the queries cover
NOTES.md                           design notes, findings, open questions
```

## Development

```sh
# Verify the extension compiles to wasm
cargo build --release --target wasm32-wasip1

# Verify every node type and field used by the queries exists in the grammar
node scripts/check-queries.mjs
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
