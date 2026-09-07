/** Only browser-safe Supabase keys can cross an interface's public config boundary. */
export function isPublicSupabaseKey(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 8192) return false;
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true;
  const parts = value.split('.');
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return false;

  try {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const payload = parts[1]!.replace(/-/g, '+').replace(/_/g, '/');
    if (payload.length % 4 === 1) return false;
    let buffer = 0;
    let bits = 0;
    let decoded = '';
    for (const character of payload) {
      buffer = (buffer << 6) | alphabet.indexOf(character);
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        decoded += String.fromCharCode((buffer >> bits) & 255);
      }
    }
    const claims: unknown = JSON.parse(decoded);
    return (
      typeof claims === 'object' && claims !== null && 'role' in claims && claims.role === 'anon'
    );
  } catch {
    return false;
  }
}
