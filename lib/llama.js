// translate-area — streaming llama client (checkpoint 3 expands this).
// Uses fetch + ReadableStream over the OpenAI-compatible /v1/chat/completions
// SSE endpoint. All llama calls happen in the background (secure context),
// so localhost fetches have no mixed-content issue.

// Build request headers incl. the optional API key sent under a configurable
// header name (defaults to x-api-key).
function authHeaders(settings) {
  const headers = { "Content-Type": "application/json", "Accept": "application/json" };
  if (settings.apiKey) headers[settings.apiHeader] = settings.apiKey;
  return headers;
}

export async function streamCompletion(base, model, systemPrompt, userText, settings, onChunk, signal) {
  const headers = authHeaders(settings);
  const res = await fetch(base + "/v1/chat/completions", {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature: settings.temperature,
      stream: true,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userText }
      ]
    }),
    signal
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    // Surface a helpful message: prefer the server's own detail/message field.
    let detail = text;
    try {
      const json = JSON.parse(text);
      detail = json.detail || json.message || text;
    } catch (_) { /* not JSON; keep raw body */ }
    const err = new Error(`HTTP ${res.status} ${detail}`);
    err.status = res.status;
    throw err;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const data = trimmed.slice(5).trim();
        if (data === "[DONE]") return;
        try {
          const json = JSON.parse(data);
          const content = json.choices && json.choices[0] && json.choices[0].delta && json.choices[0].delta.content;
          if (content) onChunk(content);
        } catch (_) { /* ignore partial/empty */ }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

// Load a model into memory via llama-server's `POST /models/load`.
// Payload: { "model": "<model-id>" }, response: { "success": true }.
// The extension calls this before each translation so the user doesn't need
// to pass --model at startup. /models/load reloads the model each time.
export async function loadModel(settings, signal) {
  const base = settings.llamaBase;
  const model = settings.model;
  const url = `${base.replace(/\/$/, "")}/models/load`;
  const res = await fetch(url, {
    method: "POST",
    headers: authHeaders(settings),
    body: JSON.stringify({ model }),
    signal,
  });
  const data = await res.json().catch(() => ({}));
  // Some llama-server builds return 400 "model already loaded" when the model
  // is already resident. That's fine for our purpose, so treat 400 as success.
  if (res.status === 400) return { success: true };
  if (!res.ok || data.success === false) {
    throw new Error(
      `Failed to load model "${model}": ${res.status} ${JSON.stringify(data).slice(0, 200)}`
    );
  }
  // Give the model a moment to become ready before the first completion call.
  const delay = settings.modelLoadDelay || 1500;
  if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  return data;
}
