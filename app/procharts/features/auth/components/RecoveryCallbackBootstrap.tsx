import {
  AUTH_CALLBACK_KEYS,
  RECOVERY_CALLBACK_GLOBAL,
} from '@/features/auth/lib/recoveryCallback';

const callbackGlobal = JSON.stringify(RECOVERY_CALLBACK_GLOBAL);
const callbackKeys = JSON.stringify(AUTH_CALLBACK_KEYS);

/**
 * Captures and removes password-recovery credentials before Next hydration can
 * retain or restore the fragment. The reset client consumes and deletes the
 * non-enumerable, in-memory handoff before it creates a Supabase client.
 */
export function RecoveryCallbackBootstrap() {
  return (
    <script
      id="procharting-recovery-bootstrap"
      dangerouslySetInnerHTML={{
        __html: `(()=>{if(!/^\\/auth\\/reset-password\\/?$/.test(location.pathname))return;const k=${callbackGlobal},q=${callbackKeys},u=new URL(location.href),h=new URLSearchParams(u.hash.replace(/^#/,'')),m=q.some(x=>h.has(x)||u.searchParams.has(x));if(!m)return;Object.defineProperty(window,k,{configurable:true,value:{accessToken:h.get('access_token')||'',error:h.get('error_description')||h.get('error')||u.searchParams.get('error_description')||u.searchParams.get('error')||'',refreshToken:h.get('refresh_token')||'',type:h.get('type')||u.searchParams.get('type')||''},writable:true});u.hash='';q.forEach(x=>u.searchParams.delete(x));history.replaceState(history.state,'',u.pathname+u.search);})();`,
      }}
    />
  );
}
