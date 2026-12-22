import {basename} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {releaseDatabaseManifest} from './platform/release.ts';
import {initializeFactorySchema} from './state/factory-schema.ts';
import {initializeWatchDatabase} from './superagent/watch-schema.ts';

export function initializedReleaseDatabaseManifest(states:readonly string[]) {
  return releaseDatabaseManifest(states,file=>{
    const uri = pathToFileURL(file);
    uri.searchParams.set('mode','rw');
    using database = new DatabaseSync(uri.href);
    if (basename(file)==='factory.sqlite') initializeFactorySchema(database);
    else initializeWatchDatabase(database,5000);
  });
}
