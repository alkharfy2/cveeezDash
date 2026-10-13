// Next.js runs register() once per server process, before any route handles a request.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // Firestore read meter (diagnostics for the read bill). Kill-switch: READ_METER=off.
  // Diagnostics must never stop the server from starting.
  try {
    const { installReadMeter } = await import('./lib/server/read-meter');
    installReadMeter();
  } catch (error) {
    console.error('[read-meter] not installed', error);
  }
}
