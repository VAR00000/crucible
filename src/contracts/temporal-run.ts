/** Temporal run IDs are UUIDv7. The first 48 bits are the start time in milliseconds. */
export function runStartedAt(runId?:string):string|undefined {
  if (!runId || runId[14]!=='7') return;
  const ms = parseInt(runId.replace(/-/g,'').slice(0,12),16);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}
