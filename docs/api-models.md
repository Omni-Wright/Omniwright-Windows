# Direct API models

Open **Settings → Providers → API models**, then choose **Add API connection**. Enter a connection name, full inference endpoint URL, API key (or an environment-variable reference), and one or more model IDs. Set the context and output token limits from the provider's documentation. Multiple connections can use different keys, endpoints and model lists, including multiple accounts with the same provider.

Choose **Use model**, or open the chat picker → **Advanced → API models**. The selected connection, model and supported thinking level apply to that request. API requests use the selected endpoint's billing. Auto routing and account-backed provider fallback do not select API connections. **Test** sends a short inference request and can consume API credits; loading, editing and saving configuration do not send inference.

## Endpoint formats

| Format                             | JSON value         | Full endpoint example                                                                           |
| ---------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------- |
| OpenAI-compatible Chat Completions | `openai-chat`      | `https://api.openai.com/v1/chat/completions`                                                    |
| OpenAI Responses                   | `openai-responses` | `https://api.openai.com/v1/responses`                                                           |
| Anthropic Messages                 | `anthropic`        | `https://api.anthropic.com/v1/messages`                                                         |
| Google Gemini                      | `gemini`           | `https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse` |

For a compatible gateway, use its documented full endpoint URL. Local OpenAI-compatible servers can use an HTTP loopback address, for example `http://127.0.0.1:1234/v1/chat/completions`, and an empty key when authentication is disabled. Remote endpoints require HTTPS. Redirects are not followed and credentials cannot be embedded in URLs. Gemini replaces `{model}` with the configured model ID.

These are protocol adapters, not a guarantee that every endpoint, model or parameter combination is supported by a particular provider. Model IDs, limits, vision support and thinking levels are supplied by the user rather than inferred as provider entitlements.

## JSON editing

**Edit JSON** edits the whole configuration. Save validates the schema, IDs, URLs, model limits and credential references before committing a database transaction. Invalid input leaves the saved configuration unchanged and keeps the draft available to correct.

```json
{
  "schemaVersion": 1,
  "connections": [
    {
      "name": "My API connection",
      "format": "openai-chat",
      "url": "https://my-endpoint.example/v1/chat/completions",
      "apiKey": "${env:MY_MODEL_API_KEY}",
      "enabled": true,
      "models": [
        {
          "id": "provider/model-id",
          "name": "My model",
          "contextWindow": 32768,
          "maxOutputTokens": 4096,
          "vision": false,
          "reasoningEfforts": []
        }
      ]
    }
  ]
}
```

The model ID and limits above are placeholders. Saving a connection without `id` assigns a UUID and returns it in the canonical JSON. Preserve that ID for later edits. IDs must be distinct canonical UUIDs; model IDs must be distinct within each connection. Configure at most 50 connections and 1000 models in total, with at most 200 models per connection. Context windows range from 8192 to 10000000 tokens; output limits must be 1–128000 and smaller than the context window.

`vision: true` permits image attachments for that model. For OpenAI-format endpoints, `reasoningEfforts` can list the model's supported values from `none`, `minimal`, `low`, `medium`, `high`, `xhigh`. An empty list exposes no thinking control. Anthropic/Gemini thinking configuration is not advertised by this version of the direct API adapter.

## Native tools

Optional `nativeTools: ["web-search"]` marks an OpenAI Responses or Anthropic model as supporting hosted web search. Ask for search with `@web-search` in a message, or type `@` and choose **Manage defaults** to allow it by default. Leave this field absent or `[]` for models without search; other tool names and incompatible formats are rejected. Search uses the selected endpoint's billing. See [skills and provider-native tools](skills-and-tools.md) for scope and citation handling.

## Keys and storage

On Windows, entering a key stores it encrypted with Windows DPAPI for the current Windows user, separately from the public configuration. JSON contains `${stored}` instead of the saved key. Keep that marker to reuse a key, replace it with a new key to rotate it, or set `${env:VARIABLE_NAME}` to read a variable from the application's process environment. Restart the app after changing its environment. An empty key explicitly configures a keyless endpoint.

Changing the endpoint origin (scheme, host or port) requires entering the key again or choosing an environment reference. Existing key references cannot silently send a saved credential to a different host. Removing a connection removes its saved key while retaining account identifiers needed by historical execution logs. No API keys are passed into the signed-in CLI provider environments. Saved Windows keys may need to be reentered after moving data to another Windows user or machine. Non-Windows builds support environment references instead of locally saved API keys.

The configuration and protected keys live in the app's profile database; the JSON editor is an application view, not a separate watched file on disk. Conversation history, project scope, memory, compaction, cancellation, streaming and error recovery use the existing chat pipeline. API token usage is recorded when returned by the endpoint; remaining quota and pricing are not invented. Output-limit and interrupted-stream responses are treated as incomplete, preserving available partial text for an explicit retry.

The local checks use controlled HTTP/SSE fixtures and an isolated application database. They do not establish access, pricing, entitlement or live inference for a user's real API credentials.
