import { getResolvedPDFJS } from "unpdf";
const fail = (code) => Object.assign(new Error(code), { code, status: 400 });
// Before PDF.js parses, bound supported stream decoding. No scripts, links,
// attachments or external fonts are executed or fetched. Unsupported encodings
// fail explicitly rather than handing an unbounded compressed stream to parsing.
export async function validateKnowledgePDF(
  bytes,
  validateJPEG,
  signal = AbortSignal.timeout(10000),
) {
  const raw = Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  if (!raw.startsWith("%PDF-") || !/%%EOF\s*$/.test(raw))
    throw fail("KNOWLEDGE_PDF_INVALID");
  let decoded = 0,
    streams = 0;
  let pixels = 0;
  const rejectInlineImages = (data) => {
    if (
      /(?:^|[\s/[\]<>])BI(?:$|[\s/[\]<>])/.test(
        Array.from(data, (b) => String.fromCharCode(b)).join(""),
      )
    )
      throw fail("KNOWLEDGE_PDF_ENCODING_UNSUPPORTED");
  };
  const dimensions = (d) => {
    for (const name of ["/Length", "/Filter", "/Width", "/Height"])
      if (d.filter((t) => t === name).length > 1)
        throw fail("KNOWLEDGE_PDF_ENCODING_UNSUPPORTED");
    if (d.includes("/Image")) {
      for (const name of ["/Width", "/Height"]) {
        const p = d.indexOf(name);
        if (d[p + 2] === "R" || d[p + 3] === "R")
          throw fail("KNOWLEDGE_PDF_ENCODING_UNSUPPORTED");
      }
      const w = Number(d[d.indexOf("/Width") + 1]),
        h = Number(d[d.indexOf("/Height") + 1]);
      if (
        !Number.isSafeInteger(w) ||
        !Number.isSafeInteger(h) ||
        w < 1 ||
        h < 1 ||
        w > 4096 ||
        h > 4096 ||
        w * h > 8000000 ||
        (pixels += w * h) > 8000000
      )
        throw fail("KNOWLEDGE_PDF_RESOURCE_LIMIT");
    }
  };
  // Lex PDF strings/comments/names and nested dictionaries; never search raw
  // binary for endstream. This initial import subset requires direct lengths and
  // filters. Unsupported indirect filters/lengths get an explicit re-export error.
  async function inspect(input, depth = 0) {
    if (depth > 2) throw fail("KNOWLEDGE_PDF_RESOURCE_LIMIT");
    const chars = Array.from(input, (b) => String.fromCharCode(b)).join("");
    let i = 0,
      lastDictionary = null;
    const stack = [];
    const whitespace = (c) => c !== undefined && /[\x00\t\n\f\r ]/.test(c);
    const delimiter = (c) =>
      c === undefined || whitespace(c) || /[()[\]<>/%]/.test(c);
    function token() {
      while (i < chars.length) {
        if (whitespace(chars[i])) {
          i++;
          continue;
        }
        if (chars[i] === "%") {
          while (i < chars.length && !/[\r\n]/.test(chars[i])) i++;
          continue;
        }
        break;
      }
      if (i >= chars.length) return null;
      if (chars[i] === "(") {
        let nesting = 1;
        i++;
        while (i < chars.length && nesting) {
          const c = chars[i++];
          if (c === "\\") i++;
          else if (c === "(") nesting++;
          else if (c === ")") nesting--;
        }
        if (nesting) throw fail("KNOWLEDGE_PDF_INVALID");
        return "(literal)";
      }
      if (chars.slice(i, i + 2) === "<<" || chars.slice(i, i + 2) === ">>") {
        const t = chars.slice(i, i + 2);
        i += 2;
        return t;
      }
      if (chars[i] === "<") {
        i++;
        while (i < chars.length && chars[i] !== ">") i++;
        if (i >= chars.length) throw fail("KNOWLEDGE_PDF_INVALID");
        i++;
        return "(hex)";
      }
      if ("[]".includes(chars[i])) return chars[i++];
      const start = i;
      if (chars[i] === "/") i++;
      while (i < chars.length && !delimiter(chars[i])) i++;
      if (i === start) throw fail("KNOWLEDGE_PDF_INVALID");
      const t = chars.slice(start, i);
      return t.startsWith("/")
        ? t.replace(/#([0-9a-f]{2})/gi, (_, hex) =>
            String.fromCharCode(parseInt(hex, 16)),
          )
        : t;
    }
    for (let t; (t = token()) !== null;) {
      if (t === "/DecodeParms" || t === "/DP")
        throw fail("KNOWLEDGE_PDF_ENCODING_UNSUPPORTED");
      if (signal.aborted) throw fail("KNOWLEDGE_PDF_CANCELLED");
      if (t === "/Encrypt") throw fail("KNOWLEDGE_PDF_ENCRYPTED");
      if (t === "<<") {
        if (stack.length > 32) throw fail("KNOWLEDGE_PDF_RESOURCE_LIMIT");
        stack.push([]);
        continue;
      }
      if (t === ">>") {
        const dictionary = stack.pop();
        if (!dictionary) throw fail("KNOWLEDGE_PDF_INVALID");
        dimensions(dictionary);
        lastDictionary = dictionary;
        if (stack.length) stack.at(-1).push("(dictionary)");
        continue;
      }
      if (stack.length) {
        stack.at(-1).push(t);
        continue;
      }
      if (t !== "stream") continue;
      if (!lastDictionary || ++streams > 100)
        throw fail("KNOWLEDGE_PDF_RESOURCE_LIMIT");
      const d = lastDictionary;
      lastDictionary = null;
      const at = (name) => d.indexOf(name);
      const lengthIndex = at("/Length"),
        length = Number(d[lengthIndex + 1]);
      if (
        lengthIndex < 0 ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        d[lengthIndex + 2] === "R" ||
        d[lengthIndex + 3] === "R"
      )
        throw fail("KNOWLEDGE_PDF_ENCODING_UNSUPPORTED");
      let filters = [];
      const f = at("/Filter");
      if (f >= 0) {
        if (d[f + 1] === "[") {
          let p = f + 2;
          while (p < d.length && d[p] !== "]") filters.push(d[p++]);
          if (d[p] !== "]") throw fail("KNOWLEDGE_PDF_INVALID");
        } else filters = [d[f + 1]];
      }
      if (
        filters.length > 1 ||
        filters.some((v) => !["/FlateDecode", "/DCTDecode"].includes(v))
      )
        throw fail("KNOWLEDGE_PDF_ENCODING_UNSUPPORTED");
      while (chars[i] === " " || chars[i] === "\t") i++;
      if (chars[i] === "\r") {
        i++;
        if (chars[i] === "\n") i++;
      } else if (chars[i] === "\n") i++;
      else throw fail("KNOWLEDGE_PDF_INVALID");
      if (i + length > input.length) throw fail("KNOWLEDGE_PDF_INVALID");
      const data = input.slice(i, i + length);
      i += length;
      if (token() !== "endstream") throw fail("KNOWLEDGE_PDF_INVALID");
      if (filters[0] === "/DCTDecode") {
        if (!validateJPEG) throw fail("KNOWLEDGE_PDF_ENCODING_UNSUPPORTED");
        validateJPEG(data);
      } else if (filters[0] === "/FlateDecode") {
        const reader = new Blob([data])
            .stream()
            .pipeThrough(new DecompressionStream("deflate"))
            .getReader(),
          chunks = [];
        let size = 0;
        try {
          for (;;) {
            const part = await reader.read();
            if (signal.aborted) throw fail("KNOWLEDGE_PDF_CANCELLED");
            if (part.done) break;
            size += part.value.length;
            decoded += part.value.length;
            if (size > 1000000 || decoded > 4000000)
              throw fail("KNOWLEDGE_PDF_RESOURCE_LIMIT");
            chunks.push(part.value);
          }
        } catch (error) {
          if (error.code) throw error;
          throw fail("KNOWLEDGE_PDF_INVALID");
        } finally {
          await reader.cancel();
        }
        {
          const joined = new Uint8Array(size);
          let off = 0;
          for (const c of chunks) {
            joined.set(c, off);
            off += c.length;
          }
          rejectInlineImages(joined);
          if (d.includes("/ObjStm")) await inspect(joined, depth + 1);
        }
      } else {
        rejectInlineImages(data);
        decoded += length;
        if (decoded > 4000000) throw fail("KNOWLEDGE_PDF_RESOURCE_LIMIT");
      }
    }
    if (stack.length) throw fail("KNOWLEDGE_PDF_INVALID");
  }
  await inspect(bytes);
  let pdf, loading;
  const abort = () => {
    void loading?.destroy();
  };
  try {
    signal.throwIfAborted();
    const { getDocument } = await getResolvedPDFJS();
    loading = getDocument({
      data: bytes,
      verbosity: 0,
      stopAtErrors: true,
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      useWasm: false,
      maxImageSize: 8000000,
      disableAutoFetch: true,
      disableStream: true,
      disableRange: true,
    });
    signal.addEventListener("abort", abort, { once: true });
    pdf = await loading.promise;
    if (!pdf.numPages || pdf.numPages > 5)
      throw fail("KNOWLEDGE_PDF_PAGE_LIMIT");
    const pages = [];
    let totalText = 0,
      operators = 0,
      pageArea = 0;
    for (let number = 1; number <= pdf.numPages; number++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(number),
        viewport = page.getViewport({ scale: 1 });
      pageArea += viewport.width * viewport.height;
      if (viewport.width > 2000 || viewport.height > 2000 || pageArea > 8000000)
        throw fail("KNOWLEDGE_PDF_RESOURCE_LIMIT");
      const content = await page.getTextContent(),
        text = content.items
          .map((item) => item.str ?? "")
          .join(" ")
          .trim();
      totalText += text.length;
      if (totalText > 12000) throw fail("KNOWLEDGE_PDF_TEXT_LIMIT");
      const ops = await page.getOperatorList();
      operators += ops.fnArray.length;
      if (operators > 20000) throw fail("KNOWLEDGE_PDF_RESOURCE_LIMIT");
      pages.push({
        page: number,
        text,
        method: text
          ? "native text plus visual review"
          : "visual transcription required",
      });
      page.cleanup();
    }
    return { pageCount: pdf.numPages, pages };
  } catch (error) {
    if (signal.aborted) throw fail("KNOWLEDGE_PDF_CANCELLED");
    if (error.code) throw error;
    throw fail(
      error.name === "PasswordException"
        ? "KNOWLEDGE_PDF_ENCRYPTED"
        : "KNOWLEDGE_PDF_INVALID",
    );
  } finally {
    signal.removeEventListener("abort", abort);
    await loading?.destroy();
  }
}
