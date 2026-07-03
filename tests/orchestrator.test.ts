import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { parseJsonFromOutput } from "@/lib/orchestrator";

const splitSchema = z.object({
  decision: z.enum(["split", "execute"]),
  reason: z.string(),
  acceptanceCriteria: z.string(),
  children: z.array(z.object({ title: z.string(), prd: z.string(), acceptanceCriteria: z.string() })),
});

test("parseJsonFromOutput extracts structured JSON from opencode event streams", () => {
  const output = [
    '{"type":"step_start","part":{"type":"step-start"}}',
    '{"type":"text","part":{"type":"text","text":" ```json\\n{\\"decision\\":\\"execute\\",\\"reason\\":\\"simple\\",\\"acceptanceCriteria\\":\\"ship it\\",\\"children\\":[]}\\n```"}}',
    '{"type":"step_finish","part":{"type":"step-finish"}}',
  ].join("\n");

  const parsed = parseJsonFromOutput(output, splitSchema);
  assert.deepEqual(parsed, {
    decision: "execute",
    reason: "simple",
    acceptanceCriteria: "ship it",
    children: [],
  });
});
