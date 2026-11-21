import { Suspense } from "react";
import { readOriginEnvelope } from "./origin-read";

/**
 * The per-visitor data of a workspace page. Reading the cookie means this only
 * renders at request time, inside the <Suspense> boundary; the frame around it
 * is prerendered. Each response body streams into the document as an inert
 * `<template>`, where the workspace's read cache picks it up instead of
 * requesting the route again (src/lib/session-read-cache.ts). A read that
 * fails streams an empty marker, and the browser reads that route itself.
 */
async function StreamedReads({ paths }: { paths: readonly string[] }) {
  const bodies = await Promise.all(paths.map(path => readOriginEnvelope(path)));
  return <>{paths.map((path, index) => <template key={path} data-nodehub-read={path}>{bodies[index] ?? ""}</template>)}</>;
}

/** The static marker plus the streamed reads, for one workspace page. */
export function ServerReads({ paths }: { paths: readonly string[] }) {
  return <>
    {paths.map(path => <template key={path} data-nodehub-read-expected={path} />)}
    <Suspense fallback={null}><StreamedReads paths={paths} /></Suspense>
  </>;
}
