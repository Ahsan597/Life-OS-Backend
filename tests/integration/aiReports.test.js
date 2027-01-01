const request = require("supertest");
const app = require("../../src/app");
const env = require("../../src/config/env");
const prisma = require("../../src/config/prisma");
const fakeProvider = require("../../src/services/ai/providers/fake.provider");
const AiProviderError = require("../../src/services/ai/AiProviderError");
const { resolveReportRange } = require("../../src/services/ai/reportPeriods");
const { getTodayForUser, addDays } = require("../../src/utils/dateUtils");

const EMAIL_DOMAIN = "@ai-test.lifeos.local";
const TIMEZONE = "Asia/Karachi";

async function cleanup() {
  await prisma.user.deleteMany({ where: { email: { endsWith: EMAIL_DOMAIN } } });
}

describe("AI reports API", () => {
  let auth;
  let generate;
  let userCount = 0;
  const today = () => getTodayForUser(TIMEZONE);
  const overview = (token = auth) =>
    request(app).get("/api/v1/ai/reports").set("Authorization", token);
  const ask = (period, body, token = auth) =>
    request(app).post(`/api/v1/ai/reports/${period}`).set("Authorization", token).send(body);
  const setEnabled = (aiReportsEnabled, token = auth) =>
    request(app)
      .patch("/api/v1/users/me")
      .set("Authorization", token)
      .send({ preferences: { aiReportsEnabled } });

  async function register() {
    userCount += 1;
    const res = await request(app)
      .post("/api/v1/auth/register")
      .send({
        email: `user${userCount}${EMAIL_DOMAIN}`,
        password: "correct-horse-battery",
        name: "Secretname",
        timezone: TIMEZONE,
      });
    return `Bearer ${res.body.accessToken}`;
  }

  beforeAll(cleanup);

  // A fresh opted-in user with one habit done and one check-in yesterday.
  beforeEach(async () => {
    generate = jest.spyOn(fakeProvider, "generate");
    auth = await register();
    await setEnabled(true);
    const habit = await request(app)
      .post("/api/v1/habits")
      .set("Authorization", auth)
      .send({ title: "Floss" });
    await request(app)
      .post(`/api/v1/habits/${habit.body.habit.id}/logs`)
      .set("Authorization", auth)
      .send({ date: addDays(today(), -1) });
    await request(app)
      .post("/api/v1/checkins")
      .set("Authorization", auth)
      .send({ date: addDays(today(), -1), mood: 4, sleepHours: 7.5, note: "secret-note" });
  });

  afterEach(() => generate.mockRestore());

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it("requires authentication", async () => {
    expect((await request(app).get("/api/v1/ai/reports")).status).toBe(401);
    expect((await request(app).post("/api/v1/ai/reports/daily")).status).toBe(401);
  });

  it("is off until the user opts in, and sends nothing before that", async () => {
    await setEnabled(false);
    expect((await overview()).body).toEqual({
      available: true,
      enabled: false,
      reports: { daily: null, weekly: null, monthly: null },
    });
    expect((await ask("daily")).status).toBe(403);
    expect(generate).not.toHaveBeenCalled();
  });

  it("creates a report, then serves the saved one without calling the AI again", async () => {
    const created = await ask("daily");
    expect(created.status).toBe(201);
    expect(created.body.report).toEqual({
      id: expect.any(String),
      period: "daily",
      from: addDays(today(), -1),
      to: addDays(today(), -1),
      headline: expect.any(String),
      summary: expect.any(String),
      stats: [
        { label: "Habits done", value: "1 of 1" },
        { label: "Mood", value: "4/5" },
        { label: "Sleep", value: "7.5 h" },
      ],
      suggestions: [
        { id: "1", title: expect.any(String), detail: expect.any(String) },
        { id: "2", title: expect.any(String), detail: expect.any(String) },
      ],
      isSample: true,
      generatedAt: expect.any(String),
    });

    const again = await ask("daily", {});
    expect(again.status).toBe(200);
    expect(again.body).toEqual(created.body);
    expect((await overview()).body.reports).toEqual({
      daily: created.body.report,
      weekly: null,
      monthly: null,
    });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it.each(["weekly", "monthly"])("creates a %s report for the last finished period", async (p) => {
    const { from, to } = resolveReportRange(p, today());
    await request(app)
      .post("/api/v1/checkins")
      .set("Authorization", auth)
      .send({ date: from, mood: 3 });

    const res = await ask(p);
    expect(res.status).toBe(201);
    expect(res.body.report).toMatchObject({ period: p, from, to });
    expect(res.body.report.stats).toHaveLength(3);
  });

  it("regenerates on request, replacing the saved report", async () => {
    await ask("daily");
    expect((await ask("daily", { regenerate: true })).status).toBe(201);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("shares one AI call between simultaneous clicks", async () => {
    const results = await Promise.all([ask("daily"), ask("daily"), ask("daily")]);
    expect(results.every((r) => r.status < 300)).toBe(true);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("sends habit facts to the AI, but no name, email or notes", async () => {
    await ask("daily");
    const sent = JSON.stringify(generate.mock.calls[0][0]);
    expect(sent).toContain("Floss");
    expect(sent).not.toMatch(/Secretname|lifeos\.local|secret-note/);
  });

  it("doesn't call the AI when nothing was logged", async () => {
    const empty = await register();
    await setEnabled(true, empty);
    const res = await ask("daily", {}, empty);
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/Nothing was logged/);
    expect(generate).not.toHaveBeenCalled();
  });

  it("retries once when the reply has the wrong shape", async () => {
    generate.mockResolvedValueOnce({ content: { headline: "" }, model: "fake" });
    expect((await ask("daily")).status).toBe(201);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it("gives up after two bad replies and saves nothing", async () => {
    generate.mockResolvedValue({ content: {}, model: "fake" });
    expect((await ask("daily")).status).toBe(502);
    expect(generate).toHaveBeenCalledTimes(2);
    expect((await overview()).body.reports.daily).toBeNull();
  });

  it("passes on rate limits and outages without retrying", async () => {
    generate.mockRejectedValueOnce(
      new AiProviderError("rate_limited", "x", { retryAfterSeconds: 42 })
    );
    const limited = await ask("daily");
    expect(limited.status).toBe(429);
    expect(limited.headers["retry-after"]).toBe("42");

    generate.mockRejectedValueOnce(new AiProviderError("unavailable", "x"));
    expect((await ask("daily")).status).toBe(503);
    expect(generate).toHaveBeenCalledTimes(2);

    // The failure wasn't remembered: the next click works.
    expect((await ask("daily")).status).toBe(201);
  });

  it("never shows one user's reports to another", async () => {
    await ask("daily");
    expect((await overview(await register())).body.reports.daily).toBeNull();
  });

  it("validates the period and body", async () => {
    expect((await ask("yearly")).status).toBe(400);
    expect((await ask("daily", { regenerate: "yes" })).status).toBe(400);
  });

  describe("with another AI_PROVIDER", () => {
    const original = env.ai.provider;
    afterEach(() => {
      env.ai.provider = original;
    });

    it("reports itself as unavailable when AI is off", async () => {
      env.ai.provider = "none";
      expect((await overview()).body.available).toBe(false);
      expect((await ask("daily")).status).toBe(503);
    });

    it("stops showing placeholder reports once a real provider is set", async () => {
      await ask("daily");
      env.ai.provider = "groq";
      expect((await overview()).body.reports.daily).toBeNull();
    });
  });
});
