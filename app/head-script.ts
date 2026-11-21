import { LEGACY_SECTIONS, WORKSPACE_SECTIONS } from "./(workspace)/workspace-sections.ts";

const SECTIONS = JSON.stringify([...WORKSPACE_SECTIONS, ...Object.keys(LEGACY_SECTIONS)]);

/**
 * The one inline script the app itself ships, run in <head> before first paint.
 *
 * 1. Theme: sets data-theme so dark mode never flashes light. It mirrors the
 *    first block of src/theme-bootstrap.ts; keep the storage key in sync with
 *    THEME_STORAGE_KEY in src/lib/theme-constants.ts.
 * 2. Old workspace links: `/#/nodes?window=7d` (the hash routes the Vite build
 *    still uses) is replaced by `/nodes?window=7d` before anything renders,
 *    merging any document query. An unknown section opens Overview.
 *
 * It is a constant (no per-request data), so it can be allowed by hash.
 */
export const HEAD_SCRIPT = `try{var s=null;try{s=localStorage.getItem("nodehub-theme")}catch(e){}var t=s==="dark"||s==="light"?s:(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light");var d=document.documentElement;d.dataset.theme=t;d.style.colorScheme=t}catch(e){}try{var h=location.hash;if(h.indexOf("#/")===0){var i=h.indexOf("?"),r=(i<0?h:h.slice(0,i)).slice(2),k=${SECTIONS}.indexOf(r)>=0,q=new URLSearchParams(location.search);if(k&&i>=0)new URLSearchParams(h.slice(i+1)).forEach(function(v,n){q.set(n,v)});var u=q.toString();location.replace((k?"/"+r:"/overview")+(k&&u?"?"+u:""))}}catch(e){}`;
