import '../require-harness.ts';
import {workerSupervisionCase} from './worker-supervision-case.mjs';

// Diagnostics: the file has exited 1 on Windows after its test passed, with no error in the TAP output.
process.on('uncaughtExceptionMonitor',(error,origin)=>process.stdout.write(`# ${origin}: ${String(error?.stack??error).replaceAll('\n','\n# ')}\n`));
process.on('exit',code=>process.stdout.write(`# exit ${code} exitCode ${process.exitCode}\n`));

workerSupervisionCase(false);
