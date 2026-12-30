import "server-only";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { toolResult } from "./tools";
import {
  decideVerification,
  reviewRequired,
  type VerificationResult,
  verificationAnswers,
  verificationInput,
  verificationQuestions,
} from "./verification";

const responseSchema = z.object({ answers: verificationAnswers });

export async function verifyAgentOutput(
  raw: unknown,
): Promise<VerificationResult> {
  const input = verificationInput.parse(raw);
  if (!input.evidence.length) return reviewRequired("missing_evidence");
  const key = process.env.OPENROUTER_API_KEY;
  if (!key?.trim()) return reviewRequired("unavailable");
  try {
    const response = await fetch("https://openrouter.ai/api/alpha/decisions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "typesafe/jev-1.13",
        state: input,
        questions: verificationQuestions,
      }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      // Never log provider bodies: they may echo household data or credentials.
      console.error(
        "Agent verification provider HTTP failure",
        response.status,
      );
      return reviewRequired("unavailable");
    }
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) {
      console.error("Agent verification received invalid typed answers");
      return reviewRequired("unavailable");
    }
    return decideVerification(input, parsed.data.answers);
  } catch {
    // Exception messages can contain provider payloads; log only a fixed category.
    console.error("Agent verification network, timeout, or JSON failure");
    return reviewRequired("unavailable");
  }
}

export function registerVerificationTool(server: McpServer) {
  server.registerTool(
    "verify_agent_output",
    {
      description:
        "Check an LLM draft against a minimal request and source evidence. Sends supplied fields to OpenRouter/TypeSafe. Do not include secrets or full transcripts. Only share output when status is accepted. For needs_review, ask a parent and stop; for rejected, revise and recheck. This is advisory verification, never authorization for a write. Evidence is caller-supplied and is not independently authenticated.",
      inputSchema: verificationInput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    (input) => toolResult(() => verifyAgentOutput(input)),
  );
}
