/** Groq (https://console.groq.com/docs), through its chat completions API. */
const env = require("../../../config/env");
const AiProviderError = require("../AiProviderError");

const URL = "https://api.groq.com/openai/v1/chat/completions";
const TIMEOUT_MS = 30_000;
// Includes the model's hidden reasoning, so well above the visible reply.
const MAX_OUTPUT_TOKENS = 2500;

async function toProviderError(response) {
  if (response.status === 429) {
    const seconds = Number(response.headers.get("retry-after"));
    return new AiProviderError("rate_limited", "Groq rate limit reached", {
      retryAfterSeconds: seconds > 0 ? Math.ceil(seconds) : null,
    });
  }
  const body = await response.json().catch(() => null);
  const code = body?.error?.code;
  // Strict mode reports a reply that missed the schema as a 400.
  if (code === "json_validate_failed") {
    return new AiProviderError("invalid_output", "Groq reply did not match the schema");
  }
  return new AiProviderError("unavailable", `Groq returned ${response.status} (${code ?? "?"})`);
}

/**
 * @param {{instructions: string, input: object, schema: object}} request
 *        `schema` is the JSON Schema the reply must follow
 * @returns {Promise<{content: unknown, model: string, inputTokens: number, outputTokens: number}>}
 *        `content` is parsed JSON, not yet validated
 * @throws {AiProviderError}
 */
async function generate({ instructions, input, schema }) {
  let completion;
  try {
    const response = await fetch(URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.ai.groqApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: env.ai.model,
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: JSON.stringify(input) },
        ],
        // Explaining ready-made numbers needs little reasoning, and reasoning
        // tokens count toward the rate limit.
        reasoning_effort: "low",
        max_completion_tokens: MAX_OUTPUT_TOKENS,
        response_format: {
          type: "json_schema",
          json_schema: { name: "report", strict: true, schema },
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw await toProviderError(response);
    completion = await response.json();
  } catch (err) {
    if (err instanceof AiProviderError) throw err;
    throw new AiProviderError("unavailable", "Could not reach Groq", { cause: err });
  }

  let content;
  try {
    content = JSON.parse(completion.choices[0].message.content);
  } catch (err) {
    throw new AiProviderError("invalid_output", "Groq reply was not valid JSON", { cause: err });
  }
  return {
    content,
    model: completion.model ?? env.ai.model,
    inputTokens: completion.usage?.prompt_tokens ?? 0,
    outputTokens: completion.usage?.completion_tokens ?? 0,
  };
}

module.exports = { name: "groq", generate };
