import { debug } from './log';
import { DebugSession } from './debugSession';

debug('Starting DebugAdapter');

DebugSession.run(DebugSession);
