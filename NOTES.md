# Design notes

Research and decisions behind this extension. Written down so the queries and the
Rust glue stay consistent with the upstream components we depend on, and so the
unverified bits are visible instead of being silently assumed.

Verified against upstream sources on 2026-08-30.

## 1. Components

| Piece | Choice | Pinned at |
| --- | --- | --- |
| Extension API | `zed_extension_api` 0.7.0 (latest on crates.io) | `Cargo.toml` |
| Grammar | [`holy-tao/tree-sitter-autohotkey`](https://github.com/holy-tao/tree-sitter-autohotkey) — "Tree-sitter grammar for AHK v2", v0.5.7, Unlicense | rev `26334c7e8b4dab2b421140964c0e9949a67df2cd` in `extension.toml` |
| Language server | [`thqby/vscode-autohotkey2-lsp`](https://github.com/thqby/vscode-autohotkey2-lsp), LGPL-3.0 | resolved at runtime from the latest GitHub release (v3.0.10 at time of writing) |
| Debug adapter | [`mark-wiemer/ahkpp`](https://github.com/mark-wiemer/ahkpp) `src/debugger/`, MIT | vendored into `debugger/` at tag `v6.7.4` |

## 9. The debug adapter

Zed talks **DAP** (Debug Adapter Protocol, JSON over stdio) to the debug
adapter; AutoHotkey's built-in debugger talks **DBGp** (XML over TCP). The
adapter bridges the two:

```
Zed --DAP/stdio--> debugger/dist/server.js --DBGp/TCP--> AutoHotkey.exe /debug=localhost:<port>
```

### Why vendored from AHK++ rather than built or downloaded

- **AHK++ ships its own debugger** (`src/debugger/`), originally Weijan Chen's
  work (autohotkey-plus, 2020), MIT-licensed, actively maintained, and —
  critically — **standalone**: zero `vscode` imports, entry point is
  `DebugSession.run(DebugSession)` (a plain node DAP server).
- The alternative debugger (`zero-plusplus/vscode-autohotkey-debug`) has **no
  license file at all** — legally unusable, and its VSIX doesn't even contain a
  standalone server (the adapter runs inside the VS Code host).
- Writing our own DBGp client would re-derive years of protocol quirks.
- Vendoring = no runtime download; the bundle `debugger/dist/server.js` is
  committed. Build only needs `npm install` at development time.

### Adaptations from upstream (`debugger/README.md`)

- `log.ts` — VS Code output channel → stderr (DAP owns stdout).
- `interpreter.ts` — VS Code settings → launch config `runtime`/`runtime_v2`,
  then `AHK2_INTERPRETER_PATH` env (our extension injects it from the LSP
  `InterpreterPath` setting), then the default install path.
- `getFreePort.ts` — replaces the `get-port` dependency.
- `debugDispatcher.ts` — v1 support removed, and pre-launch `setBreakpoints`
  are buffered (the upstream code crashes if breakpoints arrive before
  `launch`, which Zed does; VS Code apparently buffers them client-side).

### DAP gotchas learned the hard way (probe)

DAP is *not* LSP:

- Requests carry `"type": "request"` + `"command"` + `"arguments"` (no
  `jsonrpc`/`method`/`params`); responses match by `request_seq` (not `id`);
  events carry `event`/`body` (not `method`/`params`).
- `DebugSession` (in @vscode/debugadapter) exits the process on stdin `close`
  — expected for a debug session, but it made `printf | node server.js`
  pipelines die instantly in MSYS shells. Real usage (Zed spawning with
  native pipes) is unaffected.

### Verified end-to-end

`node scripts/probe-dap.mjs` runs a real session against `test/debuggee.ahk2`:
initialize → setBreakpoints → configurationDone → launch (spawns
`AutoHotkey.exe /debug=localhost:9000`) → `stopped` at the breakpoint →
stackTrace (correct 0-based lines, `Main()` frame) → scopes/locals
(`x = 40` integer) → continue → terminated. All green on 2026-08-30.

### Not yet wired / deferred

- `attach` request kind (the `AHK_ATTACH_DEBUGGER` window-message dance) is
  rejected in `dap_config_to_scenario`.
- `debug.json` scenarios in Zed were not exercised in the UI yet (the probe
  proves the adapter; the Rust glue compiles).
- The adapter's `stopOnEntry`, `dbgpSettings`, `runtime` overrides are
  supported by the code but only defaults were probed.

## 10. Where Zed runs extension code (and why the debugger is embedded)

Zed's extension host does **not** run extensions from their install/source
folder:

- The extension's own files live in `…/extensions/installed/<id>/` (a copy of
  the dev source, including `.git`).
- The extension **process** runs with `cwd` = `…/extensions/work/<id>/` — a
  runtime directory that only contains things the extension downloaded
  (`download_file` says exactly that: "saves it … within the extension's
  working directory"). The cwd is set from the `PWD` env var
  (`register_extension!`'s `init_cwd` in `zed_extension_api`).
- The wasm's filesystem is preopened to that working dir with
  `FsPerms::ReadWrite` (confirmed in `crates/extension_host/src/wasm_host.rs`,
  `build_wasi_ctx`).

Consequences:

- `env::current_dir().join("debugger/dist/server.js")` can never resolve — the
  bundled file is not in the working dir. (The LSP worked only because the
  server is downloaded *into* the working dir.)
- The worktree resource has no `root_path()` in API 0.7.0, so there is no
  way to reach the extension's own directory at runtime.

Fix: the debug adapter bundle is **embedded into the wasm**
(`include_bytes!("../debugger/dist/server.js")` in `src/autohotkey2.rs`) and
materialized into `cwd/debugger/dist/server.js` on first use (rewritten when
its size differs). Rebuilding the debugger (`node scripts/build-debugger.mjs`)
changes the embedded bytes, which cargo's `include_bytes!` dependency tracking
picks up on the next extension rebuild.

Why these:

- The grammar is the only actively maintained **v2** tree-sitter grammar
  (`alfredomtx/tree-sitter-autohotkey` is v1; `ahkdiscord/tree-sitter-autohotkey-v2`
  is dormant). It has `src/parser.c` + `src/scanner.c` checked in, which Zed
  requires since it compiles the grammar from the repo. Note `src/parser.c` is
  ~18 MB, so the first grammar build is slow.
- thqby's server is the de facto AHK v2 language server. It is not published on
  npm (`registry.npmjs.org/ahk2-lsp` → 404), so the only redistributable
  artifact is the `.vsix` from GitHub releases.

## 2. Running thqby's server outside VS Code

The `.vsix` is a zip. Layout that matters (from `.vscodeignore` at v3.0.10):

```
extension/
  server/dist/server.js   <- bundled, minified node server (entry point)
  server/dist/*.ahk
  syntaxes/**             <- built-in symbol definitions the server loads
  package.json
```

So: download the `.vsix` with `DownloadedFileType::Zip`, then run
`<node> <dir>/extension/server/dist/server.js --stdio`.

Three things make this work, each confirmed by reading the source:

1. **`--stdio` is honoured.** `server/src/server.ts` calls
   `createConnection(ProposedFeatures.all)` with no reader/writer, and
   `vscode-languageserver/node` picks the transport by scanning `process.argv`
   for `--stdio` / `--node-ipc` / `--socket=` / `--pipe=`.
2. **The server finds its own `syntaxes/` directory.** `server.ts` calls
   `setConnection(connection, resolve(__dirname, '../..'))`, and `connection.ts`
   does `setRootDir(configs.extensionUri ?? extensionUri)`. With `__dirname` =
   `extension/server/dist`, the fallback resolves to `extension/` — exactly right
   for an unpacked `.vsix`. **Therefore we must not send `extensionUri`**; the
   default is already correct and overriding it would break symbol loading.
3. **Node is available.** We use `zed::node_binary_path()` (Zed's managed Node)
   rather than requiring a system Node.

## 3. Configuration wire format

From `server/src/connection.ts` (v3.0.10):

```ts
const configs: LSConfig = params.initializationOptions ?? {};
...
updateConfig(configs);
await utils.setInterpreter?.(resolvePath(configCache.InterpreterPath ??= ''));
```

- `initializationOptions` is the **flat** `LSConfig` object: the VS Code setting
  keys with the `AutoHotkey2.` prefix stripped (`InterpreterPath`,
  `AutoLibInclude`, `FormatOptions`, `Warn`, `Diagnostics`, `CommentTags`,
  `ActionWhenV1IsDetected`, …) plus the client-only keys `locale`,
  `extensionUri`, `commands`, `fullySemanticToken`.
- `InterpreterPath` defaults to `''` server-side, which immediately raises a
  "select interpreter" error. So we send the standard install path
  (`C:\Program Files\AutoHotkey\v2\AutoHotkey.exe`) as a default and let the
  user override it.
- Reconfiguration goes through `onDidChangeConfiguration`, which uses
  `change.settings` if present, else requests the `AutoHotkey2` section.

### Deliberate belt-and-braces in `language_server_workspace_configuration`

We return the same config object **twice**: once with flat keys and once nested
under `"AutoHotkey2"`. Reason: it is not verified whether Zed answers a
`workspace/configuration` request for section `AutoHotkey2` by indexing into the
returned object, or hands the whole object over as
`didChangeConfiguration.settings`. Returning both shapes is correct either way,
and an unused extra key is harmless to `updateConfig`. See open questions.

### Deliberately *not* sent by default

`AutoLibInclude` and `Warn.CallWithoutParentheses` are declared as string enums
in `package.json`, but `connection.ts` compares `AutoLibInclude` numerically
(`> 1`, `& 1`). Whether `updateConfig` maps the enum name to an index was not
verified, so we omit both and let the server apply its own defaults. Users who
want them can set them explicitly.

## 4. Grammar node reference

Extracted from `grammar.js` at the pinned rev. This is the source of truth for
the `.scm` files; keep them in sync when bumping the grammar rev.

- `word: $ => $.identifier`; `extras`: whitespace, `line_comment`, `block_comment`.
- `supertypes`: `_directive`, `_literal` (both hidden).

Definitions and members:

| Node | Fields |
| --- | --- |
| `function_declaration`, `function_expression`, `method_declaration` | `name`, `head`, `body` |
| `function_head` | — (holds `param_sequence`) |
| `function_body` | — (a `block`, or `=>` + expression) |
| `fat_arrow_function` | `body` (+ `name`, `head` from its hidden head rule) |
| `class_declaration`, `struct_declaration` | `name`, `superclass`, `body` |
| `class_body`, `struct_body` | — |
| `property_declaration` | `name`, `value` |
| `typed_property_declaration` | `name`, `type`, `value` |
| `property_declaration_block` | — (holds `getter` / `setter`) |
| `getter`, `setter` | — (`get` / `set` keyword + `function_body`) |

Parameters: `param_sequence` (—), `optional_param` (`name`), `default_param`
(`name`, `value`), `byref_param` (`param`), `variadic_param` (`name`), `wildcard`.

Expressions: `function_call` (`function`, `arguments`), `call_statement`
(`function`, `arguments`, command-style `MsgBox x, y`), `arg_sequence` (—),
`member_access` (`object`, `member`), `index_access` (`object`, `arguments`),
`assignment_operation` (`left`, `right`; the `assignment_operator` node is a
child, *not* a field), `ternary_expression` (`condition`, `true_branch`,
`false_branch`), `object_literal` / `object_literal_member` (`key`, `value`),
`array_literal` (—).

Binary operations, all with fields `left`, `operator`, `right`:
`additive_operation`, `multiplicative_operation`, `exponent_operation`,
`relational_operation`, `equality_operation`, `inequality_operation`,
`regex_match_operation`, `type_check_operation`, `logical_and_operation`,
`logical_or_operation`, `bitwise_and_operation`, `bitwise_or_operation`,
`bitwise_xor_operation`, `bitshift_operation`, `explicit_concat_operation`,
`or_maybe_operation`. Exception: `implicit_concat_operation` has only
`left`/`right`. Unary: `prefix_operation` / `verbal_not_operation`
(`operator`, `operand`), `postfix_operation` (`operand`, `operator`).

Statements: `if_statement` (`condition`, `body`, `else_block`), `else_statement`
(`body`), `while_statement` (`condition`, `body`, `else_block`),
`loop_statement` (`head`, `body`, `until_block`, `else_block`), `for_statement`
(`head`, `body`, `else_block`), `try_statement` (`body`), `catch_clause`
(`head`, `body`), `finally_clause` (`body`), `switch_statement` (`head`,
`case_sense`, `body`), `switch_body` → `case_clause` (`value`, `body`) /
`default_clause` (`body`), `return_statement` (`value`), `break_statement` /
`continue_statement` (`looplabel`), `goto_statement` (`label`),
`throw_statement` (`arguments` / `thrown`), `block` (—),
`variable_declaration` (`scope`, `name`).

Hotkeys and labels: `hotkey` (`trigger`, `body`), `hotstring` (`modifiers`,
`trigger`, `body`), `remap` (`origin`, `destination`), `label` (`name`),
`hotkey_trigger`, `hotstring_trigger`, `hotstring_replacement`.

Directives: every `*_directive` rule has a `directive` field holding a
`directive_name` node. `include_directive` adds `ignore_failure`, `path`;
`requires_directive` adds `requirement`, `version`, `bitness`;
`import_directive` adds `module`, `alias`, `name`; `directive_comment`
(`;@…`) adds `directive`, `arguments`.

Literals: `string_literal` and `multiline_string_literal` are **single tokens
with no children**, so there are no string-content or escape-sequence nodes to
capture, and `brackets.scm` cannot match quote pairs. Numbers:
`integer_literal`, `float_literal`, `hex_literal`. Also `boolean_literal`,
`unset`, `type_specifier`, `scope_identifier` (`static`/`local`/`global`),
`continuation_section` and the `continuation_*` option nodes.

## 5. Query conventions used here

- **Written to be order-insensitive.** It is not verified whether Zed resolves
  two patterns capturing the *same range* by first-match or last-match. So the
  queries avoid same-range collisions instead of relying on override order:
  there is no catch-all `(identifier) @variable`, and `get`/`set` are captured
  only via `(getter (get) @function)` rather than also appearing in the keyword
  list. Parent/child overlap is fine — the inner node wins in every
  tree-sitter-based highlighter, which is how `directive_comment` can be
  `@comment.doc` while its inner `directive_name` stays `@keyword`.
- **Only capture names from Zed's documented theme list** are used. Notably
  `@function.call`, `@function.method`, `@keyword.directive` and
  `@constant.macro` (used by the upstream nvim-flavoured query) are *not* in
  that list, so they are mapped to `@function`, `@keyword @preproc` and
  `@constant`.
- **Fallback captures** are written rightmost-preferred, per Zed's docs: "Zed
  resolves them right-to-left". `(directive_name) @keyword @preproc` therefore
  prefers `@preproc` and falls back to `@keyword`.
- The upstream `queries/highlights.scm` is the trusted base for node/field
  names, since it is known to compile against this grammar. Additions beyond it
  (operators, punctuation, `type_specifier`, `byref_param`) come from the
  `grammar.js` inventory above.

## 6. What has been verified, and how

Confirmed in Zed, from `%LOCALAPPDATA%\Zed\logs\Zed.log`:

- **The extension builds and the grammar compiles.** `compiled grammar
  autohotkey`, then `finished compiling extension in 116.82s` — so budget ~2
  minutes for a first build, mostly the 18 MB `parser.c`.
- **The `.vsix` download and unpack layout are correct.** The server was launched
  as `node .../extensions/work/autohotkey2/ahk2-lsp-3.0.10/extension/server/dist/server.js --stdio`,
  i.e. `SERVER_ENTRY` resolved exactly as predicted in §2.
- **`--stdio` is accepted** and the connection came up.
- **`initializationOptions` reach the server and work.** It reported
  `"path": "C:\Program Files\AutoHotkey\v2\AutoHotkey.exe", "version":
  "AutoHotkey 2.0.26 64 bit"`, which it can only know by successfully running the
  interpreter we pointed it at. The default `InterpreterPath` was right.
- **No "Failed to obtain the configuration" warning**, so the configuration
  handling in §3 is at least not actively broken.

Confirmed by tooling in this repo:

- **The Rust extension compiles** against `zed_extension_api` 0.7.0 for both
  `wasm32-wasip1` and `wasm32-wasip2`, so every API name used here is real.
- **Every node type and field in the `.scm` files exists in the pinned grammar**,
  checked by `node scripts/check-queries.mjs`.
- **The named structural assumptions hold** — `getter` really does contain a
  `get` node, `class_declaration` a `class` node, `function_declaration.head` is
  a `function_head`, `hotstring.trigger` is a `hotstring_trigger`, and so on,
  checked field-type by field-type against `node-types.json`.
- **The anonymous operator/punctuation tokens are taken from the grammar's own
  inventory** (61 of them), not guessed. Notably absent, so never referenced:
  `~=`, `<>`, `not`.

### Why `scripts/check-queries.mjs` exists

The first build of this extension failed with:

```
ERROR [language::language_registry] failed to load language AutoHotkey v2:
Error loading highlights query
    Query error at 175:4. Invalid node type "boolean_comparison_operator"
```

Three things to learn from that:

1. One bad node name takes down **the whole language** — highlighting, outline,
   indentation, brackets — not just the offending pattern.
2. Zed reports only the **first** error, so fixing them is a slow one-at-a-time
   loop. The checker reported all four at once, at the same line numbers.
3. It is only visible in the log. Nothing in the UI says why highlighting is
   missing.

What the checker cannot tell us: `node-types.json` documents only *named*
children, so patterns that match anonymous tokens in a position — every
`(block "}" @end)` in `indents.scm`, and `brackets.scm` entirely — are
unverified. Those fail softly (no indent hint) rather than breaking the file.

## 7. Open questions

1. **Highlight tie-breaking** — whether Zed prefers the first or the last
   pattern on an identical range is still unknown. The queries are written so it
   does not matter (§5); keep it that way.
2. **`workspace/configuration` shape** — see §3. Nothing has complained, but it
   is not proven that Zed exercised the path. If the server ever logs "Failed to
   obtain the configuration", drop either the nested `AutoHotkey2` duplicate or
   the flat keys.
3. **`block_comment` key in `config.toml`** — assumed to be a two-element array.
   Unknown keys are ignored silently by Zed, so a wrong guess degrades to "no
   block-comment toggling" rather than an error.
4. **Outline, indents, text objects and overrides are unexercised.** Only
   `highlights.scm` had its failure surface so far; the others load, but whether
   they *match* anything has not been eyeballed.
5. **Non-Windows** — the server guards Windows-only paths
   (`process.platform === 'win32'` for `sendAhkRequest`), but it shells out to
   `AutoHotkey.exe` to read `A_*` variables. Expect degraded behaviour on
   Linux/macOS; not a target for now.

## 8. Deliberately out of scope for this first pass

- `label_for_completion` / `label_for_symbol` (nicer completion styling).
- `runnables.scm` — a run button needs a matching task template, which
  extensions cannot ship, so it would render a dead affordance.
- Debug adapter (thqby ships a separate DBGp debugger).
- `injections.scm` — AHK v2 has no embedded sub-languages worth injecting.
