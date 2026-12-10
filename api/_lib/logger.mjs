/**
 * Lightweight structured JSON logger for Vercel serverless modules.
 * Suppresses noisy expected warnings during `npm test` / `NODE_ENV=test` unless `SIGNALDESK_DEBUG_LOGS=1`.
 */
function shouldSuppress(level) {
  if (process.env.SIGNALDESK_DEBUG_LOGS === "1") return false;
  if (level === "error") return process.env.SIGNALDESK_QUIET_TEST_LOGS === "1";
  return process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT);
}

function emit(level, event, details = {}) {
  if (shouldSuppress(level)) return;
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...details,
  };
  const line = JSON.stringify(entry);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

export function logWarn(event, errOrMsg, meta = {}) {
  const error = errOrMsg instanceof Error ? errOrMsg.message : errOrMsg ? String(errOrMsg) : undefined;
  emit("warn", event, { ...(error ? { error } : {}), ...meta });
}

export function logError(event, errOrMsg, meta = {}) {
  const error = errOrMsg instanceof Error ? errOrMsg.message : errOrMsg ? String(errOrMsg) : undefined;
  emit("error", event, { ...(error ? { error } : {}), ...meta });
}
