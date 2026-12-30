# Named orchestrators

Open **Settings → Orchestrators → Create orchestrator**. Choose a name, then select an exact account, model and optional reasoning effort for each role.

- **Orchestrator** creates a concise plan and completion criteria.
- **Executor** performs the request using that plan and the existing workspace tools and permissions.

Create multiple profiles for different tasks. Choose **Use orchestrator**, or open the chat model picker → **Advanced → Orchestrators**. Edit, rename, enable, disable or remove profiles in Settings. Profiles are saved in the application profile database and persist across restarts; saving or selecting a profile does not run inference.

Profile edits apply to future requests; use **Stop** to cancel an active workflow. Account, provider and model availability is checked again before each stage.

## Workflow and limits

The active workspace determines how to check results on every request. Older workflow and revision settings are ignored. The same profile works across workspaces.

- **Chat** reviews the executor’s answer against the plan and can request up to two corrections from the same executor.
- **Code** stages proposed changes for review and explicit application. Automated goals retain their own checks.
- **Design** passes results to the active editor’s validation and repair process, including work produced by design workers.

Progress identifies the active stage and selected model. Executor drafts stream in place; revisions replace the preceding draft. Invalid reviews, exhausted revision limits, interrupted providers and cancellation preserve available executor text as incomplete output. A model review alone cannot establish that tests ran or external work succeeded.

Existing application tool handoffs and requests for user input are returned to the host immediately. Their real results or user decisions must arrive before work continues; they are not retried inside the review loop. Planning and review use an isolated scratch directory, do not dispatch application commands, and reject runtime permission requests. Executor permissions retain the existing host checks. Native CLI restrictions remain in force.

All stages share the request's total timeout, cancellation and conversation/project scope. Both selected models receive the relevant conversation context, instructions, memories and attachments; choose models and endpoints appropriate for that data. Each stage must fit its own model's context window. Oversized stages fail explicitly rather than silently truncating the request. Context compaction uses the selected executor without launching another planning/review workflow.

## Exact selection and billing

Each profile stores provider, account ID, model ID and optional reasoning level separately for both roles. Supported sources are connected Codex, Antigravity and Claude accounts plus configured direct API models. A profile cannot reference another orchestrator. Both roles may use the same model, or different models/accounts/providers.

An unavailable account, disabled provider, missing model or unsupported saved reasoning level requires reconnecting or editing the profile. If an account reconnects or the API configuration changes during a run, the next stage pauses for renewed review. No replacement account/model or paid fallback is selected. Auto routing does not select named orchestrators. API credentials remain in their API connection's protected storage; profiles contain references, not keys.

Planning, execution, reviews and revisions each use their selected account's allowance or API billing. Individual completed stages record provider-reported usage under the correct account. Interrupted stages have no invented usage or price. With two revisions, Chat can make up to seven inference calls per turn. It stops earlier when approved or when the shared time limit is reached.

Local verification covers controlled provider fixtures, actual loopback HTTP API adapters, account/model/credential separation, bounded review, cancellation cleanup and the real chat pipeline. This does not establish live access or results for a user's paid API credentials or signed-in native providers.
