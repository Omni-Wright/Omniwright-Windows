# Independent product version rule

Treat **Omniwright-Windows, Omniwright-Linux, Omniwright-Code, Omniwright-UIUX, Omniwright-Image and Omniwright-Video as independent products**. Each owns its version in its own `package.json`, starting at **0.1.0**. There is no workspace-wide release number and no requirement that different products have equal versions.

Within a product, its npm manifest, npm root lock entries and in-tree Rust package/workspace versions must agree. Omniwright's Tauri configuration and exact local core dependency also follow Omniwright's own version. A version bump writes only files inside the selected product's repository. The common implementation of the commands does not couple product releases.

Cargo dependencies on local packages use the owning package's product version, including libraries supplied by a sibling repository through a local patch. Bumping a consumer does not relabel a dependency owned by another product. Bumping a dependency product never rewrites its consumers; explicitly adopt a dependency update in each affected consumer, synchronize its metadata if needed and choose that consumer's own fix or feature release. Unpatched remote dependencies retain their upstream requirements and revisions.

The required form is `MAJOR.FEATURE.FIX`:

- `FIX` runs from **0 to 99**. Bug fixes and small changes increment it by one.
- `FEATURE` runs from **0 to 9**. A new feature increments it by one and resets `FIX` to zero.
- Incrementing `FIX` past 99 resets it to zero and increments `FEATURE`.
- Incrementing `FEATURE` past 9 resets it to zero and increments `MAJOR`.
- `MAJOR` is a nonnegative integer. Versions have three numeric components without leading zeros, prerelease labels or build suffixes.

| Change                   | Current  | Next     |
| ------------------------ | -------- | -------- |
| Bug fix or small change  | `0.1.0`  | `0.1.1`  |
| Last fix before rollover | `0.1.98` | `0.1.99` |
| Fix rollover             | `0.1.99` | `0.2.0`  |
| New feature              | `0.1.87` | `0.2.0`  |
| Feature rollover         | `0.9.87` | `1.0.0`  |
| Fix and feature rollover | `0.9.99` | `1.0.0`  |

## Commands

Run inside the product you changed:

```powershell
npm run version:fix
npm run version:feature
npm run version:check
```

Choose one bump per affected product for the entire update. **One update may contain multiple features and fixes.** A product update containing one or more new features uses `version:feature` once, including when it also fixes bugs. A product update containing only bug fixes/small changes uses `version:fix` once. Keep the chosen version throughout that update, including follow-up feature requests and corrections. Never increment per feature, task, message or edited file within the same update. Products unaffected by the update keep their versions. Commands do not create commits, tags or releases. Use them instead of `npm version`, standalone editor version setters or manual per-file edits.

`npm run version:sync` repairs only the selected product's internal metadata using that product's own `package.json`; it does not advance any release or synchronize sibling product versions. All inputs are read and validated before writes. Individual writes use temporary files and rename; a write failure attempts to restore files already changed and reports any rollback errors.

For example, the API models and named orchestrators features belong to the same Omniwright update: together they advance Omniwright from `0.1.0` to `0.2.0`. Both features stay in `0.2.0`; adding another feature to that same update does not advance to `0.3.0`. Code, UIUX, Image and Video remain `0.1.0`. A subsequent distinct Omniwright feature update can advance to `0.3.0`. A later Image-only fix update advances Image to `0.1.1` without changing any other product's release number.

From the workspace root, choose a product explicitly:

```powershell
node Omniwright/scripts/version.mjs fix --repo Omniwright-Image
node Omniwright/scripts/version.mjs check --all
```

Inside Omniwright, `npm run version:check:all` performs the same read-only validation of all five independent products. There is no all-products bump or synchronization command. Each repository's npm scripts explicitly select its own product; direct CLI calls inside a repository can infer that repository, including from its engine subdirectories. Mutating commands from outside a product require `--repo`.

Frontend development/builds, native commands and editor preparation scripts reject invalid or internally mismatched versions for their owning product. Windows CI verifies each independent product and runs rollover, synchronization, rollback and product-isolation tests through `npm run repos:check`. Run `version:check` before completing a change or preparing a release. Builds do not increment versions automatically.

External dependencies, Graphify/Ponytail versions, attribution records, document schema versions and historical release evidence retain their own meanings. Generated WASM, executables and installers acquire their owning product's version when rebuilt; changing source metadata does not relabel existing binaries. The original reset from the earlier `1.7.4` numbering is intentional; `0.1.0` is numerically older for ordinary updater comparisons.
