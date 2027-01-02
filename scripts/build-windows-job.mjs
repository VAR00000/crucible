import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const sha256 = bytes => createHash('sha256').update(bytes).digest();

function guidString(bytes) {
  return [bytes.subarray(0, 4).swap32().toString('hex'), bytes.subarray(4, 6).swap16().toString('hex'),
    bytes.subarray(6, 8).swap16().toString('hex'), bytes.toString('hex', 8, 10), bytes.toString('hex', 10)]
    .join('-').toUpperCase();
}

// The .NET Framework compiler bundled with Windows predates /deterministic. Its unsigned PE32
// output varies in the COFF timestamp and the module GUID, also used in a generated type name.
function normalizeFrameworkImage(image) {
  const pe = image.readUInt32LE(0x3c);
  const coff = pe + 4, optional = coff + 20;
  const sectionTable = optional + image.readUInt16LE(coff + 16);
  const sectionCount = image.readUInt16LE(coff + 2);
  const directoryTable = optional + 96;
  const unsupported = () => Error('Unexpected image layout from the .NET Framework C# compiler.');
  if (image.readUInt32LE(pe) !== 0x4550 || image.readUInt16LE(optional) !== 0x10b ||
    image.readUInt32LE(optional + 64) || image.readUInt32LE(directoryTable + 4 * 8)) throw unsupported();

  const fileOffset = rva => {
    for (let index = 0; index < sectionCount; index++) {
      const section = sectionTable + index * 40;
      const start = image.readUInt32LE(section + 12), size = image.readUInt32LE(section + 16);
      if (rva >= start && rva < start + size) return image.readUInt32LE(section + 20) + rva - start;
    }
    throw unsupported();
  };
  const clr = fileOffset(image.readUInt32LE(directoryTable + 14 * 8));
  const metadata = fileOffset(image.readUInt32LE(clr + 8));
  if (image.readUInt32LE(metadata) !== 0x424a5342 || image.readUInt32LE(clr + 32)) throw unsupported();
  const streamHeader = metadata + 16 + image.readUInt32LE(metadata + 12);
  const streams = new Map();
  let stream = streamHeader + 4;
  for (let index = 0; index < image.readUInt16LE(streamHeader + 2); index++) {
    const nameStart = stream + 8, nameEnd = image.indexOf(0, nameStart);
    if (nameEnd < nameStart || nameEnd >= nameStart + 32) throw unsupported();
    const start = metadata + image.readUInt32LE(stream), size = image.readUInt32LE(stream + 4);
    streams.set(image.toString('ascii', nameStart, nameEnd), image.subarray(start, start + size));
    stream = Math.ceil((nameEnd + 1) / 4) * 4;
  }
  const mvid = streams.get('#GUID'), strings = streams.get('#Strings');
  if (mvid?.length !== 16 || !strings) throw unsupported();
  const prefix = '<PrivateImplementationDetails>{';
  const typeNameOffset = strings.indexOf(`\0${prefix}${guidString(Buffer.from(mvid))}}\0`);
  const guidOffset = typeNameOffset + 1 + prefix.length;
  const typeGuid = typeNameOffset < 0 ? undefined : strings.subarray(guidOffset, guidOffset + 36);
  image.writeUInt32LE(0, coff + 4);
  mvid.fill(0);
  typeGuid?.fill(0);
  sha256(image).copy(mvid, 0, 0, mvid.length);
  typeGuid?.write(guidString(Buffer.from(mvid)), 'ascii');
}

/** `dist` is the folder the compiler wrote into. */
export function buildWindowsJob(root, dist = join(root, 'dist')) {
  const output = join(dist, 'src');
  for (const directory of [dist, output]) {
    mkdirSync(directory, {recursive: true});
    if (!lstatSync(directory).isDirectory()) throw Error(`Expected '${directory}' to be a plain build directory.`);
  }
  // tsc leaves output for deleted sources behind, and npm pack includes dist/src/.
  rmSync(join(output, 'activation-worker.js'), {force: true});
  if (process.platform !== 'win32') return;
  const compiler = join(process.env.SystemRoot ?? 'C:/Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const source = join(root, 'scripts', 'windows-job.cs');
  const target = join(output, 'windows-job.exe');
  const stage = mkdtempSync(join(dist, '.job-'));
  try {
    const executable = join(stage, 'windows-job.exe');
    const compile = (...options) => spawnSync(compiler, ['/nologo', '/target:exe', ...options, `/out:${executable}`, source], {
      windowsHide: true, encoding: 'utf8', env: {...process.env, TEMP: stage, TMP: stage},
    });
    let result = compile('/deterministic');
    const legacy = result.status !== 0 && /CS2007:.*\/deterministic/i.test(result.stdout + result.stderr);
    if (legacy) result = compile();
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(`Windows job helper compilation failed. ${result.stdout}${result.stderr}`.trim());

    const image = readFileSync(executable);
    if (legacy) {
      normalizeFrameworkImage(image);
      writeFileSync(executable, image);
    }
    const hashFile = executable + '.sha256';
    writeFileSync(hashFile, sha256(image).toString('hex') + '\n');
    renameSync(executable, target);
    renameSync(hashFile, target + '.sha256');
  } finally {
    rmSync(stage, {recursive: true, force: true});
  }
}

if (import.meta.main) buildWindowsJob(process.cwd());
