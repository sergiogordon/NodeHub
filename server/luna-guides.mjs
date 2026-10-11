import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { validateKnowledgePDF } from "./knowledge-pdf.mjs";
import {
  knowledgeIssues,
  verifyGuideJPEG,
  retrieveKnowledge,
  SHARED_POLICIES,
} from "./luna-knowledge.mjs";
const fail = (code, status = 400) =>
  Object.assign(new Error(code), { code, status });
const hash = async (value) =>
  Buffer.from(await crypto.subtle.digest("SHA-256", value)).toString("hex");
const stableKey = (value) => {
  if (typeof value !== "string" || !/^[-a-zA-Z0-9_]{8,96}$/.test(value))
    throw fail("GUIDE_KEY_INVALID");
  return value;
};
const stamp = (clock) => new Date(clock()).toISOString();
const amounts = (text) =>
  [...new Set(text.match(/\$\s*\d+(?:\.\d+)?/g) ?? [])].slice(0, 2);
const guideIssues = (job) => [
  ...new Set([
    ...job.pageRefs.flatMap((p) => p.issues),
    ...([...new Set(job.pageRefs.flatMap((p) => p.amounts ?? []))].length > 1
      ? ["potential_conflict"]
      : []),
  ]),
];
function sectionText(text, size = 1100) {
  const sections = [];
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(offset + size, text.length);
    if (
      end < text.length &&
      text.charCodeAt(end - 1) >= 0xd800 &&
      text.charCodeAt(end - 1) <= 0xdbff
    )
      end--;
    sections.push(text.slice(offset, end));
    offset = end;
  }
  return sections.length
    ? sections
    : ["[No readable text: review original page]"];
}
export function createGuideService({
  store,
  assertOwner,
  extract,
  authorizeVisual,
  knowledgeSnapshot,
  retentionDays = 7,
  now = Date.now,
  ocrProfile = null,
  textOnly = false,
} = {}) {
  const owner = (s) => {
    assertOwner(s);
    if (!store) throw fail("GUIDE_STORAGE_UNAVAILABLE", 503);
    return s.tenantId;
  };
  const load = async (s, id) => {
    const job = await store.load(owner(s), id);
    if (!job) throw fail("GUIDE_NOT_FOUND", 404);
    return job;
  };
  const save = async (s, old, next, extra = {}) => {
    owner(s);
    next.revision = randomUUID();
    next.updatedAt = stamp(now);
    await store.save(s.tenantId, old, next, extra);
    return next;
  };
  const publicJob = (job) => ({
    ...structuredClone(job),
    issues: guideIssues(job),
  });
  async function status(s) {
    const jobs = await store.list(owner(s));
    return {
      jobs: jobs.map(publicJob),
      textOnly,
      reservedCents: await store.budget(s.tenantId),
      budgetCents: 400,
      maxFileBytes: 8388608,
      maxPages: 80,
      batchPages: 2,
      maxGuideChars: 240000,
      ocr: ocrProfile ? await ocrProfile(s) : null,
    };
  }
  async function upload(s, body, { assertSession = () => {} } = {}) {
    const tenant = owner(s);
    if (textOnly && body.mime !== "text/plain" && body.mime !== "text/markdown")
      throw fail("KNOWLEDGE_TEXT_ONLY", 503);
    stableKey(body.idempotencyKey);
    if (
      !["application/pdf", "text/plain", "text/markdown"].includes(body.mime) ||
      typeof body.file !== "string" ||
      body.file.length > 11184812 ||
      typeof body.name !== "string" ||
      body.name.length > 120 ||
      /[\x00-\x1f]/.test(body.name)
    )
      throw fail("GUIDE_FILE_INVALID");
    const bytes = Buffer.from(body.file, "base64");
    if (
      !bytes.length ||
      bytes.length > 8388608 ||
      bytes.toString("base64") !== body.file
    )
      throw fail("GUIDE_FILE_INVALID");
    if (
      body.mime === "application/pdf" &&
      bytes.subarray(0, 5).toString() !== "%PDF-"
    )
      throw fail("KNOWLEDGE_PDF_INVALID");
    if (body.mime !== "application/pdf") {
      let source;
      try {
        source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        throw fail("GUIDE_FILE_INVALID");
      }
      if (source.length > 240000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(source))
        throw fail("GUIDE_TEXT_LIMIT");
    }
    const digest = await hash(bytes),
      identity = await hash(
        new TextEncoder().encode(tenant + ":" + body.idempotencyKey),
      ),
      id = `${identity.slice(0, 8)}-${identity.slice(8, 12)}-4${identity.slice(13, 16)}-a${identity.slice(17, 20)}-${identity.slice(20, 32)}`;
    let existing = await store.load(tenant, id);
    if (
      existing &&
      (existing.digest !== digest ||
        existing.mime !== body.mime ||
        existing.name !== body.name)
    )
      throw fail("GUIDE_KEY_REUSED", 409);
    if (existing?.state !== "uploading" && existing) return existing;
    const profile = ocrProfile ? await ocrProfile(s) : null;
    const google = profile?.provider === "google-cloud-vision" && body.ocrProvider === profile.provider;
    const approval = google && profile.googleAccepted ? await authorizeVisual(s, body) : null;
    const snapshot = await knowledgeSnapshot(s);
    const job = existing ?? {
      id,
      revision: randomUUID(),
      name: body.name,
      mime: body.mime,
      digest,
      fileBytes: bytes.length,
      base64Length: body.file.length,
      createdAt: stamp(now),
      expiresAt: new Date(now() + retentionDays * 86400000).toISOString(),
      state: "uploading",
      baseSnapshotId: snapshot.snapshotId,
      pageCount: 0,
      completedPages: 0,
      pageRefs: [],
      batches: [],
      totalChars: 0,
      consent: google ? Boolean(approval) : body.consent === true,
      ocrProvider: body.ocrProvider ?? "openai",
      ocrTermsVersion: body.ocrTermsVersion ?? null,
      ocrConfigurationId: body.ocrConfigurationId ?? null,
      consentActor: s.subjectId,
      consentAt: approval?.acceptance?.acceptedAt ?? (body.consent === true && !google ? stamp(now) : null),
      ...(approval?.acceptance ? { accountAcceptance: approval.acceptance } : {}),
      operations: [],
    };
    if (!existing) {
      try {
        await assertSession();
        await store.create(tenant, job);
      } catch (error) {
        existing = await store.load(tenant, id);
        if (!existing || existing.digest !== digest) throw error;
      }
    }
    await store.putFile(tenant, id, body.file);
    await assertSession();
    const latest = await load(s, id);
    if (latest.state !== "uploading") return latest;
    latest.state = "queued";
    return save(s, latest.revision, latest);
  }
  async function action(s, body, { assertSession = () => {} } = {}) {
    stableKey(body.idempotencyKey);
    const job = await load(s, body.jobId),
      old = job.revision;
    const finish = async (extra) => {
      await assertSession();
      return save(s, old, job, extra);
    };
    const fingerprint = await hash(
      new TextEncoder().encode(JSON.stringify(body)),
    );
    const prior = job.operations.find((o) => o.key === body.idempotencyKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw fail("GUIDE_KEY_REUSED", 409);
      return job;
    }
    if (body.revision !== old) throw fail("GUIDE_CHANGED", 409);
    if (job.operations.length >= 240) throw fail("GUIDE_OPERATION_LIMIT", 429);
    if (body.action === "cancel") {
      job.state = "cancelled";
      job.cancelledAt = stamp(now);
      job.cancelledBy = s.subjectId;
    } else if (body.action === "resume") {
      if (now() >= Date.parse(job.expiresAt) || job.purged)
        throw fail("GUIDE_FILE_EXPIRED", 410);
      if (job.state === "running" && now() < Date.parse(job.leaseExpiresAt))
        throw fail("GUIDE_RUNNING", 409);
      if (job.pending?.phase === "dispatched") job.state = "uncertain";
      if (job.state === "uncertain" && body.retryUncertain !== true)
        throw fail("GUIDE_UNCERTAIN_REVIEW", 409);
      if (job.state === "uncertain") {
        job.pending = null;
        job.retryAudit = {
          actor: s.subjectId,
          at: stamp(now),
          reason: "explicit retry of uncertain charged batch",
        };
      }
      const profile = ocrProfile ? await ocrProfile(s) : null;
      if (body.consent === true || (profile?.googleAccepted && body.ocrProvider === "google-cloud-vision")) {
        if (body.ocrProvider && body.ocrProvider !== job.ocrProvider)
          throw fail("KNOWLEDGE_PROVIDER_CHANGED", 409);
        const approval = ocrProfile ? await authorizeVisual(s, body) : null;
        job.consent = true;
        job.ocrProvider = body.ocrProvider ?? job.ocrProvider;
        job.ocrTermsVersion = body.ocrTermsVersion ?? job.ocrTermsVersion;
        job.ocrConfigurationId =
          body.ocrConfigurationId ?? job.ocrConfigurationId;
        job.consentActor = s.subjectId;
        job.consentAt = approval?.acceptance?.acceptedAt ?? stamp(now);
        if (approval?.acceptance) job.accountAcceptance = approval.acceptance;
      }
      if (job.state !== "ready") job.state = "queued";
      job.error = null;
    } else if (body.action === "rebase") {
      if (job.state === "running") throw fail("GUIDE_RUNNING", 409);
      job.baseSnapshotId = (await knowledgeSnapshot(s)).snapshotId;
    } else if (body.action === "edit") {
      if (job.state !== "ready") throw fail("GUIDE_NOT_READY", 409);
      const ref = job.pageRefs.find((p) => p.page === body.page);
      if (!ref) throw fail("GUIDE_PAGE_NOT_FOUND", 404);
      const page = await store.page(s.tenantId, ref.revision);
      if (
        typeof body.text !== "string" ||
        body.text.length > 42000 ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body.text)
      )
        throw fail("GUIDE_TEXT_LIMIT");
      page.guidance = body.text;
      page.revision = randomUUID();
      page.sections = makeSections(job, page);
      const issues = knowledgeIssues(body.text, true);
      job.pageRefs = job.pageRefs.map((p) =>
        p.page === body.page
          ? {
              ...p,
              reviewed: false,
              revision: page.revision,
              sectionCount: page.sections.length,
              issues,
              chars: body.text.length,
              amounts: amounts(body.text),
            }
          : p,
      );
      job.totalChars = job.pageRefs.reduce((n, p) => n + p.chars, 0);
      if (job.totalChars > 240000) throw fail("GUIDE_TEXT_LIMIT");
      job.operations.push({ key: body.idempotencyKey, fingerprint });
      return finish({ pages: [page] });
    } else if (body.action === "review") {
      if (job.state !== "ready") throw fail("GUIDE_NOT_READY", 409);
      const ref = job.pageRefs.find((p) => p.page === body.page);
      if (!ref) throw fail("GUIDE_PAGE_NOT_FOUND", 404);
      if (
        ref.issues.some((i) =>
          ["untrusted_instructions", "protected_split"].includes(i),
        )
      )
        throw fail("KNOWLEDGE_REVIEW_REQUIRED", 409);
      ref.reviewed = true;
      ref.reviewedBy = s.subjectId;
      ref.reviewedAt = stamp(now);
    } else throw fail("GUIDE_COMMAND_INVALID");
    job.operations.push({ key: body.idempotencyKey, fingerprint });
    return finish();
  }
  function makeSections(job, page) {
    return sectionText(page.guidance).map((content, i) => ({
      policyId: `tenant-guide-${job.id}-${page.page}-${i}`,
      category: "general",
      content,
      sourceId: `guide:${job.id}:page:${page.page}`,
      evidenceSourceIds: [`file:${job.digest}:page:${page.page}`],
      fileId: job.id,
      page: page.page,
      pageRevision: page.revision,
      extractionProvider:
        page.ocrUsage?.provider ??
        (page.visualText === null ? "local" : "openai"),
      extractionTermsVersion:
        page.ocrUsage?.provider === "google-cloud-vision"
          ? job.ocrTermsVersion
          : null,
      authority: "Account owner reviewed private guide",
      customerSafe: true,
      effectiveAt: job.createdAt,
      supersedes: null,
    }));
  }
  async function page(s, id, number) {
    const job = await load(s, id),
      ref = job.pageRefs.find((p) => p.page === number);
    if (!ref) throw fail("GUIDE_PAGE_NOT_FOUND", 404);
    return store.page(s.tenantId, ref.revision);
  }
  async function original(s, id) {
    const job = await load(s, id);
    return {
      file: await store.file(s.tenantId, id),
      mime: job.mime,
      name: job.name,
    };
  }
  async function step(s, id, { assertSession = () => {} } = {}) {
    let job = await load(s, id);
    if (textOnly && job.mime !== "text/plain" && job.mime !== "text/markdown")
      throw fail("KNOWLEDGE_TEXT_ONLY", 503);
    if (job.state === "running") {
      if (now() < Date.parse(job.leaseExpiresAt)) return job;
      job.state = job.pending?.phase === "dispatched" ? "uncertain" : "paused";
      job.error = "GUIDE_LEASE_EXPIRED";
      return save(s, job.revision, job);
    }
    if (job.state !== "queued") return job;
    if (now() >= Date.parse(job.expiresAt) || job.purged) {
      job.state = "expired";
      return save(s, job.revision, job);
    }
    const lease = randomUUID();
    job.state = "running";
    job.lease = lease;
    job.leaseExpiresAt = new Date(now() + 45000).toISOString();
    job = await save(s, job.revision, job);
    const current = async () => {
      await assertSession();
      const latest = await load(s, id);
      if (latest.state !== "running" || latest.lease !== lease || now() >= Date.parse(latest.leaseExpiresAt))
        throw fail("GUIDE_CANCELLED", 409);
      return latest;
    };
    let timer;
    const controller = new AbortController();
    const extractionDeadline = now() + 30000;
    timer = setTimeout(() => controller.abort(), 30000);
    try {
      const base64 = await store.file(s.tenantId, id),
        bytes = Buffer.from(base64, "base64");
      if ((await hash(bytes)) !== job.digest) throw fail("GUIDE_FILE_INVALID");
      let result, batchBytes;
      if (job.mime !== "application/pdf") {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          blocks = sectionText(text, 6000);
        job.pageCount = blocks.length;
        result = {
          pageCount: job.pageCount,
          pages: Array.from(
            { length: Math.min(2, job.pageCount - job.completedPages) },
            (_, i) => {
              const page = job.completedPages + i + 1,
                start = blocks
                  .slice(0, page - 1)
                  .reduce((n, t) => n + t.length, 0);
              return {
                page,
                text: blocks[page - 1],
                sourceStart: start,
                sourceEnd: start + blocks[page - 1].length,
                visual: false,
              };
            },
          ),
        };
      } else {
        if (!job.pageCount) {
          const meta = await validateKnowledgePDF(
            bytes,
            verifyGuideJPEG,
            controller.signal,
            { guide: true, metadataOnly: true },
          );
          job.pageCount = meta.pageCount;
          job = await save(s, (await current()).revision, job);
        }
        await current();
        controller.signal.throwIfAborted();
        const source = await PDFDocument.load(bytes, {
          updateMetadata: false,
          ignoreEncryption: false,
          throwOnInvalidObject: true,
        });
        const batch = await PDFDocument.create(),
          numbers = Array.from(
            { length: Math.min(2, job.pageCount - job.completedPages) },
            (_, i) => job.completedPages + i,
          );
        const copies = await batch.copyPages(source, numbers);
        copies.forEach((p) => batch.addPage(p));
        batchBytes = await batch.save({ useObjectStreams: false });
        controller.signal.throwIfAborted();
        if (batchBytes.length > 2097152) throw fail("GUIDE_BATCH_FILE_LIMIT");
        result = await validateKnowledgePDF(
          batchBytes,
          (bytes) => verifyGuideJPEG(bytes, true),
          controller.signal,
          { guide: true, startPage: 1, batchSize: 2, maxImagePixels: 8000000 },
        );
        if (result.pageCount !== numbers.length)
          throw fail("GUIDE_COVERAGE_INCOMPLETE");
        result = {
          pageCount: job.pageCount,
          pages: result.pages.map((p, i) => ({ ...p, page: numbers[i] + 1 })),
        };
      }
      await current();
      const visual = result.pages.some((p) => p.visual || !p.text.trim());
      let extracted;
      const visualIndexes = result.pages
        .map((p, i) => ({ p, i }))
        .filter(
          ({ p }) =>
            job.ocrProvider !== "google-cloud-vision" ||
            p.visual ||
            !p.text.trim(),
        )
        .map(({ i }) => i);
      if (visual) {
        if (!job.consent || !extract || !authorizeVisual) {
          job = await current();
          job.state = "approval_required";
          job.error = "GUIDE_VISUAL_APPROVAL_REQUIRED";
          return save(s, job.revision, job);
        }
        try {
          await authorizeVisual(s, {
            consent: job.consent,
            ocrProvider: job.ocrProvider,
            ocrTermsVersion: job.ocrTermsVersion,
            ocrConfigurationId: job.ocrConfigurationId,
          });
        } catch {
          job = await current();
          job.state = "approval_required";
          job.error = "GUIDE_VISUAL_APPROVAL_REQUIRED";
          return save(s, job.revision, job);
        }
        job = await current();
        if (!job.pending) {
          job.pending = {
            start: result.pages[0].page,
            end: result.pages.at(-1).page,
            phase: "reserved",
            attempt: job.batches.length + 1,
            attemptId: randomUUID(),
            reservationCents:
              job.ocrProvider === "google-cloud-vision" ? 0 : 10,
          };
          job = await save(s, job.revision, job, {
            reservation: job.pending.reservationCents,
          });
        }
        const onDispatch = async () => {
          job = await current();
          job.pending.phase = "dispatched";
          job = await save(s, job.revision, job);
        };
        if (
          job.ocrProvider === "google-cloud-vision" &&
          visualIndexes.length !== result.pages.length
        ) {
          const source = await PDFDocument.load(batchBytes),
            selected = await PDFDocument.create();
          (await selected.copyPages(source, visualIndexes)).forEach((p) =>
            selected.addPage(p),
          );
          batchBytes = await selected.save({ useObjectStreams: false });
          if (batchBytes.length > 2097152) throw fail("GUIDE_BATCH_FILE_LIMIT");
        }
        extracted = await extract({
          session: s,
          assertSession: current,
          image: Buffer.from(batchBytes).toString("base64"),
          mime: "application/pdf",
          pageCount: visualIndexes.length,
          guide: true,
          signal: controller.signal,
          deadline: extractionDeadline,
          onDispatch,
          attemptId: `${id}:${job.pending.attemptId ?? job.pending.attempt}`,
          consent: {
            consent: job.consent,
            ocrProvider: job.ocrProvider,
            ocrTermsVersion: job.ocrTermsVersion,
            ocrConfigurationId: job.ocrConfigurationId,
          },
        });
        if (
          extracted.pages?.length !== visualIndexes.length ||
          extracted.pages.some(
            (p, i) =>
              p.page !== i + 1 ||
              typeof p.text !== "string" ||
              typeof p.uncertain !== "boolean",
          )
        )
          throw fail("GUIDE_COVERAGE_INCOMPLETE");
      }
      job = await current();
      const pages = result.pages.map((native, i) => {
        const visualPage = extracted?.pages[visualIndexes.indexOf(i)],
          guidance =
            visualPage && native.text.trim()
              ? `Native source text:\n${native.text}\nVisual transcription (compare for omissions and conflicts):\n${visualPage.text}`
              : (visualPage?.text ?? native.text);
        if (
          guidance.length > 42000 ||
          /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(guidance)
        )
          throw fail("GUIDE_PAGE_TEXT_LIMIT");
        const page = {
          page: native.page,
          revision: randomUUID(),
          fileId: id,
          digest: job.digest,
          nativeText: native.text,
          sourceStart: native.sourceStart ?? null,
          sourceEnd: native.sourceEnd ?? null,
          visualText: visualPage?.text ?? null,
          ocrUsage: visualPage ? (extracted?.usage ?? null) : null,
          uncertain: Boolean(visualPage?.uncertain || !guidance.trim()),
          guidance,
          sections: [],
        };
        page.sections = makeSections(job, page);
        return page;
      });
      if (
        job.totalChars + pages.reduce((n, p) => n + p.guidance.length, 0) >
        240000
      )
        throw fail("GUIDE_TEXT_LIMIT");
      job.pageCount = result.pageCount;
      job.pageRefs.push(
        ...pages.map((p) => ({
          page: p.page,
          reviewed: false,
          revision: p.revision,
          sectionCount: p.sections.length,
          chars: p.guidance.length,
          uncertain: p.uncertain,
          issues: knowledgeIssues(p.guidance, true),
          method: p.visualText !== null ? "native and visual" : "native",
          amounts: amounts(p.guidance),
        })),
      );
      job.completedPages = job.pageRefs.length;
      job.totalChars = job.pageRefs.reduce((n, p) => n + p.chars, 0);
      job.batches.push({
        start: pages[0].page,
        end: pages.at(-1).page,
        method: visual ? "provider" : "local",
        usage: extracted?.usage ?? null,
        reservationCents:
          visual && job.ocrProvider !== "google-cloud-vision" ? 10 : 0,
        completedAt: stamp(now),
        lease,
      });
      job.pending = null;
      job.error = null;
      job.state = job.completedPages === job.pageCount ? "ready" : "queued";
      return save(s, job.revision, job, { pages, ocrGuard: extracted?.betaOCRProof });
    } catch (error) {
      const latest = await load(s, id);
      if (latest.state !== "running" || latest.lease !== lease || now() >= Date.parse(latest.leaseExpiresAt)) return latest;
      latest.state =
        latest.pending?.phase === "dispatched"
          ? "uncertain"
          : ["GUIDE_BUDGET_EXHAUSTED", "OCR_BUDGET_EXHAUSTED"].includes(
                error.code,
              )
            ? "budget_exhausted"
            : "paused";
      latest.error = [
        "GUIDE_BUDGET_EXHAUSTED",
        "OCR_BUDGET_EXHAUSTED",
        "OCR_ATTEMPT_UNCERTAIN",
        "GOOGLE_OCR_CONSENT_REQUIRED",
        "GOOGLE_OCR_CREDENTIAL_REQUIRED",
        "GUIDE_TEXT_LIMIT",
        "GUIDE_PAGE_TEXT_LIMIT",
        "KNOWLEDGE_PDF_PAGE_LIMIT",
        "KNOWLEDGE_PDF_ENCRYPTED",
        "KNOWLEDGE_PDF_RESOURCE_LIMIT",
        "KNOWLEDGE_PDF_ENCODING_UNSUPPORTED",
        "KNOWLEDGE_IMAGE_INVALID",
        "KNOWLEDGE_IMAGE_DIMENSIONS",
        "KNOWLEDGE_IMAGE_RESOURCE_LIMIT",
        "GUIDE_BATCH_FILE_LIMIT",
      ].includes(error.code)
        ? error.code
        : "GUIDE_PROCESSING_UNAVAILABLE";
      return save(s, latest.revision, latest);
    } finally {
      clearTimeout(timer);
    }
  }
  async function manifest(s, body) {
    const job = await load(s, body.jobId);
    if (job.revision !== body.jobRevision) throw fail("GUIDE_CHANGED", 409);
    if (
      job.state !== "ready" ||
      !job.pageCount ||
      job.completedPages !== job.pageCount ||
      job.pageRefs.some((p, i) => p.page !== i + 1)
    )
      throw fail("GUIDE_NOT_READY", 409);
    const issues = guideIssues(job);
    if (
      body.reviewed !== true ||
      job.pageRefs.some((p) => !p.reviewed) ||
      issues.some((i) => !body.reviewedIssues?.includes(i)) ||
      issues.some((i) =>
        ["untrusted_instructions", "protected_split"].includes(i),
      )
    )
      throw fail("KNOWLEDGE_REVIEW_REQUIRED", 409);
    return {
      jobId: job.id,
      jobRevision: job.revision,
      fileId: job.id,
      name: job.name,
      digest: job.digest,
      pageCount: job.pageCount,
      pageRefs: job.pageRefs.map((p) => ({
        page: p.page,
        revision: p.revision,
        sectionCount: p.sectionCount,
        reviewedAt: p.reviewedAt,
      })),
      baseSnapshotId: job.baseSnapshotId,
      reviewedBy: s.subjectId,
      reviewedAt: stamp(now),
    };
  }
  async function policies(s, refs) {
    owner(s);
    const output = [];
    for (const ref of refs ?? [])
      output.push(...(await store.sections(s.tenantId, ref.pageRefs)));
    return output;
  }
  async function preview(s, body) {
    const job = await load(s, body.jobId);
    if (job.state !== "ready") throw fail("GUIDE_NOT_READY", 409);
    const snapshot = {
      policies: [
        ...SHARED_POLICIES,
        ...(await store.sections(s.tenantId, job.pageRefs)),
      ],
    };
    const selected = retrieveKnowledge(snapshot, [
      { body: String(body.sample ?? "How can you help me?").slice(0, 500) },
    ]);
    return {
      reply:
        selected
          .filter((p) => !p.policyId.startsWith("shared-"))
          .map((p) => p.content)
          .join("\n") ||
        "No relevant private guide section matched. Luna asks for clarification.",
      policyIds: selected.map((p) => p.policyId),
      issues: guideIssues(job),
      deterministic: true,
    };
  }
  return Object.freeze({
    status,
    upload,
    action,
    step,
    page,
    original,
    manifest,
    policies,
    preview,
  });
}
