// Compiles into a folder of its own, and replaces a file in dist/ only once everything compiled. Agents that are at work load programs
// from dist/, their guard at every tool call: a build that takes seconds or fails must not leave them without.
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {sourceDigest, stampBuild} from '../src/platform/program-file.ts';
import {clearReplaced, replaceFiles} from '../src/platform/replace-files.ts';
import {buildWindowsJob} from './build-windows-job.mjs';

/** Takes over what `compile` writes into the folder it is given. */
export function build(root, compile) {
  const dist = join(root, 'dist'), replaced = join(dist, '.replaced');
  mkdirSync(dist, {recursive: true});
  clearReplaced(replaced);
  const stage = mkdtempSync(join(dist, '.build-'));
  try {
    const source = sourceDigest(root);
    compile(stage);
    // Until the last file is in place, dist/ belongs to no source.
    rmSync(join(dist, 'build.json'), {force: true});
    replaceFiles(stage, dist, replaced);
    // The compiler leaves output for deleted sources behind, and npm pack includes dist/src/.
    rmSync(join(dist, 'src', 'activation-worker.js'), {force: true});
    if (sourceDigest(root) === source) stampBuild(root);
    else console.warn('The source changed during the build. Run npm run build again.');
  } finally {
    rmSync(stage, {recursive: true, force: true, maxRetries: 10});
  }
}

function compile(root, stage) {
  const tsc = createRequire(join(root, 'package.json')).resolve('typescript/package.json').replace(/package\.json$/, 'bin/tsc');
  const result = spawnSync(process.execPath, [tsc, '--outDir', stage], {cwd: root, stdio: 'inherit', windowsHide: true});
  if (result.error) throw result.error;
  // The compiler has printed what is wrong.
  if (result.status !== 0) throw Error(`The compiler ended with ${result.status ?? result.signal}.`);
  buildWindowsJob(root, stage);
}

if (import.meta.main) build(process.cwd(), stage => compile(process.cwd(), stage));
