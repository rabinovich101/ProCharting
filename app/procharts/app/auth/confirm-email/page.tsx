import type { Metadata, Viewport } from 'next';

import { EmailConfirmationPage } from '@/features/auth/components/EmailConfirmationPage';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Confirm email | ProCharting',
  description: 'Confirm the email address for your ProCharting account.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
};

export default function ConfirmEmailPage() {
  return <EmailConfirmationPage />;
}
