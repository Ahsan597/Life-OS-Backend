/**
 * Turns a user's history into the facts behind an AI report. Pure.
 *
 * Every number is calculated here. The model only explains them, because
 * language models are unreliable at arithmetic. Two outputs:
 *   facts -> compact JSON sent to the AI provider
 *   stats -> the headline numbers shown in the UI, which never pass through
 *            the AI at all
 *
 * Privacy: `facts` leaves our servers. It may hold habit titles and numbers,
 * but never names, emails, ids or free-text notes.
 */
const { addDays, dayOfWeek, diffDays, maxDate } = require("../../utils/dateUtils");
const { mean, round } = require("../../utils/stats");
const {
  buildPeriods,
  completionStats,
  computeStreaks,
  isScheduledOn,
} = require("../streak.service");
const { METRICS, computeCorrelations, dailyCompletionRates } = require("../correlation.service");

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// Streak units are spelled out so the model can't read "12" as minutes.
const STREAK_UNIT = { daily: "days", custom: "scheduled days", weekly: "weeks" };
// Keeps the prompt (and its token cost) bounded for users with many habits.
const MAX_HABITS = 25;
const MAX_PATTERNS = 3;
const MAX_RISKS = 3;
// Same look-back as /insights/correlations.
const PATTERN_WINDOW_DAYS = 90;

const percent = (rate) => (rate === null ? null : Math.round(rate * 100));
const dayName = (date) => DAY_NAMES[dayOfWeek(date)];
const inRange = (date, { from, to }) => date >= from && date <= to;

function periodsIn(habit, { from, to }, today) {
  return buildPeriods(habit, habit.completedDates, maxDate(from, habit.start), to, today);
}

function streakAt(habit, to, today) {
  const { currentStreak } = computeStreaks(
    buildPeriods(habit, habit.completedDates, habit.start, to, today)
  );
  return currentStreak > 0 ? `${currentStreak} ${STREAK_UNIT[habit.frequency]}` : null;
}

function totals(habits, range, today) {
  const { scheduled, completed, completionRate } = completionStats(
    habits.flatMap((habit) => periodsIn(habit, range, today))
  );
  return { scheduled, completed, completionPercent: percent(completionRate) };
}

function averages(checkIns) {
  return Object.fromEntries(
    METRICS.map((metric) => [
      metric,
      round(mean(checkIns.map((c) => c[metric]).filter((v) => v !== null)), 1),
    ])
  );
}

function checkInFacts(checkIns, range) {
  const rows = checkIns.filter((c) => inRange(c.date, range));
  return {
    daysLogged: rows.length,
    daysInPeriod: diffDays(range.from, range.to) + 1,
    averages: averages(rows),
  };
}

// A weekly habit has no single expected day, so a missed day can't be held
// against it; it only shows up on the day it was done.
function dayOutcome(habits, day) {
  const due = habits.filter((h) => h.start <= day && isScheduledOn(h, day));
  const done = due.filter((h) => h.completedDates.has(day));
  const missed = due.filter((h) => h.frequency !== "weekly" && !h.completedDates.has(day));
  return { done, missed };
}

function dailyFacts({ habits, checkIns, range, today }) {
  const day = range.from;
  const { done, missed } = dayOutcome(habits, day);
  const checkIn = checkIns.find((c) => c.date === day);
  return {
    date: day,
    weekday: dayName(day),
    habitsDone: done
      .slice(0, MAX_HABITS)
      .map((h) => ({ habit: h.title, streak: streakAt(h, day, today) })),
    habitsMissed: missed.slice(0, MAX_HABITS).map((h) => h.title),
    checkIn: checkIn ? Object.fromEntries(METRICS.map((m) => [m, checkIn[m]])) : null,
    previous7Days: {
      ...totals(habits, range.previous, today),
      checkIns: checkInFacts(checkIns, range.previous),
    },
  };
}

function longerFacts({ habits, checkIns, range, today }) {
  const current = habits.filter((h) => h.start <= range.to);
  return {
    from: range.from,
    to: range.to,
    overall: totals(current, range, today),
    previousPeriod: {
      ...totals(habits, range.previous, today),
      checkIns: checkInFacts(checkIns, range.previous),
    },
    habits: current.slice(0, MAX_HABITS).map((habit) => ({
      habit: habit.title,
      frequency: habit.frequency,
      ...totals([habit], range, today),
      previousCompletionPercent: totals([habit], range.previous, today).completionPercent,
      streakAtEnd: streakAt(habit, range.to, today),
    })),
    checkIns: checkInFacts(checkIns, range),
  };
}

