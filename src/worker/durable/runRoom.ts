import type { Env } from "../env";
import type { AgentEvent } from "../../shared/types";

interface Attachment {
  conversationId: string;
  subscriptions: string[];
}

/**
 * One Durable Object per conversation. Uses the WebSocket Hibernation API so idle
 * rooms do not burn duration, and replays missed events from D1 on demand.
 */
export class RunRoom implements DurableObject {
  private state: DurableObjectState;
  private env: Env;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/publish") {
      const event = (await request.json()) as AgentEvent;
      const payload = JSON.stringify({ kind: "event", event });
      for (const ws of this.state.getWebSockets()) {
        const att = ws.deserializeAttachment() as Attachment | null;
        if (!att) continue;
        if (att.subscriptions.length && !att.subscriptions.includes(event.run_id)) continue;
        try {
          ws.send(payload);
        } catch {
          // socket closed between enumeration and send; close handler cleans up
        }
      }
      return new Response(JSON.stringify({ delivered: true }), {
        headers: { "content-type": "application/json" },
      });
    }

    if (url.pathname === "/health") {
      return Response.json({ sockets: this.state.getWebSockets().length });
    }

    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const conversationId = url.searchParams.get("conversationId") ?? "";
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ conversationId, subscriptions: [] } satisfies Attachment);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let parsed: { type?: string; runId?: string; after?: number } = {};
    try {
      parsed = JSON.parse(message) as typeof parsed;
    } catch {
      return;
    }

    if (parsed.type === "subscribe" && parsed.runId) {
      const att = (ws.deserializeAttachment() as Attachment | null) ?? { conversationId: "", subscriptions: [] };
      if (!att.subscriptions.includes(parsed.runId)) att.subscriptions.push(parsed.runId);
      ws.serializeAttachment(att);

      const after = Number.isFinite(parsed.after) ? Number(parsed.after) : 0;
      const rows = await this.env.DB.prepare(
        `SELECT event_id, run_id, conversation_id, sequence_id, type, agent_id, task_id, payload, created_at
         FROM agent_events WHERE run_id = ? AND sequence_id > ? ORDER BY sequence_id ASC LIMIT 500`,
      )
        .bind(parsed.runId, after)
        .all<Record<string, unknown>>();

      for (const row of rows.results ?? []) {
        const event: AgentEvent = {
          event_id: String(row.event_id),
          sequence_id: Number(row.sequence_id),
          run_id: String(row.run_id),
          conversation_id: String(row.conversation_id),
          ts: String(row.created_at),
          agent_id: (row.agent_id as string) ?? null,
          task_id: (row.task_id as string) ?? null,
          type: row.type as AgentEvent["type"],
          payload: JSON.parse(String(row.payload ?? "{}")),
        };
        ws.send(JSON.stringify({ kind: "event", event, replay: true }));
      }
      ws.send(JSON.stringify({ kind: "subscribed", runId: parsed.runId, replayedFrom: after }));
      return;
    }

    if (parsed.type === "ping") {
      ws.send(JSON.stringify({ kind: "pong", ts: new Date().toISOString() }));
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  async webSocketError(_ws: WebSocket): Promise<void> {
    // No-op: hibernation API detaches the socket automatically.
  }
}
