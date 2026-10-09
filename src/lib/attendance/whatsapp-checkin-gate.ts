import type { AttendanceSettings } from './settings-types';

/** Keep the legacy interceptor intact while making attendance an explicit opt-in. */
export async function optionalWhatsappCheckIn<T>(
  loadSettings: () => Promise<Pick<AttendanceSettings, 'whatsappCheckInEnabled'>>,
  intercept: () => Promise<T>,
): Promise<T | null> {
  const settings = await loadSettings();
  if (settings.whatsappCheckInEnabled !== true) return null;
  return intercept();
}
