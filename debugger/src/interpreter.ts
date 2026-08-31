/**
 * Locates the AutoHotkey v2 interpreter for a debug session.
 *
 * Replacement for AHK++'s `service/runnerService.ts` + `common/global.ts`,
 * which read the path from VS Code settings. Resolution order:
 *
 * 1. `runtime` / `runtime_v2` in the launch configuration;
 * 2. the `AHK2_INTERPRETER_PATH` environment variable (the Zed extension
 *    passes its `InterpreterPath` setting through here);
 * 3. the standard install location.
 */

import { existsSync } from 'fs';
import { resolve } from 'path';

const DEFAULT_INTERPRETER = 'C:\\Program Files\\AutoHotkey\\v2\\AutoHotkey.exe';
const INSTALL_ROOT = 'C:\\Program Files\\AutoHotkey';

export interface InterpreterArgs {
    /** Optional override in the launch config. */
    runtime?: string;
    runtime_v2?: string;
}

export function resolveInterpreter(args: InterpreterArgs): string {
    const fromConfig = args.runtime ?? args.runtime_v2;
    const candidate =
        fromConfig || process.env.AHK2_INTERPRETER_PATH || DEFAULT_INTERPRETER;

    if (existsSync(candidate)) {
        return candidate;
    }

    // Allow a bare name or relative path resolved against the install root,
    // e.g. `runtime: "v2/AutoHotkey.exe"`.
    if (!/^[a-zA-Z]:/.test(candidate)) {
        const joined = resolve(INSTALL_ROOT, candidate);
        if (existsSync(joined)) {
            return joined;
        }
    }

    return candidate;
}
