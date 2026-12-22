import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';

/** The file of a source module in a checkout of either layout: an earlier release keeps src/ flat, a later one in module folders. */
export function sourceModule(base, name) {
  const flat = join(base, name);
  if (existsSync(flat)) return flat;
  const folder = readdirSync(base, {withFileTypes: true}).find(entry => entry.isDirectory() && existsSync(join(base, entry.name, name)));
  return folder ? join(base, folder.name, name) : flat;
}
