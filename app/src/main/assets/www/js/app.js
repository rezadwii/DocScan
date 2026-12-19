import { getAllDocuments, getDocument, saveDocument, deleteDocument } from './storage.js';
import { CameraController, loadImageFileToCanvas } from './camera.js';
import {
  detectDocumentCorners,
  detectLiveDocumentCorners,
  defaultCorners,
  warpPerspective,
  applyDocumentFilter,
  rotateCanvas90,
} from './vision.js';
import { exportPagesToPdf } from './pdf.js';

const state = {
  view: 'library',
  documents: [],
  activeDocId: null,
  rawCanvas: null,       // Captured or uploaded image before crop
  croppedCanvas: null,   // Perspective-warped image before filter
  corners: [],           // 4 points [{x, y}] in rawCanvas coordinates
  draggingCorner: -1,
  filter: {
    preset: 'magic',
    brightness: 0,
    contrast: 10,
  },
  searchQuery: '',
  scanMode: 'single',    // 'single' | 'batch'
  batchPages: [],        // [{ canvas, corners }]
};

const $ = (id) => document.getElementById(id);

const els = {
  topbarTitle: $('topbar-title'),
  brandLogo: $('brand-logo'),
  btnBack: $('btn-back'),
  searchBox: $('search-box'),
  searchInput: $('search-input'),
  btnTheme: $('btn-theme'),

  views: {
    library: $('view-library'),
    camera: $('view-camera'),
    crop: $('view-crop'),
    filter: $('view-filter'),
    detail: $('view-detail'),
  },

  docCountLabel: $('doc-count-label'),
  docGrid: $('doc-grid'),
  emptyState: $('empty-state'),
  dropzone: $('dropzone'),
  fileUploadInput: $('file-upload-input'),
  btnOpenCamera: $('btn-open-camera'),
  btnEmptyScan: $('btn-empty-scan'),

  cameraVideo: $('camera-video'),
  cameraOverlayCanvas: $('camera-overlay-canvas'),
  cameraFlash: $('camera-flash'),
  cameraStatusPill: $('camera-status-pill'),
  cameraGrid: $('camera-grid'),
  cameraFallback: $('camera-fallback'),
  cameraErrorMsg: $('camera-error-msg'),
  btnCamClose: $('btn-cam-close'),
  btnCamGrid: $('btn-cam-grid'),
  btnCamTorch: $('btn-cam-torch'),
  btnCamSwitch: $('btn-cam-switch'),
  btnCamGallery: $('btn-cam-gallery'),
  btnShutter: $('btn-shutter'),
  btnBatchDone: $('btn-batch-done'),
  batchThumbImg: $('batch-thumb-img'),
  batchCountBadge: $('batch-count-badge'),
  scanModeSwitch: $('scan-mode-switch'),
  scanModeIndicator: $('scan-mode-indicator'),
  fileUploadCam: $('file-upload-cam'),
  fileUploadCamBar: $('file-upload-cam-bar'),

  cropWorkspace: $('crop-workspace'),
  cropCanvas: $('crop-canvas'),
  cropLoupe: $('crop-loupe'),
  loupeCanvas: $('loupe-canvas'),
  btnCropReset: $('btn-crop-reset'),
  btnCropRotate: $('btn-crop-rotate'),
  btnCropNext: $('btn-crop-next'),

  filterCanvas: $('filter-canvas'),
  sliderBrightness: $('slider-brightness'),
  sliderContrast: $('slider-contrast'),
  valBrightness: $('val-brightness'),
  valContrast: $('val-contrast'),
  btnFilterBack: $('btn-filter-back'),
  btnFilterSave: $('btn-filter-save'),

  detailDocTitle: $('detail-doc-title'),
  pagesGrid: $('pages-grid'),
  btnRenameDoc: $('btn-rename-doc'),
  btnAddPage: $('btn-add-page'),
  btnExportPdf: $('btn-export-pdf'),
  btnDeleteDoc: $('btn-delete-doc'),

  dialog: $('app-dialog'),
  dialogForm: $('dialog-form'),
  dialogTitle: $('dialog-title'),
  dialogMessage: $('dialog-message'),
  dialogInput: $('dialog-input'),
  dialogCancel: $('dialog-cancel'),
  dialogConfirm: $('dialog-confirm'),
  toast: $('toast'),
  celestialOverlay: $('celestial-overlay'),
  appCredit: $('app-credit'),
};

