/** Shared request-boundary rules for Cinezo API. Kept free of framework dependencies for unit tests. */
export function allowedMutationOrigin(
  origin: string | undefined,
  host: string | undefined,
  environment: string | undefined,
  viteDevelopment: string | undefined,
  vitePort: string | undefined = undefined, // set by `npm run dev` when 5173 was busy
): boolean {
  if (!origin) return true; // Non-browser clients do not always include Origin.
  if (!host) return false;
  try {
    const source = new URL(origin);
    if (!['https:', 'http:'].includes(source.protocol) || source.username || source.password) return false;
    if (source.host.toLowerCase() === host.toLowerCase()) return true;
    const port = /^\d{1,5}$/.test(vitePort ?? '') ? vitePort : '5173';
    return environment === 'local' && viteDevelopment === '1' &&
      [`http://localhost:${port}`, `http://127.0.0.1:${port}`].includes(source.origin);
  } catch {
    return false;
  }
}

/** Disallow API access via unknown Host headers, when an explicit public hostname is configured. */
export function permittedHost(host: string | undefined, expected: string | undefined): boolean {
  if (!expected) return true;
  return !!host && host.toLowerCase() === expected.toLowerCase();
}

/** Small, bounded session-cookie lookup without accepting malformed names. */
export function readCookie(header: string | undefined, name: string): string {
  if (!header || !/^[A-Za-z0-9_-]+$/.test(name)) return '';
  for (const segment of header.split(';')) {
    const part = segment.trim();
    if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  }
  return '';
}
