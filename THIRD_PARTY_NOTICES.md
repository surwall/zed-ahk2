# Third-party notices

This extension builds on the following open-source projects. Licenses are
reproduced where required.

## tree-sitter-autohotkey — Unlicense

<https://github.com/holy-tao/tree-sitter-autohotkey> (rev `26334c7e…`)

Tree-sitter grammar for AutoHotkey v2. Declared in `extension.toml`; compiled
by Zed at install time. The `highlights.scm` query is adapted from its
`queries/highlights.scm`.

This is free and unencumbered software released into the public domain
(Unlicense). See https://unlicense.org.

## vscode-autohotkey2-lsp — LGPL-3.0

<https://github.com/thqby/vscode-autohotkey2-lsp>

The AutoHotkey v2 language server (thqby). Downloaded at runtime from the
project's GitHub releases and run as a separate process; it is not modified or
linked into this extension. Licensed under the GNU Lesser General Public
License v3.0: https://www.gnu.org/licenses/lgpl-3.0.html

## AHK++ debugger — MIT

<https://github.com/mark-wiemer/ahkpp> (tag `v6.7.4`)

The debug adapter in `debugger/` is vendored and adapted from AHK++'s
`src/debugger/`, originally the work of Weijan Chen (autohotkey-plus) and
Mark Wiemer. AHK++ is MIT-licensed ("unless otherwise indicated, all content
is licensed under MIT"; portions copyright Weijan Chen and Mark Wiemer).
See `debugger/README.md` for the list of changes.

MIT License

Copyright (c) 2020-2026 Mark Wiemer
Portions Copyright (c) 2019-2022 Weijan Chen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## @vscode/debugadapter & @vscode/debugprotocol — MIT

<https://github.com/microsoft/vscode-debugadapter-node>

DAP protocol implementation used by the debug adapter, bundled into
`debugger/dist/server.js`.

MIT License — Copyright (c) Microsoft Corporation.

## xml2js — MIT

<https://github.com/Leonidas-from-XIV/node-xml2js>

XML parsing used by the DBGp client, bundled into `debugger/dist/server.js`.

MIT License — Copyright (c) 2010-2017 Marek Kubica.
