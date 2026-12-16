# On-demand Azure Spot CI

Push a tested commit to windows-build or linux-build to release that product. Main is the shared source. Creating a branch alone does not start paid compute. A manual run on either build branch can release its current commit. Use a complete rerun to obtain a new one-job runner. Do not run unreviewed changes on a release branch.

Only the startup and cleanup jobs run on GitHub-hosted Ubuntu. They use the branch-restricted spot-control environment with passwordless Azure login and an administration-only GitHub App to register a just-in-time runner. The VM has no Azure role and no inbound network access. The read-only checkout App remains separate. The build job uses the r2-release environment to test, package, verify and publish on the same temporary VM.

The controller deploys one East US Spot VM per run in omniwright-spot with delete-on-eviction, a Standard SSD and a per-run IP. There is no regular-price fallback. The default is Standard_E2as_v5. Set SPOT_SIZE in spot-control to Standard_D8as_v7 only when eight Spot cores are available. Azure may reject or interrupt jobs. With limited regional quota dispatch one product at a time. After interruption check the cleanup job and Azure inventory for the run name printed by startup. Never delete the resource group as recovery. Re-run the complete workflow for a new VM after confirming the first one is removed.

## Build reuse and qualification

`scripts/ci-install.mjs` installs the host lockfile once and reuses that installation through CI-only sibling dependency links only when the complete locked package tree, manifest configuration and `.npmrc` match exactly and no install lifecycle hook is present. Different product names, versions and build commands remain independent. A changed dependency tree or install hook causes an independent `npm ci` for that product. Existing unrelated directories and links are not deleted. All product tests and source preparation still run. This removes four identical dependency installations from the current pipeline; no speedup is claimed until measured on Azure.

`scripts/ci-resources.mjs` sets Rust concurrency to the smaller of available CPUs and one compiler process per 3 GiB RAM. This gives 2 jobs on the standard 2-CPU/8-GB runner, 8 jobs on the selected 8-CPU/32-GB Azure runner, and 16 jobs on a 16-CPU/64-GB runner. Release optimization settings remain unchanged.

Each editor caches its own prepared files and versioned tools. The preparation script checks source fingerprints. The desktop release consumes pinned, verified R2 packs. See [desktop plugins](desktop-plugins.md) for promotion and recovery.

Report cold and warm measurements separately, including checkout, tests, build, packaging and verified publication. Subtract only runner queue time and report it separately. The 15-minute target applies independently to each product. A longer job timeout allows diagnosis and does not change the target.
