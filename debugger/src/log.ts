/**
 * Logging for the standalone debug adapter.
 *
 * Replacement for AHK++'s `common/log.ts`, which wrote to a VS Code output
 * channel. The DAP protocol owns stdout, so every log line goes to stderr.
 *
 * - `info`, `warn`, `error` and `critical` are always written.
 * - `debug` and `trace` are gated by the `AHK2_DEBUG_LOG` environment
 *   variable (one of trace|debug|info|warn|error|critical|none). Set it to
 *   `trace` to see every DBGp command and response.
 */

type LevelName = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'critical';
const LEVELS: LevelName[] = ['trace', 'debug', 'info', 'warn', 'error', 'critical'];

const configLevel: number | undefined = (() => {
    const raw = (process.env.AHK2_DEBUG_LOG ?? '').toLowerCase();
    if (!raw || raw === 'none') return undefined;
    const index = LEVELS.indexOf(raw as LevelName);
    return index === -1 ? undefined : index;
})();

function log(value: Error | string, level: LevelName): void {
    const index = LEVELS.indexOf(level);
    if (index < 2 && (configLevel === undefined || index < configLevel)) {
        // debug/trace are only written when explicitly enabled.
        return;
    }
    const text =
        value instanceof Error ? (value.stack ?? value.message) : value;
    process.stderr.write(
        `[ahk2-debug ${level}] ${new Date().toISOString()} ${text}\n`,
    );
}

export const trace = (value: Error | string) => log(value, 'trace');
export const debug = (value: Error | string) => log(value, 'debug');
export const info = (value: Error | string) => log(value, 'info');
export const warn = (value: Error | string) => log(value, 'warn');
export const error = (value: Error | string) => log(value, 'error');
export const critical = (value: Error | string) => log(value, 'critical');
