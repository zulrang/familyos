import { afterEach, expect, test, vi } from "vitest";
import {
  decideVerification,
  verificationAnswers,
  verificationInput,
} from "./verification";
import { verifyAgentOutput } from "./verification-server";

const input = verificationInput.parse({
  request: "What does a Reward Spend record?",
  candidate: "It records spending Stars, not delivery.",
  evidence: ["A Reward Spend deducts Stars; it does not confirm delivery."],
  purpose: "message",
});
function answers(
  selected: "pass" | "fail" | "unknown" = "pass",
  confidence = 1,
) {
  const answer = {
    type: "choice",
    choice: selected,
    confidence,
    probabilities: {
      pass: Number(selected === "pass"),
      fail: Number(selected === "fail"),
      unknown: Number(selected === "unknown"),
    },
  };
  return verificationAnswers.parse({ grounding: answer, relevance: answer });
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("only confident supported messages release the original draft", () => {
  expect(decideVerification(input, answers())).toMatchObject({
    status: "accepted",
    output: input.candidate,
  });
  expect(decideVerification(input, answers("fail"))).toMatchObject({
    status: "rejected",
    output: null,
  });
  for (const judgment of [
    answers("pass", 0.899),
    answers("unknown"),
    answers("fail", 0.4),
  ]) {
    expect(decideVerification(input, judgment)).toMatchObject({
      status: "needs_review",
      reason: "uncertain",
      output: null,
    });
  }
  expect(decideVerification(input, answers("pass", 0.9)).status).toBe(
    "accepted",
  );
  expect(
    decideVerification({ ...input, purpose: "action" }, answers()),
  ).toMatchObject({ status: "needs_review", reason: "action", output: null });
  expect(
    decideVerification(input, {
      ...answers(),
      relevance: answers("fail").relevance,
    }).status,
  ).toBe("rejected");
});

test("input bounds and typed distributions fail at the boundary", () => {
  for (const value of [
    { ...input, candidate: " " },
    { ...input, candidate: "x".repeat(8001) },
    { ...input, purpose: "irreversible" },
    { ...input, secret: "no" },
  ]) {
    expect(verificationInput.safeParse(value).success).toBe(false);
  }
  for (const value of [
    { ...answers().grounding, choice: "generated text" },
    { ...answers().grounding, confidence: 2 },
    {
      ...answers().grounding,
      probabilities: { pass: 0.2, fail: 0.8, unknown: 0 },
    },
    { ...answers().grounding, probabilities: { pass: 1, fail: 1, unknown: 0 } },
    { type: "noul", noul: 1 },
  ]) {
    expect(
      verificationAnswers.safeParse({ ...answers(), grounding: value }).success,
    ).toBe(false);
  }
});

test("missing evidence or credentials require review without sending data", async () => {
  const fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubEnv("OPENROUTER_API_KEY", "");
  expect(await verifyAgentOutput(input)).toMatchObject({
    reason: "unavailable",
    output: null,
  });
  vi.stubEnv("OPENROUTER_API_KEY", "test-key");
  expect(await verifyAgentOutput({ ...input, evidence: [] })).toMatchObject({
    reason: "missing_evidence",
    output: null,
  });
  expect(fetchSpy).not.toHaveBeenCalled();
});

test("the server uses the Decisions wire contract and strips provider extras", async () => {
  vi.stubEnv("OPENROUTER_API_KEY", "test-key");
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("https://openrouter.ai/api/alpha/decisions");
    expect(init).toMatchObject({
      method: "POST",
      cache: "no-store",
      redirect: "error",
      headers: { Authorization: "Bearer test-key" },
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model: "typesafe/jev-1.13",
      state: input,
      questions: {
        grounding: { type: "choice" },
        relevance: { type: "choice" },
      },
    });
    expect(body).not.toHaveProperty("messages");
    return Response.json({
      answers: answers(),
      generatedText: "DO NOT RETURN",
    });
  });
  const result = await verifyAgentOutput(input);
  expect(result).toMatchObject({ status: "accepted", output: input.candidate });
  expect(JSON.stringify(result)).not.toContain("DO NOT RETURN");
});

test.each([
  "http",
  "malformed",
  "missing",
  "timeout",
])("%s provider failure withholds output without logging payloads", async (failure) => {
  vi.stubEnv("OPENROUTER_API_KEY", "test-key");
  const logs = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async () => {
    if (failure === "timeout") throw new Error("private payload test-key");
    if (failure === "http")
      return new Response("private payload test-key", { status: 429 });
    if (failure === "malformed")
      return new Response("private payload test-key");
    return Response.json({ answers: { grounding: answers().grounding } });
  });
  expect(await verifyAgentOutput(input)).toMatchObject({
    status: "needs_review",
    reason: "unavailable",
    output: null,
    answers: null,
  });
  expect(JSON.stringify(logs.mock.calls)).not.toContain("test-key");
});
