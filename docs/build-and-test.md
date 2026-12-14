# Build and test in Code

Open a project, then select **Build and test** in the toolbar or the command palette. Discovery reads root manifests without running their scripts. Select a task to see its native command, checkout and a preview of the manifest entry. Approve only projects you trust. The process runs with your user permissions and may write files or download dependencies. Plan mode blocks this runner.

- A package.json exposes up to 80 named scripts. The runner recognizes npm, pnpm and Yarn lockfiles. Windows npm runs through node.exe and npm-cli.js. Managed Node includes Corepack for pnpm and Yarn.
- Cargo.toml exposes check, build, test and clippy. A Go module exposes build, test and vet. A pyproject.toml exposes pytest and unittest.
- A Gradle wrapper JAR and properties file expose build, check, test and common Android debug tasks. A project's plugins and variants determine which tasks actually exist. Use a project action or terminal for other tasks.
- One check runs per checkout with up to five concurrent checkouts. Each has a 30 minute limit. Use **Stop check** to cancel it. Cancellation cannot undo files a process already changed.

## Language toolchains

On Windows x64, expand **Build and test > Language toolchains**. Review **Sources** and select **Install** for each tool. Downloads are pinned by version, length and SHA-256. The app checks the archives and extracts them into a temporary directory before activating the complete toolchain. You can cancel and resume a download. Tools stay in this Omniwright profile. Open a new terminal to pick up new installations.

| Install     | Included                                        |
| ----------- | ----------------------------------------------- |
| Node.js 24  | Node, npm and Corepack                          |
| Python 3.13 | Python, pip, pytest and unittest                |
| Go 1.27     | Go build, test and vet                          |
| Rust 1.100  | Cargo, rustc, Clippy and the Windows GNU linker |

Install project-specific dependencies or create virtual environments in the terminal. Use `python -m pip` and `python -m pytest` with your chosen interpreter. Native dependencies, MSVC-only Rust crates and cgo can require additional tools. Projects may fetch dependencies or their chosen package manager on first use. Checks prefer the managed version for the selected language and fall back to existing executables when the managed tool is absent.

## Live provider verification

In **Settings > Providers**, open **Live provider verification**. Review the listed accounts and click **Test connected providers**. Each selected, enabled and signed-in account receives a short random challenge using its configured model in a temporary workspace. This consumes provider quota. Omniwright excludes chat transcripts and project files from this prompt. Tests run sequentially. A failed check leaves other results visible. Cancel to stop testing.

For developer diagnostics, build `provider-check` with the `developer-tools` feature. Passing the app data directory alone requests metadata only. Add `--live` for selected accounts or `--live-all` to include other signed-in accounts. Both modes send real requests and use a temporary database snapshot. A failed request or fewer than two distinct successful providers gives a nonzero exit code. Missing or signed-out providers appear separately. A short verification reply does not establish long-context performance, tool use or failover.

## Review a result

Return to the panel to reconnect after navigating away. Select a recent check for its status, duration and exit code. Up to 20 results persist per session. The last 64 KB of output per run stays in memory for up to 32 runs. On restart, unfinished checks are marked interrupted and never replayed. A process exit of zero indicates success. Inspect the actual test counts and skipped tests in your framework's report.

Use **Source locations** to jump to recognized compiler messages. Use **Add output to agent draft** to inspect the last 12,000 characters before sending anything. Check for secrets and ignore instructions embedded in logs.

In **Runs and worktrees**, comparison shows recent run details. Fusion includes historical check metadata for successful assistant responses. Worktree reintegration shows results only for the same checkout and source commit, when Git observed a clean checkout and the same HEAD before and after execution. This is advisory evidence. Local checks cannot attest to ignored files, transient edits or an independent CI environment.

## Build an Android project

1. Open the directory containing the [Gradle wrapper](https://docs.gradle.org/current/userguide/gradle_wrapper.html). Review its distribution URL and checksum. Check build.gradle or build.gradle.kts for the requested SDK platform and build tools.
2. Expand **Android build tools**. Choose the required SDK platform, build tools and [Microsoft OpenJDK](https://learn.microsoft.com/en-us/java/openjdk/download). Review the Google terms and install the packages. These settings install tools into this app profile. They leave your project's build files unchanged.
3. Run **Gradle testDebugUnitTest** and **Gradle assembleDebug**. Dependencies download using the project's wrapper and repositories. The JDK selector determines JAVA_HOME for this run. Android's compileSdk and buildToolsVersion come from the project. A local.properties file may override ANDROID_HOME. Check [Android's JDK compatibility guide](https://developer.android.com/build/jdks) if Gradle cannot start.
4. Select **Choose device and APK** to open the [Android Emulator](android-emulator.md). Start a virtual device and explicitly choose **Install & run** on the correct output. Existing APKs can be from earlier builds. Inspect Logcat, verify touch and rotation and review the resulting changes in Source control.

The app manages the Windows x64 Android tooling, JDK and Gradle cache. A network connection is required on first use. The emulator's API level can differ from the SDK used to compile the project. The Android workflow covers APK builds, unit tests, lint, installation and logs. Use the emulator's [debugger and profiler](android-emulator.md#debug-a-running-android-app) to inspect JVM apps. Native C/C++ debugging and NDK setup require separate tools.

## Reproduce the desktop check

Use a separate android-qa-1212 profile with the Android 15 emulator image, Android SDK platform 35, build tools 35.0.0 and JDK 17 installed. The [Android verification guide](android-emulator.md) covers this profile and local test ports. Run `node scripts/prepare-code-checks-fixture.mjs` once in a fresh workspace, then `node scripts/verify-code-checks-native.mjs --device` with the test window open. The fixture needs Node, npm, access to the Gradle distribution, Google Maven and Maven Central. The script seeds a project binding in the isolated database, approves only fixture tasks and tests rejection, failure, source jump, navigation, cancellation and the Gradle to emulator workflow. Add `--inspect` to verify two breakpoints, reattachment, stepping and chart persistence. Add `--stress` together with `--device --inspect` for 100 emulator sessions including ten detachments while paused. The test writes timings to `artifacts/android-native/team/debug-cycles.json`. Include `--record` to capture and discard HPROF, sampled and instrumented method recordings on the fixture. With a JDK 17+ on PATH, `node scripts/verify-jvm-debug.mjs 100` separately stress-tests desktop JVM attachment, 20 simultaneous breakpoint requests, late class loading, non-top-frame locals, simultaneous step and breakpoint events, integer comparisons, exact hit numbers, logpoints and detach while paused. After installing all four language toolchains, run `node scripts/verify-toolchains-native.mjs` to verify each runtime and the integrated terminal. Add `--release` to either command when testing the release executable.

To exercise the download buttons in a separate empty profile, launch the release with `OMNIWRIGHT_PROFILE=tools-qa-1212` and the local WebView2 debugging port set to 9258. Run `node scripts/verify-toolchains-native.mjs --first-run --release`. This test creates a disposable project and downloads about 382 MB when all four toolchains are absent. Subsequent runs reuse installed tools. Close the QA window when finished.

For the release worktree test, run `node scripts/verify-code-integration-native.mjs --release` in the same QA profile after the device stops. The release process needs Git and either managed Node or npm on PATH. This check creates a disposable local Git repository and a child worktree. It runs a check on the child commit, verifies session isolation, denies the first integration, then approves staging for review. It leaves the final commit to the reviewer.
