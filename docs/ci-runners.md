# Native releases and portable plugins

Each of the six repositories releases from main. GitHub-hosted Windows 2025 builds the Windows host. Ubuntu 24.04 builds the Linux host and the four portable plugins. Configure the r2-release environment for main, CI_APP_ID and the three Actions secrets CI_APP_PRIVATE_KEY, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. Record queue time separately from elapsed execution. Qualify clean and restored caches separately. A timeout or a job exceeding 15 minutes fails qualification.

To use Azure Spot, first deploy the updated webhook controller, grant the runner installation access to the six repositories and configure workflow_job webhooks. Set USE_AZURE_SPOT to true only after verification. The controller selects the OS by immutable repository identity and admits only main with the matching per-job label.

The controller uses its scoped identity to deploy in omniwright-spot with delete-on-eviction, a Standard SSD and a per-run IP. There is no regular-price fallback. The SpotSize variable selects Standard_D4as_v7 (4 vCPUs, 16 GiB) for Windows and Ubuntu. The runbook validates the deployment before creating resources. While Azure reports an East US Spot limit of three and zero usage, the job uses the previous Standard_E2as_v5 size (2 vCPUs, 16 GiB). After Azure approves four or more, subsequent jobs automatically use four. An occupied quota or another validation error stops provisioning. Dispatch one product at a time while regional Spot quota is limited. The runbook monitors the registration and removes the resources on exit, with a 79-minute watchdog. After eviction, check the job and Azure inventory before rerunning. The Azure VM name is ow followed by the GitHub job ID.

The deployed runbook embeds deploy/spot/vm.json and both pairs of bootstrap scripts. Publish changes to the runbook separately from a source push. Renew the signed webhook before 16 December 2027 at 07:02 UTC.

Run `./deploy/spot/test.ps1` from PowerShell for offline webhook checks. Run `./deploy/spot/package.ps1 -OutputFile ./SpotRunner.ps1` to create the standalone script. Review and publish it as the `SpotRunner` PowerShell runbook in `omni-spot-auto`. It reads `SpotClient`, `SpotSubscription`, `SpotInstallation` and `SpotSize` at runtime. Keep `SpotWebhookKey` and `SpotPrivateKey` encrypted in Automation. The former is the shared HMAC secret for the six repository webhooks. The latter holds the runner App RSA key in XML format. Keep the webhook URL secret. Never put it in the generated script.

## Build reuse and qualification

`scripts/ci-install.mjs` installs the host lockfile once and reuses that installation through CI-only sibling dependency links only when the complete locked package tree, manifest configuration and `.npmrc` match exactly and no install lifecycle hook is present. Different product names, versions and build commands remain independent. A changed dependency tree or install hook causes an independent `npm ci` for that product. Existing unrelated directories and links are not deleted. All product tests and source preparation still run. This removes four identical dependency installations from the current pipeline; no speedup is claimed until measured on Azure.

`scripts/ci-resources.mjs` sets Rust concurrency to the smaller of available CPUs and one compiler process per 3 GiB RAM. This gives 2 jobs on the standard 2-CPU/8-GB runner, 8 jobs on the selected 8-CPU/32-GB Azure runner, and 16 jobs on a 16-CPU/64-GB runner. Release optimization settings remain unchanged.

Each editor caches its own prepared files and versioned tools. The preparation script checks source fingerprints. The desktop release consumes pinned, verified R2 packs. See [desktop plugins](desktop-plugins.md) for promotion and recovery.

Report cold and warm measurements separately, including checkout, tests, build, packaging and verified publication. Subtract only runner queue time and report it separately. The 15-minute target applies independently to each product. A longer job timeout allows diagnosis and does not change the target.
