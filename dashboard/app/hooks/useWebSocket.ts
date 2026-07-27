"use client";

import { useEffect, useRef, useState } from "react";

interface WebSocketMessage {
    type: "session_update" | "focus_intervention";
    session?: {
        id: string;
        status: string;
        focusScore: number;
        productivityScore: number;
        violationCount: number;
        productiveMs: number;
        distractionMs: number;
        idleMs: number;
    };
    intervention?: {
        id: string;
        appName: string;
        action: string;
        reason: string | null;
    };
    enforcement?: string;
    message?: string;
}

export function useWebSocket(userId: string) {
    const [isConnected, setIsConnected] = useState(false);
    const [lastMessage, setLastMessage] = useState<WebSocketMessage | null>(null);
    const wsRef = useRef<WebSocket | null>(null);
    const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    useEffect(() => {
        if (!userId) return;

        const connect = () => {
            const wsUrl = `ws://localhost:4001?userId=${encodeURIComponent(userId)}`;
            const ws = new WebSocket(wsUrl);
            wsRef.current = ws;

            ws.onopen = () => {
                console.log("[WebSocket] Connected");
                setIsConnected(true);
                if (reconnectTimeoutRef.current) {
                    clearTimeout(reconnectTimeoutRef.current);
                    reconnectTimeoutRef.current = null;
                }
            };

            ws.onmessage = (event) => {
                try {
                    const message = JSON.parse(event.data) as WebSocketMessage;
                    setLastMessage(message);
                } catch (err) {
                    console.error("[WebSocket] Failed to parse message:", err);
                }
            };

            ws.onclose = () => {
                console.log("[WebSocket] Disconnected");
                setIsConnected(false);
                // Auto-reconnect after 3 seconds
                reconnectTimeoutRef.current = setTimeout(connect, 3000);
            };

            ws.onerror = (err) => {
                console.error("[WebSocket] Error:", err);
                ws.close();
            };
        };

        connect();

        return () => {
            if (reconnectTimeoutRef.current) {
                clearTimeout(reconnectTimeoutRef.current);
            }
            if (wsRef.current) {
                wsRef.current.close();
            }
        };
    }, [userId]);

    const sendActivity = (activity: any) => {
        if (wsRef.current?.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({
                type: "activity",
                ...activity
            }));
        }
    };

    return {
        isConnected,
        lastMessage,
        sendActivity,
        clearMessage: () => setLastMessage(null)
    };
}