import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Rubik } from "next/font/google";
import Script from "next/script";
import { SupabasePublicConfigScript } from "@/features/auth/components/SupabasePublicConfigScript";
import "./globals.css";

// Rubik is the UI face of the design system (design/DESIGN.md § Typography).
// It was named in --font-ui but never loaded, so every screen silently fell back
// to Geist. Only the four Sentry weights are requested — the scale uses no others.
const rubik = Rubik({
  variable: "--font-rubik",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
});

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

// Trails Sentry's Monaco/Menlo stack as the cross-platform fallback.
const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const GA_MEASUREMENT_ID = "G-HW6ZYLMS7C";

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
        {/* Ahead of every other script, so the browser Supabase client finds
            the deployment's public config on its first call. */}
        <SupabasePublicConfigScript />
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
        {children}
      </body>
    </html>
  );
}
