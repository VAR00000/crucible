#!/usr/bin/env node
// `herdr-factory` stays for one release after the rename to Crucible.
console.error('herdr-factory is now crucible; use crucible (this alias will be removed).');
await import('./cli.ts');
