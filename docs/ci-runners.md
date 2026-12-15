# Windows build runners

All five products use the same runner-selection contract while retaining their own Actions workflows, versions and R2 release jobs. Set the repository or organization Actions variable `WINDOWS_BUILD_RUNNER` to an existing runner's unique label. With no variable, jobs use `windows-latest`; this change provisions no paid compute.

## Options and prices

Public USD list prices checked on 15 December 2026:

| Option                         | CPU / RAM   | Compute price | Example: 15-minute job |
| ------------------------------ | ----------- | ------------- | ---------------------- |
| WarpBuild Windows Server 2025  | 8 / 32 GB   | $0.032/minute | $0.48                  |
| GitHub larger Windows runner   | 8 / 32 GB   | $0.042/minute | $0.63                  |
| GitHub larger Windows runner   | 16 / 64 GB  | $0.082/minute | $1.23                  |
| GitHub larger Windows runner   | 32 / 128 GB | $0.162/minute | $2.43                  |
| Azure D8s v5 Windows, East US  | 8 / 32 GB   | $0.752/hour   | $0.188                 |
| Azure D16s v5 Windows, East US | 16 / 64 GB  | $1.504/hour   | $0.376                 |
| Azure D32s v5 Windows, East US | 32 / 128 GB | $3.008/hour   | $0.752                 |

