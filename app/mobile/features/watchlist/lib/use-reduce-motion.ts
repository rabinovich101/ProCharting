import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/** The system's Reduce Motion setting, followed while mounted. */
export function useReduceMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    let disposed = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (!disposed) setReduceMotion(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return (): void => {
      disposed = true;
      subscription.remove();
    };
  }, []);
  return reduceMotion;
}
