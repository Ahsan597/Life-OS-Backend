/**
 * What went wrong at an AI provider, in provider-neutral terms:
 *   rate_limited   -> over the provider's quota; see retryAfterSeconds
 *   unavailable    -> down, timed out, or rejected our request/key
 *   invalid_output -> it answered, but not in the shape we asked for
 */
class AiProviderError extends Error {
  constructor(kind, message, { retryAfterSeconds = null, cause } = {}) {
    super(message, { cause });
    this.name = "AiProviderError";
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

module.exports = AiProviderError;
