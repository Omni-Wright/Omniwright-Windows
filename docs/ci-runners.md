# Windows build runners

All five products use the same runner-selection contract while retaining their own Actions workflows, versions and R2 release jobs. Set the repository or organization Actions variable `WINDOWS_BUILD_RUNNER` to an existing runner's unique label. With no variable, jobs use `windows-latest`; this change provisions no paid compute.

## Options and prices

Public USD list prices checked on 15 December 2026:

| Option                         | CPU / RAM   | Compute price | Example: 15-minute job |
| ------------------------------ | ----------- | ------------- | ---------------------- |
| GitHub larger Windows runner   | 16 / 64 GB  | $0.082/minute | $1.23                  |
| GitHub larger Windows runner   | 32 / 128 GB | $0.162/minute | $2.43                  |
| Azure D16s v5 Windows, East US | 16 / 64 GB  | $1.504/hour   | $0.376                 |
| Azure D32s v5 Windows, East US | 32 / 128 GB | $3.008/hour   | $0.752                 |

Sources: [GitHub pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing), [GitHub machine sizes](https://docs.github.com/en/actions/reference/runners/larger-runners), and the [Azure Retail Prices API](https://prices.azure.com/api/retail/prices), filtered to East US, Consumption, Standard_D16s_v5 / Standard_D32s_v5, Windows, primary meter, excluding Spot and Low Priority. Prices exclude tax. Azure figures exclude disks, egress, boot/setup and idle time; five jobs cost five times the per-job example if each uses 15 minutes. They are estimates, not measured build durations or a spending approval.

Start by benchmarking 16 cores. A 32-core machine does not guarantee twice the speed because linking, optimization, memory and upload can limit scaling. The current sequential cold engine compilation has taken hours on the standard two-core runner. A 12–15 minute target needs measurement after hardware and caches are in place; no cold-build SLA is established.

## GitHub managed larger runner

Requires GitHub Team or Enterprise Cloud. In the organization runner settings, create a Windows x64 larger runner with 16 CPUs and 64 GB RAM, restrict its runner group to the five product repositories, and approve a usage budget before sending jobs to it. Use the actual configured runner name/label as `WINDOWS_BUILD_RUNNER`, for example `omniwright-windows-16core`. Do not use the example label until the runner exists.

GitHub supplies the runner VM and standard development image. The workflows install their pinned Node packages and select stable Rust plus the WASM target. The existing automatic R2 publication and credentials remain unchanged. GitHub bills execution minutes; organization plan fees are separate.

## Windows VM running a GitHub Actions runner

The same workflows can run on an Azure Windows x64 VM or another cloud's Windows VM. Register the runner with a unique label such as `omniwright-windows-x64-16core`, restrict it to these five repositories, then set `WINDOWS_BUILD_RUNNER` to that label. A single VM handles one job at a time; running all five products simultaneously requires separate workers or explicitly budgeted capacity.

Prepare an image with Git, PowerShell 7, Microsoft Visual Studio C++ Build Tools and Windows SDK, Edge and WebView2, and the GitHub runner. Node and Rust are selected by workflow actions. Start with 16 vCPUs, 64 GB RAM and a fast SSD with at least 150 GB available for source/build/cache work. Validate the Tauri/WebView2 smoke test in the runner's session before production use; a compilation-only VM check is insufficient.

Use a fresh worker for each job, retaining build caches separately. GitHub recommends [ephemeral self-hosted workers](https://docs.github.com/en/actions/reference/runners/self-hosted-runners). A controller must create/start the VM, provide a short-lived registration token, run one job and deallocate/remove it even after failure. Stopping a VM inside Windows is not proof that Azure compute billing stopped; use control-plane deallocation and a cleanup timeout. Do not embed registration tokens or R2 keys into the image. VM provisioning, permissions and autoscaling are not activated by the runner variable.

## Build reuse and qualification

`scripts/ci-resources.mjs` sets Rust concurrency to the smaller of available CPUs and one compiler process per 3 GiB RAM. This gives 2 jobs on the standard 2-CPU/8-GB runner and 16 jobs on a 16-CPU/64-GB runner. Release optimization settings remain unchanged.

Separate source-keyed caches restore the prepared UIUX, Images and Video engines. Their existing preparation scripts still run and check source fingerprints. Missing or changed cache keys rebuild the affected engine from the checked-out sources. Cache keys include the engine preparation scripts, shared source inputs, fonts/icons and WASM processing helpers as applicable. Engine caches are saved before desktop compilation so a later installer/test failure does not discard successfully built engines. WASM tools and native Rust dependencies are cached separately. Pull requests do not save the release caches or upload to R2.

The normal automatic pipeline retains frontend/schema/module tests, Rust formatting and native tests, all editor fixtures, parallel design checks, the release desktop smoke check and R2 payload verification. The older additional bundled-editor Windows suite is available with `workflow_dispatch` rather than duplicating the complete build on each push. For a fully cold benchmark, use a fresh runner and empty Actions caches; compare that separately from repeated builds with cache hits. The caches are optional: a miss triggers source preparation rather than accepting a missing engine.
