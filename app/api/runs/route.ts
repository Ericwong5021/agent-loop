import { NextResponse } from "next/server";
import { z } from "zod";
import { orchestrator } from "@/lib/orchestrator";

export const runtime = "nodejs";

const bodySchema = z.object({
  projectId: z.string().min(1).optional(),
  repoPath: z.string().min(1).optional(),
  prd: z.string().min(10).optional(),
  maxConcurrency: z.number().int().min(1).max(8).optional(),
  maxDepth: z.number().int().min(1).max(12).optional(),
  maxTasks: z.number().int().min(1).max(200).optional(),
});

export async function GET() {
  const runs = orchestrator.listRuns().map((run) => orchestrator.getRunView(run.id) ?? run);
  return NextResponse.json({ runs });
}

export async function POST(request: Request) {
  const body = bodySchema.parse(await request.json());
  if (!body.projectId && !body.repoPath) {
    return NextResponse.json({ error: "projectId or repoPath is required" }, { status: 400 });
  }
  const run = await orchestrator.startRun(body);
  return NextResponse.json({ run });
}
