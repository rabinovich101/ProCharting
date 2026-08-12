import type { Metadata } from 'next';
import { BacktesterClient } from '@/features/backtester/components/BacktesterClient';

export const metadata: Metadata = {
  title: 'Advanced Backtesting | ProCharting',
  description: 'Run one ProScript strategy across selected stocks or the full US-listed universe.',
};

export default function BacktesterPage() {
  return <BacktesterClient />;
}
