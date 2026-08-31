import { DbgpResponse } from '../struct/dbgpResponse';
import { DebugProtocol } from '@vscode/debugprotocol';
import { StackFrame, Source } from '@vscode/debugadapter';
import { basename } from 'path';
import { dbgpFilenameToPath } from '../debugDispatcher.utils';

export class StackHandler {
    public handle(
        args: DebugProtocol.StackTraceArguments,
        response: DbgpResponse,
    ): StackFrame[] {
        // `stack_get` returns a bare object for a single frame (xml2js is
        // configured with explicitArray: false) and no children at all while
        // the interpreter is halted before the first statement.
        const frames = Array.isArray(response?.stack)
            ? response.stack
            : [response?.stack];
        return frames
            .filter((stack) => stack?.attr?.filename)
            .map((stack, index) => {
                const path = dbgpFilenameToPath(stack.attr.filename);
                return new StackFrame(
                    index,
                    stack.attr.where,
                    new Source(basename(path), path),
                    parseInt(stack.attr.lineno),
                );
            });
    }
}
