import { useSettingsDirty } from "../lib/settings-navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { LunaGuides } from "./luna-guides";
import {
  GoogleOCRConsent,
  ocrConsentFields,
  type OCRProfile,
} from "./luna-ocr-consent";

type Source = {
  id: string;
  type: string;
  text: string;
  uncertain?: boolean;
  pageCount?: number;
  pages?: {
    page: number;
    text: string;
    nativeText?: string;
    uncertain: boolean;
  }[];
};
type Knowledge = {
  ocr?: OCRProfile | null;
  revision: string | null;
  draft: {
    id: string;
    text: string;
    issues: string[];
    sources: Source[];
  } | null;
  active: { id: string; text: string } | null;
  history: { id: string; action: string; createdAt: string; actor: string }[];
  jobs: {
    id: string;
    state: string;
    error?: string;
    text?: string;
    imageAvailable: boolean;
    pageCount?: number;
  }[];
  imageEnabled: boolean;
  textOnly?: boolean;
  remainingImports: number;
  retentionDays: number;
  sharedRevisionId: string;
};
const issueLabel: Record<string, string> = {
  commercial_terms:
    "Check monetary and eligibility terms against the source and account configuration.",
  date_or_cadence:
    "Check dates and payout cadence. Unconfirmed details must remain unknown.",
  image_transcription:
    "Compare extracted text with the original file and correct transcription errors.",
  protected_split:
    "Remove numeric split claims. The actual account configuration is authoritative.",
  potential_conflict:
    "Resolve conflicting amounts against the original sources.",
  untrusted_instructions:
    "Remove instructions that ask AI suggested replies to ignore protections or execute actions before publishing.",
};
const blocksPublication = (issue: string) =>
  ["untrusted_instructions", "protected_split"].includes(issue);