const camera = new CameraController(els.cameraVideo);
let toastTimer = null;

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2600);
}

function setView(name, title = '') {
  if (state.view === 'camera' && name !== 'camera') {
    stopLiveDetection();
    camera.stop();
  }
  state.view = name;
  Object.entries(els.views).forEach(([key, el]) => {
    const isActive = key === name;
    el.classList.toggle('hidden', !isActive);
    if (isActive) {
      el.classList.remove('view-enter');
      void el.offsetWidth;
      el.classList.add('view-enter');
    }
  });

  const isLibrary = name === 'library';
  els.brandLogo.classList.toggle('hidden', !isLibrary);
  els.searchBox.classList.toggle('hidden', !isLibrary);
  els.btnBack.classList.toggle('hidden', isLibrary || name === 'camera');
  els.topbarTitle.classList.toggle('hidden', isLibrary);
  els.topbarTitle.textContent = title;
  if (els.appCredit) {
    els.appCredit.classList.toggle('hidden', name === 'camera');
  }
}

// Theme
function initTheme() {
  const saved = localStorage.getItem('docscan-theme') || 'dark';
  document.documentElement.setAttribute('data-theme', saved);
}

let celestialTimer = null;

els.btnTheme.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme');
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('docscan-theme', next);

  const overlay = els.celestialOverlay;
  if (overlay) {
    overlay.classList.remove('active', 'to-light', 'to-dark');
    void overlay.offsetWidth;
    overlay.classList.add('active', next === 'light' ? 'to-light' : 'to-dark');
    clearTimeout(celestialTimer);
    celestialTimer = setTimeout(() => {
      overlay.classList.remove('active', 'to-light', 'to-dark');
    }, 920);
  }
});

// Library
async function loadLibrary() {
  state.documents = await getAllDocuments();
  renderLibrary();
}

function formatDate(ts) {
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}

function renderLibrary() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = q
    ? state.documents.filter((d) => d.title.toLowerCase().includes(q))
    : state.documents;

  els.docCountLabel.textContent = `${state.documents.length} dokumen tersimpan secara lokal`;
  els.docGrid.innerHTML = '';

  if (!filtered.length) {
    els.emptyState.classList.toggle('hidden', state.documents.length > 0);
    if (state.documents.length > 0 && q) {
      els.docGrid.innerHTML = `<p style="color:var(--text-muted)">Tidak ada dokumen yang cocok dengan "${q}".</p>`;
    }
    return;
  }

  els.emptyState.classList.add('hidden');
  for (const doc of filtered) {
    const card = document.createElement('article');
    card.className = 'doc-card';
    card.tabIndex = 0;

    const thumbUrl = doc.pages[0]?.dataUrl || '';
    card.innerHTML = `
      <div class="doc-thumb">
        <img src="${thumbUrl}" alt="${escapeHtml(doc.title)}" loading="lazy" />
        <span class="doc-badge">${doc.pages.length} hal</span>
      </div>
      <div class="doc-meta">
        <h3>${escapeHtml(doc.title)}</h3>
        <time>${formatDate(doc.updatedAt)}</time>
      </div>
    `;
    const open = () => openDocumentDetail(doc.id);
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });
    els.docGrid.appendChild(card);
  }
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

els.searchInput.addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderLibrary();
});

// Live Document Detection Overlay
let liveRafId = null;
let lastDetectTime = 0;
let liveCorners = null;
let liveConfidence = 0;

function mapVideoPointToOverlay(pt, vw, vh, cw, ch) {
  const scale = Math.max(cw / vw, ch / vh);
  const offsetX = (cw - vw * scale) / 2;
  const offsetY = (ch - vh * scale) / 2;
  return {
    x: pt.x * scale + offsetX,
    y: pt.y * scale + offsetY,
  };
}

function drawCornerBrackets(ctx, cx, cy, w, h, len, dpr) {
  ctx.beginPath();
  // Top-left
  ctx.moveTo(cx, cy + len); ctx.lineTo(cx, cy); ctx.lineTo(cx + len, cy);
  // Top-right
  ctx.moveTo(cx + w - len, cy); ctx.lineTo(cx + w, cy); ctx.lineTo(cx + w, cy + len);
  // Bottom-right
  ctx.moveTo(cx + w, cy + h - len); ctx.lineTo(cx + w, cy + h); ctx.lineTo(cx + w - len, cy + h);
  // Bottom-left
  ctx.moveTo(cx + len, cy + h); ctx.lineTo(cx, cy + h); ctx.lineTo(cx, cy + h - len);
  ctx.stroke();
}

