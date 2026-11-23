'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { ensureSdkRuntime, getSdkRuntime, subscribeSdkRuntime } from '@/lib/browser-sdk';
import { SdkRuntime } from '@/lib/types';

// Where the deAPI SDK runs ("SDK runs on" setting), kept current by
// lib/browser-sdk (read once per page, then on Settings save and window focus).
export function useSdkRuntime(): SdkRuntime {
  const runtime = useSyncExternalStore(subscribeSdkRuntime, getSdkRuntime, () => 'server' as SdkRuntime);
  useEffect(() => {
    void ensureSdkRuntime();
  }, []);
  return runtime;
}
