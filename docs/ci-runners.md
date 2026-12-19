# Native releases and portable plugins

## Independent language SDKs

The same single-slot queue also serves Omniwright-SDK-Rust, Omniwright-SDK-Python, Omniwright-SDK-TypeScript and Omniwright-SDK-Java. Keep their numeric GitHub IDs in the SDK allowlist, and include each repository in the Spot runner installation. The signed workflow_job webhook SpotSdkJobs uses the encrypted SpotSdkWebhookKey and SpotSdkWebhookUrl variables. Renew it before its configured expiry on 19 December 2027. Send a test ping for each repository and check the Azure job for GitHub and Azure identity verification.

The SDK repositories use the module.yml admission path without desktop dependencies. The main-only r2-release environment contains a different OMNI_API_PUBLISH token in each repository. Each workflow builds the optimized engine and ZIP, exercises the extracted kit, and verifies the immutable R2 archive and the public download. Wait for the queue history to record cleanup before treating a green workflow as a completed release. No SDK job uses a shared dependency cache.

The release workflows and manual Windows verification target an ephemeral runner with a run and attempt label. Deploy the queue controller before switching the six repositories to these workflows. GitHub-hosted fallbacks and repository concurrency groups can bypass the queue or discard a required pending revision.

## Controller rollout

1. Keep the previous runbook revision for recovery. Confirm that the six workflow webhooks point to the same Automation account. Grant the runner GitHub App read access to Actions and repository contents and administration access for one-job runner registration. Each token is scoped to one repository. Restrict the r2-release environment to main. Verify CI_APP_ID and CI_APP_PRIVATE_KEY separately for each repository. Windows and the four plugins use their own R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. Linux uses LINUX_R2_READ to fetch pinned inputs and LINUX_R2_PUBLISH for publishing through the Linux release Worker. Keep the source checkout App read-only.
2. In an Azure Storage account with anonymous access disabled, create a private spot container. Initialize queue.json exactly once as application/json with `{"schema":1,"active":null,"pending":[],"history":[]}`. Never recreate an absent queue during recovery. Enable blob versioning and restrict writes to the controller identity. Assign Storage Blob Data Contributor on this container and read access to Automation job status. Set the Automation variable SpotQueueAccount to the storage account name.
3. Reserve the empty omniwright-spot group exclusively for these deployments. Keep the identity and Automation account outside this group. The controller checks inventory before provisioning and after cleanup. Retain the signed webhook keys, SpotClient, SpotSubscription, SpotInstallation, SpotSize and encrypted runner private key. Leave quotas and spending limits unchanged.
4. Run deploy/spot/test.ps1, deploy/spot/queue.test.ps1 and deploy/spot/eligibility.test.ps1. Package with `./deploy/spot/package.ps1 -OutputFile ./artifacts/SpotRunner.ps1` and publish the reviewed script as SpotRunner in omni-spot-auto. Use an independent recurring Automation schedule to start the same runbook without WebhookData. This invokes recovery and drains pending work even without another push. Confirm that scheduled invocations have PSPrivateMetadata.JobId. A schedule is required for recovery after controller loss. Never force-clear the slot based only on elapsed time.
5. Verify the six repository identities, source access, exact revision receipts under /modules/registry, GitHub job lookup and inventory access before qualifying concurrent dispatches. A host waits for all four pinned packages. The manual bundled verifier builds locally on its assigned VM. Only hosts have plugin prerequisites. Cycles cannot be expressed by this fixed dependency model. Keep the old controller disabled during testing. Revert to it only after draining work and verifying cleanup.
6. Export a read-only snapshot and run `./deploy/spot/status.ps1 -Path ./artifacts/queue.json`. Positions follow arrival order. Wait estimates use the last twenty successes and exclude unknown dependency delays. Timestamps measure the slot through verified cleanup. Retain the GitHub stage logs and cache results separately. A fifty-minute build deadline reserves ten minutes for cleanup. Cleanup still runs after a deadline. Missing inventory, a live previous owner or an ambiguous deployment prevents the next allocation. Inspect Azure and GitHub directly if reconciliation remains blocked.

After a disconnect the controller checks the GitHub job again after cleanup. An in-progress job keeps its slot until GitHub reports completion. The scheduled invocation retries reconciliation. A job still queued after verified removal is marked unserved. Its unique label has no runner. Cancel that attempt in GitHub and dispatch a new attempt. The controller has read-only Actions access.

