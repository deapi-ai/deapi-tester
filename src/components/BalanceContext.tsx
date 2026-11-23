'use client';

import { createContext, useContext, useState, useCallback, useEffect, ReactNode } from 'react';
import { apiFetch } from '@/lib/browser-sdk';

interface BalanceContextValue {
  balance: number | null;
  isLoading: boolean;
  refreshBalance: () => Promise<void>;
}

const BalanceContext = createContext<BalanceContextValue | null>(null);

export function useBalance() {
  const context = useContext(BalanceContext);
  if (!context) {
    throw new Error('useBalance must be used within BalanceProvider');
  }
  return context;
}

export function BalanceProvider({ children }: { children: ReactNode }) {
  const [balance, setBalance] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const refreshBalance = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await apiFetch('/api/balance', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        // v2 returns balance at top level; v1 wrapped it in `data`
        setBalance(data.data?.balance ?? data.balance ?? null);
      }
    } catch (err) {
      console.error('[deapi-tester] Failed to fetch balance:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Load balance on mount if token exists
  useEffect(() => {
    fetch('/api/config')
      .then(res => res.json())
      .then(data => {
        const activeProfile = data.profiles?.find((p: { id: string }) => p.id === data.activeProfileId);
        if (activeProfile?.hasToken) {
          refreshBalance();
        }
      })
      .catch(console.error);
  }, [refreshBalance]);

  return (
    <BalanceContext.Provider value={{ balance, isLoading, refreshBalance }}>
      {children}
    </BalanceContext.Provider>
  );
}
