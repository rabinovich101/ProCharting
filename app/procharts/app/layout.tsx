import type { Metadata } from "next";
import { Geist, Geist_Mono, Rubik } from "next/font/google";
import Script from "next/script";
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
