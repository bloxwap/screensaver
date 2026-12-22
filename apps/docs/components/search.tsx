'use client';

import { useEffect, useRef } from 'react';
import { useStaticSearch } from 'fumadocs-core/search/client';
import {
  SearchDialog, SearchDialogClose, SearchDialogContent, SearchDialogHeader,
  SearchDialogIcon, SearchDialogInput, SearchDialogList, SearchDialogOverlay,
  type SharedProps,
} from 'fumadocs-ui/components/dialog/search';
import { Alert, EmptyState } from '@bloxwap/hig/react/status';
import { asset } from '@/lib/site';

function NoResults() {
  return <div className="search-state" role="status">
    <EmptyState title="No matching pages" description="Try installation, macOS, preview, or browse the documentation sidebar." />
  </div>;
}

export default function StaticSearch(props: SharedProps) {
  const navigatedRef = useRef(false);
  const search = useStaticSearch({ from: asset('/search.json') });

  useEffect(() => {
    if (props.open) navigatedRef.current = false;
  }, [props.open]);

  return <SearchDialog
    {...search}
    onSelect={() => { navigatedRef.current = true; }}
    {...props}
  >
    <SearchDialogOverlay className="search-overlay" />
    <SearchDialogContent
      className="search-dialog"
      finalFocus={() => {
        const shouldReturn = !navigatedRef.current;
        navigatedRef.current = false;
        return shouldReturn;
      }}
    >
      <SearchDialogHeader className="search-header">
        <SearchDialogIcon />
        <SearchDialogInput aria-label="Search documentation" />
        <SearchDialogClose />
        <span role="status" className="search-status">{search.isLoading ? 'Searching…' : ''}</span>
      </SearchDialogHeader>
      {search.error
        ? <div className="search-state">
          <Alert title="Search is unavailable" severity="error">
            <p>Use the documentation sidebar, or open <a className="hig-link" href={asset('/llms.txt')}>llms.txt</a> for a plain list of pages.</p>
          </Alert>
        </div>
        : <SearchDialogList className="search-results" items={search.data?.items ?? null} Empty={NoResults} />}
    </SearchDialogContent>
  </SearchDialog>;
}
