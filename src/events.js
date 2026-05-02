// In-process SSE pub/sub. Subscribers are HTTP responses kept open with
// content-type: text/event-stream. Each call to broadcast() writes a frame
// to every connected client.
//
// This is single-process by design - good enough for the existing single
// long-running server and Vercel serverless cold-start. Multi-instance
// fanout would need Redis pub/sub.

const subscribers = new Set();
let heartbeatTimer = null;

function startHeartbeat() {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    for (const res of subscribers) {
      try { res.write(": ping\n\n"); } catch { /* will be cleaned up on next write */ }
    }
  }, 25_000);
  if (heartbeatTimer.unref) heartbeatTimer.unref();
}

function stopHeartbeat() {
  if (subscribers.size === 0 && heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function attach(res, req) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache, no-transform",
    "connection": "keep-alive",
    "x-accel-buffering": "no" // disable nginx buffering when fronted by it
  });
  res.write("retry: 5000\n\n"); // tell EventSource to reconnect after 5s on drop
  subscribers.add(res);
  startHeartbeat();
  const cleanup = () => {
    subscribers.delete(res);
    stopHeartbeat();
  };
  req.on("close", cleanup);
  req.on("error", cleanup);
}

function broadcast(eventName, payload) {
  if (subscribers.size === 0) return;
  const data = JSON.stringify({ event: eventName, occurredAt: new Date().toISOString(), payload });
  const frame = `event: ${eventName}\ndata: ${data}\n\n`;
  for (const res of subscribers) {
    try { res.write(frame); } catch {
      subscribers.delete(res);
    }
  }
}

function subscriberCount() {
  return subscribers.size;
}

module.exports = { attach, broadcast, subscriberCount };
