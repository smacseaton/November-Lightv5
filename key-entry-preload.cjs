/**
 * Preload for the NLight key-entry window (key-entry.html).
 *
 * Bridges the key submission to the main process over IPC while keeping
 * contextIsolation intact. The main process verifies the key against LiteLLM
 * and stores it via safeStorage on success.
 *
 * CommonJS on purpose: sandboxed preload scripts cannot use ESM.
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("nlightKey", {
  /**
   * Submit a license key for verification.
   * Returns { success: boolean, error?: string }.
   * On success, the main process stores the key and proceeds to launch.
   */
  submitKey: (key) => ipcRenderer.invoke("nlight:submit-key", key),
});
