import {compareReleaseVersions, releaseVersion} from '../contracts/release-version.ts';

/**
 * The first release whose setup records the published tag at the installed commit (#871). Setup in earlier releases
 * recorded package.json's core, so an install from a canary tag such as v1.4.1-canary.20261211 recorded `1.4.1`.
 */
export const setupRecordsTagSince = '1.4.1-canary.20261212.2';

/** The version a setup at this published tag records for the install. */
export function recordedSetupVersion(tag: string): string {
  const release = releaseVersion(tag);
  if (!release) throw Error(`Invalid release tag ${tag}.`);
  return compareReleaseVersions(release.version, setupRecordsTagSince) >= 0 ? release.version : release.core;
}

export interface ReleaseSequence {
  /** The new tag must not be published: it would sort at or below a release on its own path. */
  blocking: string[];
  /** Releases whose own update treats the new tag as a downgrade; their installs update once through npx. */
  legacy: string[];
}

/**
 * Checks the release sequence before publishing `next`: every install set up from a published tag must see `next` as
 * an upgrade when it is on the same channel, or on stable for a canary of a later version (#875). Releases from before
 * #871 recorded only the core version, so their own update compares the next canary of that core as older.
 */
export function releaseSequence(published: string[], next: string): ReleaseSequence {
  const target = releaseVersion(next);
  if (!target) throw Error(`Invalid release tag ${next}.`);
  const blocking: string[] = [], legacy: string[] = [];
  for (const tag of published) {
    const release = releaseVersion(tag);
    if (!release || release.tag === target.tag) {
      if (release) blocking.push(`${target.tag} is already published.`);
      continue;
    }
    const recorded = recordedSetupVersion(release.tag);
    const sameChannel = release.channel === target.channel;
    // A stable release may follow a canary of a later version (a hotfix); a canary must follow every stable.
    const ordered = sameChannel || target.channel === 'canary';
    if (!ordered || compareReleaseVersions(target.version, recorded) > 0) continue;
    if (compareReleaseVersions(target.version, release.version) <= 0)
      blocking.push(`${target.tag} does not sort above the published ${release.tag}.`);
    else legacy.push(release.tag);
  }
  return {blocking, legacy};
}

/** One line for the publisher and the upgrade check that names the releases needing the npx route. */
export function legacySequenceNote(sequence: ReleaseSequence, next: string): string|undefined {
  if (!sequence.legacy.length) return;
  const tags = [...sequence.legacy].sort(compareReleaseVersions);
  const span = tags.length === 1 ? tags[0] : `${tags[0]} to ${tags.at(-1)} (${tags.length} releases)`;
  return `Installs set up from ${span} recorded ${recordedSetupVersion(tags[0]!)}, which sorts above ${next}, so their own ` +
    `update refuses it. They update once with npx "github:VAR00000/crucible#${next}" update --install <checkout>.`;
}
