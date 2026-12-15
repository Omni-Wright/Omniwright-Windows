# Azure Windows CI

Every build and R2 publish job runs on `omniwright-windows-x64-8core`. GitHub calls this a self-hosted runner because Azure supplies the VM. Keep the GitHub registration for `omni-ci-win8` in the restricted five-repository group. Jobs queue while the VM is off. A single runner executes one job at a time. Check for queued work before shutdown.

Install Git with Bash, PowerShell 7, Node 24, stable Rust with rustfmt and wasm32-unknown-unknown, Visual Studio C++ Build Tools, the Windows SDK, Edge, WebView2 and AWS CLI v2. The runner account needs access to the toolchain. Keep Cargo binaries out of cache restores. In run 49618187775, tar failed to recreate the Cargo symlink and the formatter could no longer start.

## Build reuse and qualification

`scripts/ci-install.mjs` installs the host lockfile once and reuses that installation through CI-only sibling dependency links only when the complete locked package tree, manifest configuration and `.npmrc` match exactly and no install lifecycle hook is present. Different product names, versions and build commands remain independent. A changed dependency tree or install hook causes an independent `npm ci` for that product. Existing unrelated directories and links are not deleted. All product tests and source preparation still run. This removes four identical dependency installations from the current pipeline; no speedup is claimed until measured on Azure.

`scripts/ci-resources.mjs` sets Rust concurrency to the smaller of available CPUs and one compiler process per 3 GiB RAM. This gives 2 jobs on the standard 2-CPU/8-GB runner, 8 jobs on the selected 8-CPU/32-GB Azure runner, and 16 jobs on a 16-CPU/64-GB runner. Release optimization settings remain unchanged.

Each editor caches its own prepared files and versioned tools. The preparation script checks source fingerprints. The desktop release consumes pinned, verified R2 packs. See [desktop plugins](desktop-plugins.md) for promotion and recovery.

Report cold and warm measurements separately, including checkout, tests, build, packaging and verified publication. Subtract only runner queue time and report it separately. The 15-minute target applies independently to each product. A longer job timeout allows diagnosis and does not change the target.
