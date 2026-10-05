import 'server-only';

import { getAdminSupabaseConfig, resolveAdminSupabaseConfig } from './admin-supabase-config';
import { createHealthTokenStore } from './health-token-store';

export const healthTokenStore = createHealthTokenStore({
  resolveConfig: () => resolveAdminSupabaseConfig(getAdminSupabaseConfig()),
});

export type HealthTokenAuthentication =
  | { status: 'authenticated'; tokenId: string }
  | { status: 'unauthorized' | 'unavailable' };

/** Only Authorization bearer credentials are accepted; cookies and query parameters grant no access. */
export const authenticateHealthToken = async (
  request: Request,
): Promise<HealthTokenAuthentication> => {
  const authorization = request.headers.get('authorization');
  const bearer = authorization?.match(/^Bearer (\S+)$/iu);
  if (!bearer || bearer[1].length > 128) return { status: 'unauthorized' };
  try {
    const tokenId = await healthTokenStore.authenticate(bearer[1]);
    return tokenId ? { status: 'authenticated', tokenId } : { status: 'unauthorized' };
  } catch {
    return { status: 'unavailable' };
  }
};
