#!/usr/bin/env node
import {installerCommands} from './install-environment.mjs';

if (!installerCommands.includes(process.argv[2]))
  console.error('herdr-factory is now crucible; use crucible (this alias will be removed).');
await import('./crucible.mjs');
