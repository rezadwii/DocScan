/**
 * Computer Vision & Image Processing utilities for DocScan.
 * Pure HTML5 Canvas implementation — zero external dependencies.
 */

export function defaultCorners(width, height, inset = 0.08) {
  const dx = Math.round(width * inset);
  const dy = Math.round(height * inset);
  return [
    { x: dx, y: dy },
    { x: width - dx, y: dy },
    { x: width - dx, y: height - dy },
    { x: dx, y: height - dy },
  ];
}

// Reusable offscreen canvas for fast live video frame analysis
let liveTmpCanvas = null;
let liveTmpCtx = null;

// Precomputed angle tables for directional Hough line detection
const H_ANGLES = [];
const V_ANGLES = [];
for (let deg = -28; deg <= 28; deg += 2) {
  const rad = (deg * Math.PI) / 180;
  H_ANGLES.push({ cos: Math.cos(rad), sin: Math.sin(rad) });
}
for (let deg = 62; deg <= 118; deg += 2) {
  const rad = (deg * Math.PI) / 180;
  V_ANGLES.push({ cos: Math.cos(rad), sin: Math.sin(rad) });
}

function findBestLine(points, angles, sw, sh, minSupport, side) {
  if (points.length < 5) return null;
  const maxRho = Math.ceil(Math.hypot(sw, sh));
  const rhoStep = 2;
  const numRho = Math.ceil((2 * maxRho) / rhoStep) + 1;
  const numTheta = angles.length;
  const acc = new Float32Array(numTheta * numRho);

  for (let i = 0; i < points.length; i++) {
    const { x, y, w } = points[i];
    for (let t = 0; t < numTheta; t++) {
      const rho = x * angles[t].sin + y * angles[t].cos;
      const rIdx = Math.round((rho + maxRho) / rhoStep);
      if (rIdx >= 0 && rIdx < numRho) {
        acc[t * numRho + rIdx] += w;
      }
    }
  }

  let peakScore = 0;
  for (let i = 0; i < acc.length; i++) {
    if (acc[i] > peakScore) peakScore = acc[i];
  }
  if (peakScore < minSupport) return null;

  const candThresh = peakScore * 0.48;
  let bestWeighted = -1;
  let bestT = 0;
  let bestR = 0;
  let bestRawScore = 0;

  for (let t = 0; t < numTheta; t++) {
    const { cos, sin } = angles[t];
    const base = t * numRho;
    for (let r = 0; r < numRho; r++) {
      const s = acc[base + r];
      if (s < candThresh) continue;

      const rho = r * rhoStep - maxRho;
      let innerFactor = 1;
      if (side === 'top') {
        const yc = (rho - sw * 0.5 * sin) / cos;
        if (yc < 3 || yc > sh * 0.44) continue;
        innerFactor = 0.62 + 0.38 * (yc / (sh * 0.44));
      } else if (side === 'bot') {
        const yc = (rho - sw * 0.5 * sin) / cos;
        if (yc > sh - 3 || yc < sh * 0.56) continue;
        innerFactor = 0.62 + 0.38 * ((sh - yc) / (sh * 0.44));
      } else if (side === 'left') {
        const xc = (rho - sh * 0.5 * cos) / sin;
        if (xc < 3 || xc > sw * 0.44) continue;
        innerFactor = 0.62 + 0.38 * (xc / (sw * 0.44));
      } else if (side === 'right') {
        const xc = (rho - sh * 0.5 * cos) / sin;
        if (xc > sw - 3 || xc < sw * 0.56) continue;
        innerFactor = 0.62 + 0.38 * ((sw - xc) / (sw * 0.44));
      }

      const weighted = s * innerFactor;
      if (weighted > bestWeighted) {
        bestWeighted = weighted;
        bestT = t;
        bestR = r;
        bestRawScore = s;
      }
    }
  }

  if (bestWeighted < 0) return null;
  const rho = bestR * rhoStep - maxRho;
  const { cos, sin } = angles[bestT];
  return { a: sin, b: cos, c: rho, score: bestRawScore };
}

