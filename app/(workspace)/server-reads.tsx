import { Suspense } from "react";
import { connection } from "next/server";
import { readOriginEnvelope } from "./origin-read";

/**
 * The per-visitor data of a workspace page. Reading the cookie means this only
 * renders at request time, inside the <Suspense> boundary; the frame around it
 * is prerendered. Each response body streams into the document as the
 * `data-nodehub-body` attribute of an inert `<template>`, where the workspace's read cache picks it up instead of
 * requesting the route again (src/lib/session-read-cache.ts). A read that
 * fails streams an empty marker, and the browser reads that route itself.
 */
async function StreamedReads({ paths }: { paths: readonly string[] }) {
  // Cookies resolve in a runtime prefetch too, where the in-process BFF's first
  // Date.now() would abort the render. Wait for an actual request instead, so a
  // prefetch also never runs these reads.
  await connection();
  const bodies = await Promise.all(paths.map(path => readOriginEnvelope(path)));
  // The body rides in an attribute, not as the template's text: the HTML parser
  // files a template's text under `content`, so React hydrating this boundary
  // would find no text child and throw a hydration mismatch (React #418).
  return <>{paths.map((path, index) => <template key={path} data-nodehub-read={path} data-nodehub-body={bodies[index] ?? ""} />)}</>;
}

/** The static marker plus the streamed reads, for one workspace page. */
export function ServerReads({ paths }: { paths: readonly string[] }) {
  return <>
    {paths.map(path => <template key={path} data-nodehub-read-expected={path} />)}
    <Suspense fallback={null}><StreamedReads paths={paths} /></Suspense>
  </>;
}
