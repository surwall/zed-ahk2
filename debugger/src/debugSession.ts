import {
    BreakpointEvent,
    InitializedEvent,
    LoggingDebugSession,
    OutputEvent,
    StoppedEvent,
    TerminatedEvent,
    Thread,
} from '@vscode/debugadapter';
import { DebugProtocol } from '@vscode/debugprotocol';
import { DebugDispatcher } from './debugDispatcher';
import { Continue } from './struct/command';
import { VscodeScope } from './struct/scope';
import { debug } from './log';

/**
 * Launch attributes specific to this adapter (i.e. not part of the Debug
 * Adapter Protocol). The schema is mirrored in
 * `debug_adapter_schemas/ahk2-debug.json`.
 */
export interface LaunchRequestArguments
    extends DebugProtocol.LaunchRequestArguments {
    /** AHK v1 or AHK v2 */
    type?: 'ahk' | 'ahk2';
    /** An absolute path to the "program" to debug. */
    program: string;
    /** Break before the first statement instead of running to a breakpoint. */
    stopOnEntry?: boolean;
    /** Arguments passed to the script. */
    args?: string[];
    /** Environment variables for the debuggee, merged over the adapter's own. */
    env?: Record<string, string>;
    /** Working directory for the debuggee; defaults to the script's folder. */
    cwd?: string;
    /** Optional interpreter override; see interpreter.ts. */
    runtime?: string;
    runtime_v2?: string;
    dbgpSettings: {
        maxChildren: number;
        maxData: number;
    };
}

/**
 * A variable name or property path that DBGp's `property_get` can resolve,
 * e.g. `count`, `obj.items`, `arr[1]`, `map["key"]`.
 */
