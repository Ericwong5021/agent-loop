import { listEventsAfter } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const encoder = new TextEncoder();
  const url = new URL(request.url);
  let lastEventId = Number(url.searchParams.get("lastEventId") ?? "0");
  let interval: ReturnType<typeof setInterval> | undefined;
  let lastPingAt = 0;

  const stream = new ReadableStream({
    start(controller) {
      const send = (data: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      };

      interval = setInterval(() => {
        const events = listEventsAfter(id, lastEventId);
        for (const event of events) {
          lastEventId = event.id;
          send(event);
        }
        if (Date.now() - lastPingAt >= 15000) {
          lastPingAt = Date.now();
          send({ runId: id, kind: "ping", message: "keepalive", createdAt: new Date().toISOString(), lastEventId });
        }
      }, 1000);

      send({ kind: "connected", runId: id, lastEventId });
    },
    cancel() {
      if (interval) clearInterval(interval);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
