import { NextResponse } from "next/server";
import { orchestrator } from "@/lib/orchestrator";

export const runtime = "nodejs";

export async function POST(_: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  orchestrator.resumeRun(id);
  return NextResponse.json({ ok: true });
}
