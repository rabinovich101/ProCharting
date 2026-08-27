import type { Metadata, Viewport } from 'next';

import { PasswordResetClient } from '@/features/auth/components/PasswordResetClient';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Reset password | ProCharting',
  description: 'Securely update the password for your ProCharting account.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
};

export default function ResetPasswordPage() {
  return <PasswordResetClient />;
}