async function request(path = "", body?: unknown, signal?: AbortSignal) {
  const response = await fetch("/api/settings/luna/knowledge" + path, {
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
  const result = await response.json();
  if (!response.ok || result.ok !== true)
    throw new Error(result?.error?.code ?? "KNOWLEDGE_UNAVAILABLE");
  return result.data;
}
const errorText = (cause: unknown) => {
  const code = cause instanceof Error ? cause.message : "";
  return (
    (
      {
        OWNER_BETA_PAUSED: "Beta testing is paused. Start a manual test session in Settings before extracting a visual file. Your published knowledge is kept.",
        ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED: "Review Privacy choices to allow Google OCR under the current terms. No new OCR transfer was authorized.",
        ACCOUNT_ACCEPTANCE_UNAVAILABLE: "Privacy acceptance could not be checked. Retry when NodeHub is available; OCR is blocked.",
        KNOWLEDGE_CHANGED:
          "Knowledge changed in another request. Refresh and compare before saving.",
        KNOWLEDGE_DRAFT_STALE:
          "The published version changed. Refresh and save a new draft before publishing.",
        LUNA_OWNER_REQUIRED:
          "Only the account owner can manage support knowledge.",
        KNOWLEDGE_IMAGE_UNAVAILABLE:
          "Screenshot extraction is awaiting provider and spending approval. Text editing remains available.",
        KNOWLEDGE_IMPORT_LIMIT:
          "The ten-import allowance is exhausted. A new reviewed budget is required.",
        KNOWLEDGE_POLICY_SIZE:
          "Use at most 16 paragraphs, with at most 1,200 characters in each paragraph.",
        KNOWLEDGE_STORAGE_LIMIT:
          "Knowledge storage is full. Contact the platform administrator before importing more evidence.",
        KNOWLEDGE_HISTORY_LIMIT:
          "The 50-version history allowance is full. Contact the platform administrator before publishing another version.",
        KNOWLEDGE_IMAGE_INVALID:
          "Choose a verified PNG, JPEG or PDF no larger than 500 KB.",
        KNOWLEDGE_IMAGE_DIMENSIONS:
          "The image must be at most 4096 pixels per side and 8 megapixels.",
        KNOWLEDGE_IMAGE_RESOURCE_LIMIT:
          "This image needs more decoder memory than the current allowance. Re-export a lower-resolution or smaller section.",
        KNOWLEDGE_TEXT_ONLY:
          "PDF and image imports are temporarily unavailable. Use a complete UTF-8 text or Markdown support guide.",
        KNOWLEDGE_PDF_INVALID:
          "This PDF is malformed. Re-export it from its source application and try again.",
        KNOWLEDGE_PDF_ENCRYPTED:
          "Password-protected PDFs are unsupported. Export an unlocked copy you are authorized to use.",
        KNOWLEDGE_PDF_PAGE_LIMIT:
          "This PDF exceeds 5 pages. Split it into labeled sections of at most 5 pages, then review and consolidate the relevant guidance.",
        KNOWLEDGE_PDF_TEXT_LIMIT:
          "This PDF exceeds 12,000 extracted characters. Import shorter labeled sections; no pages were silently omitted.",
        KNOWLEDGE_PDF_RESOURCE_LIMIT:
          "This PDF exceeds the decoded resource allowance. Re-export a simpler, lower-resolution copy or smaller section.",
        KNOWLEDGE_PDF_ENCODING_UNSUPPORTED:
          "This PDF uses unsupported stream encoding or indirect stream metadata. Re-export a flattened PDF with direct stream lengths and standard Flate/JPEG compression.",
        KNOWLEDGE_REVIEW_REQUIRED:
          "Remove numeric split claims and unsafe source instructions before publishing. Review other facts against your sources.",
        KNOWLEDGE_TEXT_INVALID:
          "Enter a support question or valid draft text before continuing.",
      } as Record<string, string>
    )[code] ??
    "Support knowledge is unavailable. Refresh to check the current state."
  );
};

export function LunaKnowledge({ demo = false, privateBeta = false }: { demo?: boolean; privateBeta?: boolean }) {
  const [state, setState] = useState<Knowledge | null>(null),
    [content, setContent] = useState(""),
    [question, setQuestion] = useState(""),
    [preview, setPreview] = useState<{
      reply: string;
      mode: string;
      sourceIds: string[];
      issues: string[];
    } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [previewBusy, setPreviewBusy] = useState(false),
    [previewFailed, setPreviewFailed] = useState(false),
    [consent, setConsent] = useState(false),
    [fileType, setFileType] = useState("");
  const [original, setOriginal] = useState<{
    id: string;
    url: string;
    mime: string;
  } | null>(null);
  const pending = useRef<Record<string, unknown> | null>(null);
  const active = useRef<AbortController | null>(null),
    file = useRef<HTMLInputElement>(null);
  const accept = (value: Knowledge) => {
    setState(value);
    setContent(value.draft?.text ?? value.active?.text ?? "");
    setPreview(null);
    setPreviewFailed(false);
    pending.current = null;
    setOriginal(null);
  };
  useEffect(() => {
    setConsent(false);
  }, [
    state?.ocr?.provider,
    state?.ocr?.termsVersion,
    state?.ocr?.configurationId,
  ]);
  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    const update = () => { void request("", undefined, controller.signal).then(value => { if (!controller.signal.aborted) setState(previous => previous ? { ...previous, ocr: value.ocr } : previous); }).catch(() => {}); };
    window.addEventListener("nodehub-privacy-updated", update);
    return () => { controller.abort(); window.removeEventListener("nodehub-privacy-updated", update); };
  }, [demo]);
  useEffect(() => {
    if (demo) return;
    const controller = new AbortController();
    active.current = controller;
    void request("", undefined, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) accept(value);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(errorText(cause));
      });
    return () => {
      controller.abort();
      active.current?.abort();
    };
  }, [demo]);
  useEffect(() => {
    if (busy || !state?.jobs.some((j) => ["queued", "running"].includes(j.state)))
      return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void request("", undefined, controller.signal)
        .then((value) => {
          if (controller.signal.aborted) return;
          setState(value);
          if (value.revision !== state.revision) {
            setPreview(null);
            setPreviewFailed(false);
            pending.current = null;
          }
          if (value.draft?.id !== state.draft?.id) {
            setContent(value.draft?.text ?? value.active?.text ?? "");
            setPreview(null);
          }
        })
        .catch((cause) => {
          if (!controller.signal.aborted) setError(errorText(cause));
        });
    }, 1500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [state, busy]);
  async function perform(
    action: string,
    extra: Record<string, unknown> = {},
    retry = false,
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setPreviewFailed(false);
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    try {
      const command =
        retry && pending.current
          ? pending.current
          : {
              action,
              revision: state?.revision ?? null,
              ...(["publish", "archive", "rollback", "import"].includes(action)
                ? { idempotencyKey: crypto.randomUUID() }
                : {}),
              ...extra,
            };
      pending.current = command;
      const value = await request("", command, controller.signal);
      if (!controller.signal.aborted) {
        pending.current = null;
        accept(value);
        setNotice(
          action === "save"
            ? "Draft saved. Review sources and preview before publishing."
            : action === "import"
              ? "Private screenshot or PDF queued. Extraction never publishes automatically."
              : "Publication updated. New replies will use the current snapshot.",
        );
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function previewDraft() {
    if (busy || dirty || !state?.draft || !question.trim()) return;
    setBusy(true);
    setPreviewBusy(true);
    setPreviewFailed(false);
    setPreview(null);
    setError("");
    setNotice("");
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    try {
      const value = await request("/preview", {
        revision: state.revision,
        question,
      }, controller.signal);
      if (!controller.signal.aborted) setPreview(value);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(errorText(cause));
        setPreviewFailed(true);
      }
    } finally {
      if (!controller.signal.aborted) {
        setBusy(false);
        setPreviewBusy(false);
      }
    }
  }
  async function upload() {
    const image = file.current?.files?.[0];
    if (!image || (!(state?.ocr ? state.ocr.googleAccepted : consent) && image.type !== "application/pdf")) return;
    if (
      image.size > 512000 ||
      !["image/png", "image/jpeg", "application/pdf"].includes(image.type)
    ) {
      setError("Choose a PNG, JPEG or PDF no larger than 500 KB.");
      return;
    }
    const bytes = new Uint8Array(await image.arrayBuffer());
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    if (file.current) file.current.value = "";
    await perform("import", {
      image: btoa(binary),
      mime: image.type,
      consent: state?.ocr ? state.ocr.googleAccepted === true : consent,
      ...ocrConsentFields(state?.ocr),
    });
    setConsent(false);
    setFileType("");
  }
  const dirty = content !== (state?.draft?.text ?? state?.active?.text ?? "");
  useSettingsDirty(!demo && dirty, !demo && (busy || previewBusy));
  return (
    <section
      aria-labelledby="luna-knowledge-title"
      className="border-t pt-5 space-y-4"
    >
      <div>
        <h3 id="luna-knowledge-title" className="text-lg font-semibold">
          Support knowledge
        </h3>
        <p className="panel-note">
          Private policies, branding, contacts and response preferences for this
          UNO. Reviewed general Unetwork guidance is shared separately. Chat
          memory does not sync here.
        </p>
      </div>
      {privateBeta && !demo && <p className="state-callout p-3 text-sm" role="note"><strong>Private beta knowledge</strong><br />Import your own text or Markdown, review the extracted content and publish it for this beta account. Storage is isolated from production: existing production publications are not shared, and publishing here does not update production. This does not enable AI replies or paid extraction.</p>}
      {demo ? (
        <p className="state-callout p-3 text-sm">
          Connect your own account to manage private knowledge.
        </p>
      ) : (
        <>
          <p className="panel-note">
            Knowledge cannot change transactions or override your configured
            split. Every import stays a draft until you publish. Security and
            action protections remain controlled by NodeHub.
          </p>
          <LunaGuides
            disabled={busy || dirty}
            onPublished={() => {
              void request()
                .then(accept)
                .catch((cause) => setError(errorText(cause)));
            }}
          />
          {error && (
            <div className="space-y-2">
              <p role="alert" className="state-callout p-3 text-sm">
                {error}
              </p>
              {previewFailed ? <Button variant="outline" disabled={busy || dirty} onClick={() => void previewDraft()}>Retry preview</Button> : pending.current && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void perform(String(pending.current?.action), {}, true)
                  }
                >
                  Retry last request
                </Button>
              )}
            </div>
          )}
          {notice && (
            <p role="status" className="state-callout p-3 text-sm">
              {notice}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <span className="panel-note">
              {state?.active
                ? "Published tenant knowledge"
                : "Shared guidance only"}{" "}
              · {state?.sharedRevisionId ?? "Loading"}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void request()
                  .then((value) => {
                    if (dirty) {
                      setState(value);
                      setPreview(null);
                      setPreviewFailed(false);
                      pending.current = null;
                      setNotice(
                        "Current version refreshed. Your unsaved text is preserved; compare the source evidence before saving.",
                      );
                    } else accept(value);
                    setError("");
                  })
                  .catch((cause) => setError(errorText(cause)))
                  .finally(() => setBusy(false));
              }}
            >
              Refresh knowledge
            </Button>
          </div>
          {state && (
            <>
              <label
                htmlFor="luna-knowledge-text"
                className="block text-sm font-medium"
              >
                Editable draft
              </label>
              <textarea
                id="luna-knowledge-text"
                className="w-full min-h-48 rounded-md border bg-transparent p-3 text-sm"
                maxLength={12000}
                value={content}
                disabled={
                  busy ||
                  state?.jobs.some((j) =>
                    ["queued", "running"].includes(j.state),
                  )
                }
                onChange={(event) => {
                  setContent(event.target.value);
                  setPreview(null);
                  setPreviewFailed(false);
                  pending.current = null;
                }}
                aria-describedby="luna-knowledge-help"
              />
              <p id="luna-knowledge-help" className="panel-note">
                Up to 12,000 characters. Use one policy per paragraph. Each
                paragraph must be at most 1200 characters, up to 16 paragraphs.
                Include verified terms and say which facts are unknown. Do not
                paste secrets or customer conversations.
              </p>
              <Button
                disabled={busy || !content.trim()}
                onClick={() => void perform("save", { text: content })}
              >
                Save draft
              </Button>
              {state.textOnly ? (
                <p className="panel-note">PDF and image imports are temporarily unavailable. Use a complete text or Markdown support guide below.</p>
              ) : <fieldset
                disabled={busy || dirty}
                className="border-t pt-4 space-y-3"
              >
                <legend className="text-sm font-medium">
                  Import a screenshot or PDF
                </legend>
                <p className="panel-note">
                  PNG/JPEG/PDF, 500 KB. Images: 4096 pixels per side and 8
                  megapixels. PDFs: all pages, up to 5 pages and 12,000
                  extracted characters. Split longer guides into clearly labeled
                  sections; nothing is silently truncated. Private originals
                  expire after {state.retentionDays} days. Source text and
                  published history remain for audit.
                </p>
                <Input
                  ref={file}
                  id="luna-knowledge-image"
                  aria-label="Private screenshot or PDF"
                  type="file"
                  accept={
                    state.imageEnabled
                      ? "image/png,image/jpeg,application/pdf"
                      : "application/pdf"
                  }
                  onChange={(event) => {
                    setFileType(event.target.files?.[0]?.type ?? "");
                    setConsent(false);
                  }}
                />
                {state.ocr ? <p className="panel-note"><GoogleOCRConsent profile={state.ocr} /></p> : <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={consent}
                    disabled={!state.imageEnabled}
                    onChange={(event) => setConsent(event.target.checked)}
                  />
                  <span>
                      I authorize this file to be sent to my configured OpenAI
                      project for extraction with store=false. I accept its
                      retention terms and a separate US$0.10 reservation per
                      import, up to ten imports (US$1 total). Errors consume
                      reservations. This is separate from reply consent. The
                      preview below uses local rules and costs nothing.
                    </span>
                </label>}
                <Button
                  variant="outline"
                  disabled={
                    busy ||
                    dirty ||
                    (!(state.ocr ? state.ocr.googleAccepted : consent) && fileType !== "application/pdf") ||
                    (!state.imageEnabled && fileType !== "application/pdf")
                  }
                  onClick={() => void upload()}
                >
                  Extract private source
                </Button>
                <p className="panel-note">
                  {state.imageEnabled
                    ? state.ocr
                      ? `${state.ocr.usedUnits} / ${state.ocr.maxUnits} Google OCR pages reserved; $${(state.ocr.reservedMicros / 1000000).toFixed(4)} / $${(state.ocr.maxMicros / 1000000).toFixed(2)} cumulative.`
                      : `${state.remainingImports} import reservations remaining.`
                    : "Visual OCR is disabled pending separate provider and spending approval. Native-only PDFs can be extracted locally without consent or inference charges."}
                  {dirty ? " Save your text edits before importing." : ""}
                </p>
              </fieldset>}
              {state.jobs.map((job) => (
                <div key={job.id} className="state-callout p-3 text-sm">
                  <p>
                    Import: {job.state}
                    {job.pageCount
                      ? ` - all ${job.pageCount} PDF pages included; compare every page before publication`
                      : ""}
                    {job.error
                      ? " — extraction unavailable; reservation retained."
                      : ""}
                  </p>
                  {["queued", "running"].includes(job.state) && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void perform("cancel", { jobId: job.id })}
                    >
                      Cancel import
                    </Button>
                  )}
                  {["queued", "running"].includes(job.state) && (
                    <p className="panel-note">
                      Cancellation prevents draft updates. An already started
                      provider call may finish; its reservation remains charged.
                    </p>
                  )}
                  {job.imageAvailable && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        if (original?.id === job.id) {
                          setOriginal(null);
                          return;
                        }
                        setBusy(true);
                        void request("/images/" + job.id)
                          .then((value) => {
                            if (
                              value.image &&
                              [
                                "image/png",
                                "image/jpeg",
                                "application/pdf",
                              ].includes(value.mime)
                            )
                              setOriginal({
                                id: job.id,
                                mime: value.mime,
                                url: `data:${value.mime};base64,${value.image}`,
                              });
                            else
                              setNotice(
                                "The private original has expired. Source text remains in the audit history.",
                              );
                          })
                          .catch((cause) => setError(errorText(cause)))
                          .finally(() => setBusy(false));
                      }}
                    >
                      View original source
                    </Button>
                  )}
                  {original?.id === job.id &&
                    original.mime === "application/pdf" && (
                      <a
                        href={original.url}
                        download="private-support-guide.pdf"
                        className="underline"
                      >
                        Download private original PDF for page comparison
                      </a>
                    )}
                  {original?.id === job.id &&
                    original.mime !== "application/pdf" && (
                      <img
                        src={original.url}
                        alt="Private screenshot or PDF source"
                        className="mt-3 max-h-96 max-w-full object-contain"
                      />
                    )}
                  {job.state === "conflict" && (
                    <>
                      <p>
                        The draft changed during extraction. Compare this source
                        and copy only verified content into your draft.
                      </p>
                      <pre className="whitespace-pre-wrap break-words">
                        {job.text}
                      </pre>
                    </>
                  )}
                </div>
              ))}
              {state.draft && (
                <>
                  <details className="border-t pt-3">
                    <summary className="cursor-pointer text-sm font-medium">
                      Source evidence ({state.draft.sources.length})
                    </summary>
                    {state.draft.sources.map((source) => (
                      <div key={source.id} className="py-3 text-sm">
                        <p>
                          {source.type}
                          {source.uncertain ? " · uncertain transcription" : ""}
                        </p>
                        <pre className="whitespace-pre-wrap break-words panel-note">
                          {source.text}
                          {source.pages?.map(
                            (p) =>
                              `\nPage ${p.page}: ${p.uncertain ? "uncertain" : "review required"}\nNative evidence: ${p.nativeText || "Scanned/visual page"}`,
                          )}
                        </pre>
                      </div>
                    ))}
                  </details>
                  <div className="space-y-2">
                    <label
                      htmlFor="luna-knowledge-question"
                      className="block text-sm font-medium"
                    >
                      Sample support question
                    </label>
                    <Input
                      id="luna-knowledge-question"
                      value={question}
                      maxLength={500}
                      disabled={busy}
                      onChange={(event) => {
                        setQuestion(event.target.value);
                        setPreview(null);
                        setPreviewFailed(false);
                      }}
                    />
                    <p className="panel-note">Free local preview of relevant draft guidance. No model reply is generated or sent; AI suggested replies generation remains controlled separately.</p>
                    {dirty && <p role="status" className="panel-note">Save your draft changes before previewing or publishing.</p>}
                    <Button
                      variant="outline"
                      disabled={busy || dirty || !question.trim()}
                      onClick={() => void previewDraft()}
                    >
                      {previewBusy ? "Preparing preview…" : "Preview sample reply"}
                    </Button>
                    {previewBusy && <Button variant="ghost" onClick={() => {
                      active.current?.abort();
                      setBusy(false);
                      setPreviewBusy(false);
                      setNotice("Preview canceled. Your saved draft is unchanged.");
                    }}>Cancel preview</Button>}
                    {preview && (
                      <div
                        role="status"
                        className="state-callout p-3 text-sm space-y-2"
                      >
                        <p className="font-medium">Local draft guidance</p>
                        <p className="whitespace-pre-wrap">{preview.reply}</p>
                        {preview.issues?.length > 0 && <p className="panel-note">Draft evidence needs review before use in a customer reply. Unconfirmed terms and payment dates remain unknown.</p>}
                        <p className="panel-note">
                          {preview.mode}. Sources:{" "}
                          {preview.sourceIds.join(", ") || "No matching source"}
                        </p>
                      </div>
                    )}
                  </div>
                  <div className="space-y-3">
                    {state.draft.issues.some(blocksPublication) && <p role="status" className="state-callout p-3 text-sm">Edit and save this draft before publishing: {state.draft.issues.filter(blocksPublication).map(i => issueLabel[i]).join(" ")}</p>}
                    {state.draft.issues.some(i => !blocksPublication(i)) && <details><summary className="cursor-pointer text-sm">Source review notes</summary><ul className="panel-note mt-2 list-disc pl-5 space-y-1">{state.draft.issues.filter(i => !blocksPublication(i)).map(i => <li key={i}>{issueLabel[i] ?? i}</li>)}</ul></details>}
                    <p className="panel-note">Publishing confirms you reviewed this saved draft for your UNO. It stays private to this account. Unconfirmed terms and payout dates remain unknown.</p>
                    <Button
                      disabled={
                        busy ||
                        dirty ||
                        state.draft.issues.some(blocksPublication)
                      }
                      onClick={() =>
                        void perform("publish", {
                          draftId: state.draft?.id,
                          reviewed: true,
                          reviewedIssues: state.draft?.issues ?? [],
                        })
                      }
                    >
                      Publish Reviewed Knowledge
                    </Button>
                  </div>
                </>
              )}
              {state.active && (
                <Button
                  variant="outline"
                  disabled={busy || dirty}
                  onClick={() => void perform("archive")}
                >
                  Archive tenant knowledge
                </Button>
              )}
              <details className="border-t pt-3">
                <summary className="cursor-pointer text-sm font-medium">
                  Version history ({state.history.length})
                </summary>
                {state.history.map((revision) => (
                  <div
                    key={revision.id}
                    className="flex flex-wrap justify-between items-center gap-2 py-3 text-sm"
                  >
                    <span className="break-all">
                      {revision.action} ·{" "}
                      {new Date(revision.createdAt).toLocaleString()} ·{" "}
                      {revision.id}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || dirty}
                      onClick={() =>
                        void perform("rollback", { targetId: revision.id })
                      }
                    >
                      Restore this version
                    </Button>
                  </div>
                ))}
              </details>
            </>
          )}
        </>
      )}
    </section>
  );
}
