# Software bill of materials

[`sbom.cdx.json`](../sbom.cdx.json) is the CycloneDX 1.6 inventory of the
module's pnpm dependency graph before building. It includes direct and transitive
packages from the lockfile, including build and test dependencies and optional
packages for other platforms. pnpm identifies packages reachable only through
development dependencies with `scope: excluded`. It combines peer-resolution
variants of the same npm package version into one component.

Use the pnpm version in [`package.json`](../package.json) to update and check the
SBOM. These commands read the lockfile without installing project packages.
pnpm may fetch registry metadata to verify its supply-chain policies.

```sh
pnpm run sbom
pnpm run sbom:check
```

Commit the regenerated SBOM with any dependency or module version changes. The
check verifies that the lockfile matches the package manifest, then compares the
committed SBOM with the generated inventory. It also checks digests of
`pnpm-lock.yaml` and `pnpm-workspace.yaml`.

The inventory describes the source dependencies. Foundry VTT, browser APIs,
the separately deployed relay, and the exact contents of the built
`module.zip` are outside its scope. pnpm itself appears as the generator in
the metadata. Its platform-specific executables are package manager tooling
outside the module's dependency graph.

## Tag a release

Update the version in `package.json` and `src/module.json` and regenerate the
SBOM in the same pull request. After merging, tag the release commit with that
version, with or without a leading `v`. The tag workflow checks the version
and SBOM from the tagged commit, builds that commit, and attaches its
`sbom.cdx.json` to the GitHub release alongside the module manifest and archive.