function patterns(habits, checkIns, to) {
  const from = addDays(to, -(PATTERN_WINDOW_DAYS - 1));
  return computeCorrelations(habits, checkIns, from, to)
    .highlights.slice(0, MAX_PATTERNS)
    .map((h) => h.summary);
}

function risks(streakRisks) {
  return streakRisks
    .filter((r) => r.riskLevel === "high" || r.riskLevel === "medium")
    .slice(0, MAX_RISKS)
    .map((r) => ({ habit: r.title, risk: r.riskLevel }));
}

// --- Numbers for the UI ----------------------------------------------------

const NOT_LOGGED = "Not logged";
const formatPercent = (value) => (value === null ? "None due" : `${value}%`);
const formatHours = (value) => (value === null || value === undefined ? NOT_LOGGED : `${value} h`);

function dailyStats({ habits, checkIns, range }) {
  const { done, missed } = dayOutcome(habits, range.from);
  const due = done.length + missed.length;
  const checkIn = checkIns.find((c) => c.date === range.from);
  const mood = checkIn?.mood ?? null;
  return [
    { label: "Habits done", value: due === 0 ? "None due" : `${done.length} of ${due}` },
    { label: "Mood", value: mood === null ? NOT_LOGGED : `${mood}/5` },
    { label: "Sleep", value: formatHours(checkIn?.sleepHours) },
  ];
}

function bestDay(habits, { from, to }) {
  const rates = dailyCompletionRates(
    habits.filter((h) => h.frequency !== "weekly"),
    from,
    to
  );
  let best = null;
  for (const [day, rate] of rates) {
    if (rate > 0 && (best === null || rate > best.rate)) best = { day, rate };
  }
  return best ? dayName(best.day) : "None yet";
}

function weeklyStats({ habits, checkIns, range, today }) {
  return [
    { label: "Completion", value: formatPercent(totals(habits, range, today).completionPercent) },
    { label: "Best day", value: bestDay(habits, range) },
    { label: "Avg sleep", value: formatHours(checkInFacts(checkIns, range).averages.sleepHours) },
  ];
}

function monthlyStats({ habits, checkIns, range, today }) {
  const best = Math.max(
    0,
    ...habits
      .filter((h) => h.frequency !== "weekly")
      .map((h) => computeStreaks(periodsIn(h, range, today)).longestStreak)
  );
  const { daysLogged, daysInPeriod } = checkInFacts(checkIns, range);
  return [
    { label: "Completion", value: formatPercent(totals(habits, range, today).completionPercent) },
    { label: "Best streak", value: `${best} in a row` },
    { label: "Check-ins", value: `${daysLogged} of ${daysInPeriod}` },
  ];
}

const STATS = { daily: dailyStats, weekly: weeklyStats, monthly: monthlyStats };

// ---------------------------------------------------------------------------

/**
 * Whether there is anything to write about. A daily report also counts the
 * week before it: "you logged nothing yesterday" is still useful then.
 */
function hasActivity({ period, habits, checkIns, range }) {
  const window = period === "daily" ? { from: range.previous.from, to: range.to } : range;
  return (
    checkIns.some((c) => inRange(c.date, window)) ||
    habits.some((h) => [...h.completedDates].some((date) => inRange(date, window)))
  );
}

/**
 * @param {object} context
 * @param {"daily"|"weekly"|"monthly"} context.period
 * @param {object} context.range      see resolveReportRange
 * @param {string} context.today      the user's current logical date
 * @param {object[]} context.habits   see analyticsContext.loadHabitContext
 * @param {object[]} context.checkIns covering the range, its comparison and
 *        the pattern window
 * @param {object[]} context.streakRisks forecasts as of today, riskiest first
 * @returns {{facts: object, stats: {label: string, value: string}[]}}
 */
function buildReportFacts(context) {
  const { period, habits, checkIns, range, streakRisks } = context;
  return {
    facts: {
      period,
      ...(period === "daily" ? dailyFacts(context) : longerFacts(context)),
      patterns: patterns(habits, checkIns, range.to),
      habitsAtRiskNow: risks(streakRisks),
    },
    stats: STATS[period](context),
  };
}

module.exports = { PATTERN_WINDOW_DAYS, hasActivity, buildReportFacts };
