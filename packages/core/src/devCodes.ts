/**
 * Local fixture only: short sign-in codes for the disposable preview database.
 * Codes live in this process's memory, are never stored in PostgreSQL, and the
 * /login/code route refuses them outside fixture mode.
 */
const codes = new Map<string, string>();
const normalise = (code: string) => code.trim().toUpperCase();
export function registerDevCode(code: string, staffId: string) {
  codes.set(normalise(code), staffId);
}
export function devCodeStaff(code: string) {
  return codes.get(normalise(code));
}
