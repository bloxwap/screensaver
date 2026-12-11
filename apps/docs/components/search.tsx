'use client';

import { useRef } from 'react';
import { useDocsSearch } from 'fumadocs-core/search/client';
import { staticClient } from 'fumadocs-core/search/client/orama-static';
import {
  SearchDialog, SearchDialogClose, SearchDialogContent, SearchDialogHeader,
  SearchDialogIcon, SearchDialogInput, SearchDialogList, SearchDialogOverlay,
  type SharedProps,
} from 'fumadocs-ui/components/dialog/search';
import { Alert, EmptyState } from '@bloxwap/hig/react/status';
import { asset } from '@/lib/site';

const searchClient = staticClient({ from: asset('/search.json') });

function NoResults() {
  return <div className="search-state" role="status">
    <EmptyState title="No matching pages" description="Try installation, macOS, preview, or browse the documentation sidebar." />
  </div>;
}

export default function StaticSearch(props: SharedProps) {
  const openerRef = useRef<HTMLElement | null>(null);
  const navigatedRef = useRef(false);
  const { search, setSearch, query } = useDocsSearch({ client: searchClient });

  return <SearchDialog
    search={search}
    onSearchChange={setSearch}
    isLoading={query.isLoading}
    onSelect={() => { navigatedRef.current = true; }}
    {...props}
  >
    <SearchDialogOverlay className="search-overlay" />
    <SearchDialogContent
      className="search-dialog"
      onOpenAutoFocus={() => {
        navigatedRef.current = false;
        const active = document.activeElement;
        openerRef.current = active instanceof HTMLElement ? active : null;
      }}
      onCloseAutoFocus={(event) => {
        const opener = openerRef.current;
        openerRef.current = null;
        if (!navigatedRef.current && opener?.isConnected) {
          event.preventDefault();
          opener.focus();
        }
        navigatedRef.current = false;
      }}
    >
      <SearchDialogHeader className="search-header">
        <SearchDialogIcon />
        <SearchDialogInput aria-label="Search documentation" />
        <SearchDialogClose />
        <span role="status" className="search-status">{query.isLoading ? 'Searching…' : ''}</span>
      </SearchDialogHeader>
      {query.error
        ? <div className="search-state">
          <Alert title="Search is unavailable" severity="error">
            <p>Use the documentation sidebar, or open <a className="hig-link" href={asset('/llms.txt')}>llms.txt</a> for a plain list of pages.</p>
          </Alert>
        </div>
        : <SearchDialogList className="search-results" items={query.data === 'empty' ? null : query.data} Empty={NoResults} />}
    </SearchDialogContent>
  </SearchDialog>;
}
