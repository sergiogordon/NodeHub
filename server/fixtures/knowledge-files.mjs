import jpeg from "jpeg-js";
export const syntheticJPEG = jpeg
  .encode({ width: 2, height: 2, data: new Uint8Array(16).fill(255) }, 80)
  .data.toString("base64");
// Synthetic PDF documents generated in memory; no actual user files or guides.
export function syntheticPDF(
  pages = [{ text: "Restart the app." }, { image: true }],
  { encrypted = false, image } = {},
) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const pageIds = [];
  for (const page of pages) {
    const id = objects.length + 1,
      contentId = id + 1,
      imageId = id + 2;
    pageIds.push(id);
    const textContent = `BT /F1 ${page.fontSize ?? 12} Tf 50 700 Td (${(page.text ?? "").replace(/[()\\]/g, "\\$&")}) Tj ET`;
    const content = page.image
      ? `${page.text ? textContent : ""} q 100 0 0 100 50 500 cm /Im1 Do Q`
      : textContent;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> ${page.image ? `/XObject << /Im1 ${imageId} 0 R >>` : ""} >> /Contents ${contentId} 0 R >>`,
    );
    objects.push(
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
    if (page.image) {
      const binary = Buffer.from(image?.base64 ?? syntheticJPEG, "base64").toString("latin1");
      objects.push(
        `<< /Type /XObject /Subtype /Image /Width ${image?.width ?? 2} /Height ${image?.height ?? 2} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${binary.length} >>\nstream\n${binary}\nendstream`,
      );
    }
  }
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let result = "%PDF-1.4\n",
    offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(result.length);
    result += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = result.length;
  result += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((n) => String(n).padStart(10, "0") + " 00000 n \n")
    .join(
      "",
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${encrypted ? "/Encrypt 99 0 R" : ""} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(result, "latin1").toString("base64");
}