Sources: [GitHub pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing), [GitHub machine sizes](https://docs.github.com/en/actions/reference/runners/larger-runners), and the [Azure Retail Prices API](https://prices.azure.com/api/retail/prices), filtered to East US, Consumption, Standard_D8s_v5 / Standard_D16s_v5 / Standard_D32s_v5, Windows, primary meter, excluding Spot and Low Priority. Prices exclude tax. Azure figures exclude disks, egress, boot/setup and idle time; five jobs cost five times the per-job example if each uses 15 minutes. They are estimates, not measured build durations or a spending approval.

The required maximum is 15 minutes per product workflow, including checkout, tests, compilation, installer packaging and R2 publication; minimize time below that ceiling. Report runner queue time separately. Measure cold and warm-cache runs separately, and report any over-budget run as a missed requirement. Do not weaken release checks or change release optimization to claim compliance.

Start by benchmarking the 8-core Windows runner, then compare 16 cores if it misses the budget. More cores do not guarantee proportional speed because linking, optimization, memory and upload can limit scaling. The current sequential cold engine compilation has taken hours on the standard two-core runner. No measured 8-core cold or warm result is available yet, and the 15-minute requirement is not established as met.

## WarpBuild Windows 8-core (previous option)

The runner label is `warp-windows-2025-x64-8x`: Windows Server 2025, x64, 8 vCPUs, 32 GB RAM and a 256 GB ephemeral SSD. The published compute rate is $0.032/minute ($0.48 for a 15-minute job, or $2.40 if all five products each run for 15 minutes), before taxes or other services. Sources: [WarpBuild runner labels](https://www.warpbuild.com/docs/ci/cloud-runners#windows-x86-64) and [pricing](https://www.warpbuild.com/pricing).

Connect a WarpBuild account and install its GitHub App on `Omni-Wright`, selecting only `Omniwright-Windows`, `Omniwright-Code`, `Omniwright-UIUX`, `Omniwright-Image` and `Omniwright-Video`. Review the actual requested App permissions at installation. Once the workspace is approved and able to run jobs, set the existing `WINDOWS_BUILD_RUNNER` Actions variable to `warp-windows-2025-x64-8x` in those five repositories. The workflows already consume this variable; no source or R2 credential migration is required. Keep it unset until the App connection is usable, so new jobs do not queue for an unconnected provider.

Retain the existing GitHub `actions/cache` and native dependency cache configuration. WarpBuild's own cache backend is documented as unsupported on Windows; do not replace these steps with WarpBuild cache actions. Verify ordinary GitHub cache restore/save on the first Windows run. The software graphics setting and all existing Tauri/editor/installer checks remain required.

The GitHub App is installed for only the five product repositories. WarpBuild is awaiting account review; the personal-project review was submitted. No runner override, payment method or successful WarpBuild build is claimed. The user subsequently selected Azure; retain the existing App installation unless its removal is separately requested.

## Selected: Azure Windows 8-core (qualification in progress)

On 15 December 2026, the user approved an East US Windows Server 2025 runner with 8 vCPUs, 32 GiB RAM, a 256-GiB Premium SSD, blocked public RDP, about $41.66/month in retained disk/IP charges, a $5 initial compute test budget, deallocation after testing and a daily 01:30 India Standard Time shutdown without email notifications. The test budget is not an Azure billing cap.

Azure rejected the original Dsv5 family quota increase with `QuotaNotAvailableForResource`. The deployed equivalent is `Standard_D8as_v7`, which has available quota in the same region and a lower live Windows Consumption rate of $0.731/hour. The VM is `omniwright-ci/omni-ci-win8`; actual hardware was checked inside Windows as 8 logical CPUs and 32 GiB. Its single Premium SSD P15 LRS OS disk is 256 GiB. A dedicated NSG denies every inbound port. A Standard static IPv4 address provides outbound connectivity; no RDP rule, NAT Gateway, Bastion, backup or recovery service was added.

The Azure Retail Prices API returned P15 LRS managed disk at $38.012142/month and Standard static IPv4 at $0.005/hour (about $3.65 for 730 hours). These retained resources cost about $41.66/month while compute is deallocated, before tax and network transfer. D8as v7 compute costs about $0.183 for 15 minutes; this is a price calculation, not a measured build time. Deallocation stops compute billing, while retained disks/IP remain billable.

The approved shutdown schedule was deployed and verified: Enabled, 0130, India Standard Time, notifications Disabled. A separate local four-hour watchdog was started for the initial test session. Each benchmark also has a local monitor that records its result and deallocates this VM on workflow completion or the test deadline. The first failed qualification run was followed by verified successful deallocation. These local monitors are test-session safeguards; production start-on-demand and cleanup orchestration are not yet activated.

GitHub organization runner group `omniwright-azure-windows` (group 3) contains only the five product repositories, excluding public repositories. Runner `omni-ci-win8` (156) is registered in that group with `self-hosted`, `Windows`, `X64` and `omniwright-windows-x64-8core` labels. Registration used a short-lived token; temporary local token files, transfer key, Notepad text and clipboard contents were cleared. No R2 key or long-lived GitHub source credential was baked into the VM image.

Installed and checked: Git 2.56.1.windows.2, PowerShell 7.7.1, Node 24.24.0, Rust/Cargo 1.100.1, rustfmt, the WASM target, Visual Studio C++ Build Tools/Windows SDK and WebView2 159.0.4402.55. Microsoft installers/executables, Node's OpenJS signature and official checksums were checked during installation. The GitHub runner package registered successfully but its Windows service installation raised a ServiceController platform error. It currently runs as `NT AUTHORITY\NETWORK SERVICE` through a native startup task, `OmniwrightGitHubRunner`. The wrapper loads the machine PATH and Rust homes explicitly, including Git Bash.

Initial workflow [49612242764](https://github.com/Omni-Wright/Omniwright-Windows/actions/runs/49612242764) failed before compilation because Git Bash was absent from PATH. That PATH issue was corrected, and Bash invoking Rustup was verified. Qualification retry [49613567213](https://github.com/Omni-Wright/Omniwright-Windows/actions/runs/49613567213) spent more than 15 minutes in five repeated JavaScript dependency installations before compilation and was stopped to deploy the validated dependency-reuse fix. The five product build workflows were temporarily paused with explicit user approval to prevent additional old-hosted builds during the Azure migration. Neither a passing full build, successful R2 publication nor the 15-minute requirement is established yet.

The host runner variable was set temporarily to dispatch each benchmark and removed after GitHub resolved the job's Azure label. The four sibling workflows were not switched. A permanent five-product rollout must first pass native/Tauri/WebView2 checks, installer qualification and automatic R2 publication; measure cold and warm builds separately and establish production start/stop orchestration. One VM executes one job at a time. Simultaneous product jobs need additional explicitly budgeted workers or a shared queue controller; do not let one product's cleanup deallocate another product's running build.

## GitHub managed larger runner

Requires GitHub Team or Enterprise Cloud. In the organization runner settings, create a Windows x64 larger runner with 16 CPUs and 64 GB RAM, restrict its runner group to the five product repositories, and approve a usage budget before sending jobs to it. Use the actual configured runner name/label as `WINDOWS_BUILD_RUNNER`, for example `omniwright-windows-16core`. Do not use the example label until the runner exists.

GitHub supplies the runner VM and standard development image. The workflows install their pinned Node packages and select stable Rust plus the WASM target. The existing automatic R2 publication and credentials remain unchanged. GitHub bills execution minutes; organization plan fees are separate.

## Windows VM running a GitHub Actions runner

The same workflows can run on an Azure Windows x64 VM or another cloud's Windows VM. Register the runner with a unique label such as `omniwright-windows-x64-16core`, restrict it to these five repositories, then set `WINDOWS_BUILD_RUNNER` to that label. A single VM handles one job at a time; running all five products simultaneously requires separate workers or explicitly budgeted capacity.

Prepare an image with Git, PowerShell 7, Microsoft Visual Studio C++ Build Tools and Windows SDK, Edge and WebView2, and the GitHub runner. Node and Rust are selected by workflow actions. For the selected Azure benchmark, start with 8 vCPUs, 32 GB RAM and a fast SSD with at least 150 GB available for source/build/cache work. Validate the Tauri/WebView2 smoke test in the runner's session before production use; a compilation-only VM check is insufficient.

Use a fresh worker for each job, retaining build caches separately. GitHub recommends [ephemeral self-hosted workers](https://docs.github.com/en/actions/reference/runners/self-hosted-runners). A controller must create/start the VM, provide a short-lived registration token, run one job and deallocate/remove it even after failure. Stopping a VM inside Windows is not proof that Azure compute billing stopped; use control-plane deallocation and a cleanup timeout. Do not embed registration tokens or R2 keys into the image. VM provisioning, permissions and autoscaling are not activated by the runner variable.

## Build reuse and qualification

`scripts/ci-install.mjs` installs the host lockfile once and reuses that installation through CI-only sibling dependency links only when the complete locked package tree, manifest configuration and `.npmrc` match exactly and no install lifecycle hook is present. Different product names, versions and build commands remain independent. A changed dependency tree or install hook causes an independent `npm ci` for that product. Existing unrelated directories and links are not deleted. All product tests and source preparation still run. This removes four identical dependency installations from the current pipeline; no speedup is claimed until measured on Azure.

`scripts/ci-resources.mjs` sets Rust concurrency to the smaller of available CPUs and one compiler process per 3 GiB RAM. This gives 2 jobs on the standard 2-CPU/8-GB runner, 8 jobs on the selected 8-CPU/32-GB Azure runner, and 16 jobs on a 16-CPU/64-GB runner. Release optimization settings remain unchanged.

Separate source-keyed caches restore the prepared UIUX, Images and Video engines. Their existing preparation scripts still run and check source fingerprints. Missing or changed cache keys rebuild the affected engine from the checked-out sources. Cache keys include the engine preparation scripts, shared source inputs, fonts/icons and WASM processing helpers as applicable. Engine caches are saved before desktop compilation so a later installer/test failure does not discard successfully built engines. WASM tools and native Rust dependencies are cached separately. Pull requests do not save the release caches or upload to R2.

The normal automatic pipeline retains frontend/schema/module tests, Rust formatting and native tests, all editor fixtures, parallel design checks, the release desktop smoke check and R2 payload verification. The older additional bundled-editor Windows suite is available with `workflow_dispatch` rather than duplicating the complete build on each push. For a fully cold benchmark, use a fresh runner and empty Actions caches; compare that separately from repeated builds with cache hits. The caches are optional: a miss triggers source preparation rather than accepting a missing engine.
