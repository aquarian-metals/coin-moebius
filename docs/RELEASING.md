# Release the SDK

Each public package has its own version. Start with a full checkout, fetch tags from origin and run `npm run release` for a read-only preview. The last shared tag is `v4.7.0`. Later tags identify the release commit as `sdk-release-<commit>`.

## Prepare the review

Compare each package with the release baseline. Leave unchanged packages and compatible dependency ranges alone. Use a patch for fixes or a Node requirement update, a minor for new features and a major for breaking API changes. Review runtime dependencies individually when a new API is needed.

Replace the root `release-plan.json` for each release. Include only packages that need publication. This example illustrates two different changes.

```json
{
  "base": "v4.7.0",
  "packages": [
    {
      "name": "@aquarian-metals/coin-moebius-core",
      "from": "4.7.0",
      "to": "4.8.0",
      "reason": "Add a public helper"
    },
    {
      "name": "@aquarian-metals/coin-moebius-manual",
      "from": "4.7.0",
      "to": "4.7.1",
      "reason": "Raise the Node security minimum"
    }
  ]
}
```

Use `null` for the previous version of a new package. Run `npm run bump -- --apply-plan` after adding the actual changes. This updates only the selected versions and corresponding lockfile entries. Review the diff and run `npm run check:release`. The checks reject a common version applied across the entire public SDK, unlisted bumps, stale plans and version-only edits. They cannot judge whether a feature justifies a minor release.

Have David approve the exact package list, old and new versions, reasons and complete changelog before release. A single version approval cannot authorize a batch. Repeat review after changes. Run the [payment checks](payment-security-review.md) that apply and run `npm run verify` last before pushing. Wait for the pull request checks before merging.

## Publish from verified main

Run `npm run release` again on clean, current main. Compare the preview with the approved list and confirm the merged changelog matches. Supply the approved packages in preview order using `npm run release -- --publish <full-commit> <package>@<version> ...`. This command checks the list and commit. Human approval is a separate step.

Use the release command for all publication. If npm takes time to show an upload, wait for its metadata and download to become available. Check the registry source commit before resuming the same command. It skips matching versions. If a tag push alone fails, verify the local tag and registry, then run verification again before pushing that tag. Finish with `npm run check:sync` and compare each downloaded archive to the reviewed build.
