type Header = { key: string; value: string };
export declare const SECURITY_HEADERS: readonly Header[];
export declare const ROOT_ASSETS: Readonly<Record<string, { type: string; cache: string }>>;
export declare const ENTRY_PATHS: readonly string[];
export declare function nextHeaders(): { source: string; headers: Header[] }[];
export declare function nextRewrites(): { source: string; destination: string }[];
export declare function buildVercelConfig(): Record<string, unknown>;
export declare function renderVercelConfig(): string;
