const groq = require("../../src/services/ai/providers/groq.provider");

const reply = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const completion = (content) => ({
  model: "openai/gpt-oss-120b",
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 300, completion_tokens: 200 },
});
const request = { instructions: "Be kind", input: { period: "daily" }, schema: { type: "object" } };

describe("groq provider", () => {
  let fetchMock;
  beforeEach(() => {
    fetchMock = jest.spyOn(global, "fetch");
  });
  afterEach(() => fetchMock.mockRestore());

  it("asks for schema-constrained JSON and parses the reply", async () => {
    fetchMock.mockResolvedValue(reply(200, completion('{"headline":"Hi"}')));

    await expect(groq.generate(request)).resolves.toEqual({
      content: { headline: "Hi" },
      model: "openai/gpt-oss-120b",
      inputTokens: 300,
      outputTokens: 200,
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages).toEqual([
      { role: "system", content: "Be kind" },
      { role: "user", content: '{"period":"daily"}' },
    ]);
    expect(body.response_format.json_schema).toMatchObject({
      strict: true,
      schema: request.schema,
    });
  });

  it("reports a rate limit with its wait time", async () => {
    fetchMock.mockResolvedValue(reply(429, {}, { "retry-after": "12.4" }));
    await expect(groq.generate(request)).rejects.toMatchObject({
      kind: "rate_limited",
      retryAfterSeconds: 13,
    });
  });

  it.each([
    ["a bad key", () => reply(401, { error: { code: "invalid_api_key" } }), "unavailable"],
    ["an outage", () => reply(503, {}), "unavailable"],
    [
      "a reply that missed the schema",
      () => reply(400, { error: { code: "json_validate_failed" } }),
      "invalid_output",
    ],
    ["broken JSON", () => reply(200, completion('{"headline":')), "invalid_output"],
    ["an empty reply", () => reply(200, { choices: [] }), "invalid_output"],
  ])("classifies %s", async (_, response, kind) => {
    fetchMock.mockResolvedValue(response());
    await expect(groq.generate(request)).rejects.toMatchObject({ kind });
  });

  it("treats network errors and timeouts as unavailable", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(groq.generate(request)).rejects.toMatchObject({ kind: "unavailable" });
  });
});