const PROPERTY_PATH =
    /^[A-Za-z_$@#][\w$@#]*(?:\.[A-Za-z_$@#][\w$@#]*|\[(?:\d+|"[^"]*"|'[^']*')\])*$/;

/**
 * debug session for vscode.
 */
export class DebugSession extends LoggingDebugSession {
    private static threadId = 1;
    private dispatcher: DebugDispatcher;

    public constructor() {
        debug('DebugSession.constructor');
        super();

        // DBGp line/column numbers are 1-based and are passed through to the
        // interpreter unchanged, so the debugger side must be declared 1-based.
        this.setDebuggerLinesStartAt1(true);
        this.setDebuggerColumnsStartAt1(true);

        this.dispatcher = new DebugDispatcher();
        this.dispatcher
            .on('break', (command: string) => {
                // Map the DBGp command that caused the stop to a DAP reason.
                const reason =
                    command === 'entry'
                        ? 'entry'
                        : command === 'break'
                          ? 'pause'
                          : command.startsWith('step')
                            ? 'step'
                            : 'breakpoint';
                this.sendEvent(new StoppedEvent(reason, DebugSession.threadId));
            })
            .on('breakpointValidated', (bp: DebugProtocol.Breakpoint) => {
                this.sendEvent(
                    new BreakpointEvent('changed', {
                        verified: bp.verified,
                        id: bp.id,
                    } as DebugProtocol.Breakpoint),
                );
            })
            .on('output', (text) => {
                this.sendEvent(new OutputEvent(`${text}\n`));
            })
            .on('end', () => {
                this.sendEvent(new TerminatedEvent());
            });
    }

    protected override initializeRequest(
        response: DebugProtocol.InitializeResponse,
    ): void {
        response.body = {
            ...response.body,
            completionTriggerCharacters: ['.', '['],
            // Zed waits for `configurationDone` before considering the session
            // ready, and sends breakpoints before it. Without this, the script
            // would start (and possibly finish) before breakpoints arrive.
            supportsConfigurationDoneRequest: true,
            supportsEvaluateForHovers: true,
            supportsStepBack: false,
            supportsDataBreakpoints: false,
            supportsCompletionsRequest: true,
            supportsCancelRequest: true,
            supportsRestartRequest: true,
            supportsBreakpointLocationsRequest: false,
            supportsSetVariable: true,
        };

        this.sendResponse(response);
        this.sendEvent(new InitializedEvent());
    }

    protected override configurationDoneRequest(
        response: DebugProtocol.ConfigurationDoneResponse,
    ): void {
        // Breakpoints are in place; start the script.
        this.dispatcher.startExecution();
        this.sendResponse(response);
    }

    protected override restartRequest(
        response: DebugProtocol.RestartResponse,
    ): void {
        this.dispatcher.restart();
        this.sendResponse(response);
    }

    protected override async launchRequest(
        response: DebugProtocol.LaunchResponse,
        args: LaunchRequestArguments,
    ) {
        this.dispatcher.start(args);
        this.sendResponse(response);
    }

    protected override disconnectRequest(
        response: DebugProtocol.DisconnectResponse,
    ): void {
        this.dispatcher.stop();
        this.sendResponse(response);
    }

    protected override async setBreakPointsRequest(
        response: DebugProtocol.SetBreakpointsResponse,
        args: DebugProtocol.SetBreakpointsArguments,
    ): Promise<void> {
        response.body = {
            breakpoints: this.dispatcher.buildBreakPoint(
                args.source.path,
                args.breakpoints,
            ),
        };
        this.sendResponse(response);
    }

    protected override async stackTraceRequest(
        response: DebugProtocol.StackTraceResponse,
        args: DebugProtocol.StackTraceArguments,
    ): Promise<void> {
        response.body = { stackFrames: await this.dispatcher.stack(args) };
        this.sendResponse(response);
    }

    protected override scopesRequest(
        response: DebugProtocol.ScopesResponse,
        args: DebugProtocol.ScopesArguments,
    ): void {
        response.body = { scopes: this.dispatcher.scopes(args.frameId) };
        this.sendResponse(response);
    }

    protected override async variablesRequest(
        response: DebugProtocol.VariablesResponse,
        args: DebugProtocol.VariablesArguments,
    ) {
        response.body = {
            variables: await this.dispatcher.listVariables(args),
        };
        this.sendResponse(response);
    }

    protected override async setVariableRequest(
        response: DebugProtocol.SetVariableResponse,
        args: DebugProtocol.SetVariableArguments,
    ): Promise<void> {
        try {
            response.body = await this.dispatcher.setVariable(args);
            this.sendResponse(response);
        } catch (error) {
            this.sendErrorResponse(response, {
                id: args.variablesReference,
                format: (error as { message: string }).message,
            });
        }
    }

    protected override pauseRequest(
        response: DebugProtocol.PauseResponse,
    ): void {
        this.dispatcher.sendCommand(Continue.break);
        this.sendResponse(response);
    }

    protected override continueRequest(
        response: DebugProtocol.ContinueResponse,
    ): void {
        this.dispatcher.sendCommand(Continue.run);
        this.sendResponse(response);
    }

    protected override nextRequest(response: DebugProtocol.NextResponse): void {
        this.dispatcher.sendCommand(Continue.stepOver);
        this.sendResponse(response);
    }

    protected override stepInRequest(
        response: DebugProtocol.StepInResponse,
    ): void {
        this.dispatcher.sendCommand(Continue.stepInto);
        this.sendResponse(response);
    }

    protected override stepOutRequest(
        response: DebugProtocol.StepOutResponse,
    ): void {
        this.dispatcher.sendCommand(Continue.stepOut);
        this.sendResponse(response);
    }

    protected override threadsRequest(
        response: DebugProtocol.ThreadsResponse,
    ): void {
        response.body = {
            threads: [new Thread(DebugSession.threadId, 'main thread')],
        };
        this.sendResponse(response);
    }

    protected override async completionsRequest(
        response: DebugProtocol.CompletionsResponse,
    ): Promise<void> {
        response.body = {
            targets: [
                ...(await this.dispatcher.listVariables({
                    variablesReference: VscodeScope.local,
                })),
                ...(await this.dispatcher.listVariables({
                    variablesReference: VscodeScope.global,
                })),
            ].map((variable) => {
                return {
                    type: 'variable',
                    label: variable.name,
                    sortText: variable.name,
                };
            }),
        };
        this.sendResponse(response);
    }

    /**
     * Hover, watch and REPL evaluation.
     *
     * The AutoHotkey DBGp interface has no `eval` command, so arbitrary
     * expressions cannot be computed. Variables and property paths are read
     * with `property_get`, and `name := value` (or `name = value`) assigns.
     * Anything else is reported as an error, so hovers stay empty rather than
     * showing a bogus value.
     */
    protected override async evaluateRequest(
        response: DebugProtocol.EvaluateResponse,
        args: DebugProtocol.EvaluateArguments,
    ): Promise<void> {
        const expression = args.expression.trim();
        const assignment = /^(.+?)\s*(?::=|=)\s*(.+)$/.exec(expression);
        // Reject comparisons (`==`, `!=`, `<=`, `>=`): their operators leave a
        // trailing `=` on the right or a non-name on the left of the split.
        if (
            assignment &&
            PROPERTY_PATH.test(assignment[1]) &&
            !/^[=<>!~]/.test(assignment[2])
        ) {
            const [, name, value] = assignment;
            try {
                const result = await this.dispatcher.setVariable({
                    name,
                    value,
                    variablesReference: VscodeScope.local,
                });
                response.body = {
                    result: result.value,
                    type: result.type,
                    variablesReference: 0,
                };
                this.sendResponse(response);
            } catch (err) {
                this.sendErrorResponse(
                    response,
                    2020,
                    err instanceof Error ? err.message : String(err),
                );
            }
            return;
        }

        if (!PROPERTY_PATH.test(expression)) {
            this.sendErrorResponse(
                response,
                2021,
                `Cannot evaluate '${expression}': AutoHotkey's debug interface reads variables and property paths, not expressions`,
            );
            return;
        }

        const value = await this.dispatcher.getVariableByEval(expression);
        if (value === null || value === undefined) {
            this.sendErrorResponse(
                response,
                2022,
                `'${expression}' is not defined`,
            );
            return;
        }
        response.body = { result: value, variablesReference: 0 };
        this.sendResponse(response);
    }
}