function intersectLines(l1, l2) {
  const det = l1.a * l2.b - l2.a * l1.b;
  if (Math.abs(det) < 1e-4) return null;
  return {
    x: (l1.c * l2.b - l2.c * l1.b) / det,
    y: (l1.a * l2.c - l2.a * l1.c) / det,
  };
}

function analyzeCornersFromCanvas(tmp, sw, sh, origW, origH, minAreaRatio = 0.12, maxAreaRatio = 0.94) {
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  const { data } = ctx.getImageData(0, 0, sw, sh);

  const gray = new Float32Array(sw * sh);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  // 3x3 box blur to suppress handwriting & fine surface texture
  const blurred = new Float32Array(sw * sh);
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const idx = y * sw + x;
      blurred[idx] = (
        gray[idx - sw - 1] + gray[idx - sw] + gray[idx - sw + 1] +
        gray[idx - 1] + gray[idx] + gray[idx + 1] +
        gray[idx + sw - 1] + gray[idx + sw] + gray[idx + sw + 1]
      ) / 9;
    }
  }

  const margin = 4;
  const gxArr = new Float32Array(sw * sh);
  const gyArr = new Float32Array(sw * sh);
  let magSum = 0;
  let magCount = 0;

  for (let y = margin; y < sh - margin; y++) {
    for (let x = margin; x < sw - margin; x++) {
      const idx = y * sw + x;
      const gx =
        -blurred[idx - sw - 1] + blurred[idx - sw + 1] +
        -2 * blurred[idx - 1] + 2 * blurred[idx + 1] +
        -blurred[idx + sw - 1] + blurred[idx + sw + 1];
      const gy =
        -blurred[idx - sw - 1] - 2 * blurred[idx - sw] - blurred[idx - sw + 1] +
        blurred[idx + sw - 1] + 2 * blurred[idx + sw] + blurred[idx + sw + 1];
      gxArr[idx] = gx;
      gyArr[idx] = gy;
      magSum += Math.abs(gx) + Math.abs(gy);
      magCount++;
    }
  }

  const meanMag = magCount > 0 ? magSum / magCount : 40;
  const edgeThresh = Math.max(24, meanMag * 1.1);

  const topPts = [];
  const botPts = [];
  const leftPts = [];
  const rightPts = [];

  for (let y = margin; y < sh - margin; y++) {
    for (let x = margin; x < sw - margin; x++) {
      const idx = y * sw + x;
      const ax = Math.abs(gxArr[idx]);
      const ay = Math.abs(gyArr[idx]);
      const mag = ax + ay;
      if (mag < edgeThresh) continue;

      if (ay > ax * 1.1) {
        if (y < sh * 0.46) topPts.push({ x, y, w: 1 });
        else if (y > sh * 0.54) botPts.push({ x, y, w: 1 });
      } else if (ax > ay * 1.1) {
        if (x < sw * 0.46) leftPts.push({ x, y, w: 1 });
        else if (x > sw * 0.54) rightPts.push({ x, y, w: 1 });
      }
    }
  }

  const minSupportH = sw * 0.22;
  const minSupportV = sh * 0.22;

  const topLine = findBestLine(topPts, H_ANGLES, sw, sh, minSupportH, 'top');
  const botLine = findBestLine(botPts, H_ANGLES, sw, sh, minSupportH, 'bot');
  const leftLine = findBestLine(leftPts, V_ANGLES, sw, sh, minSupportV, 'left');
  const rightLine = findBestLine(rightPts, V_ANGLES, sw, sh, minSupportV, 'right');

  if (!topLine || !botLine || !leftLine || !rightLine) return null;

  const tl = intersectLines(topLine, leftLine);
  const tr = intersectLines(topLine, rightLine);
  const br = intersectLines(botLine, rightLine);
  const bl = intersectLines(botLine, leftLine);

  if (!tl || !tr || !br || !bl) return null;

  const rawPts = [tl, tr, br, bl];
  for (const p of rawPts) {
    if (p.x < -sw * 0.1 || p.x > sw * 1.1 || p.y < -sh * 0.1 || p.y > sh * 1.1) {
      return null;
    }
  }

  const scaleX = origW / sw;
  const scaleY = origH / sh;
  const pts = rawPts.map((p) => ({
    x: Math.max(0, Math.min(origW, Math.round(p.x * scaleX))),
    y: Math.max(0, Math.min(origH, Math.round(p.y * scaleY))),
  }));

  // Ordering sanity check
  if (pts[0].x >= pts[1].x - 10 || pts[3].x >= pts[2].x - 10) return null;
  if (pts[0].y >= pts[3].y - 10 || pts[1].y >= pts[2].y - 10) return null;

  // Convexity check
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-3) return null;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return null;
  }

  // Shoelace area check
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  area = Math.abs(area) * 0.5;
  const frameArea = origW * origH;
  if (area < frameArea * minAreaRatio || area > frameArea * maxAreaRatio) {
    return null;
  }

  return pts;
}

