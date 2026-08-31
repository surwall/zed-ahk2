import { EventEmitter } from 'events';
import { Scope, StackFrame, Variable } from '@vscode/debugadapter';
import { DebugProtocol } from '@vscode/debugprotocol';
import { DebugServer } from './debugServer';
import { LaunchRequestArguments } from './debugSession';
import { BreakPointHandler } from './handler/breakpointHandler';
import { CommandHandler } from './handler/commandHandler';
import { StackHandler } from './handler/StackHandler';
import { VariableHandler } from './handler/variableHandler';
import { DbgpResponse } from './struct/dbgpResponse';
import { VarScope } from './struct/scope';
import { getFreePort, LISTEN_HOST } from './getFreePort';
import { spawn } from 'child_process';
import { resolve } from 'path';
import { existsSync } from 'fs';
import { debug, error, info, trace } from './log';
import { resolveInterpreter } from './interpreter';
import { dbgpFilenameToPath } from './debugDispatcher.utils';

/** An AHK runtime debugger, ref https://xdebug.org/docs/dbgp */
export class DebugDispatcher extends EventEmitter {
    private debugServer: DebugServer;
    private breakPointHandler: BreakPointHandler;
    private commandHandler: CommandHandler;
    private stackHandler: StackHandler;
    private variableHandler: VariableHandler;
    private startArgs: LaunchRequestArguments;
    /** setBreakpoints sent before `launch` (e.g. on session start). */
    private pendingBreakpoints: {
        path: string;
        sourceBreakpoints: DebugProtocol.SourceBreakpoint[];
    } | undefined;
    /** Whether `run` has been sent for the current session. */
    private hasRun = false;
    /**
     * The client has signalled via `configurationDone` that execution may
     * begin. Sticky across `start()`: the request can arrive before `launch`
     * is processed (`launchRequest` does not await `start`), and clearing it
     * there would deadlock the session with the interpreter halted at entry.
     */
    private runRequested = false;
    /** The next break comes from the startup step, not from the user. */
    private startupStep = false;

    public constructor() {
        super();
    }

    /** Start executing the given program. */
    public async start(args: LaunchRequestArguments) {
        debug(`DebugDispatcher.start#args`);
        debug(`\t${JSON.stringify(args)}`);
        /** This adapter only debugs AutoHotkey v2. */
        const isAhk2 = true;
        const runtime = resolveInterpreter(args);
        debug(`DebugDispatcher.start#runtime`);
        debug(`\t${runtime}`);
        if (!existsSync(runtime)) {
            const message =
                `AutoHotkey interpreter not found: ${runtime}\n` +
                'Set lsp.ahk2-lsp.initialization_options.InterpreterPath in your ' +
                'Zed settings, or `runtime` in the debug configuration.';
            error(message);
            // Also surface it in the debug console; stderr alone is easy to miss.
            this.emit('output', message);
            this.end();
            return;
        }

        // #region misc settings
        const dbgpSettings = (args.dbgpSettings ?? {}) as {
            maxChildren?: number;
            maxData?: number;
        };
        const { maxChildren = 300, maxData = 131072 } = dbgpSettings;
        this.breakPointHandler = new BreakPointHandler();
        if (this.pendingBreakpoints) {
            // Breakpoints registered before `launch`: store them in the handler
            // now; they are sent to the interpreter once it connects (init
            // handler calls loopPoints).
            const { path, sourceBreakpoints } = this.pendingBreakpoints;
            this.pendingBreakpoints = undefined;
            this.breakPointHandler.buildBreakPoint(path, sourceBreakpoints, () => {});
        }
        this.hasRun = false;
        this.startupStep = false;
        this.stackHandler = new StackHandler();
        this.variableHandler = new VariableHandler();
        this.startArgs = args;
        const port = await getFreePort(9000, 9100);
        this.debugServer = new DebugServer(port);
        this.commandHandler = new CommandHandler(this.debugServer);
        this.debugServer
            .start()
            .on('listenError', (err: Error) => {
                // e.g. EADDRINUSE from a stale session holding the port.
                this.emit(
                    'output',
                    `Cannot listen on ${LISTEN_HOST}:${port} for the debug connection: ${err.message}`,
                );
                this.end();
            })
            .on('init', () => {
                this.breakPointHandler.loopPoints((bp) => {
                    this.setBreakpoint(bp);
                });
                this.sendCommand(
                    `feature_set -n max_children -v ${maxChildren}`,
                );
                this.sendCommand(`feature_set -n max_data -v ${maxData}`);
                this.sendCommand(`feature_set -n max_depth -v 2`); // Get properties recursively. Therefore fixed at 2
                this.sendCommand('stdout -c 1');
                this.sendCommand('stderr -c 1');
                this.maybeRun();
            })
            .on('stream', (stream) => {
                this.emit(
                    'output',
                    Buffer.from(stream.content, 'base64').toString(),
                );
            })
            .on('response', (response: DbgpResponse) => {
                if (response.attr.command) {
                    this.commandHandler.callback(
                        response.attr.transaction_id,
                        response,
                    );
                    switch (response.attr.command) {
                        case 'run':
                        case 'step_into':
                        case 'step_over':
                        case 'step_out':
                            this.processRunResponse(response);
                            break;
                        case 'stop':
                            this.end();
                            break;
                    }
                }
            });
        // #endregion

        //* Setup program path
        if (!args.program) {
            const message = 'launch configuration requires a "program" path';
            error(message);
            this.emit('output', message);
            this.end();
            return;
        }
        // The script is passed as an absolute path so that a custom `cwd`
        // cannot change which file gets run.
        const program = resolve(args.program);
        const commandLineArgs = [
            '/ErrorStdOut',
            `/debug=${LISTEN_HOST}:${port}`,
            program,
            ...(args.args ?? []),
        ];
        const cwd = args.cwd ? resolve(args.cwd) : resolve(program, '..');

        info(
            `Starting debug session: ${runtime} ${commandLineArgs.join(' ')} in ${cwd}` +
                ` (stopOnEntry=${!!args.stopOnEntry})`,
        );
        //* Spawn AHK process
        const ahkProcess = spawn(runtime, commandLineArgs, {
            cwd,
            env: args.env ? { ...process.env, ...args.env } : process.env,
        });
        ahkProcess.stderr.on('data', (err) => {
            this.emit('output', err.toString('utf8'));
            this.end();
        });
    }

