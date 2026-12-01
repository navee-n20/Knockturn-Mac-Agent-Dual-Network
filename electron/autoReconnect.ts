import { ipcMain } from 'electron';
import { mainWindow } from './main.js';
import {
  getActiveSupabaseUrl,
  isSupabaseEndpointReachable,
  selectSupabaseEndpoint,
} from './supabaseConnection.js';

let isOnline = true;
let monitorInterval: ReturnType<typeof setInterval> | null = null;
let checkInProgress = false;

export function setupAutoReconnect(onEndpointChange?: () => Promise<void> | void) {
  // Start a simple periodic connectivity check from the main process.
  // This avoids referencing `window` (not available in the main process).
  if (monitorInterval) return;

  const check = async () => {
    if (checkInProgress) return false;
    checkInProgress = true;

    try {
      const previousUrl = getActiveSupabaseUrl();
      const selectedUrl = await selectSupabaseEndpoint();
      process.env.SUPABASE_RUNTIME_URL = selectedUrl;

      if (selectedUrl !== previousUrl) {
        console.log('[Reconnect] Supabase endpoint changed; reconnecting background services.');
        try {
          let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;
          try {
            await Promise.race([
              Promise.resolve(onEndpointChange?.()),
              new Promise<void>((_, reject) => {
                reconnectTimeout = setTimeout(() => reject(new Error('reconnect timeout')), 7000);
              }),
            ]);
          } finally {
            if (reconnectTimeout) clearTimeout(reconnectTimeout);
          }
        } catch {
          console.error('[Reconnect] A background service could not reconnect to the selected endpoint.');
        }

        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL()) {
          mainWindow.webContents.reload();
        }
      }

      const reachable = await isSupabaseEndpointReachable(selectedUrl, 3000);
      if (reachable && !isOnline) {
        isOnline = true;
        console.log('[Reconnect] Supabase connection restored.');
        mainWindow?.webContents.send('connection-restored');
      } else if (!reachable && isOnline) {
        isOnline = false;
        console.log('[Reconnect] Supabase connection unavailable.');
        mainWindow?.webContents.send('connection-lost');
      }
      return reachable;
    } catch {
      if (isOnline) {
        isOnline = false;
        console.log('[Reconnect] Supabase connection unavailable.');
        mainWindow?.webContents.send('connection-lost');
      }
      return false;
    } finally {
      checkInProgress = false;
    }
  };

  // Initial check
  void check();

  monitorInterval = setInterval(() => {
    void check();
  }, 5000);

  // IPC handler for connection retry
  ipcMain.handle('retry-connection', async () => {
    if (mainWindow) {
      await mainWindow.webContents.reload();
    }
    return true;
  });
}

export function getConnectionStatus() {
  return isOnline;
}

export function clearReconnectIntervals() {
  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
  }
}
