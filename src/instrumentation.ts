// Next.js runs register() once per server process, before any route handles a request.
export async function register() {
  // The import stays inside this block so the edge compile drops it (Node built-ins).
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Firestore read meter (diagnostics for the read bill). Kill-switch: READ_METER=off.
    // Diagnostics must never stop the server from starting.
    try {
      const { installReadMeter } = await import('./lib/server/read-meter');
      installReadMeter();
    } catch (error) {
      console.error('[read-meter] not installed', error);
    }
  }
}