    public async restart() {
        this.sendCommand('stop');
        this.end();
        this.start(this.startArgs);
    }

    /**
     * send command to the ahk debug proxy.
     * @param command
     */
    public sendCommand(command: string, data?: string): Promise<DbgpResponse> {
        trace(`-> ${command.replace(/\0/g, '')}`);
        if (this.commandHandler) {
            return this.commandHandler.sendCommand(command, data);
        }
        return null;
    }

    /**
     * Records the client's `configurationDone` signal — breakpoints are in
     * place — and starts execution if the interpreter is already connected.
     */
    public startExecution() {
        this.runRequested = true;
        this.maybeRun();
    }

    /**
     * Sends `run` once both sides are ready: the client has allowed execution
     * to begin and the interpreter has connected. Called from both directions
     * so that whichever happens last starts the script.
     */
    private maybeRun() {
        if (this.hasRun || !this.runRequested || !this.debugServer?.connected) {
            return;
        }
        this.hasRun = true;
        // The interpreter attaches halted *before* the first statement, where
        // it has no call stack yet, and `run` resumes without evaluating a
        // breakpoint on the statement it is sitting on. Stepping onto that
        // statement first gives a real stack frame and a chance to honour a
        // breakpoint (or stopOnEntry) on the script's first line.
        this.startupStep = true;
        this.sendCommand('step_into');
    }

    /**
     * Decides what to do once the interpreter is sitting on the first
     * statement: stay there if an entry stop was requested or a breakpoint is
     * set on it, otherwise start running.
     */
    private async resolveStartupStop() {
        if (this.startArgs.stopOnEntry) {
            this.emit('break', 'entry');
            return;
        }
        const response = await this.sendCommand('stack_get');
        const frame = Array.isArray(response?.stack)
            ? response.stack[0]
            : response?.stack;
        const filename = frame?.attr?.filename;
        const line = parseInt(frame?.attr?.lineno);
        if (
            filename &&
            this.breakPointHandler.hasBreakPoint(
                dbgpFilenameToPath(filename),
                line,
            )
        ) {
            this.emit('break', 'breakpoint');
        } else {
            this.sendCommand('run');
        }
    }

    /**
     * receive stop request from vscode, send command to notice the script stop.
     */
    public stop() {
        this.sendCommand('stop');
        // May be called before `launch` created the server.
        this.debugServer?.shutdown();
    }

    /**
     * receive end message from script, send event to stop the debug session.
     */
    public end() {
        this.emit('end');
        // `end()` also reports startup failures (e.g. interpreter not found),
        // which happen before the server exists.
        this.debugServer?.shutdown();
    }

    public scopes(frameId: number): Scope[] {
        return this.variableHandler.scopes(frameId);
    }

    /**
     * List all variable or get refrence variable property detail.
     * @param scopeId 0(Local) and 1(Global)
     * @param args
     */
    public async listVariables(
        args: DebugProtocol.VariablesArguments,
    ): Promise<Variable[]> {
        if (args.filter === 'named') {
            return [];
        }

        if (args.filter === 'indexed') {
            return this.variableHandler.getArrayValue(
                args.variablesReference,
                args.start,
                args.count,
            );
        }

        const scope: number = this.variableHandler.getScopeByRef(
            args.variablesReference,
        );
        const frameId: number = this.variableHandler.getFrameId();

        const propertyName = this.variableHandler.getVarByRef(
            args.variablesReference,
        )?.name;
        if (propertyName) {
            return this.getVariable(frameId, scope, propertyName);
        }

        const response = await this.sendCommand(
            `context_get -d ${frameId} -c ${scope}`,
        );

        return this.variableHandler.parse(response, scope);
    }

