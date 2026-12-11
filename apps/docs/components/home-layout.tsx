'use client';

import { HomeLayout as FumadocsHomeLayout } from 'fumadocs-ui/layouts/home';
import type { ComponentProps, ReactNode } from 'react';
import { layoutOptions } from '@/lib/site';

function DivContainer({ className, ref: _ref, ...props }: ComponentProps<'main'>) {
  return <div
    id="nd-home-layout"
    {...props}
    className={['flex flex-1 flex-col [--fd-layout-width:1400px]', className].filter(Boolean).join(' ')}
  />;
}

const slots = { container: DivContainer } as const;

export function HomeLayout({ children }: { children: ReactNode }) {
  return <FumadocsHomeLayout {...layoutOptions()} slots={slots}>{children}</FumadocsHomeLayout>;
}
