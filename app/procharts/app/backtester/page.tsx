import type { Metadata } from 'next';
import { BacktesterClient } from '@/features/backtester/components/BacktesterClient';

export const metadata: Metadata = {
  title: 'Advanced Backtesting | ProCharting',
  description:
    'Run ProScript strategies across selected stocks or the US-listed universe, plus sandboxed Python beta strategies on selected symbols.',
};

export default function BacktesterPage() {
  return <BacktesterClient />;
}
