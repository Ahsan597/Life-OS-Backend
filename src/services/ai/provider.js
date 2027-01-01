/**
 * Picks the AI provider named by AI_PROVIDER. To add one, write a module with
 * the same `{ name, generate }` shape as groq.provider.js and list it here
 * and in config/env.js; nothing else changes.
 */
const env = require("../../config/env");

const PROVIDERS = {
  fake: require("./providers/fake.provider"),
  groq: require("./providers/groq.provider"),
};

/** @returns {{name: string, generate: Function}|null} null when AI is switched off */
function getProvider() {
  return PROVIDERS[env.ai.provider] ?? null;
}

module.exports = { getProvider };