/**
 * Lightweight edge-based quadrilateral detector for static canvases.
 * Falls back to an 8% inset rectangle if no valid quad is found.
 */
export function detectDocumentCorners(sourceCanvas) {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const maxDim = 220;
  const scale = Math.min(1, maxDim / Math.max(w, h));
  const sw = Math.max(32, Math.round(w * scale));
  const sh = Math.max(32, Math.round(h * scale));

  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, 0, 0, sw, sh);

  return analyzeCornersFromCanvas(tmp, sw, sh, w, h, 0.16, 0.96) || defaultCorners(w, h);
}

/**
 * Real-time quadrilateral detector for a live <video> element.
 * Returns 4 corner points in video pixel coordinates, or null if not confident.
 */
export function detectLiveDocumentCorners(videoEl) {
  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  if (!vw || !vh) return null;

  const maxDim = 160;
  const scale = Math.min(1, maxDim / Math.max(vw, vh));
  const sw = Math.max(32, Math.round(vw * scale));
  const sh = Math.max(32, Math.round(vh * scale));

  if (!liveTmpCanvas) {
    liveTmpCanvas = document.createElement('canvas');
    liveTmpCtx = liveTmpCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (liveTmpCanvas.width !== sw || liveTmpCanvas.height !== sh) {
    liveTmpCanvas.width = sw;
    liveTmpCanvas.height = sh;
  }

  liveTmpCtx.drawImage(videoEl, 0, 0, sw, sh);
  return analyzeCornersFromCanvas(liveTmpCanvas, sw, sh, vw, vh, 0.15, 0.92);
}

/**
 * Solves 8x8 linear system A * x = b using Gaussian elimination with partial pivoting.
 */
function solveLinearSystem(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[maxRow][col])) {
        maxRow = r;
      }
    }
    [M[col], M[maxRow]] = [M[maxRow], M[col]];

    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-10) continue;

    for (let j = col; j <= n; j++) M[col][j] /= pivot;

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => row[n]);
}

/**
 * Computes 3x3 homography matrix mapping dst (u,v) -> src (x,y).
 */
function computeHomography(dstPts, srcPts) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const { x: u, y: v } = dstPts[i];
    const { x, y } = srcPts[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    b.push(y);
  }
  const h = solveLinearSystem(A, b);
  return [
    h[0], h[1], h[2],
    h[3], h[4], h[5],
    h[6], h[7], 1,
  ];
}

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Warps a 4-corner quadrilateral from sourceCanvas into a flat rectangular canvas.
 */
