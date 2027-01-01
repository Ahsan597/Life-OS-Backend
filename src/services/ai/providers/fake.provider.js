/**
 * Canned replies: no network, no tokens, no key. For tests and for building
 * the UI. Refused in production (config/env.js).
 */
const { setTimeout: sleep } = require("node:timers/promises");
const env = require("../../../config/env");

// Long enough to see the UI's loading state.
const DELAY_MS = env.nodeEnv === "test" ? 0 : 1200;

async function generate({ input }) {
  await sleep(DELAY_MS);
  return {
    content: {
      headline: `Sample ${input.period} report`,
      summary:
        "This text is a placeholder, not written by AI. The numbers on this card are real and come from your own habits and check-ins.",
      suggestions: [
        { title: "Sample suggestion one", detail: "Real suggestions appear once AI is connected." },
        { title: "Sample suggestion two", detail: "They will be based on your own data." },
      ],
    },
    model: "fake",
    inputTokens: 0,
    outputTokens: 0,
  };
}

module.exports = { name: "fake", generate };
