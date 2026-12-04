export type ReleaseChannel = 'stable' | 'canary';

const releasePattern = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-canary\.(\d{8})(?:\.([1-9]\d*))?)?$/;

export function releaseVersion(input: string) {
  const parsed = releasePattern.exec(input);
  if (!parsed) return;
  const core = parsed[1]!, day = parsed[2], sequence = parsed[3];
  if (day) {
    const iso = day.slice(0,4)+'-'+day.slice(4,6)+'-'+day.slice(6);
    const time = Date.parse(iso);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10) !== iso) return;
  }
  const version = core+(day ? '-canary.'+day : '')+(sequence ? '.'+sequence : '');
  const channel: ReleaseChannel = day ? 'canary' : 'stable';
  return {version, tag:'v'+version, channel, core, day, ...(sequence ? {sequence} : {})};
}

function compareDigits(left: string, right: string): number {
  return left.length - right.length || (left === right ? 0 : left < right ? -1 : 1);
}

export function compareReleaseVersions(left: string, right: string): number {
  const a = releaseVersion(left)!, b = releaseVersion(right)!;
  const leftParts = a.core.split('.'), rightParts = b.core.split('.');
  for (const [index, value] of leftParts.entries()) {
    const order = compareDigits(value,rightParts[index]!);
    if (order) return order;
  }
  // A promoted release sorts after the canaries for the same version.
  return (a.day ?? 'stable').localeCompare(b.day ?? 'stable') || compareDigits(a.sequence ?? '0',b.sequence ?? '0');
}

export interface ReleaseSelection {
  expectedHead: string;
  previousChannel: ReleaseChannel;
  previousVersion?: string;
  channel: ReleaseChannel;
  version: string;
  confirmRestore?: (prompt: string) => Promise<boolean>;
}
