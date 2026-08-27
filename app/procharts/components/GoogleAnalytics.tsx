'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import Script from 'next/script';

import { AUTH_CALLBACK_KEYS } from '@/features/auth/lib/recoveryCallback';

const GA_MEASUREMENT_ID = 'G-HW6ZYLMS7C';

const isSafeAnalyticsLocation = (pathname: string) => {
  if (pathname.startsWith('/auth/')) return false;

  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const query = new URLSearchParams(window.location.search);
  return !AUTH_CALLBACK_KEYS.some((key) => hash.has(key) || query.has(key));
};

/**
 * Loads analytics only after the browser proves the current URL carries no
 * Supabase callback material. Recovery links use an access/refresh-token hash,
 * and third-party scripts must never race auth-js for a chance to read it.
 */
export function GoogleAnalytics() {
  const pathname = usePathname();
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    if (pathname.startsWith('/auth/')) {
      setAllowed(false);
      return;
    }

    const allowWhenScrubbed = () => {
      if (!isSafeAnalyticsLocation(pathname)) return false;
      setAllowed(true);
      return true;
    };

    if (allowWhenScrubbed()) return;

    // auth-js removes OAuth callback material without necessarily changing the
    // pathname (and history.replaceState emits no browser event). Recheck for a
    // short, bounded window so analytics can start only after every credential
    // key has disappeared. Timing out keeps the fail-safe behavior: no analytics.
    let checks = 0;
    const interval = window.setInterval(() => {
      checks += 1;
      if (allowWhenScrubbed() || checks >= 60) window.clearInterval(interval);
    }, 250);
    const handleLocationChange = () => {
      if (allowWhenScrubbed()) window.clearInterval(interval);
    };
    window.addEventListener('hashchange', handleLocationChange);
    window.addEventListener('popstate', handleLocationChange);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener('hashchange', handleLocationChange);
      window.removeEventListener('popstate', handleLocationChange);
    };
  }, [pathname]);

  if (!allowed) return null;

  return (
    <>
      <Script
        src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
        strategy="afterInteractive"
      />
      <Script id="google-analytics" strategy="afterInteractive">
        {`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          gtag('js', new Date());
          gtag('config', '${GA_MEASUREMENT_ID}');
        `}
      </Script>
    </>
  );
}