    public async getVariableByEval(variableName: string): Promise<string> {
        const frameId: number = this.variableHandler.getFrameId();

        const variables = await this.getVariable(
            frameId,
            VarScope.local,
            variableName,
        );
        if (variables.length === 0) {
            return null;
        } else if (variables.length === 1) {
            return variables[0].value;
        } else {
            const ahkVar = this.variableHandler.getVarByName(variableName);
            return JSON.stringify(ahkVar.value);
        }
    }

    private async getVariable(
        frameId: number,
        scope: VarScope,
        variableName: string,
    ): Promise<Variable[]> {
        const response = await this.sendCommand(
            `property_get -d ${frameId} -c ${scope} -n ${variableName}`,
        );
        return this.variableHandler.parsePropertyget(response, scope);
    }

    public async setVariable(
        args: DebugProtocol.SetVariableArguments,
    ): Promise<{
        name: string;
        value: string;
        type: string;
        variablesReference: number;
    }> {
        return this.variableHandler
            .obtainValue(args.value)
            .then(async ({ type, value, isVariable }) => {
                const frameId: number = this.variableHandler.getFrameId();
                const scope: number = this.variableHandler.getScopeByRef(
                    args.variablesReference,
                );
                if (isVariable) {
                    const ahkVar = (
                        await this.getVariable(frameId, scope, value)
                    )[0];
                    if (!ahkVar) {
                        throw new Error(`variable ${args.value} not found!`);
                    }
                    value = ahkVar.value;
                    if (value.match(/^"|"$/g)) {
                        type = 'string';
                        value = value.replace(/^"|"$/g, '');
                    }
                }
                const parentFullName: string = this.variableHandler.getVarByRef(
                    args.variablesReference,
                )?.name;
                let fullname: string = args.name;
                if (parentFullName) {
                    const isIndex: boolean =
                        fullname.includes('[') && fullname.includes(']');
                    fullname = isIndex
                        ? `${parentFullName}${fullname}`
                        : `${parentFullName}.${fullname}`;
                }

                const response: DbgpResponse = await this.sendCommand(
                    `property_set -d ${frameId} -c ${scope} -n ${fullname} -t ${type}`,
                    value,
                );
                if (!parseInt(response.attr.success)) {
                    throw new Error(
                        `"${fullname}" cannot be written. Probably read-only.`,
                    );
                }
                const displayValue = type === 'string' ? `"${value}"` : value;
                const PRIMITIVE = 0;
                return {
                    name: args.name,
                    value: displayValue,
                    type,
                    variablesReference: PRIMITIVE,
                };
            });
    }

    /**
     * send get stack command and return stack result promise
     * @param startFrame stack frame limit start
     * @param endFrame  stack frame limit end
     */
    public async stack(
        args: DebugProtocol.StackTraceArguments,
    ): Promise<StackFrame[]> {
        const response = await this.sendCommand(`stack_get`);
        return this.stackHandler.handle(args, response);
    }

    private async setBreakpoint(bp: DebugProtocol.Breakpoint) {
        // Skip when the interpreter is not connected yet: the init handler's
        // loopPoints sends the registered breakpoints once it is.
        if (this.debugServer?.connected && bp.verified) {
            const res = await this.sendCommand(
                `breakpoint_set -t line -f ${dbgpFilenameToPath(bp.source.path)} -n ${bp.line}`,
            );
            bp.id = res.attr.id;
        }
    }

    public buildBreakPoint(
        path: string,
        sourceBreakpoints: DebugProtocol.SourceBreakpoint[],
    ) {
        if (!this.breakPointHandler) {
            // The session is not launched yet (breakpoints are sent on session
            // start). Remember them and register once `start` runs.
            this.pendingBreakpoints = { path, sourceBreakpoints };
            return sourceBreakpoints.map((sb) => ({
                verified: true,
                line: sb.line,
                column: sb.column,
            }));
        }
        this.clearBreakpoints(path);
        return this.breakPointHandler.buildBreakPoint(
            path,
            sourceBreakpoints,
            (bp) => {
                this.setBreakpoint(bp);
            },
        );
    }

    /**
     * Clear all breakpoints for file.
     * @param path file path
     */
    private clearBreakpoints(path: string): void {
        let bps: DebugProtocol.Breakpoint[];
        if (this.debugServer && (bps = this.breakPointHandler.get(path))) {
            for (const bp of bps) {
                this.sendCommand(`breakpoint_remove -d ${bp.id}`);
            }
        }
    }

    private processRunResponse(response: DbgpResponse) {
        switch (response.attr.status) {
            case 'break':
                if (this.startupStep) {
                    // The break from the startup step; not a user-visible stop
                    // unless a breakpoint or stopOnEntry says otherwise.
                    this.startupStep = false;
                    void this.resolveStartupStop();
                } else {
                    this.emit('break', response.attr.command);
                }
                break;
            case 'stopping':
            case 'stopped':
                this.end();
                break;
        }
    }
}
