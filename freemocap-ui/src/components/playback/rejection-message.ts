/**
 * The text to show for a rejected request: an `Error`'s message, or the `message` of the plain object that Redux
 * Toolkit's `unwrap()` rejects with (a `SerializedError`), or `fallback` when neither has one.
 */
export function rejectionMessage(reason: unknown, fallback: string): string {
  if (typeof reason === "string" && reason) return reason;
  if (reason && typeof reason === "object" && "message" in reason) {
    const { message } = reason as { message?: unknown };
    if (typeof message === "string" && message) return message;
  }
  return fallback;
}
