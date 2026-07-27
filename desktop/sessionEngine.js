const { app, Notification, BrowserWindow } = require("electron");

let currentSession = null;

const MIN_SESSION_DURATION = 2000;
const USER_ID = "7007b337-6f7b-4d6a-86f9-dc4da4ed48c4";
const WS_URL = "ws://localhost:4001";
const HTTP_URL = "http://localhost:4000/activity/session";

let ws = null;
let wsConnected = false;
let activityQueue = [];

function now() {
  return Date.now();
}

/* ---------------- WEBSOCKET CONNECTION ---------------- */

function connectWebSocket() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    ws = new WebSocket(`${WS_URL}?userId=${USER_ID}`);

    ws.onopen = () => {
      console.log("[Samaritan] WebSocket connected.");
      wsConnected = true;
      // Flush queued activities
      activityQueue.forEach(msg => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(msg));
        }
      });
      activityQueue = [];
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "focus_intervention") {
          handleIntervention(data.intervention, data.enforcement, data.message);
        }
      } catch (err) {
        console.error("[Samaritan] Failed to parse WS message:", err);
      }
    };

    ws.onclose = () => {
      console.log("[Samaritan] WebSocket disconnected. Reconnecting in 3s...");
      wsConnected = false;
      setTimeout(connectWebSocket, 3000);
    };

    ws.onerror = (err) => {
      console.error("[Samaritan] WebSocket error:", err);
    };
  } catch (err) {
    console.error("[Samaritan] Failed to connect WebSocket:", err);
    setTimeout(connectWebSocket, 3000);
  }
}

/* ---------------- SEND TO BACKEND ---------------- */

async function sendSessionToBackend(session) {
  const payload = {
    type: "activity",
    app: session.app,
    title: session.title,
    iconUrl: session.icon || null,
    url: session.url || null,
    domain: session.domain || null,
    startTime: new Date(session.startTime).toISOString(),
    endTime: new Date(session.endTime).toISOString(),
    duration: session.duration,
    type: session.type
  };

  // Try WebSocket first (real-time, low latency)
  if (wsConnected && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
    console.log("[Samaritan] Sent via WebSocket.");
    return;
  }

  // Queue for later if WebSocket not ready
  if (!wsConnected) {
    activityQueue.push(payload);
    connectWebSocket();
  }

  // Fallback to HTTP
  try {
    const response = await fetch(HTTP_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });

    const text = await response.text();

    if (!response.ok) {
      console.error(
        "[Samaritan] Backend rejected the observation.",
        "\n  Status:", response.status,
        "\n  Response:", text
      );
      return;
    }

    console.log("[Samaritan] Transmission acknowledged by backend.");

    try {
      const data = JSON.parse(text);
      const focusIntervention = data?.focusIntervention;

      if (focusIntervention) {
        const appName =
          focusIntervention.intervention?.appName || session.app;

        handleIntervention(focusIntervention, appName);
      }
    } catch {
      // Backend returned a valid acknowledgement without JSON intervention data.
    }

  } catch (err) {
    console.error(
      "[Samaritan] Transmission failed.",
      "\n  Error:", err.message
    );
  }
}

/* ---------- INTERVENTION HANDLER ---------- */

function handleIntervention(focusIntervention, appName) {
  const { intervention, enforcement, message } = focusIntervention;
  const action = intervention?.action || enforcement || "observe";

  if (action === "blocked" || action === "block") {
    if (Notification.isSupported()) {
      new Notification({
        title: "🚫 Focus Blocked",
        body: `${appName} is blocked during deep work.\n${message}`,
        urgency: "critical"
      }).show();
    }

    blockDistractingWindow(appName);

  } else if (action === "warned" || action === "warn") {
    if (Notification.isSupported()) {
      new Notification({
        title: "⚠️ Focus Warning",
        body: `${appName} is outside your focus protocol.\n${message}`,
        urgency: "normal"
      }).show();
    }

  } else if (action === "observed" || action === "observe") {
    console.log("[Samaritan] Observation logged (no enforcement):", message);

  } else if (action === "reason_required") {
    if (Notification.isSupported()) {
      new Notification({
        title: "📝 Justification Required",
        body: `${appName} requires a reason to continue.\n${message}`,
        urgency: "normal"
      }).show();
    }
  }
}

const { shell } = require("electron");

function blockDistractingWindow(appName) {
  console.log(`[Samaritan] Attempting to block ${appName}...`);

  const win = BrowserWindow.getAllWindows()[0];
  if (win) {
    win.webContents.send("focus-blocked", {
      appName,
      message: "This app is blocked during your deep work session."
    });
  }
}

/* ---------------- CLOSE SESSION ---------------- */

async function closeSession(reason = "active", endTimeOverride = null) {
  if (!currentSession) {
    console.log("[Samaritan] No active observation to close.");
    return;
  }

  const endTime = endTimeOverride
    ? new Date(endTimeOverride).getTime()
    : now();

  currentSession.endTime = Math.max(endTime, currentSession.startTime);

  const duration =
    currentSession.endTime - currentSession.startTime;

  if (duration < MIN_SESSION_DURATION) {
    currentSession = null;
    return;
  }

  currentSession.duration = duration;

  await sendSessionToBackend(currentSession);

  currentSession = null;
}

/* ---------------- EVENT HANDLER ---------------- */

async function handleEvent(event) {
  const eventStartTime = event.startTime
    ? new Date(event.startTime).getTime()
    : now();

  if (!currentSession) {
    startNewSession(event);
    return;
  }

  const isSameContext =
    currentSession.app === event.app &&
    currentSession.title === event.title &&
    currentSession.type === (event.type || "active");

  if (!isSameContext) {
    await closeSession("switch", eventStartTime);
    startNewSession(event);
  } else {
    currentSession.endTime = now();
  }
}

/* ---------------- START SESSION ---------------- */

function startNewSession(event) {
  const startTime = event.startTime
    ? new Date(event.startTime).getTime()
    : now();
  currentSession = {
    startTime,
    endTime: startTime,
    app: event.app,
    title: event.title,
    icon: event.icon || null,
    url: event.url || null,
    domain: event.domain || null,
    type: event.type || "active"
  };
  console.log(
    "[Samaritan] New observation initiated.",
    "\n  App:", event.app,
    "\n  Title:", event.title,
    "\n  Timestamp:", new Date(currentSession.startTime).toISOString()
  );
}

/* ---------------- SHUTDOWN HANDLER ---------------- */

app.on("before-quit", async () => {
  console.log("[Samaritan] Shutdown sequence initiated.");

  await closeSession("shutdown");

  console.log("[Samaritan] All observations archived.");
});

/* ---------------- CRASH PROTECTION ---------------- */

process.on("uncaughtException", (err) => {
  console.error("[Samaritan] Uncaught exception detected.");
  console.error("Details:", err);
});

process.on("unhandledRejection", (err) => {
  console.error("[Samaritan] Unhandled rejection detected.");
  console.error("Details:", err);
});

/* ---------------- INITIALIZATION ---------------- */

function initializeTracker() {
  console.log("[Samaritan] Connecting to backend...");
  connectWebSocket();
}

module.exports = {
  handleEvent,
  closeSession,
  initializeTracker
};