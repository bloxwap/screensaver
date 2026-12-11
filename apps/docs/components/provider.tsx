'use client';

import { RootProvider } from 'fumadocs-ui/provider/next';
import { lazy, type ReactNode } from 'react';

const StaticSearch = lazy(() => import('./search'));

export function Provider({ children }: { children: ReactNode }) {
  return <RootProvider theme={{ enabled: false }} search={{ SearchDialog: StaticSearch, preload: false }}>{children}</RootProvider>;
}
