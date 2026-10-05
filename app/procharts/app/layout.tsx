import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { RuntimeTelemetry } from "@/components/runtime-telemetry";
import { GoogleAnalytics } from "@/components/GoogleAnalytics";
import { CandlePreflightScript } from "@/features/chart/components/candle-preflight-script";
import { EmailConfirmationGuard } from "@/features/auth/components/EmailConfirmationGuard";
import { RecoveryCallbackBootstrap } from "@/features/auth/components/RecoveryCallbackBootstrap";
import { SupabasePublicConfigScript } from "@/features/auth/components/SupabasePublicConfigScript";
import "./globals.css";

// Local assets keep production builds independent of Google Fonts responses.
// Rubik is the UI face of the design system (design/DESIGN.md § Typography).
const rubik = localFont({
  src: "./fonts/rubik-variable.woff2",
  variable: "--font-rubik",
  weight: "400 700",
  style: "normal",
  display: "swap",
});

const geistSans = localFont({
  src: "./fonts/geist-variable.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
  style: "normal",
  display: "swap",
});

// Trails Sentry's Monaco/Menlo stack as the cross-platform fallback.
const geistMono = localFont({
  src: "./fonts/geistmono-variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
  style: "normal",
  display: "swap",
});

export const metadata: Metadata = {
  title: "ProCharting Market Desk",
  description: "Live ProCharting canvas market test app",
};

// The chart canvas implements its own pan and pinch-zoom (`handleTouchStart` /
// `handleTouchMove` in ChartWorkspace, over a `touch-action: none` canvas), so
// browser pinch would fight the chart's own gesture rather than add to it.
// `viewportFit: "cover"` is what makes env(safe-area-inset-*) resolve, which the
// mobile shell uses to keep the drawing rail clear of the home indicator.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // Font variables live on <html> so they are visible at :root, where
    // globals.css composes them into --font-ui / --font-mono. On <body> they
    // would be out of scope and every var(--font-ui) would resolve to nothing.
    <html
      lang="en"
      className={`${rubik.variable} ${geistSans.variable} ${geistMono.variable}`}
      suppressHydrationWarning
    >
      <body className="antialiased">
        {/* First tag in the document: the chart's opening request leaves the
            browser while the bundle is still downloading, instead of waiting
            behind hydration. */}
        <CandlePreflightScript />
        <RecoveryCallbackBootstrap />
        {/* Ahead of hydrated clients, so the browser Supabase client finds the
            deployment's public config on its first call. */}
        <SupabasePublicConfigScript />
        <EmailConfirmationGuard>
          <GoogleAnalytics />
          <RuntimeTelemetry />
          {children}
        </EmailConfirmationGuard>
      </body>
    </html>
  );
}
