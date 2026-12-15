use super::{Api, Format};
use crate::{
    core::{
        attachments,
        errors::{AppError, Result},
    },
    providers::ProviderReply,
};
use futures_util::StreamExt;
use serde_json::{json, Value};
#[path = "api_sources.rs"]
mod sources;
const MAX_BODY: usize = 8_000_000;
const MAX_EVENT: usize = 1_048_576;

fn failure(code: &str, message: &str) -> AppError {
    AppError::new(code, message)
}
impl Api {
    pub(super) fn body(&self, prompt: &str) -> Result<Value> {
        let images = attachments::current();
        if !images.is_empty() && !self.model.vision {
            return Err(failure(
                "IMAGE_UNSUPPORTED",
                "Enable vision for this API model or choose a model that accepts images.",
            ));
        }
        let mut parts = vec![match self.connection.format {
            Format::OpenaiChat | Format::Anthropic => json!({"type":"text","text":prompt}),
            Format::OpenaiResponses => json!({"type":"input_text","text":prompt}),
            Format::Gemini => json!({"text":prompt}),
        }];
        for image in images.iter() {
            let url = format!("data:{};base64,{}", image.mime, image.data);
            parts.push(match self.connection.format {
                Format::OpenaiChat=>json!({"type":"image_url","image_url":{"url":url}}),
                Format::OpenaiResponses=>json!({"type":"input_image","image_url":url}),
                Format::Anthropic=>json!({"type":"image","source":{"type":"base64","media_type":image.mime,"data":image.data}}),
                Format::Gemini=>json!({"inlineData":{"mimeType":image.mime,"data":image.data}}),
            });
        }
        let mut body = match self.connection.format {
            Format::OpenaiChat => {
                let mut body = json!({"model":self.model.id,"messages":[{"role":"user","content":parts}],"stream":true});
                let official = reqwest::Url::parse(&self.connection.url)
                    .ok()
                    .is_some_and(|url| url.host_str() == Some("api.openai.com"));
                body[if official {
                    "max_completion_tokens"
                } else {
                    "max_tokens"
                }] = self.model.max_output_tokens.into();
                body
            }
            Format::OpenaiResponses => {
                json!({"model":self.model.id,"input":[{"role":"user","content":parts}],"stream":true,"store":false,"max_output_tokens":self.model.max_output_tokens})
            }
            Format::Anthropic => {
                json!({"model":self.model.id,"messages":[{"role":"user","content":parts}],"stream":true,"max_tokens":self.model.max_output_tokens})
            }
            Format::Gemini => {
                json!({"contents":[{"role":"user","parts":parts}],"generationConfig":{"maxOutputTokens":self.model.max_output_tokens}})
            }
        };
        if let Some(effort) = &self.effort {
            match self.connection.format {
                Format::OpenaiChat => body["reasoning_effort"] = effort.clone().into(),
                Format::OpenaiResponses => body["reasoning"] = json!({"effort":effort}),
                _ => {}
            }
        }
        if self.web_search && crate::core::skills::native_tools_allowed() {
            body["tools"] = match self.connection.format {
                Format::OpenaiResponses => json!([{"type":"web_search"}]),
                Format::Anthropic => {
                    json!([{"type":"web_search_20250305","name":"web_search","max_uses":3}])
                }
                _ => {
                    return Err(failure(
                        "NATIVE_TOOL_UNSUPPORTED",
                        "This endpoint format does not support native web search.",
                    ))
                }
            };
        }
        Ok(body)
    }
    pub(super) async fn request(
        &self,
        prompt: &str,
        on_text: Box<dyn Fn(String) + Send + Sync>,
    ) -> Result<ProviderReply> {
        let url = self
            .connection
            .url
            .replace("{model}", self.model.id.trim_start_matches("models/"));
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(std::time::Duration::from_secs(15))
            .build()
            .map_err(|_| {
                failure(
                    "API_CONNECTION",
                    "The API connection could not be initialized.",
                )
            })?;
        let mut request = client
            .post(url)
            .header("Accept", "text/event-stream")
            .json(&self.body(prompt)?);
        if !self.key.is_empty() {
            let name = match self.connection.format {
                Format::Anthropic => "x-api-key",
                Format::Gemini => "x-goog-api-key",
                _ => "Authorization",
            };
            let value = zeroize::Zeroizing::new(if name == "Authorization" {
                format!("Bearer {}", self.key.as_str())
            } else {
                self.key.to_string()
            });
            let mut value = reqwest::header::HeaderValue::from_str(&value)
                .map_err(|_| failure("API_KEY", "The API key is not a valid HTTP credential."))?;
            value.set_sensitive(true);
            request = request.header(name, value);
        }
        if self.connection.format == Format::Anthropic {
            request = request.header("anthropic-version", "2023-06-01");
        }
        let response = request.send().await.map_err(|_|failure("API_CONNECTION","The API endpoint could not be reached. Check its URL, network access and TLS certificate."))?;
        if !response.status().is_success() {
            return Err(match response.status().as_u16() {
                401|403 => failure("AUTH","The API rejected this connection's credentials or access permissions."),
                404 => failure("MODEL_UNAVAILABLE","The API endpoint or model was not found. Check the full endpoint URL and model ID."),
                429 => failure("QUOTA","The API provider reported a rate or billing limit. No paid fallback was attempted."),
                _ => failure("API_HTTP","The API provider rejected the request. Check the endpoint format, model settings and provider status."),
            });
        }
        let json_response = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.contains("application/json"));
        let mut chunks = response.bytes_stream();
        let mut buffer = Vec::new();
        let mut output = String::new();
        let mut usage = json!({});
        let mut finished = false;
        let mut sources = sources::Sources::default();
        while let Some(chunk) = chunks.next().await {
            let chunk = chunk.map_err(|_| {
                failure(
                    "STREAM_INTERRUPTED",
                    "The API connection closed before the answer finished. Retry explicitly.",
                )
            })?;
            buffer.extend_from_slice(&chunk);
            if buffer.len() > if json_response { MAX_BODY } else { MAX_EVENT } {
                return Err(failure(
                    "API_OUTPUT_LIMIT",
                    "The API response exceeded its size limit.",
                ));
            }
            if json_response {
                continue;
            }
            while let Some((end, separator)) = boundary(&buffer) {
                let event: Vec<u8> = buffer.drain(..end + separator).collect();
                let event = std::str::from_utf8(&event[..end]).map_err(|_| {
                    failure(
                        "MALFORMED_OUTPUT",
                        "The API stream contained invalid UTF-8.",
                    )
                })?;
                let data = event
                    .lines()
                    .filter_map(|line| line.strip_prefix("data:").map(str::trim_start))
                    .collect::<Vec<_>>()
                    .join("\n");
                if data.trim().is_empty() {
                    continue;
                }
                if data.trim() == "[DONE]" {
                    finished = true;
                    continue;
                }
                let value: Value = serde_json::from_str(&data).map_err(|_| {
                    failure(
                        "MALFORMED_OUTPUT",
                        "The API returned an invalid JSON stream event.",
                    )
                })?;
                let frame = frame(self.connection.format, &value, false)?;
                append(&mut output, &frame.text, &on_text)?;
                sources.collect(&value)?;
                if value["delta"]["stop_reason"] == "pause_turn" {
                    return Err(failure("NATIVE_TOOL_INCOMPLETE","The provider paused its tool work. The partial answer is preserved; retry explicitly."));
                }
                if frame.limited {
                    return Err(failure("OUTPUT_LIMIT","The API model reached its output token limit. Increase maxOutputTokens or shorten the request, then retry explicitly."));
                }
                merge_usage(&mut usage, &frame.usage);
                finished |= frame.finished;
            }
        }
        if json_response {
            let value: Value = serde_json::from_slice(&buffer)
                .map_err(|_| failure("MALFORMED_OUTPUT", "The API response was not valid JSON."))?;
            let frame = frame(self.connection.format, &value, true)?;
            append(&mut output, &frame.text, &on_text)?;
            sources.collect(&value)?;
            if value["stop_reason"] == "pause_turn" {
                return Err(failure("NATIVE_TOOL_INCOMPLETE","The provider paused its tool work. The partial answer is preserved; retry explicitly."));
            }
            if frame.limited {
                return Err(failure("OUTPUT_LIMIT","The API model reached its output token limit. Increase maxOutputTokens or shorten the request, then retry explicitly."));
            }
            merge_usage(&mut usage, &frame.usage);
            finished = frame.finished;
        } else if !buffer.iter().all(u8::is_ascii_whitespace) {
            return Err(failure(
                "STREAM_INTERRUPTED",
                "The API stream ended in an incomplete event. Retry explicitly.",
            ));
        }
        if !finished {
            return Err(failure(
                "STREAM_INTERRUPTED",
                "The API stream ended before its completion event. Retry explicitly.",
            ));
        }
        if output.trim().is_empty() {
            return Err(failure(
                "EMPTY_OUTPUT",
                "The API model returned no text. Check its output token limit and model settings.",
            ));
        }
        let content = sources.render(&output);
        if content.len() > MAX_BODY {
            return Err(failure(
                "API_OUTPUT_LIMIT",
                "The answer and source links exceeded the response size limit.",
            ));
        }
        Ok(ProviderReply {
            content,
            session: None,
            usage: (!usage.as_object().is_none_or(|map| map.is_empty())).then_some(usage),
            model: Some(self.model.id.clone()),
        })
    }
}
fn boundary(buffer: &[u8]) -> Option<(usize, usize)> {
    let lf = buffer
        .windows(2)
        .position(|bytes| bytes == b"\n\n")
        .map(|index| (index, 2));
    let crlf = buffer
        .windows(4)
        .position(|bytes| bytes == b"\r\n\r\n")
        .map(|index| (index, 4));
    lf.into_iter().chain(crlf).min_by_key(|(index, _)| *index)
}
fn append(output: &mut String, delta: &str, emit: &dyn Fn(String)) -> Result<()> {
    if output.len().saturating_add(delta.len()) > MAX_BODY {
        return Err(failure(
            "API_OUTPUT_LIMIT",
            "The API answer exceeded its size limit.",
        ));
    }
    if !delta.is_empty() {
        output.push_str(delta);
        emit(output.clone());
    }
    Ok(())
}
fn merge_usage(target: &mut Value, source: &Value) {
    for key in ["input_tokens", "output_tokens"] {
        if let Some(value) = source.get(key).and_then(Value::as_u64) {
            target[key] = value.into();
        }
    }
}
struct Frame {
    text: String,
    finished: bool,
    usage: Value,
    limited: bool,
}
fn content(value: &Value) -> String {
    value.as_str().map(str::to_owned).unwrap_or_else(|| {
        value
            .as_array()
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(|part| {
                        part.get("text")
                            .or_else(|| part.get("refusal"))
                            .and_then(Value::as_str)
                    })
                    .collect()
            })
            .unwrap_or_default()
    })
}
fn frame(format: Format, value: &Value, complete: bool) -> Result<Frame> {
    if value.get("error").is_some()
        || matches!(
            value["type"].as_str(),
            Some("error" | "response.failed" | "response.incomplete")
        )
    {
        return Err(failure("API_ERROR","The API provider reported an error or incomplete response. Check the model settings and retry explicitly."));
    }
    let (text, finished, input, output) = match format {
        Format::OpenaiChat => {
            let message = &value["choices"][0][if complete { "message" } else { "delta" }];
            let mut text = content(&message["content"]);
            if text.is_empty() {
                text = message["refusal"].as_str().unwrap_or_default().into();
            }
            (
                text,
                value["choices"][0]["finish_reason"].is_string(),
                value["usage"]["prompt_tokens"].as_u64(),
                value["usage"]["completion_tokens"].as_u64(),
            )
        }
        Format::OpenaiResponses => {
            let text = if complete {
                value["output_text"]
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| {
                        value["output"]
                            .as_array()
                            .map(|items| {
                                items.iter().map(|item| content(&item["content"])).collect()
                            })
                            .unwrap_or_default()
                    })
            } else if matches!(
                value["type"].as_str(),
                Some("response.output_text.delta" | "response.refusal.delta")
            ) {
                value["delta"].as_str().unwrap_or_default().into()
            } else {
                String::new()
            };
            let response = if complete { value } else { &value["response"] };
            (
                text,
                if complete {
                    value["status"] == "completed"
                } else {
                    value["type"] == "response.completed"
                },
                response["usage"]["input_tokens"].as_u64(),
                response["usage"]["output_tokens"].as_u64(),
            )
        }
        Format::Anthropic => (
            if complete {
                content(&value["content"])
            } else if value["delta"]["type"] == "text_delta" {
                value["delta"]["text"].as_str().unwrap_or_default().into()
            } else {
                String::new()
            },
            if complete {
                value["stop_reason"].is_string()
            } else {
                value["type"] == "message_stop"
            },
            value["message"]["usage"]["input_tokens"]
                .as_u64()
                .or(value["usage"]["input_tokens"].as_u64()),
            value["usage"]["output_tokens"]
                .as_u64()
                .or(value["message"]["usage"]["output_tokens"].as_u64()),
        ),
        Format::Gemini => (
            value["candidates"][0]["content"]["parts"]
                .as_array()
                .map(|parts| {
                    parts
                        .iter()
                        .filter(|part| part["thought"] != true)
                        .filter_map(|part| part["text"].as_str())
                        .collect()
                })
                .unwrap_or_default(),
            value["candidates"][0]["finishReason"].is_string(),
            value["usageMetadata"]["promptTokenCount"].as_u64(),
            value["usageMetadata"]["candidatesTokenCount"].as_u64(),
        ),
    };
    let mut usage = json!({});
    if let Some(input) = input {
        usage["input_tokens"] = input.into();
    }
    if let Some(output) = output {
        usage["output_tokens"] = output.into();
    }
    let limited = match format {
        Format::OpenaiChat => value["choices"][0]["finish_reason"] == "length",
        Format::Anthropic => {
            value["delta"]["stop_reason"] == "max_tokens" || value["stop_reason"] == "max_tokens"
        }
        Format::Gemini => value["candidates"][0]["finishReason"] == "MAX_TOKENS",
        Format::OpenaiResponses => false,
    };
    Ok(Frame {
        text,
        finished,
        usage,
        limited,
    })
}
