/**
 * AI daily / weekly / monthly reports, generated when the user asks for one.
 * Loads the data, lets reportFacts do the maths, has the AI provider put it
 * into words, and saves the result: each finished period costs one AI call,
 * however often it is opened.
 */
const aiReportRepository = require("../repositories/aiReport.repository");
const userService = require("./user.service");
const { loadHabitContext, loadCheckIns } = require("./analyticsContext.service");
const { forecastHabits } = require("./prediction.service");
const { getProvider } = require("./ai/provider");
const { REPORT_PERIODS, resolveReportRange } = require("./ai/reportPeriods");
const { PATTERN_WINDOW_DAYS, hasActivity, buildReportFacts } = require("./ai/reportFacts");
const { buildInstructions, replyJsonSchema, replySchema } = require("./ai/reportPrompt");
const AiProviderError = require("./ai/AiProviderError");
const AppError = require("../utils/AppError");
const logger = require("../config/logger");
const { getTodayForUser, toDbDate, fromDbDate, addDays, minDate } = require("../utils/dateUtils");

// A reply in the wrong shape is usually a one-off, so it's worth one retry.
// Rate limits and outages aren't: the user is waiting, and can click again.
const MAX_ATTEMPTS = 2;

const PERIOD_NAME = { daily: "yesterday", weekly: "last week", monthly: "last month" };

function toPublicReport(row) {
  return {
    id: row.id.toString(),
    period: row.period,
    from: fromDbDate(row.periodStart),
    to: fromDbDate(row.periodEnd),
    ...row.content,
    // Placeholder text from the fake provider; the UI labels it.
    isSample: row.provider === "fake",
    generatedAt: row.updatedAt,
  };
}

/** The saved report, ignoring placeholder ones once a real provider is set. */
async function findSaved(userId, period, from, provider) {
  const row = await aiReportRepository.findOne(userId, period, toDbDate(from));
  if (row?.provider === "fake" && provider?.name !== "fake") return null;
  return row;
}

/** Everything the page needs on load. Never calls the AI. */
async function getOverview(userId) {
  const user = await userService.getUser(userId);
  const provider = getProvider();
  const today = getTodayForUser(user.timezone);

  const rows = await Promise.all(
    REPORT_PERIODS.map((period) =>
      findSaved(userId, period, resolveReportRange(period, today).from, provider)
    )
  );
  return {
    available: provider !== null,
    enabled: user.aiReportsEnabled,
    reports: Object.fromEntries(
      REPORT_PERIODS.map((period, i) => [period, rows[i] && toPublicReport(rows[i])])
    ),
  };
}

function toAppError(err) {
  if (err.kind === "rate_limited") {
    const error = new AppError("The AI is at its usage limit. Please try again later.", 429);
    error.retryAfterSeconds = err.retryAfterSeconds;
    return error;
  }
  if (err.kind === "invalid_output") {
    return new AppError("The AI couldn't write this report. Please try again.", 502);
  }
  return new AppError("The AI is unavailable right now. Please try again later.", 503);
}

async function askProvider(provider, period, facts) {
  const request = {
    instructions: buildInstructions(period),
    input: facts,
    schema: replyJsonSchema,
  };

  for (let attempt = 1; ; attempt++) {
    try {
      const result = await provider.generate(request);
      const reply = replySchema.safeParse(result.content);
      if (!reply.success) {
        throw new AiProviderError("invalid_output", "AI reply failed validation", {
          cause: reply.error,
        });
      }
      return { ...result, content: reply.data };
    } catch (err) {
      if (!(err instanceof AiProviderError)) throw err;
      logger.warn({ err, provider: provider.name, period, attempt }, "AI report attempt failed");
      if (err.kind !== "invalid_output" || attempt === MAX_ATTEMPTS) throw toAppError(err);
    }
  }
}

async function generate(user, period, range, today, provider) {
  const checkInsFrom = minDate(range.previous.from, addDays(range.to, -PATTERN_WINDOW_DAYS));
  const [habits, checkIns] = await Promise.all([
    loadHabitContext(user.id, user.timezone),
    loadCheckIns(user.id, checkInsFrom, range.to),
  ]);
  const context = { period, range, today, habits, checkIns };
  if (!hasActivity(context)) {
    throw new AppError(
      `Nothing was logged for ${PERIOD_NAME[period]}, so there's nothing to report on yet.`,
      422
    );
  }

  const streakRisks = await forecastHabits(user.id, habits, today);
  const { facts, stats } = buildReportFacts({ ...context, streakRisks });

  const started = Date.now();
  const { content, model, inputTokens, outputTokens } = await askProvider(provider, period, facts);
  const latencyMs = Date.now() - started;
  logger.info(
    { provider: provider.name, model, period, inputTokens, outputTokens, latencyMs },
    "AI report generated"
  );

  return aiReportRepository.save({
    userId: user.id,
    period,
    periodStart: toDbDate(range.from),
    periodEnd: toDbDate(range.to),
    content: {
      headline: content.headline,
      summary: content.summary,
      stats,
      suggestions: content.suggestions.map((s, i) => ({ id: String(i + 1), ...s })),
    },
    provider: provider.name,
    model,
    inputTokens,
    outputTokens,
    latencyMs,
  });
}

// Reports being generated right now, so a double click shares one AI call.
// Per process; with several servers the worst case is one extra call.
const inFlight = new Map();

function generateOnce(key, run) {
  if (!inFlight.has(key)) {
    inFlight.set(
      key,
      run().finally(() => inFlight.delete(key))
    );
  }
  return inFlight.get(key);
}

/**
 * The report for the last finished period: the saved one if there is one,
 * otherwise (or with `regenerate`) a new one.
 * @returns {Promise<{report: object, created: boolean}>} created: the AI was called
 */
async function requestReport(userId, period, { regenerate }) {
  const user = await userService.getUser(userId);
  const provider = getProvider();
  if (!provider) throw new AppError("AI reports are not available", 503);
  if (!user.aiReportsEnabled) {
    throw new AppError("Turn on AI reports in your settings first", 403);
  }

  const today = getTodayForUser(user.timezone);
  const range = resolveReportRange(period, today);
  if (!regenerate) {
    const saved = await findSaved(userId, period, range.from, provider);
    if (saved) return { report: toPublicReport(saved), created: false };
  }

  const row = await generateOnce(`${userId}:${period}:${range.from}`, () =>
    generate(user, period, range, today, provider)
  );
  return { report: toPublicReport(row), created: true };
}

module.exports = { getOverview, requestReport };
