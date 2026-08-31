/**
 * Free-port selection.
 *
 * Replacement for the `get-port` dependency used by AHK++. AutoHotkey's
 * debugger listens on a port of our choosing, so we pick a free one in the
 * conventional 9000-9100 range.
 *
 * The probe binds the same address as `DebugServer` (loopback). Binding a
 * different address would make the result meaningless: on Windows a wildcard
 * listener does not prevent a loopback bind, so the port would look free and
 * the real listen would then fail with EADDRINUSE.
 */

import { createServer } from 'net';

export const LISTEN_HOST = '127.0.0.1';

function isFree(port: number): Promise<boolean> {
    return new Promise((resolve) => {
        const server = createServer();
        server.unref();
        server.on('error', () => resolve(false));
        server.listen(port, LISTEN_HOST, () =>
            server.close(() => resolve(true)),
        );
    });
}

export async function getFreePort(
    min = 9000,
    max = 9100,
): Promise<number> {
    for (let port = min; port <= max; port++) {
        if (await isFree(port)) {
            return port;
        }
    }
    throw new Error(`no free port in range ${min}-${max}`);
}
