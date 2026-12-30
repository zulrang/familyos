# 0010 — Advisory agent output verification

Status: Accepted for prototype

## Decision

Expose `verify_agent_output` through the existing authenticated MCP server.
Use Jev via OpenRouter Decisions for two narrow semantic judgments over supplied
state: evidence support and request relevance. Keep validation, thresholds,
output release, review messages, permissions and writes in code.

Exact comparisons cannot adequately verify natural-language paraphrases: “spending
does not confirm delivery” and “spending proves delivery” share vocabulary but
have opposite meanings. This is the bounded semantic task requested for uc-12;
numeric checks and existing domain rules remain deterministic.

## Consequences

This prototype introduces an optional external dependency and sends the caller's
minimal evidence and draft to OpenRouter/TypeSafe. The server keeps no transcript
store. Credentials remain server-side. Missing configuration and service failures
withhold output and instruct the agent to involve a parent.

Only confident passing messages are released. Proposed actions always require
review. The result is advisory to the caller, not an enforced prerequisite for
existing writes, an authenticated claim about evidence, or an authorization token.
Changing write authorization would require a separate design with trusted state
and a concrete human-confirmation mechanism.

Policy and response validation are tested independently from the provider.
A synthetic live smoke test confirmed connectivity and conservative routing;
the thresholds still need representative evaluation before broader reliance.
See [usage and limits](../jev-verification.md). Removing this integration requires
no data migration and leaves existing MCP tools usable.
