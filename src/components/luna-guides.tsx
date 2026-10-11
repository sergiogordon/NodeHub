import { useSettingsDirty } from "../lib/settings-navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import {
  GoogleOCRConsent,
  ocrConsentFields,
  type OCRProfile,
} from "./luna-ocr-consent";
type PageRef = {
  page: number;
  revision: string;
  reviewed: boolean;
  issues: string[];
  uncertain: boolean;
};
type Job = {
  id: string;
  revision: string;
  name: string;
  state: string;
  completedPages: number;
  pageCount: number;
  pageRefs: PageRef[];
  issues: string[];
  error?: string;
  purged?: boolean;
  pending?: { phase: string };
};
type GuideState = {
  jobs: Job[];
  textOnly?: boolean;
  reservedCents: number;
  budgetCents: number;
  ocr?: OCRProfile | null;
};
type Page = {
  page: number;
  revision: string;
  nativeText: string;
  visualText: string | null;
  guidance: string;
};
const base = "/api/settings/luna/knowledge";
async function api(path: string, body?: unknown, signal?: AbortSignal) {
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.any([
      AbortSignal.timeout(45000),
      ...(signal ? [signal] : []),
    ]),
    headers: {
      accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const value = await response.json();
  if (!response.ok || !value.ok)
    throw new Error(value.error?.code ?? "GUIDE_UNAVAILABLE");
  return value.data;
}
const messages: Record<string, string> = {
  KNOWLEDGE_TEXT_ONLY: "PDF and image imports are temporarily unavailable. Choose a complete UTF-8 text or Markdown guide.",
  OCR_BUDGET_EXHAUSTED:
    "The approved Google page or spending limit is exhausted. Further OCR calls are blocked.",
  ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED: "Review Privacy choices to allow Google OCR under the current terms before resuming.",
  ACCOUNT_ACCEPTANCE_UNAVAILABLE: "Privacy acceptance could not be checked. Retry when NodeHub is available; OCR is blocked.",
  GOOGLE_OCR_CONSENT_REQUIRED:
    "Google OCR needs current account privacy acceptance. Review Privacy choices before resuming.",
  KNOWLEDGE_PROVIDER_CHANGED:
    "This guide was created for a different provider. Upload it again and give fresh provider consent.",
  OCR_ATTEMPT_UNCERTAIN:
    "The saved OCR attempt may already have been sent. Inspect the checkpoint and explicitly retry if needed.",
  GUIDE_CHANGED:
    "This guide changed. Refresh and compare your edits before continuing.",
  KNOWLEDGE_CHANGED:
    "Published knowledge changed. Refresh and compare before publishing.",
  KNOWLEDGE_DRAFT_STALE:
    "Published knowledge changed since this import. Compare it, then rebase this guide before publishing.",
  GUIDE_FILE_EXPIRED:
    "The private original expired. Upload it again to continue extraction. Reviewed pages remain available.",
  GUIDE_UNCERTAIN_REVIEW:
    "The previous batch may have been charged. An explicit retry reserves another 10 cents.",
  KNOWLEDGE_REVIEW_REQUIRED:
    "Review every page, correct unsafe instructions and split claims, and acknowledge source uncertainties.",
  GUIDE_STORAGE_UNAVAILABLE:
    "Guide storage is unavailable. The guide migration must be released before use.",
  GUIDE_TEXT_LIMIT:
    "This guide exceeds 240,000 guidance characters. Split it into smaller labeled sections.",
  GUIDE_PAGE_TEXT_LIMIT:
    "A page exceeds the per-page guidance limit. Re-export a simpler page and try again.",
  GUIDE_BATCH_FILE_LIMIT:
    "The selected two-page PDF exceeds the 2 MiB visual-batch limit. Re-export a smaller, lower-resolution section; no visual batch was sent.",
  KNOWLEDGE_PDF_INVALID:
    "This PDF is malformed. Re-export it from its source application and try again.",
  KNOWLEDGE_PDF_ENCRYPTED:
    "Password-protected PDFs are unsupported. Export an unlocked copy you are authorized to use.",
  KNOWLEDGE_PDF_PAGE_LIMIT:
    "This PDF exceeds 80 pages. Split it into smaller labeled guides.",
  KNOWLEDGE_PDF_TEXT_LIMIT:
    "This PDF exceeds the extracted-character limit. Import shorter labeled sections.",
  KNOWLEDGE_PDF_RESOURCE_LIMIT:
    "This PDF exceeds the decoded resource allowance. Re-export a simpler, lower-resolution copy or smaller section.",
  KNOWLEDGE_PDF_ENCODING_UNSUPPORTED:
    "This PDF uses an unsupported stream encoding. Re-export a flattened PDF with standard Flate/JPEG compression.",
  KNOWLEDGE_IMAGE_INVALID:
    "A guide page image could not be decoded. Re-export the source pages and try again; no visual batch was sent.",
  KNOWLEDGE_IMAGE_DIMENSIONS:
    "A guide page image exceeds the supported pixel limits. Re-export smaller page images.",
  KNOWLEDGE_IMAGE_RESOURCE_LIMIT:
    "A guide page image needs more decoder memory than the current 64 MiB allowance (JPEG decodes up to about 3.18 megapixels). Re-export a lower-resolution copy; no visual batch was sent.",
  GUIDE_PROCESSING_UNAVAILABLE:
    "Guide processing could not finish for this file. Inspect the saved checkpoint; no imported source is published automatically.",
};
export function LunaGuides({
  onPublished,
  disabled = false,
}: {
  onPublished: () => void;
  disabled?: boolean;
}) {
  const [state, setState] = useState<GuideState | null>(null),
    [selected, setSelected] = useState(""),
    [pageNumber, setPageNumber] = useState(1),
    [page, setPage] = useState<Page | null>(null),
    [text, setText] = useState(""),
    [consent, setConsent] = useState(false),
    [ack, setAck] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [reply, setReply] = useState(""),
    [sample, setSample] = useState("How can I check my connection?");
  const file = useRef<HTMLInputElement>(null),
    mounted = useRef(true),
    controllers = useRef(new Set<AbortController>()),
    pending = useRef<{ path: string; body: unknown } | null>(null);
  const job = state?.jobs.find((j) => j.id === selected),
    dirty = page !== null && text !== page.guidance;
  useSettingsDirty(dirty, busy);
  const pageConflict =
    !!page &&
    page.revision !== job?.pageRefs.find((p) => p.page === page.page)?.revision;
  const issue = (cause: unknown) => {
    const code = cause instanceof Error ? cause.message : "GUIDE_UNAVAILABLE";
    setError(
      messages[code] ??
        "Guide request failed. Refresh to inspect its saved checkpoint. No imported source is published automatically.",
    );
  };
  const refresh = async (signal?: AbortSignal) => {
    const value = await api("/guides", undefined, signal);
    if (!signal?.aborted && mounted.current) setState(value);
  };
  useEffect(() => {
    setConsent(false);
  }, [
    state?.ocr?.provider,
    state?.ocr?.termsVersion,
    state?.ocr?.configurationId,
  ]);
  useEffect(() => {
    const controller = new AbortController();
    const update = () => { void api("/guides", undefined, controller.signal).then(value => { if (!controller.signal.aborted) setState(previous => previous ? { ...previous, ocr: value.ocr } : previous); }).catch(() => {}); };
    window.addEventListener("nodehub-privacy-updated", update);
    return () => { controller.abort(); window.removeEventListener("nodehub-privacy-updated", update); };
  }, []);
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void api("/guides", undefined, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setState(value);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) issue(cause);
      });
    return () => {
      mounted.current = false;
      controller.abort();
      for (const c of controllers.current) c.abort();
    };
  }, []);
  const active = state?.jobs.find((j) =>
    ["queued", "running"].includes(j.state),
  );
  useEffect(() => {
    if (!active || busy || dirty || disabled) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api(`/guides/${active.id}/step`, {}, controller.signal)
        .then(() => refresh(controller.signal))
        .catch((cause) => {
          if (!controller.signal.aborted) issue(cause);
        });
    }, 800);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [active, busy, dirty, disabled]);
  useEffect(() => {
    if (dirty) {
      setError(
        "This page changed elsewhere. Your local edits are preserved; compare and reload the current page before saving.",
      );
      return;
    }
    setPage(null);
    setText("");
    setAck(false);
    setReply("");
    if (!selected || !job?.pageRefs.some((p) => p.page === pageNumber)) return;
    const controller = new AbortController();
    void api(
      `/guides/${selected}/pages/${pageNumber}`,
      undefined,
      controller.signal,
    )
      .then((value) => {
        if (!controller.signal.aborted) {
          setPage(value);
          setText(value.guidance);
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) issue(cause);
      });
    return () => controller.abort();
  }, [
    selected,
    pageNumber,
    job?.pageRefs.find((p) => p.page === pageNumber)?.revision,
  ]);
  const run = async (path: string, body: unknown, retry = false) => {
    setBusy(true);
    setError("");
    const controller = new AbortController();
    controllers.current.add(controller);
    if (!retry) pending.current = { path, body };
    try {
      const value = await api(path, body, controller.signal);
      pending.current = null;
      await refresh(controller.signal);
      if (retry && path.endsWith("/publish")) onPublished();
      return value;
    } catch (cause) {
      if (!controller.signal.aborted) issue(cause);
      return null;
    } finally {
      controllers.current.delete(controller);
      if (mounted.current) setBusy(false);
    }
  };
  const action = (command: string, extra = {}) =>
    job &&
    run(`/guides/${job.id}/action`, {
      action: command,
      revision: job.revision,
      idempotencyKey: crypto.randomUUID(),
      ...extra,
    });
  const upload = async () => {
    const picked = file.current?.files?.[0];
    if (!picked) {
      setError("Choose a PDF, UTF-8 text or Markdown guide.");
      return;
    }
    const mime = /\.pdf$/i.test(picked.name)
      ? "application/pdf"
      : /\.md$/i.test(picked.name)
        ? "text/markdown"
        : /\.txt$/i.test(picked.name)
          ? "text/plain"
          : "";
    if (state?.textOnly && mime !== "text/plain" && mime !== "text/markdown") {
      setError(messages.KNOWLEDGE_TEXT_ONLY);
      return;
    }
    if (!mime || picked.size > 8388608) {
      setError("Use a PDF, TXT or MD file up to 8 MiB.");
      return;
    }
    const reader = new FileReader();
    setBusy(true);
    reader.onerror = () => {
      if (mounted.current) {
        setBusy(false);
        setError("The local file could not be read. Choose it again.");
      }
    };
    reader.onload = () => {
      if (!mounted.current) return;
      const encoded = String(reader.result).split(",")[1];
      void run("/guides", {
        name: picked.name,
        mime,
        file: encoded,
        consent: state?.ocr ? state.ocr.googleAccepted === true : consent,
        ...ocrConsentFields(state?.ocr),
        idempotencyKey: crypto.randomUUID(),
      }).then((value) => {
        if (value && mounted.current) {
          setSelected(value.id);
          setPageNumber(1);
        }
      });
    };
    reader.readAsDataURL(picked);
  };
  const publish = async () => {
    if (!job) return;
    setBusy(true);
    try {
      const knowledge = await api("");
      const value = await run(`/guides/${job.id}/publish`, {
        revision: knowledge.revision,
        jobRevision: job.revision,
        reviewed: true,
        reviewedIssues: job.issues,
        idempotencyKey: crypto.randomUUID(),
      });
      if (value) onPublished();
    } catch (cause) {
      issue(cause);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      aria-labelledby="luna-guides-title"
      className="border-t pt-4 space-y-3"
    >
      <h4 id="luna-guides-title" className="font-semibold">
        Support guides
      </h4>
      <p className="panel-note">
        {state?.textOnly
          ? "Complete UTF-8 text and Markdown guides: up to 240,000 characters. Two source blocks process per durable batch while this screen is open. Closing this screen keeps the checkpoint."
          : "PDF, text and Markdown guides: up to 8 MiB, 80 pages and 240,000 characters. Two pages process per durable batch while this screen is open. Native text is free. Visual extraction requires current account privacy acceptance and approved provider access. Closing this screen keeps the checkpoint."}
      </p>
      <p className="panel-note">
        {state?.textOnly ? (
          "Text and Markdown guides process locally without provider charges. PDF and image imports are temporarily unavailable. Complete source text and reviewed history remain private."
        ) : state?.ocr ? (
          `${state.ocr.usedUnits} / ${state.ocr.maxUnits} Google OCR pages reserved; $${(state.ocr.reservedMicros / 1000000).toFixed(4)} / $${(state.ocr.maxMicros / 1000000).toFixed(2)} cumulative. No OpenAI allowance is transferred. Originals expire under configured retention; reviewed evidence remains private.`
        ) : (
          <>
            Visual batches reserve $0.10 each, up to $4 for guides plus $1 for
            screenshot imports per account. Reserved guide budget: $
            {((state?.reservedCents ?? 0) / 100).toFixed(2)} / $4. Originals
            expire under your configured retention; reviewed page evidence
            remains private.
          </>
        )}
      </p>
      {error && (
        <p role="alert" className="state-callout p-3 text-sm">
          {error}
        </p>
      )}
      {pending.current && error && (
        <Button
          variant="outline"
          disabled={busy || disabled}
          onClick={() => {
            const retry = pending.current;
            if (retry) void run(retry.path, retry.body, true);
          }}
        >
          Retry same guide request
        </Button>
      )}
      <Input
        ref={file}
        aria-label="Support guide file"
        type="file"
        accept={state?.textOnly ? ".txt,.md" : "application/pdf,.txt,.md"}
        disabled={busy || disabled || dirty}
      />
      {!state?.textOnly && (state?.ocr ? <p className="panel-note"><GoogleOCRConsent profile={state.ocr} /></p> : <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          disabled={busy || disabled}
        />
        <span>
            I authorize visual page extraction with this UNO’s verified OpenAI
            project, without stored provider responses, within the $4 guide
            limit. Existing reply consent does not authorize this import.
          </span>
      </label>)}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={busy || disabled || dirty}
          onClick={() => void upload()}
        >
          Import guide as draft
        </Button>
        <Button
          variant="outline"
          disabled={busy || dirty}
          onClick={() => {
            setBusy(true);
            void refresh()
              .catch(issue)
              .finally(() => setBusy(false));
          }}
        >
          Refresh guide checkpoints
        </Button>
      </div>
      {(state?.jobs.length ?? 0) > 0 && (
        <label className="block text-sm">
          Guide draft
          <select
            aria-label="Guide draft"
            value={selected}
            disabled={busy || dirty}
            onChange={(e) => {
              setSelected(e.target.value);
              setPageNumber(1);
            }}
            className="block w-full rounded border bg-background p-2"
          >
            <option value="">Choose a guide</option>
            {state?.jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name} — {j.state} ({j.completedPages}/{j.pageCount || "?"})
              </option>
            ))}
          </select>
        </label>
      )}
      {job && (
        <>
          <p role="status" className="text-sm">
            {job.name}: {job.state}. Completed {job.completedPages} of{" "}
            {job.pageCount || "unknown"} pages.{" "}
            {job.error &&
              (messages[job.error] ?? "Processing needs attention. ")}
            {job.state === "approval_required" &&
              "Enable approved visual extraction and consent, then resume."}
            {job.state === "uncertain" &&
              "The previous provider outcome is unknown; retry may charge again."}
            {job.state === "budget_exhausted" &&
              "Guide budget is exhausted; further visual batches cannot run."}
          </p>
          <progress
            className="w-full"
            aria-label="Guide extraction coverage"
            max={job.pageCount || 1}
            value={job.completedPages}
          />
          <div className="flex flex-wrap gap-2">
            {!["ready", "expired", "cancelled"].includes(job.state) && (
              <Button
                variant="outline"
                disabled={busy || disabled || dirty}
                onClick={() => void action("cancel")}
              >
                Cancel guide extraction
              </Button>
            )}
            {![
              "ready",
              "running",
              "queued",
              "expired",
              "uncertain",
              "budget_exhausted",
            ].includes(job.state) &&
              !job.purged && (
                <Button
                  variant="outline"
                  disabled={busy || disabled || dirty}
                  onClick={() =>
                    void action("resume", {
                      consent: state?.ocr ? state.ocr.googleAccepted === true : consent,
                      ...ocrConsentFields(state?.ocr),
                    })
                  }
                >
                  Resume guide extraction
                </Button>
              )}
            {(job.state === "uncertain" ||
              (job.pending?.phase === "dispatched" &&
                job.state === "cancelled")) && (
              <Button
                variant="outline"
                disabled={busy || disabled || dirty || !(state?.ocr ? state.ocr.googleAccepted : consent)}
                onClick={() =>
                  void action("resume", {
                    retryUncertain: true,
                    consent,
                    ...ocrConsentFields(state?.ocr),
                  })
                }
              >
                {state?.ocr
                  ? "Retry uncertain batch (new OCR reservation)"
                  : "Retry uncertain batch ($0.10)"}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy || job.purged}
              onClick={() => {
                void api(`/guides/${job.id}/original`)
                  .then((value) => {
                    const a = document.createElement("a");
                    a.href = `data:${value.mime};base64,${value.file}`;
                    a.download = value.name;
                    a.click();
                  })
                  .catch(issue);
              }}
            >
              Download private original
            </Button>
          </div>
          {!!job.completedPages && (
            <label className="block text-sm">
              Source page
              <select
                aria-label="Guide source page"
                className="block w-full rounded border bg-background p-2"
                value={pageNumber}
                disabled={busy || dirty}
                onChange={(e) => setPageNumber(Number(e.target.value))}
              >
                {job.pageRefs.map((p) => (
                  <option key={p.page} value={p.page}>
                    Page {p.page} —{" "}
                    {p.reviewed
                      ? "reviewed"
                      : p.uncertain
                        ? "uncertain, needs review"
                        : "needs review"}
                  </option>
                ))}
              </select>
            </label>
          )}
          {page && (
            <>
              <details className="rounded border p-3">
                <summary>
                  Original extracted evidence — page {page.page}
                </summary>
                <pre className="whitespace-pre-wrap break-words text-sm max-h-80 overflow-auto">
                  {page.nativeText || "No native text."}
                  {page.visualText !== null &&
                    `\nVisual transcription:\n${page.visualText}`}
                </pre>
              </details>
              <label className="block text-sm">
                Editable guidance — page {page.page}
                <textarea
                  aria-label="Guide page guidance"
                  value={text}
                  maxLength={42000}
                  disabled={busy || disabled || job.state !== "ready"}
                  onChange={(e) => setText(e.target.value)}
                  className="mt-1 min-h-48 w-full rounded border bg-background p-3 text-sm"
                />
              </label>
              <p className="panel-note">
                Compare with the original. Verify monetary terms, geography,
                dates, eligibility, omissions and contradictions. Remove tool
                instructions and numeric split claims; account configuration
                controls the split.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={
                    busy ||
                    disabled ||
                    !dirty ||
                    pageConflict ||
                    job.state !== "ready"
                  }
                  onClick={() => {
                    void action("edit", { page: page.page, text })?.then(
                      (value) => {
                        if (value)
                          void api(`/guides/${job.id}/pages/${page.page}`)
                            .then((fresh) => {
                              setPage(fresh);
                              setText(fresh.guidance);
                              setError("");
                            })
                            .catch(issue);
                      },
                    );
                  }}
                >
                  Save guide page draft
                </Button>
                <Button
                  variant="outline"
                  disabled={
                    busy ||
                    disabled ||
                    dirty ||
                    pageConflict ||
                    job.pageRefs.find((p) => p.page === page.page)?.reviewed ||
                    job.state !== "ready"
                  }
                  onClick={() => void action("review", { page: page.page })}
                >
                  Mark page {page.page} reviewed
                </Button>
              </div>
              {pageConflict && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void api(`/guides/${job.id}/pages/${page.page}`)
                      .then((fresh) => {
                        setPage(fresh);
                        setText(fresh.guidance);
                        setError("");
                      })
                      .catch(issue)
                      .finally(() => setBusy(false));
                  }}
                >
                  Reload current page and discard local edits
                </Button>
              )}
            </>
          )}
          {job.state === "ready" && (
            <>
              <label className="block text-sm">
                Sample support question
                <Input
                  aria-label="Guide sample question"
                  value={sample}
                  maxLength={500}
                  onChange={(e) => setSample(e.target.value)}
                />
              </label>
              <Button
                variant="outline"
                disabled={busy || dirty}
                onClick={() => {
                  void run(`/guides/${job.id}/preview`, { sample }).then(
                    (value) => {
                      if (value) setReply(value.reply);
                    },
                  );
                }}
              >
                Preview guide reply — free
              </Button>
              {reply && (
                <p className="state-callout p-3 whitespace-pre-wrap text-sm max-h-80 overflow-auto">
                  {reply}
                </p>
              )}
              <label className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={ack}
                  disabled={busy || disabled || dirty}
                  onChange={(e) => setAck(e.target.checked)}
                />
                <span>
                  I reviewed every page and resolved source omissions,
                  uncertainty, conflicting amounts, dates and eligibility. This
                  guide is private to this UNO.
                </span>
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  disabled={
                    busy ||
                    disabled ||
                    dirty ||
                    !ack ||
                    job.pageRefs.some((p) => !p.reviewed)
                  }
                  onClick={() => void publish()}
                >
                  Publish reviewed guide
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || disabled || dirty}
                  onClick={() => void action("rebase")}
                >
                  Compare and rebase guide
                </Button>
              </div>
              <p className="panel-note">
                Publishing creates an immutable knowledge revision. Use the
                knowledge history below to archive or restore a publication.
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}
