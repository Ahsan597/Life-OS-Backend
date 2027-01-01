const { resolveReportRange } = require("../../src/services/ai/reportPeriods");
const { buildReportFacts, hasActivity } = require("../../src/services/ai/reportFacts");

const habit = (over) => ({
  id: "1",
  title: "Read",
  frequency: "daily",
  targetDays: null,
  start: "2026-11-01",
  completedDates: new Set(),
  ...over,
});
const checkIn = (date, over) => ({
  date,
  mood: 4,
  energy: 3,
  sleepHours: 7.5,
  stressLevel: 2,
  ...over,
});
const statsOf = (result) => Object.fromEntries(result.stats.map((s) => [s.label, s.value]));

function build(period, today, over) {
  return buildReportFacts({
    period,
    today,
    range: resolveReportRange(period, today),
    habits: [],
    checkIns: [],
    streakRisks: [],
    ...over,
  });
}

describe("resolveReportRange", () => {
  it("daily: yesterday against the 7 days before it", () => {
    expect(resolveReportRange("daily", "2027-01-01")).toEqual({
      from: "2026-12-31",
      to: "2026-12-31",
      previous: { from: "2026-12-24", to: "2026-12-30" },
    });
  });

  it.each(["2026-12-28", "2027-01-01", "2027-01-03"])(
    "weekly: the last finished Mon-Sun week, asked on %s",
    (today) => {
      expect(resolveReportRange("weekly", today)).toEqual({
        from: "2026-12-21",
        to: "2026-12-27",
        previous: { from: "2026-12-14", to: "2026-12-20" },
      });
    }
  );

  it("monthly: the last calendar month, across years and leap days", () => {
    expect(resolveReportRange("monthly", "2027-01-15")).toEqual({
      from: "2026-12-01",
      to: "2026-12-31",
      previous: { from: "2026-11-01", to: "2026-11-30" },
    });
    expect(resolveReportRange("monthly", "2028-03-31")).toMatchObject({
      from: "2028-02-01",
      to: "2028-02-29",
    });
  });
});

describe("buildReportFacts", () => {
  // 2026-12-31 is a Thursday.
  const today = "2027-01-01";

  it("daily: done, missed, streaks with units, and the check-in", () => {
    const result = build("daily", today, {
      habits: [
        habit({ completedDates: new Set(["2026-12-29", "2026-12-30", "2026-12-31"]) }),
        habit({ title: "Meditate" }),
        habit({ title: "Gym", frequency: "custom", targetDays: [1, 3, 5] }),
        habit({ title: "Call family", frequency: "weekly" }),
        habit({ title: "Created today", start: today }),
      ],
      checkIns: [checkIn("2026-12-31")],
    });

    expect(result.facts).toMatchObject({
      period: "daily",
      date: "2026-12-31",
      weekday: "Thursday",
      habitsDone: [{ habit: "Read", streak: "3 days" }],
      // Not due (Gym), no fixed day (Call family) and not created yet: not missed.
      habitsMissed: ["Meditate"],
      checkIn: { mood: 4, energy: 3, sleepHours: 7.5, stressLevel: 2 },
    });
    expect(statsOf(result)).toEqual({ "Habits done": "1 of 2", Mood: "4/5", Sleep: "7.5 h" });
  });

  it("daily: says when nothing was due or logged", () => {
    const result = build("daily", today);
    expect(result.facts.checkIn).toBeNull();
    expect(statsOf(result)).toEqual({
      "Habits done": "None due",
      Mood: "Not logged",
      Sleep: "Not logged",
    });
  });

  it("weekly: completion and averages against the week before", () => {
    const result = build("weekly", today, {
      habits: [
        habit({
          completedDates: new Set([
            "2026-12-15",
            "2026-12-22",
            "2026-12-23",
            "2026-12-24",
            // Outside the week: must not count.
            "2026-12-29",
          ]),
        }),
      ],
      checkIns: [
        checkIn("2026-12-16", { sleepHours: 5 }),
        checkIn("2026-12-22", { sleepHours: 7 }),
        checkIn("2026-12-23", { sleepHours: 8 }),
        checkIn("2026-12-24", { sleepHours: null }),
      ],
    });

    expect(result.facts).toMatchObject({
      overall: { scheduled: 7, completed: 3, completionPercent: 43 },
      previousPeriod: {
        completionPercent: 14,
        checkIns: { daysLogged: 1, averages: { sleepHours: 5 } },
      },
      habits: [{ habit: "Read", completionPercent: 43, previousCompletionPercent: 14 }],
      checkIns: { daysLogged: 3, daysInPeriod: 7, averages: { sleepHours: 7.5 } },
    });
    expect(statsOf(result)).toEqual({
      Completion: "43%",
      "Best day": "Tuesday",
      "Avg sleep": "7.5 h",
    });
  });

  it("monthly: best streak inside the month, and check-in days", () => {
    const result = build("monthly", today, {
      habits: [
        habit({
          completedDates: new Set(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-10"]),
        }),
      ],
      checkIns: [checkIn("2026-12-01"), checkIn("2026-11-30")],
    });
    expect(statsOf(result)).toEqual({
      Completion: "10%",
      "Best streak": "2 in a row",
      "Check-ins": "1 of 31",
    });
  });

  it("lists only real risks", () => {
    const risk = (title, riskLevel) => ({ title, riskLevel });
    const { facts } = build("daily", today, {
      streakRisks: [risk("Gym", "high"), risk("Read", "low"), risk("New", "insufficient_data")],
    });
    expect(facts.habitsAtRiskNow).toEqual([{ habit: "Gym", risk: "high" }]);
  });

  it("never includes ids or notes", () => {
    const { facts } = build("weekly", today, {
      habits: [habit({ id: "98765", description: "private-description" })],
      checkIns: [checkIn("2026-12-22", { note: "private-note" })],
    });
    expect(JSON.stringify(facts)).not.toMatch(/98765|private/);
  });
});

describe("hasActivity", () => {
  const today = "2027-01-01";
  const active = (period, dates, checkIns = []) =>
    hasActivity({
      period,
      range: resolveReportRange(period, today),
      habits: [habit({ completedDates: new Set(dates) })],
      checkIns,
    });

  it("daily also counts the week before; longer periods don't look back", () => {
    expect(active("daily", ["2026-12-25"])).toBe(true);
    expect(active("daily", ["2026-12-20"])).toBe(false);
    expect(active("weekly", ["2026-12-20"])).toBe(false);
    expect(active("weekly", ["2026-12-21"])).toBe(true);
  });

  it("counts check-ins, but not today's activity", () => {
    expect(active("monthly", [], [checkIn("2026-12-05")])).toBe(true);
    expect(active("daily", [today])).toBe(false);
  });
});