export function warpPerspective(sourceCanvas, corners) {
  const [tl, tr, br, bl] = corners;
  const topW = dist(tl, tr);
  const botW = dist(bl, br);
  const leftH = dist(tl, bl);
  const rightH = dist(tr, br);

  let outW = Math.round(Math.max(topW, botW));
  let outH = Math.round(Math.max(leftH, rightH));

  // Cap max output dimension to keep processing fast & memory-safe
  const maxOut = 1600;
  if (Math.max(outW, outH) > maxOut) {
    const ratio = maxOut / Math.max(outW, outH);
    outW = Math.max(100, Math.round(outW * ratio));
    outH = Math.max(100, Math.round(outH * ratio));
  }

  const dstPts = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];

  const H = computeHomography(dstPts, corners);

  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  const sw = sourceCanvas.width;
  const sh = sourceCanvas.height;
  const srcData = srcCtx.getImageData(0, 0, sw, sh).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  const outImg = outCtx.createImageData(outW, outH);
  const dst = outImg.data;

  for (let v = 0; v < outH; v++) {
    for (let u = 0; u < outW; u++) {
      const denom = H[6] * u + H[7] * v + H[8];
      const sx = (H[0] * u + H[1] * v + H[2]) / denom;
      const sy = (H[3] * u + H[4] * v + H[5]) / denom;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(sw - 1, Math.max(0, x0 + 1));
      const y1 = Math.min(sh - 1, Math.max(0, y0 + 1));
      const cx0 = Math.min(sw - 1, Math.max(0, x0));
      const cy0 = Math.min(sh - 1, Math.max(0, y0));

      const fx = sx - x0;
      const fy = sy - y0;

      const i00 = (cy0 * sw + cx0) * 4;
      const i10 = (cy0 * sw + x1) * 4;
      const i01 = (y1 * sw + cx0) * 4;
      const i11 = (y1 * sw + x1) * 4;

      const outIdx = (v * outW + u) * 4;
      for (let c = 0; c < 3; c++) {
        const top = srcData[i00 + c] * (1 - fx) + srcData[i10 + c] * fx;
        const bot = srcData[i01 + c] * (1 - fx) + srcData[i11 + c] * fx;
        dst[outIdx + c] = top * (1 - fy) + bot * fy;
      }
      dst[outIdx + 3] = 255;
    }
  }

  outCtx.putImageData(outImg, 0, 0);
  return outCanvas;
}

/**
 * Applies CamScanner-style document enhancement filters.
 */
export function applyDocumentFilter(sourceCanvas, targetCanvas, { preset = 'magic', brightness = 0, contrast = 10 }) {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  targetCanvas.width = w;
  targetCanvas.height = h;

  const sCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  const tCtx = targetCanvas.getContext('2d');
  const srcImg = sCtx.getImageData(0, 0, w, h);
  const src = srcImg.data;
  const outImg = tCtx.createImageData(w, h);
  const dst = outImg.data;

  const brightOffset = brightness * 2.55;
  const contrastFactor = (259 * (contrast + 255)) / (255 * (259 - contrast));

  for (let i = 0; i < src.length; i += 4) {
    let r = src[i];
    let g = src[i + 1];
    let b = src[i + 2];

    if (preset === 'magic') {
      // Boost whites & deepen ink while preserving color accents
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const gain = lum > 155 ? 1.22 : lum < 90 ? 0.85 : 1.05;
      r = r * gain + 10;
      g = g * gain + 10;
      b = b * gain + 10;
    } else if (preset === 'grayscale') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      r = g = b = lum;
    } else if (preset === 'bw') {
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      // S-curve crisp B&W document look
      const adj = contrastFactor * (lum - 128) + 128 + brightOffset;
      const val = adj > 142 ? 255 : adj < 95 ? 0 : (adj - 95) * (255 / 47);
      dst[i] = dst[i + 1] = dst[i + 2] = Math.max(0, Math.min(255, val));
      dst[i + 3] = 255;
      continue;
    }

    // Apply brightness & contrast
    r = contrastFactor * (r - 128) + 128 + brightOffset;
    g = contrastFactor * (g - 128) + 128 + brightOffset;
    b = contrastFactor * (b - 128) + 128 + brightOffset;

    dst[i] = Math.max(0, Math.min(255, r));
    dst[i + 1] = Math.max(0, Math.min(255, g));
    dst[i + 2] = Math.max(0, Math.min(255, b));
    dst[i + 3] = 255;
  }

  tCtx.putImageData(outImg, 0, 0);
}

export function rotateCanvas90(sourceCanvas) {
  const out = document.createElement('canvas');
  out.width = sourceCanvas.height;
  out.height = sourceCanvas.width;
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(sourceCanvas, -sourceCanvas.width / 2, -sourceCanvas.height / 2);
  return out;
}
