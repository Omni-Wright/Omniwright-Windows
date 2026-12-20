# Skills and provider-native tools

Type `@` at the start of a message or after a space in Chat, Code or Design. Filter by name and click an item, or use the arrow keys and press Enter or Tab. Escape dismisses the list. Selecting a skill inserts a mention at the cursor and leaves the draft unsent.

Use `@documents`, `@pdf`, `@presentations` or `@spreadsheets` to request guidance for this message. You can combine mentions, for example `@pdf @spreadsheets Turn the attached invoice into a table`. Explicit mentions work even when automatic selection is off.

Type `@` and choose **Manage defaults** to inspect instructions or change automatic selection. All four skills are enabled for automatic selection by default. A request naming a document type or task, or attaching a document with a matching extension, includes the relevant enabled guidance in the model prompt. For example, ask for a Word report, PDF summary, PowerPoint presentation or Excel table. Ordinary chat does not load every skill.

In Code, the same enabled built-ins also appear in skill discovery alongside project and personal skills. Built-in instructions are packaged with the application; they do not install global provider skills, grant filesystem access or bypass existing tool permissions. Skills and native search preferences persist in the application profile database. Saving settings does not send inference.

## Files you can produce

Use **Save response** below a completed answer and choose its format. The native file dialog chooses the location; exports verify the saved bytes and never overwrite existing files. Cancelling the dialog does not report a saved file.

| Skill         | Export               | Scope                                                                                             |
| ------------- | -------------------- | ------------------------------------------------------------------------------------------------- |
| Documents     | DOCX, Markdown, text | Editable text documents; Word export preserves paragraphs, not arbitrary source formatting        |
| PDF           | PDF                  | Local Chromium renders text on A4 pages; requires installed Edge, Chrome or Chromium              |
| Presentations | PPTX                 | Editable widescreen title/body slides; no generated charts, media, animations or template styling |
| Spreadsheets  | XLSX, CSV            | One rectangular data table; Excel cells are literal text, with no executed formulas/macros        |

For slides, ask the model to return `## Slide title` followed by body lines, separating slides with `---`. Export up to 50 slides, with titles up to 100 characters and up to eight short body lines per slide. Overlong outlines fail with a correction message instead of being silently clipped.

For tables, ask for one fenced `csv` or `tsv` block with a header and equal column counts. Export up to 10000 rows, 200 columns and 100000 cells, with up to 32767 characters per cell. Narrative outside that single block is excluded. CSV quotes fields correctly and prefixes formula-leading cells to prevent spreadsheet execution. Excel preserves those values as text; it does not create a calculation workbook.

PDF export escapes all content as text and does not execute HTML or fetch remote resources. Fonts and shaping depend on the local browser/system. In local verification, Latin, Japanese and Hindi rendered correctly; exact copying/searching of Hindi ligatures did not round-trip through the PDF reader. Use DOCX or text when reusable exact Unicode matters. PDF attachment extraction is bounded and does not imply OCR of scanned pages.

## Native web search

Use `@web-search` to request native search for one message without changing your preferences. Auto uses an eligible Codex account for this request. You can also choose a compatible API model or an orchestrator with a compatible executor. If the selected model lacks search support, choose a supported model or remove the mention.

**Allow native web search by default** is off initially. Enabling it permits supported models to search when needed, using the selected account or endpoint's billing. It does not guarantee that a model will search or that an account has access.

| Provider path                                                           | Control and behavior                                                                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Signed-in Codex                                                         | Choose cached or live search under **Manage defaults**. Existing read-only sandbox and disabled shell/patch tools remain in force      |
| OpenAI Responses API model                                              | Mark that model as supporting native web search, then mention it or enable the default. Requests include the hosted `web_search` tool |
| Anthropic Messages API model                                            | Same model and message controls, requests include basic `web_search_20250305`, limited to three uses per inference request                    |
| OpenAI-compatible Chat Completions, Gemini and other signed-in runtimes | This control does not enable native search on these paths                                                                      |

In **Settings → Providers → API models**, use the native-search capability checkbox when adding Responses/Anthropic models, or set `"nativeTools": ["web-search"]` on the model in **Edit JSON**. Omit it or use `[]` to keep tools unavailable. Unsupported tool names and incompatible formats are rejected. Configure only capabilities actually supported by that endpoint and model; this is not an entitlement discovery API.

Returned provider citation URLs are rendered as clickable links. Credentials, non-HTTP URL schemes and malformed source links are excluded. Provider search errors and paused tool responses are reported as incomplete, preserving available text; the app never silently switches models or claims a successful search. Native search is disabled for conversation compaction and orchestrator planning/review; the executor can use it according to its selected model settings.

Other hosted provider tools, such as remote code execution, file search and image generation, are not exposed by this version. No runtime API keys are copied into skill files or native CLI profiles.

Protocol references: [OpenAI web search](https://developers.openai.com/api/docs/guides/tools-web-search?api-mode=responses), [Codex search modes](https://learn.chatgpt.com/docs/config-file/config-basic), [Anthropic basic web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool).

## Verification scope

Local checks exercise the real chat pipeline and loopback HTTP adapters, both search opt-ins, source rendering, settings persistence/error rollback, file package round-trips and a real local PDF render. Independent PowerPoint and Excel readers reopen and re-save the generated files. These checks do not establish live provider access or paid search results, and do not reproduce arbitrary source-document layouts or guarantee compatibility with every office application.
