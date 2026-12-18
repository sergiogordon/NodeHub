import { FileKey2, MoveUpRight, Search, X } from "lucide-react";
import { useRef, useState } from "react";
import { Command, CommandEmpty, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList, CommandStatus } from "@ui-sdk/react/command";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogShortcut, DialogTitle, DialogTrigger } from "@ui-sdk/react/dialog";
import { createLicenseRouteRef, DASHBOARD_PAGES } from "../lib/navigation";
import { useLicenseDirectorySearch } from "../lib/license-directory-search";
import { licenseDirectoryStatus } from "../lib/license-directory-status";
import type { LicenseRecord } from "../lib/bff-client";
import { Button } from "./ui/button";

export type LicenseSearchMatch = { license: LicenseRecord; indexedAt: string };

const flaggedView = { name: "Flagged licenses", href: "#/licenses?status=flagged" };

export default function WorkspaceSearch({ identity, revision, communityAvailable, onUnauthorized, onNavigate }: {
  identity: string;
  revision: number;
  communityAvailable: boolean;
  onUnauthorized: () => void;
  onNavigate: (href: string, match?: LicenseSearchMatch) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const term = query.trim();
  const searchEnabled = open && term.length >= 2;
  const results = useLicenseDirectorySearch({ query: term, pageSize: 8, identity, revision, enabled: searchEnabled, onUnauthorized });
  const status = licenseDirectoryStatus(searchEnabled, results);
  const waiting = searchEnabled && (!results || results.loading || status.phase === "building");
  const unavailable = status.phase === "unavailable";
  const indexedAt = results?.data?.coverage.indexedAt;
  const licenses = indexedAt ? results?.data?.licenses ?? [] : [];
  const pages = [flaggedView, ...DASHBOARD_PAGES.filter(page => communityAvailable || page.name !== "Community Manager")]
    .filter(page => page.name.toLowerCase().includes(term.toLowerCase()));

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const go = (href: string, match?: LicenseSearchMatch) => {
    changeOpen(false);
    onNavigate(href, match);
  };

  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger shortcut="mod+k" aria-label="Search NodeHub" render={<Button variant="outline" size="sm" className="workspace-search-trigger" />}>
      <Search size={16} aria-hidden="true" />
      <span>Search NodeHub</span>
      <DialogShortcut className="workspace-search-shortcut" />
    </DialogTrigger>
    <DialogBackdrop className="nodehub-overlay" />
    <DialogContent className="workspace-search-dialog" initialFocus={() => input.current} onKeyDownCapture={event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); changeOpen(false); }
    }}>
      <DialogTitle className="sr-only">Search NodeHub</DialogTitle>
      <Command query={query} onQueryChange={setQuery} filter={false} status={waiting ? "loading" : unavailable ? "error" : "idle"} autoHighlight>
        <div className="workspace-search-field">
          <Search size={18} aria-hidden="true" />
          <CommandInput ref={input} aria-label="Search licenses and pages" placeholder="License alias, last 4, or page…" maxLength={120} />
          <DialogClose aria-label="Close search" render={<Button variant="ghost" size="icon" />}><X size={16} aria-hidden="true" /></DialogClose>
        </div>
        <CommandStatus className={waiting || unavailable ? "workspace-search-status" : "sr-only"}>
          {state => state.loading ? "Searching licenses…" : unavailable ? "License search is temporarily unavailable." :
            state.count === 1 ? "1 result" : `${state.count} results`}
        </CommandStatus>
        {!waiting && !unavailable && <CommandEmpty className="workspace-search-status">No matches. Try a license alias, its last four characters, or a page name.</CommandEmpty>}
        <CommandList className="workspace-search-results">
          {licenses.length > 0 && <CommandGroup>
            <CommandGroupLabel className="workspace-search-group">Licenses</CommandGroupLabel>
            {licenses.map(license => {
              const shortId = `…${license.id.slice(-4)}`;
              return <CommandItem key={license.id} value={`license:${license.id}`} className="workspace-search-result" onSelect={() => {
                if (!indexedAt) return;
                const params = new URLSearchParams({ license: createLicenseRouteRef(identity, license.id) });
                go(`#/licenses?${params}`, { license, indexedAt });
              }}>
                <FileKey2 size={16} aria-hidden="true" />
                <span>{license.alias?.trim() || `License ${shortId}`}</span>
                {license.alias?.trim() && <small>{shortId}</small>}
              </CommandItem>;
            })}
          </CommandGroup>}
          {pages.length > 0 && <CommandGroup>
            <CommandGroupLabel className="workspace-search-group">Pages and views</CommandGroupLabel>
            {pages.map(page => <CommandItem key={page.href} value={page.href} className="workspace-search-result" onSelect={() => go(page.href)}>
              <MoveUpRight size={16} aria-hidden="true" /><span>{page.name}</span>
            </CommandItem>)}
          </CommandGroup>}
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>;
}
