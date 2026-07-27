import { WebSocketServer, WebSocket } from "ws";
import { evaluateDeepWorkActivity, getActiveDeepWorkSession } from "./services/deepWorkService";
import { createActivityFromTracker } from "./services/sessionService";

const wss = new WebSocketServer({ port: 4001 });

// Map userId -> Set of WebSocket connections
const userSockets = new Map<string, Set<WebSocket>>();

function getOrCreateUserSet(userId: string): Set<WebSocket> {
    if (!userSockets.has(userId)) {
        userSockets.set(userId, new Set());
    }
    return userSockets.get(userId)!;
}

function broadcastToUser(userId: string, message: any) {
    const sockets = getOrCreateUserSet(userId);
    const data = JSON.stringify(message);

    sockets.forEach((ws) => {
        if (ws.readyState === WebSocket.OPEN) {
            ws.send(data);
        }
    });
}

wss.on("connection", (ws, req) => {
    // Extract userId from query params: ws://localhost:4001?userId=xxx
    const url = new URL(req.url || "", "http://localhost");
    const userId = url.searchParams.get("userId");

    if (!userId) {
        ws.close(1008, "Missing userId");
        return;
    }

    console.log(`[WebSocket] User connected: ${userId}`);
    getOrCreateUserSet(userId).add(ws);

    ws.on("message", async (raw) => {
        try {
            const msg = JSON.parse(raw.toString());

            // Handle activity updates from desktop tracker
            if (msg.type === "activity") {
                const activity = await createActivityFromTracker({
                    userId,
                    app: msg.app,
                    title: msg.title,
                    iconUrl: msg.iconUrl || null,
                    domain: msg.domain || null,
                    url: msg.url || null,
                    startTime: new Date(msg.startTime),
                    endTime: new Date(msg.endTime),
                    duration: msg.duration,
                    type: msg.type || "active"
                });

                // Check if there was a focus intervention
                if (activity.focusIntervention) {
                    broadcastToUser(userId, {
                        type: "focus_intervention",
                        intervention: activity.focusIntervention.intervention,
                        enforcement: activity.focusIntervention.enforcement,
                        message: activity.focusIntervention.message
                    });
                }
            }
        } catch (err) {
            console.error("[WebSocket] Message handling error:", err);
        }
    });

    ws.on("close", () => {
        console.log(`[WebSocket] User disconnected: ${userId}`);
        getOrCreateUserSet(userId).delete(ws);
        if (getOrCreateUserSet(userId).size === 0) {
            userSockets.delete(userId);
        }
    });

    ws.on("error", (err) => {
        console.error("[WebSocket] Connection error:", err);
    });
});

/**
 * Call this function whenever a deep work session's state changes
 * to push real-time updates to the dashboard.
 */
export function notifySessionUpdate(userId: string, session: any) {
    broadcastToUser(userId, {
        type: "session_update",
        session: {
            id: session.id,
            status: session.status,
            focusScore: session.focusScore,
            productivityScore: session.productivityScore,
            violationCount: session.violationCount,
            productiveMs: session.productiveMs,
            distractionMs: session.distractionMs,
            idleMs: session.idleMs
        }
    });
}

export function notifyIntervention(userId: string, intervention: any, enforcement: string, message: string) {
    broadcastToUser(userId, {
        type: "focus_intervention",
        intervention,
        enforcement,
        message
    });
}

export { wss };