## Missed webhook recovery

Azure Automation can throttle a burst of workflow_job events before the webhook handler runs. The hourly SpotRunnerRecovery schedule and the controller after each completed build reconcile queued main runs against authenticated GitHub Actions responses. Only the expected release workflows or the manual Windows verifier qualify. The run and job must agree on the source revision, attempt, branch and repository and the job must have the matching unique runner label. Admission uses the same conditional queue update and duplicate checks as webhook delivery. Before provisioning, the controller checks the job and dependencies again. A repository API failure produces a warning and does not authorize work. The next successful scan can recover the job.

After publishing a runbook, verify the schedule by its name and target because the binding ID can change. On 17 December all six main pushes reached the private queue. GitHub redelivery recovered a throttled Video event. A separate read-only test against live GitHub data with an empty pending fixture rediscovered all five waiting jobs. The production watchdog then respected the current owner.

## Private queue qualification

The existing private storage account has blob versioning, managed identity access and an initialized queue. Do not overwrite queue.json. On 17 December the qualification run used a separate test blob, two overlapping Automation jobs and an independent recovery job. Stale ETags and duplicate claims were rejected. The watchdog waited for a terminal owner, checked the empty Spot inventory and finished cleanup before claiming the second synthetic entry. Qualification of the live release workflow, runner deletion and Spot eviction is pending.

## Release discovery

The publisher checks repository, branch, commit, catalog, checksums and native evidence. It reads back the uploaded bytes and then creates an immutable releases/PRODUCT/VERSION.json receipt. The public Worker derives its history from those receipts. The selected package must match the recorded version, source, build, size and SHA-256. The installed desktop also checks its embedded file list. An unpromoted build cannot replace a release by sorting ahead of it. Keep the SDK artifact under its content hash. The public registry does not provide publisher authentication.

## Build reuse and qualification

`scripts/ci-install.mjs` installs the host lockfile once and reuses that installation through CI-only sibling dependency links only when the complete locked package tree, manifest configuration and `.npmrc` match exactly and no install lifecycle hook is present. Different product names, versions and build commands remain independent. A changed dependency tree or install hook causes an independent `npm ci` for that product. Existing unrelated directories and links are not deleted. All product tests and source preparation still run. This removes four identical dependency installations from the current pipeline; no speedup is claimed until measured on Azure.

`scripts/ci-resources.mjs` sets Rust concurrency to the smaller of available CPUs and one compiler process per 3 GiB RAM. This gives 2 jobs on the standard 2-CPU/8-GB runner, 8 jobs on the selected 8-CPU/32-GB Azure runner, and 16 jobs on a 16-CPU/64-GB runner. Release optimization settings remain unchanged.

Ubuntu plugin builds use a SHA-256 pinned wasm-bindgen release binary matching the editor lockfile when available. Each editor caches its own prepared files and versioned tools. The preparation script checks source fingerprints. The desktop release consumes pinned, verified R2 packs. See [desktop plugins](desktop-plugins.md) for promotion and recovery.

Use one run to check, compile, package, publish and verify each repository. The ceiling is 60 minutes from slot acquisition through cleanup. Keep runtime and cost as low as possible. Report queue wait separately. A timeout is a failure.

Pushes and manual runs use the same limit. The controller reserves the last four minutes for cleanup. The measure_cold input adds a note only. Classify cold, partial and warm caches from observed restores. Use routine releases to gather timings and avoid rerunning an unchanged build for measurement.

Windows runners operating as SYSTEM use the project NSIS directory.

## Windows temporary storage

With the four-core D4as v7 setting, Windows preflights D4ads v5 in East US. It uses a 128 GiB ephemeral OS disk on the 150 GiB local resource disk. The existing Windows Spot price ceiling still applies. If Azure reports an unavailable size during preflight, the controller retries validation with the original managed-disk size. A busy quota does not trigger that fallback. Linux selection is unchanged. Delete the disposable VM on completion and verify its registration and resource group are empty before releasing the slot. See [Azure ephemeral OS disks](https://learn.microsoft.com/en-us/azure/virtual-machines/ephemeral-os-disks) and the [Spot deletion requirement](https://learn.microsoft.com/en-us/azure/virtual-machines/ephemeral-os-disks-faq).