function startLiveDetection() {
  stopLiveDetection();
  liveCorners = null;
  liveConfidence = 0;
  lastDetectTime = 0;

  const loop = (now) => {
    if (state.view !== 'camera') return;
    const video = els.cameraVideo;
    const canvas = els.cameraOverlayCanvas;

    if (video.readyState >= 2 && video.videoWidth > 0) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetW = Math.round(canvas.clientWidth * dpr);
      const targetH = Math.round(canvas.clientHeight * dpr);
      if (targetW > 0 && targetH > 0 && (canvas.width !== targetW || canvas.height !== targetH)) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      // Run edge detection every ~85ms
      if (now - lastDetectTime > 85) {
        lastDetectTime = now;
        const detected = detectLiveDocumentCorners(video);
        if (detected) {
          if (!liveCorners) {
            liveCorners = detected.map((p) => ({ ...p }));
          } else {
            for (let i = 0; i < 4; i++) {
              liveCorners[i].x += (detected[i].x - liveCorners[i].x) * 0.34;
              liveCorners[i].y += (detected[i].y - liveCorners[i].y) * 0.34;
            }
          }
          liveConfidence = Math.min(1, liveConfidence + 0.28);
        } else {
          liveConfidence = Math.max(0, liveConfidence - 0.14);
          if (liveConfidence === 0) liveCorners = null;
        }
      }

      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      if (liveCorners && liveConfidence > 0.05) {
        const mapped = liveCorners.map((pt) =>
          mapVideoPointToOverlay(pt, video.videoWidth, video.videoHeight, canvas.width, canvas.height)
        );

        // Translucent fill + glowing CamScanner-style teal quad
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(mapped[0].x, mapped[0].y);
        for (let i = 1; i < 4; i++) ctx.lineTo(mapped[i].x, mapped[i].y);
        ctx.closePath();

        ctx.fillStyle = `rgba(16, 185, 129, ${(0.14 * liveConfidence).toFixed(3)})`;
        ctx.fill();

        ctx.shadowColor = 'rgba(0, 212, 170, 0.75)';
        ctx.shadowBlur = 10 * dpr;
        ctx.strokeStyle = `rgba(0, 212, 170, ${(0.95 * liveConfidence).toFixed(3)})`;
        ctx.lineWidth = 3 * dpr;
        ctx.lineJoin = 'round';
        ctx.stroke();

        // Corner anchor dots
        ctx.shadowBlur = 0;
        const dotR = 5.5 * dpr;
        for (const p of mapped) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, dotR, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(0, 212, 170, ${liveConfidence.toFixed(3)})`;
          ctx.fill();
          ctx.lineWidth = 2 * dpr;
          ctx.strokeStyle = `rgba(255, 255, 255, ${liveConfidence.toFixed(3)})`;
          ctx.stroke();
        }
        ctx.restore();

        els.cameraStatusPill.textContent = 'Dokumen terdeteksi — Siap scan';
        els.cameraStatusPill.classList.add('detected');
      } else {
        // Subtle idle guide brackets
        ctx.save();
        const padX = canvas.width * 0.14;
        const padY = canvas.height * 0.18;
        const gw = canvas.width - padX * 2;
        const gh = canvas.height - padY * 2;
        const pulse = 0.32 + 0.16 * Math.sin(now * 0.004);
        ctx.strokeStyle = `rgba(255, 255, 255, ${pulse.toFixed(3)})`;
        ctx.lineWidth = 2 * dpr;
        ctx.lineCap = 'round';
        drawCornerBrackets(ctx, padX, padY, gw, gh, 26 * dpr, dpr);
        ctx.restore();

        els.cameraStatusPill.textContent = state.scanMode === 'batch' && state.batchPages.length > 0
          ? `${state.batchPages.length} halaman tersimpan — Lanjut scan`
          : 'Posisikan dokumen di dalam bingkai';
        els.cameraStatusPill.classList.remove('detected');
      }
    }

    liveRafId = requestAnimationFrame(loop);
  };

  liveRafId = requestAnimationFrame(loop);
}

function stopLiveDetection() {
  if (liveRafId !== null) {
    cancelAnimationFrame(liveRafId);
    liveRafId = null;
  }
  const canvas = els.cameraOverlayCanvas;
  if (canvas) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

function triggerCameraFlash() {
  els.cameraFlash.classList.remove('flash');
  void els.cameraFlash.offsetWidth;
  els.cameraFlash.classList.add('flash');
}

function setScanMode(mode) {
  state.scanMode = mode;
  document.querySelectorAll('.scan-mode-btn').forEach((btn) => {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-checked', String(active));
  });
  els.scanModeSwitch.classList.toggle('is-batch', mode === 'batch');
  updateBatchUI();
}

function updateBatchUI() {
  const count = state.batchPages.length;
  const showBatchDone = state.scanMode === 'batch' && count > 0;
  els.btnBatchDone.classList.toggle('hidden', !showBatchDone);
  els.btnCamGallery.classList.toggle('hidden', showBatchDone);
  if (showBatchDone) {
    els.batchCountBadge.textContent = String(count);
    els.batchThumbImg.src = state.batchPages[count - 1].thumbUrl;
    els.batchCountBadge.classList.remove('badge-pop');
    void els.batchCountBadge.offsetWidth;
    els.batchCountBadge.classList.add('badge-pop');
  }
}

document.querySelectorAll('.scan-mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    setScanMode(btn.dataset.mode);
  });
});

// Camera Flow
async function openCameraView() {
  state.batchPages = [];
  setScanMode(state.scanMode);
  setView('camera');
  els.cameraFallback.classList.add('hidden');
  try {
    const hasTorch = await camera.start();
    els.btnCamTorch.classList.toggle('hidden', !hasTorch);
    els.btnCamTorch.classList.remove('active');
    startLiveDetection();
  } catch (err) {
    els.cameraErrorMsg.textContent = err.message || 'Izin kamera ditolak atau tidak tersedia.';
    els.cameraFallback.classList.remove('hidden');
  }
}

els.btnOpenCamera.addEventListener('click', () => {
  state.activeDocId = null;
  openCameraView();
});
els.btnEmptyScan.addEventListener('click', () => {
  state.activeDocId = null;
  openCameraView();
});

els.btnCamClose.addEventListener('click', () => {
  if (state.activeDocId) {
    openDocumentDetail(state.activeDocId);
  } else {
    setView('library');
  }
});

els.btnCamGrid.addEventListener('click', () => {
  els.cameraGrid.classList.toggle('hidden');
  els.btnCamGrid.classList.toggle('active');
});

els.btnCamTorch.addEventListener('click', async () => {
  try {
    const on = await camera.toggleTorch();
    els.btnCamTorch.classList.toggle('active', on);
  } catch {
    showToast('Flash tidak didukung pada kamera ini');
  }
});

els.btnCamSwitch.addEventListener('click', async () => {
  try {
    const hasTorch = await camera.switchCamera();
    els.btnCamTorch.classList.toggle('hidden', !hasTorch);
    els.btnCamTorch.classList.remove('active');
  } catch {
    showToast('Kamera lain tidak ditemukan');
  }
});

els.btnShutter.addEventListener('click', () => {
  const frame = camera.captureFrame();
  if (!frame) return;

  triggerCameraFlash();
  const capturedCorners = (liveCorners && liveConfidence > 0.35)
    ? liveCorners.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }))
    : null;

  if (state.scanMode === 'batch') {
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = 96;
    thumbCanvas.height = 128;
    thumbCanvas.getContext('2d').drawImage(frame, 0, 0, 96, 128);
    state.batchPages.push({
      canvas: frame,
      corners: capturedCorners || detectDocumentCorners(frame),
      thumbUrl: thumbCanvas.toDataURL('image/jpeg', 0.7),
    });
    updateBatchUI();
    showToast(`Halaman ${state.batchPages.length} ditambahkan`);
    return;
  }

  startCropFlow(frame, capturedCorners);
});

els.btnBatchDone.addEventListener('click', async () => {
  if (!state.batchPages.length) return;
  const total = state.batchPages.length;
  showToast(`Memproses ${total} halaman...`);

  const now = Date.now();
  const newPages = [];
  const tempFilterCanvas = document.createElement('canvas');

  for (let i = 0; i < total; i++) {
    const item = state.batchPages[i];
    const warped = warpPerspective(item.canvas, item.corners);
    applyDocumentFilter(warped, tempFilterCanvas, { preset: 'magic', brightness: 0, contrast: 10 });
    newPages.push({
      id: `pg_${now}_${i}`,
      dataUrl: tempFilterCanvas.toDataURL('image/jpeg', 0.9),
    });
  }

  let doc;
  if (state.activeDocId) {
    doc = await getDocument(state.activeDocId);
  }
  if (!doc) {
    const num = state.documents.length + 1;
    doc = {
      id: `doc_${now}`,
      title: `Scan Dokumen ${num}`,
      createdAt: now,
      updatedAt: now,
      pages: newPages,
    };
  } else {
    doc.pages.push(...newPages);
    doc.updatedAt = now;
  }

  await saveDocument(doc);
  state.documents = await getAllDocuments();
  state.batchPages = [];
  showToast(`${total} halaman berhasil disimpan`);
  openDocumentDetail(doc.id);
});

// File Upload & Drag-Drop
async function handleFiles(files) {
  const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
  if (!imageFiles.length) return;
  try {
    const canvas = await loadImageFileToCanvas(imageFiles[0]);
    startCropFlow(canvas);
  } catch (err) {
    showToast(err.message || 'Gagal memuat gambar');
  }
}

[els.fileUploadInput, els.fileUploadCam, els.fileUploadCamBar].forEach((input) => {
  input.addEventListener('change', (e) => {
    if (e.target.files?.length) {
      if (input === els.fileUploadInput) state.activeDocId = null;
      handleFiles(e.target.files);
      e.target.value = '';
    }
  });
});

['dragenter', 'dragover'].forEach((evt) => {
  els.dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    els.dropzone.classList.add('drag-over');
  });
});
['dragleave', 'drop'].forEach((evt) => {
  els.dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('drag-over');
  });
});
els.dropzone.addEventListener('drop', (e) => {
  state.activeDocId = null;
  handleFiles(e.dataTransfer.files);
});

// Crop & Perspective Flow
function startCropFlow(rawCanvas, presetCorners = null) {
  state.rawCanvas = rawCanvas;
  state.corners = presetCorners || detectDocumentCorners(rawCanvas);
  setView('crop', 'Sesuaikan Sudut');
  renderCropCanvas();
}

function renderCropCanvas() {
  const raw = state.rawCanvas;
  const canvas = els.cropCanvas;
  canvas.width = raw.width;
  canvas.height = raw.height;
  const ctx = canvas.getContext('2d');

  ctx.drawImage(raw, 0, 0);

  // Dim outside quad
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.52)';
  ctx.beginPath();
  ctx.rect(0, 0, raw.width, raw.height);
  const c = state.corners;
  ctx.moveTo(c[0].x, c[0].y);
  ctx.lineTo(c[3].x, c[3].y);
  ctx.lineTo(c[2].x, c[2].y);
  ctx.lineTo(c[1].x, c[1].y);
  ctx.closePath();
  ctx.fill('evenodd');
  ctx.restore();

  // Quad border
  ctx.save();
  ctx.strokeStyle = '#3b82f6';
  ctx.lineWidth = Math.max(3, raw.width * 0.004);
  ctx.beginPath();
  ctx.moveTo(c[0].x, c[0].y);
  for (let i = 1; i < 4; i++) ctx.lineTo(c[i].x, c[i].y);
  ctx.closePath();
  ctx.stroke();

  // Corner handles
  const radius = Math.max(14, raw.width * 0.018);
  c.forEach((pt, idx) => {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = state.draggingCorner === idx ? '#10b981' : '#3b82f6';
    ctx.fill();
    ctx.lineWidth = Math.max(3, raw.width * 0.003);
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  });
  ctx.restore();
}

function getCanvasPointerPos(e) {
  const rect = els.cropCanvas.getBoundingClientRect();
  const scaleX = els.cropCanvas.width / rect.width;
  const scaleY = els.cropCanvas.height / rect.height;
  return {
    x: Math.max(0, Math.min(els.cropCanvas.width, (e.clientX - rect.left) * scaleX)),
    y: Math.max(0, Math.min(els.cropCanvas.height, (e.clientY - rect.top) * scaleY)),
  };
}

function updateLoupe(pt, clientX, clientY) {
  els.cropLoupe.classList.remove('hidden');
  const lx = Math.max(12, Math.min(window.innerWidth - 132, clientX - 60));
  const ly = Math.max(12, clientY - 145);
  els.cropLoupe.style.left = `${lx}px`;
  els.cropLoupe.style.top = `${ly}px`;

  const lCtx = els.loupeCanvas.getContext('2d');
  const zoomSize = Math.max(60, state.rawCanvas.width * 0.12);
  lCtx.fillStyle = '#000';
  lCtx.fillRect(0, 0, 120, 120);
  lCtx.drawImage(
    state.rawCanvas,
    pt.x - zoomSize / 2,
    pt.y - zoomSize / 2,
    zoomSize,
    zoomSize,
    0,
    0,
    120,
    120
  );
}

els.cropCanvas.addEventListener('pointerdown', (e) => {
  const pos = getCanvasPointerPos(e);
  const hitRadius = Math.max(36, els.cropCanvas.width * 0.05);
  let bestIdx = -1;
  let bestDist = hitRadius;

  state.corners.forEach((pt, idx) => {
    const d = Math.hypot(pt.x - pos.x, pt.y - pos.y);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = idx;
    }
  });

  if (bestIdx !== -1) {
    state.draggingCorner = bestIdx;
    els.cropCanvas.setPointerCapture(e.pointerId);
    renderCropCanvas();
    updateLoupe(state.corners[bestIdx], e.clientX, e.clientY);
  }
});

els.cropCanvas.addEventListener('pointermove', (e) => {
  if (state.draggingCorner === -1) return;
  const pos = getCanvasPointerPos(e);
  state.corners[state.draggingCorner] = { x: Math.round(pos.x), y: Math.round(pos.y) };
  renderCropCanvas();
  updateLoupe(pos, e.clientX, e.clientY);
});

const stopDragging = () => {
  if (state.draggingCorner !== -1) {
    state.draggingCorner = -1;
    els.cropLoupe.classList.add('hidden');
    renderCropCanvas();
  }
};
els.cropCanvas.addEventListener('pointerup', stopDragging);
els.cropCanvas.addEventListener('pointercancel', stopDragging);

els.btnCropReset.addEventListener('click', () => {
  state.corners = defaultCorners(state.rawCanvas.width, state.rawCanvas.height, 0.0);
  renderCropCanvas();
});

els.btnCropRotate.addEventListener('click', () => {
  state.rawCanvas = rotateCanvas90(state.rawCanvas);
  state.corners = detectDocumentCorners(state.rawCanvas);
  renderCropCanvas();
});

els.btnCropNext.addEventListener('click', () => {
  showToast('Memproses perspektif...');
  requestAnimationFrame(() => {
    state.croppedCanvas = warpPerspective(state.rawCanvas, state.corners);
    state.filter = { preset: 'magic', brightness: 0, contrast: 10 };
    syncFilterControls();
    setView('filter', 'Filter & Kualitas');
    renderFilterPreview();
  });
});

// Filter Flow
function syncFilterControls() {
  document.querySelectorAll('.filter-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === state.filter.preset);
  });
  els.sliderBrightness.value = state.filter.brightness;
  els.sliderContrast.value = state.filter.contrast;
  els.valBrightness.textContent = state.filter.brightness;
  els.valContrast.textContent = state.filter.contrast;
}

function renderFilterPreview() {
  if (!state.croppedCanvas) return;
  applyDocumentFilter(state.croppedCanvas, els.filterCanvas, state.filter);
}

document.querySelectorAll('.filter-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.filter.preset = btn.dataset.filter;
    if (state.filter.preset === 'original') {
      state.filter.brightness = 0;
      state.filter.contrast = 0;
    } else if (state.filter.preset === 'magic') {
      state.filter.brightness = 0;
      state.filter.contrast = 10;
    } else if (state.filter.preset === 'bw') {
      state.filter.brightness = 5;
      state.filter.contrast = 25;
    }
    syncFilterControls();
    renderFilterPreview();
  });
});

els.sliderBrightness.addEventListener('input', (e) => {
  state.filter.brightness = Number(e.target.value);
  els.valBrightness.textContent = state.filter.brightness;
  renderFilterPreview();
});

els.sliderContrast.addEventListener('input', (e) => {
  state.filter.contrast = Number(e.target.value);
  els.valContrast.textContent = state.filter.contrast;
  renderFilterPreview();
});

els.btnFilterBack.addEventListener('click', () => {
  setView('crop', 'Sesuaikan Sudut');
  renderCropCanvas();
});

els.btnFilterSave.addEventListener('click', async () => {
  const dataUrl = els.filterCanvas.toDataURL('image/jpeg', 0.9);
  const now = Date.now();
  const page = { id: `pg_${now}`, dataUrl };

  let doc;
  if (state.activeDocId) {
    doc = await getDocument(state.activeDocId);
  }
  if (!doc) {
    const num = state.documents.length + 1;
    doc = {
      id: `doc_${now}`,
      title: `Scan Dokumen ${num}`,
      createdAt: now,
      updatedAt: now,
      pages: [page],
    };
  } else {
    doc.pages.push(page);
    doc.updatedAt = now;
  }

  await saveDocument(doc);
  state.documents = await getAllDocuments();
  showToast('Halaman berhasil disimpan');
  openDocumentDetail(doc.id);
});

// Document Detail
async function openDocumentDetail(docId) {
  const doc = await getDocument(docId);
  if (!doc) {
    setView('library');
    renderLibrary();
    return;
  }
  state.activeDocId = doc.id;
  els.detailDocTitle.textContent = doc.title;
  setView('detail', doc.title);
  renderPagesGrid(doc);
}

function renderPagesGrid(doc) {
  els.pagesGrid.innerHTML = '';
  doc.pages.forEach((page, idx) => {
    const card = document.createElement('div');
    card.className = 'page-card';
    card.innerHTML = `
      <img src="${page.dataUrl}" alt="Halaman ${idx + 1}" />
      <div class="page-card-footer">
        <span>Halaman ${idx + 1}</span>
        <div class="page-card-actions">
          <button class="icon-btn-sm" data-action="download" title="Unduh JPG" aria-label="Unduh JPG">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </button>
          <button class="icon-btn-sm" data-action="delete" title="Hapus Halaman" aria-label="Hapus Halaman">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/></svg>
          </button>
        </div>
      </div>
    `;

    card.querySelector('[data-action="download"]').addEventListener('click', () => {
      const jpgName = `${doc.title}_hal_${idx + 1}.jpg`;
      if (window.AndroidBridge && typeof window.AndroidBridge.saveBase64File === 'function') {
        window.AndroidBridge.saveBase64File(page.dataUrl, jpgName, 'image/jpeg');
        return;
      }
      const a = document.createElement('a');
      a.href = page.dataUrl;
      a.download = jpgName;
      a.click();
    });

    card.querySelector('[data-action="delete"]').addEventListener('click', async () => {
      if (doc.pages.length === 1) {
        showToast('Gunakan tombol hapus dokumen untuk menghapus seluruh dokumen');
        return;
      }
      doc.pages.splice(idx, 1);
      doc.updatedAt = Date.now();
      await saveDocument(doc);
      renderPagesGrid(doc);
      showToast('Halaman dihapus');
    });

    els.pagesGrid.appendChild(card);
  });
}

els.btnAddPage.addEventListener('click', () => {
  openCameraView();
});

els.btnExportPdf.addEventListener('click', async () => {
  const doc = await getDocument(state.activeDocId);
  if (!doc || !doc.pages.length) return;
  showToast('Menyiapkan PDF...');
  await exportPagesToPdf(doc.pages, `${doc.title}.pdf`);
  showToast('PDF berhasil diunduh');
});

// Modal Helper
function openModal({ title, message = '', inputValue = null, confirmText = 'Simpan', isDanger = false }) {
  return new Promise((resolve) => {
    els.dialogTitle.textContent = title;
    els.dialogMessage.textContent = message;
    els.dialogMessage.classList.toggle('hidden', !message);

    const hasInput = inputValue !== null;
    els.dialogInput.classList.toggle('hidden', !hasInput);
    if (hasInput) els.dialogInput.value = inputValue;

    els.dialogConfirm.textContent = confirmText;
    els.dialogConfirm.className = isDanger ? 'btn btn-primary' : 'btn btn-primary';
    els.dialogConfirm.style.background = isDanger ? 'var(--danger)' : '';

    const cleanup = () => {
      els.dialogForm.onsubmit = null;
      els.dialogCancel.onclick = null;
      els.dialog.oncancel = null;
    };

    els.dialogForm.onsubmit = (e) => {
      e.preventDefault();
      const val = hasInput ? els.dialogInput.value.trim() : true;
      els.dialog.close();
      cleanup();
      resolve(val);
    };

    els.dialogCancel.onclick = () => {
      els.dialog.close();
      cleanup();
      resolve(null);
    };

    els.dialog.oncancel = () => {
      cleanup();
      resolve(null);
    };

    els.dialog.showModal();
    if (hasInput) els.dialogInput.focus();
  });
}

els.btnRenameDoc.addEventListener('click', async () => {
  const doc = await getDocument(state.activeDocId);
  if (!doc) return;
  const newName = await openModal({ title: 'Ubah Nama Dokumen', inputValue: doc.title, confirmText: 'Simpan' });
  if (newName) {
    doc.title = newName;
    doc.updatedAt = Date.now();
    await saveDocument(doc);
    els.detailDocTitle.textContent = newName;
    els.topbarTitle.textContent = newName;
    state.documents = await getAllDocuments();
    showToast('Nama dokumen diperbarui');
  }
});

els.btnDeleteDoc.addEventListener('click', async () => {
  const doc = await getDocument(state.activeDocId);
  if (!doc) return;
  const ok = await openModal({
    title: 'Hapus Dokumen?',
    message: `Dokumen "${doc.title}" beserta ${doc.pages.length} halamannya akan dihapus permanen.`,
    confirmText: 'Hapus',
    isDanger: true,
  });
  if (ok) {
    await deleteDocument(doc.id);
    state.activeDocId = null;
    await loadLibrary();
    setView('library');
    showToast('Dokumen dihapus');
  }
});

els.btnBack.addEventListener('click', () => {
  if (state.view === 'filter') {
    setView('crop', 'Sesuaikan Sudut');
    renderCropCanvas();
  } else if (state.view === 'crop') {
    if (state.activeDocId) {
      openDocumentDetail(state.activeDocId);
    } else {
      setView('library');
      renderLibrary();
    }
  } else {
    state.activeDocId = null;
    setView('library');
    renderLibrary();
  }
});

// Interactive Ripple & Tactile Button Animations
document.addEventListener('pointerdown', (e) => {
  const target = e.target.closest('.btn, .icon-btn, .icon-btn-sm, .glass-btn, .filter-chip, .scan-mode-btn, .batch-thumb-btn');
  if (!target) return;

  const rect = target.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height) * 1.4;
  const ripple = document.createElement('span');
  ripple.className = 'btn-ripple';
  ripple.style.width = `${size}px`;
  ripple.style.height = `${size}px`;
  ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
  ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
  target.appendChild(ripple);
  ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
});

// In-App Update Checker (GitHub Releases: rezadwii/DocScan)
function isNewerVersion(remote, current) {
  const parse = (v) => String(v).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const r = parse(remote);
  const c = parse(current);
  const len = Math.max(r.length, c.length);
  for (let i = 0; i < len; i++) {
    const rv = r[i] || 0;
    const cv = c[i] || 0;
    if (rv > cv) return true;
    if (rv < cv) return false;
  }
  return false;
}

async function checkForAppUpdate() {
  if (!window.AndroidBridge || typeof window.AndroidBridge.getAppVersion !== 'function') return;
  try {
    const currentVersion = window.AndroidBridge.getAppVersion();
    const res = await fetch('https://api.github.com/repos/rezadwii/DocScan/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    if (!res.ok) return;
    const release = await res.json();
    const latestTag = release.tag_name || '';
    if (!latestTag || !isNewerVersion(latestTag, currentVersion)) return;

    const apkAsset = Array.isArray(release.assets)
      ? release.assets.find((a) => a.name && a.name.toLowerCase().endsWith('.apk'))
      : null;
    const downloadUrl = apkAsset?.browser_download_url || release.html_url;
    if (!downloadUrl) return;

    const confirmUpdate = await openModal({
      title: `Update Tersedia (${latestTag})`,
      message: `Versi baru DocScan (${latestTag}) sudah tersedia (saat ini v${currentVersion}). Unduh sekarang untuk mendapatkan fitur dan perbaikan terbaru.`,
      confirmText: 'Unduh Update',
    });
    if (confirmUpdate) {
      window.AndroidBridge.openExternalUrl(downloadUrl);
    }
  } catch {
    // Abaikan diam-diam jika sedang offline
  }
}

// Init
initTheme();
loadLibrary();
checkForAppUpdate();
