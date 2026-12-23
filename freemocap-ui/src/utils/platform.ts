/** Whether the app runs on macOS. The server runs on the same computer. */
export const IS_MAC = typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac');
