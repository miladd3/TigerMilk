The `claude` CLI's stream-json output reports plan usage itself (`rate_limit_event` with utilization and reset time), so reserve_for_review needs no estimate for claude.

# claude CLI stream-json (observed 2026-12-05, claude 2.1.333)

Command used: `claude -p --output-format stream-json --verbose --model haiku --tools "" --setting-sources "" --strict-mcp-config --no-session-persistence`.
`--verbose` is required for stream-json in print mode.

Events, one JSON object per line:

1. `{"type":"system","subtype":"init","session_id":…}` — the session id arrives first, so Tigermilk stores it before the run finishes. A crash mid-run can still `--resume` it.
2. `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796523000,"rateLimitType":"five_hour","unifiedWindows":{"five_hour":{"utilization":0.04,"resetsAt":…},"seven_day":{"utilization":0.02,…}}}}`
   - `utilization` is 0..1 per window; `resetsAt` is epoch **seconds**. Tigermilk uses the max over windows as "plan usage".
   - When the limit is hit, `status` is `"rejected"` (the fake CLI emits that; the real rejected shape was not observed, so the error text is also checked).
3. `{"type":"assistant","message":{"content":[{"type":"text"|"tool_use",…}]}}` — logged to the run.
4. `{"type":"result","is_error":false,"result":"…","structured_output":…,"session_id":…,"usage":{…},"total_cost_usd":0.0008}` — `structured_output` is present when `--json-schema` was given.

`total_cost_usd` is reported even on a plan login; Tigermilk only counts it toward the monthly cap for runs made with an API key.

Since claude 2.1.277 a resumed session's `total_cost_usd` already includes its earlier calls, so discussions show the latest value and never add them up (docs: agent-sdk/cost-tracking). `usage` is per call. Context use: the last main `assistant` message's input + cache tokens, over `modelUsage[model].contextWindow` in the result.

Model list (observed 2026-12-22, claude 2.1.356): start `claude -p --input-format stream-json --output-format stream-json --verbose` and write `{"type":"control_request","request_id":"1","request":{"subtype":"initialize"}}`. The `control_response` holds `models[]` with `value` (opus), `resolvedModel` (claude-opus-5-6) and `supportedEffortLevels`. It takes 0.3 s, sends no prompt, and works signed out. The Agent SDK gets its `supportedModels()` the same way.

Limit messages seen in the wild (handled by `server/agents/limits.ts`): `Claude AI usage limit reached|<epoch seconds>`, `You've hit your limit · resets 2pm`, plus relative forms like "try again in 45 minutes".
