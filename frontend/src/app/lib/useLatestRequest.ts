'use client';

import { useEffect, useState } from 'react';
import { getSessionIdentity, subscribeSession } from './auth';
import { createRequestSequence } from './request-sequence';

export function useLatestRequest() {
  const [requests] = useState(() => createRequestSequence(getSessionIdentity));
  useEffect(() => {
    let identity = getSessionIdentity();
    const unsubscribe = subscribeSession(() => {
      const next = getSessionIdentity();
      if (identity !== next) requests.cancel();
      identity = next;
    });
    return () => { unsubscribe(); requests.cancel(); };
  }, [requests]);
  return requests;
}
