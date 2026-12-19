/**
 * Pure-JS zero-dependency multi-page PDF 1.4 builder.
 * Embeds JPEG images directly using /DCTDecode so it works 100% offline.
 */

function dataUrlToUint8Array(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function getImageDimensions(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = reject;
    img.src = dataUrl;
  });
}

function encodeAscii(str) {
  const arr = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    arr[i] = str.charCodeAt(i) & 0xff;
  }
  return arr;
}

export async function exportPagesToPdf(pages, filename = 'DocScan.pdf') {
  if (!pages.length) return;

  const chunks = [];
  const offsets = [0]; // 1-indexed object offsets
  let byteLength = 0;

  const pushBytes = (uint8) => {
    chunks.push(uint8);
    byteLength += uint8.length;
  };
  const pushText = (str) => pushBytes(encodeAscii(str));

  pushText('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Object 1: Catalog, Object 2: Pages
  const pageObjIds = [];
  let nextObjId = 3;

  // Pre-measure all images
  const prepared = [];
  for (const p of pages) {
    const { width, height } = await getImageDimensions(p.dataUrl);
    const jpegBytes = dataUrlToUint8Array(p.dataUrl);
    prepared.push({ width, height, jpegBytes });
  }

  // Reserve object IDs: each page uses 3 objects (Page, Content, Image XObject)
  for (let i = 0; i < prepared.length; i++) {
    pageObjIds.push(nextObjId);
    nextObjId += 3;
  }

  // Write Object 1 (Catalog)
  offsets[1] = byteLength;
  pushText('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Write Object 2 (Pages)
  offsets[2] = byteLength;
  const kids = pageObjIds.map((id) => `${id} 0 R`).join(' ');
  pushText(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${prepared.length} >>\nendobj\n`);

  // Write each page's 3 objects
  for (let i = 0; i < prepared.length; i++) {
    const { width, height, jpegBytes } = prepared[i];
    const pageId = pageObjIds[i];
    const contentId = pageId + 1;
    const imgId = pageId + 2;

    // A4 dimensions in points (72 dpi): 595.28 x 841.89
    const isLandscape = width > height;
    const pageW = isLandscape ? 841.89 : 595.28;
    const pageH = isLandscape ? 595.28 : 841.89;

    const scale = Math.min(pageW / width, pageH / height);
    const drawW = (width * scale).toFixed(2);
    const drawH = (height * scale).toFixed(2);
    const offsetX = ((pageW - width * scale) / 2).toFixed(2);
    const offsetY = ((pageH - height * scale) / 2).toFixed(2);

    // Page object
    offsets[pageId] = byteLength;
    pushText(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
      `/Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
    );

    // Content stream
    const streamStr = `q\n${drawW} 0 0 ${drawH} ${offsetX} ${offsetY} cm\n/Im0 Do\nQ\n`;
    offsets[contentId] = byteLength;
    pushText(`${contentId} 0 obj\n<< /Length ${streamStr.length} >>\nstream\n${streamStr}endstream\nendobj\n`);

    // Image XObject
    offsets[imgId] = byteLength;
    pushText(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
    );
    pushBytes(jpegBytes);
    pushText('\nendstream\nendobj\n');
  }

  // XRef table
  const xrefOffset = byteLength;
  const totalObjs = nextObjId;
  pushText(`xref\n0 ${totalObjs}\n0000000000 65535 f \n`);
  for (let id = 1; id < totalObjs; id++) {
    const off = String(offsets[id]).padStart(10, '0');
    pushText(`${off} 00000 n \n`);
  }

  pushText(`trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

  const safeName = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  const blob = new Blob(chunks, { type: 'application/pdf' });

  if (window.AndroidBridge && typeof window.AndroidBridge.saveBase64File === 'function') {
    const reader = new FileReader();
    reader.onloadend = () => {
      window.AndroidBridge.saveBase64File(reader.result, safeName, 'application/pdf');
    };
    reader.readAsDataURL(blob);
    return;
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
