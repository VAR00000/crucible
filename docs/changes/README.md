# Changelog fragments

Each change adds its changelog entries here as `- ` items in a new file named `<issue>-<short-name>.md`, instead of editing `CHANGELOG.md`. Parallel pull requests then never conflict on the changelog, so merging main does not force a CI rerun.

Fragments belong to the `## <version>` section for the version in `package.json`. Canary release notes include them. Before a stable release, `npm run changelog:fold` moves them into `CHANGELOG.md`, deletes them and puts the version in the documented setup command; the publisher refuses stable while any remain.
