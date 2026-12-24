/**
 * SnapLab Pro Engine — Direct 1:1 Web Port of EditorModels.kt & BitmapFilterUtils.kt
 */
(function (global) {
  'use strict';

  const IDENTITY_MATRIX = [
    1, 0, 0, 0, 0,
    0, 1, 0, 0, 0,
    0, 0, 1, 0, 0,
    0, 0, 0, 1, 0
  ];

  const CROP_RATIOS = [
    { id: 'ORIGINAL', label: 'Original', ratio: null },
    { id: 'SQUARE', label: '1:1', ratio: 1 },
    { id: 'PORTRAIT_4_5', label: '4:5', ratio: 4 / 5 },
    { id: 'LANDSCAPE_16_9', label: '16:9', ratio: 16 / 9 },
    { id: 'STORY_9_16', label: '9:16', ratio: 9 / 16 },
    { id: 'CLASSIC_4_3', label: '4:3', ratio: 4 / 3 }
  ];

  const FILTER_PRESETS = [
    { id: 'normal', name: 'Original', matrix: null },
    {
      id: 'clarendon', name: 'Clarendon', matrix: [
        1.25, 0, 0, 0, 10,
        0, 1.15, 0, 0, 10,
        0, 0, 1.35, 0, 25,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'gingham', name: 'Gingham', matrix: [
        1.05, 0.05, 0, 0, 20,
        0, 1.05, 0.05, 0, 20,
        0.05, 0, 0.95, 0, 25,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'juno', name: 'Juno', matrix: [
        1.2, 0, 0, 0, 18,
        0, 1.1, 0, 0, 12,
        0, 0, 0.9, 0, -5,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'lark', name: 'Lark', matrix: [
        1.15, 0, 0, 0, 22,
        0, 1.12, 0, 0, 18,
        0, 0, 1.25, 0, 30,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'valencia', name: 'Valencia', matrix: [
        1.15, 0.1, 0, 0, 25,
        0, 1.05, 0.05, 0, 15,
        0, 0, 0.85, 0, 10,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'aden', name: 'Aden', matrix: [
        1.08, 0.1, 0.1, 0, 30,
        0.05, 1.05, 0.05, 0, 25,
        0.1, 0.05, 0.95, 0, 30,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'rosegold', name: 'Rose Gold', matrix: [
        1.25, 0.1, 0.15, 0, 32,
        0.05, 1.05, 0.1, 0, 16,
        0.1, 0.05, 1.15, 0, 28,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'honey', name: 'Honey', matrix: [
        1.2, 0.08, 0, 0, 25,
        0, 1.12, 0.05, 0, 20,
        0, 0, 0.8, 0, -5,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'sunset', name: 'Sunset', matrix: [
        1.3, 0.05, 0, 0, 35,
        0, 1.05, 0, 0, 15,
        0, 0, 0.75, 0, -15,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'moon', name: 'Moon B&W', matrix: [
        0.28, 0.62, 0.1, 0, 20,
        0.28, 0.62, 0.1, 0, 20,
        0.28, 0.62, 0.1, 0, 20,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'vivid', name: 'Vivid', matrix: [
        1.2, 0, 0, 0, 10,
        0, 1.2, 0, 0, 10,
        0, 0, 1.2, 0, 10,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'mono', name: 'B & W', matrix: [
        0.33, 0.59, 0.11, 0, 0,
        0.33, 0.59, 0.11, 0, 0,
        0.33, 0.59, 0.11, 0, 0,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'sepia', name: 'Sepia', matrix: [
        0.393, 0.769, 0.189, 0, 0,
        0.349, 0.686, 0.168, 0, 0,
        0.272, 0.534, 0.131, 0, 0,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'cyberpunk', name: 'Cyber', matrix: [
        1.2, 0.1, 0.2, 0, 25,
        0, 0.8, 0.3, 0, -15,
        0.2, 0.2, 1.4, 0, 40,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'cinema', name: 'Cinema', matrix: [
        0.9, 0, 0, 0, 15,
        0, 1.1, 0, 0, 10,
        0, 0, 0.95, 0, 30,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'vintage', name: 'Vintage', matrix: [
        0.9, 0.1, 0.1, 0, 30,
        0.1, 0.8, 0.1, 0, 20,
        0.1, 0.1, 0.6, 0, 10,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'emerald', name: 'Emerald', matrix: [
        0.8, 0, 0, 0, -10,
        0.1, 1.3, 0.1, 0, 30,
        0, 0.1, 1.1, 0, 10,
        0, 0, 0, 1, 0
      ]
    },
    {
      id: 'invert', name: 'Negative', matrix: [
        -1, 0, 0, 0, 255,
        0, -1, 0, 0, 255,
        0, 0, -1, 0, 255,
        0, 0, 0, 1, 0
      ]
    }
  ];

  const DRAW_COLORS = [
    '#EF4444', '#F59E0B', '#10B981',
    '#3B82F6', '#8B5CF6', '#EC4899',
    '#06B6D4', '#FFFFFF', '#000000'
  ];

  const TEXT_COLORS = [
    '#FFFFFF', '#EF4444', '#F59E0B',
    '#10B981', '#3B82F6', '#EC4899',
    '#8B5CF6', '#000000'
  ];

  function createDefaultBeauty() {
    return { skinSmooth: 0, rosyBlush: 0, skinGlow: 0, skinTone: 0, eyeSparkle: 0 };
  }

  function createDefaultAdjustments() {
    return { brightness: 0, contrast: 1, saturation: 1, warmth: 0, tint: 0, vignette: 0, fade: 0 };
  }

  function createDefaultTransform() {
    return { rotation: 0, fineAngle: 0, flipHorizontal: false, flipVertical: false, cropRatioId: 'ORIGINAL' };
  }

  function createDefaultState() {
    return {
      filterId: 'normal',
      filterIntensity: 1,
      beauty: createDefaultBeauty(),
      adjustments: createDefaultAdjustments(),
      transform: createDefaultTransform(),
      paths: [],
      texts: []
    };
  }

  function cloneState(state) {
    return {
      filterId: state.filterId,
      filterIntensity: state.filterIntensity,
      beauty: { ...state.beauty },
      adjustments: { ...state.adjustments },
      transform: { ...state.transform },
      paths: state.paths.map(p => ({
        ...p,
        points: p.points.map(pt => ({ x: pt.x, y: pt.y }))
      })),
      texts: state.texts.map(t => ({ ...t }))
    };
  }

  function isBeautyDefault(b) {
    return b.skinSmooth === 0 && b.rosyBlush === 0 && b.skinGlow === 0 && b.skinTone === 0 && b.eyeSparkle === 0;
  }

  function isAdjustmentsDefault(a) {
    return a.brightness === 0 && a.contrast === 1 && a.saturation === 1 &&
      a.warmth === 0 && a.tint === 0 && a.vignette === 0 && a.fade === 0;
  }

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  /**
   * Post-concats B onto A: result = B * A (matches android.graphics.ColorMatrix.postConcat)
   */
  function postConcatColorMatrix(a, b) {
    const res = new Array(20);
    for (let r = 0; r < 4; r++) {
      const r5 = r * 5;
      for (let c = 0; c < 4; c++) {
        res[r5 + c] =
          b[r5] * a[c] +
          b[r5 + 1] * a[5 + c] +
          b[r5 + 2] * a[10 + c] +
          b[r5 + 3] * a[15 + c];
      }
      res[r5 + 4] =
        b[r5] * a[4] +
        b[r5 + 1] * a[9] +
        b[r5 + 2] * a[14] +
        b[r5 + 3] * a[19] +
        b[r5 + 4];
    }
    return res;
  }

  /**
   * Builds 4x5 ColorMatrix matching BitmapFilterUtils.createCombinedColorMatrix
   */
  function createCombinedColorMatrix(state) {
    let finalMatrix = IDENTITY_MATRIX.slice();
    const filter = FILTER_PRESETS.find(f => f.id === state.filterId);

    // 1. Base filter with intensity blending
    if (filter && filter.matrix) {
      const t = clamp(state.filterIntensity, 0, 1);
      for (let i = 0; i < 20; i++) {
        finalMatrix[i] = IDENTITY_MATRIX[i] + (filter.matrix[i] - IDENTITY_MATRIX[i]) * t;
      }
    }

    // 2. Saturation (Android ColorMatrix.setSaturation luminance weights)
    const sat = state.adjustments.saturation;
    if (sat !== 1) {
      const invSat = 1 - sat;
      const R = 0.213 * invSat;
      const G = 0.715 * invSat;
      const B = 0.072 * invSat;
      const satMatrix = [
        R + sat, G, B, 0, 0,
        R, G + sat, B, 0, 0,
        R, G, B + sat, 0, 0,
        0, 0, 0, 1, 0
      ];
      finalMatrix = postConcatColorMatrix(finalMatrix, satMatrix);
    }

    // 3. Contrast, Brightness, Warmth, Tint, Fade, Beauty Glamour
    const adj = state.adjustments;
    const beauty = state.beauty;
    const c = adj.contrast + (beauty.eyeSparkle * 0.15);
    const b = adj.brightness + (beauty.skinGlow * 18);
    const w = adj.warmth + (beauty.skinTone * 0.8);
    const t = adj.tint;
    const f = adj.fade * 35;

    const blushRed = beauty.rosyBlush * 22;
    const blushBlue = beauty.rosyBlush * 8;
    const translate = (-0.5 * c + 0.5) * 255 + b + f;

    const adjMatrix = [
      c, 0, 0, 0, translate + (w * 1.2) + (t * 0.8) + blushRed,
      0, c, 0, 0, translate + (w * 0.4) - (t * 0.8),
      0, 0, c, 0, translate - (w * 1.5) + blushBlue,
      0, 0, 0, 1, 0
    ];
    finalMatrix = postConcatColorMatrix(finalMatrix, adjMatrix);

    return finalMatrix;
  }

  /**
   * Converts 4x5 [0..255] matrix to SVG <feColorMatrix values="..."> string ([0..1] translation)
   */
  function toSvgFeColorMatrixValues(matrix) {
    const out = new Array(20);
    for (let i = 0; i < 20; i++) {
      if (i === 4 || i === 9 || i === 14 || i === 19) {
        out[i] = (matrix[i] / 255).toFixed(5);
      } else {
        out[i] = matrix[i].toFixed(5);
      }
    }
    return out.join(' ');
  }

  /**
   * Applies 4x5 Android ColorMatrix directly on Canvas ImageData pixels
   */
  function applyColorMatrixToImageData(imageData, m) {
    const data = imageData.data;
    const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3], m4 = m[4];
    const m5 = m[5], m6 = m[6], m7 = m[7], m8 = m[8], m9 = m[9];
    const m10 = m[10], m11 = m[11], m12 = m[12], m13 = m[13], m14 = m[14];
    const m15 = m[15], m16 = m[16], m17 = m[17], m18 = m[18], m19 = m[19];

    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];

      const nr = m0 * r + m1 * g + m2 * b + m3 * a + m4;
      const ng = m5 * r + m6 * g + m7 * b + m8 * a + m9;
      const nb = m10 * r + m11 * g + m12 * b + m13 * a + m14;
      const na = m15 * r + m16 * g + m17 * b + m18 * a + m19;

      data[i] = nr < 0 ? 0 : (nr > 255 ? 255 : nr);
      data[i + 1] = ng < 0 ? 0 : (ng > 255 ? 255 : ng);
      data[i + 2] = nb < 0 ? 0 : (nb > 255 ? 255 : nb);
      data[i + 3] = na < 0 ? 0 : (na > 255 ? 255 : na);
    }
  }

  /**
   * Renders full-resolution edited photo canvas (exact port of BitmapFilterUtils.renderEditedBitmap)
   */
  function renderEditedCanvas(sourceImg, state) {
    const srcW = sourceImg.naturalWidth || sourceImg.width;
    const srcH = sourceImg.naturalHeight || sourceImg.height;
    if (!srcW || !srcH) throw new Error('Source image not loaded');

    // Step 1: Handle Crop / Aspect Ratio
    const cropDef = CROP_RATIOS.find(c => c.id === state.transform.cropRatioId);
    const ratio = cropDef ? cropDef.ratio : null;

    let sx = 0, sy = 0, sw = srcW, sh = srcH;
    if (ratio !== null) {
      const currentRatio = srcW / srcH;
      if (currentRatio > ratio) {
        sh = srcH;
        sw = Math.min(srcW, Math.round(sh * ratio));
        sx = Math.max(0, Math.floor((srcW - sw) / 2));
        sy = 0;
      } else {
        sw = srcW;
        sh = Math.min(srcH, Math.round(sw / ratio));
        sx = 0;
        sy = Math.max(0, Math.floor((srcH - sh) / 2));
      }
    }

    const croppedCanvas = document.createElement('canvas');
    croppedCanvas.width = Math.max(1, sw);
    croppedCanvas.height = Math.max(1, sh);
    const croppedCtx = croppedCanvas.getContext('2d');
    croppedCtx.drawImage(sourceImg, sx, sy, sw, sh, 0, 0, sw, sh);

    // Step 2: Handle Rotation, Fine Angle Straighten, and Flips
    const totalRotation = (state.transform.rotation || 0) + (state.transform.fineAngle || 0);
    const rad = (totalRotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const outW = Math.max(1, Math.round(sw * cos + sh * sin));
    const outH = Math.max(1, Math.round(sw * sin + sh * cos));

    const transformedCanvas = document.createElement('canvas');
    transformedCanvas.width = outW;
    transformedCanvas.height = outH;
    const tCtx = transformedCanvas.getContext('2d');
    tCtx.save();
    tCtx.translate(outW / 2, outH / 2);
    const scaleX = state.transform.flipHorizontal ? -1 : 1;
    const scaleY = state.transform.flipVertical ? -1 : 1;
    if (scaleX !== 1 || scaleY !== 1) tCtx.scale(scaleX, scaleY);
    if (totalRotation !== 0) tCtx.rotate(rad);
    tCtx.drawImage(croppedCanvas, -sw / 2, -sh / 2);
    tCtx.restore();

    // Step 3: Apply ColorMatrixFilter pixel-accurately
    const outputCanvas = document.createElement('canvas');
    outputCanvas.width = outW;
    outputCanvas.height = outH;
    const outCtx = outputCanvas.getContext('2d');

    const imgData = tCtx.getImageData(0, 0, outW, outH);
    const combinedMatrix = createCombinedColorMatrix(state);
    applyColorMatrixToImageData(imgData, combinedMatrix);
    outCtx.putImageData(imgData, 0, 0);

    // Step 3a: Soft Porcelain Skin Diffusion (1/5th scale Lighten blend)
    if (state.beauty.skinSmooth > 0) {
      const smallW = Math.max(1, Math.floor(outW / 5));
      const smallH = Math.max(1, Math.floor(outH / 5));
      const smallCanvas = document.createElement('canvas');
      smallCanvas.width = smallW;
      smallCanvas.height = smallH;
      const sCtx = smallCanvas.getContext('2d');
      sCtx.imageSmoothingEnabled = true;
      sCtx.imageSmoothingQuality = 'high';
      sCtx.drawImage(transformedCanvas, 0, 0, smallW, smallH);

      outCtx.save();
      outCtx.globalAlpha = clamp(state.beauty.skinSmooth * 105, 0, 160) / 255;
      outCtx.globalCompositeOperation = 'lighten';
      outCtx.imageSmoothingEnabled = true;
      outCtx.imageSmoothingQuality = 'high';
      outCtx.drawImage(smallCanvas, 0, 0, outW, outH);
      outCtx.restore();
    }

    // Step 3b: Vignette overlay
    if (state.adjustments.vignette > 0) {
      const cx = outW / 2;
      const cy = outH / 2;
      const radius = Math.hypot(cx, cy);
      const alpha = clamp(Math.round(state.adjustments.vignette * 220), 0, 255) / 255;
      const grad = outCtx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(0.45, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${alpha.toFixed(3)})`);
      outCtx.fillStyle = grad;
      outCtx.fillRect(0, 0, outW, outH);
    }

    // Step 4: Render Drawing Strokes (normalized coordinates relative to viewport)
    for (const path of state.paths) {
      if (!path.points || path.points.length < 2) continue;
      outCtx.save();
      outCtx.strokeStyle = path.color;
      const minOutDim = Math.min(outW, outH);
      const strokeScale = path.refMinDim ? (minOutDim / path.refMinDim) : 1;
      outCtx.lineWidth = Math.max(1, path.strokeWidth * strokeScale);
      outCtx.lineCap = 'round';
      outCtx.lineJoin = 'round';
      outCtx.beginPath();
      outCtx.moveTo(path.points[0].x * outW, path.points[0].y * outH);
      for (let i = 1; i < path.points.length; i++) {
        outCtx.lineTo(path.points[i].x * outW, path.points[i].y * outH);
      }
      outCtx.stroke();
      outCtx.restore();
    }

    // Step 5: Render Text Overlays
    for (const txt of state.texts) {
      if (!txt.text || !txt.text.trim()) continue;
      outCtx.save();
      const refScale = txt.refMinDim ? (Math.min(outW, outH) / txt.refMinDim) : (Math.min(outW, outH) / 400);
      const fontSizePx = Math.round((txt.fontSizePx || 20) * refScale);
      outCtx.font = `700 ${fontSizePx}px "Plus Jakarta Sans", Arial, sans-serif`;
      outCtx.textBaseline = 'top';

      const px = txt.x * outW;
      const py = txt.y * outH;
      const lines = txt.text.split('\n');
      const lineHeight = fontSizePx * 1.2;
      let maxLineWidth = 0;
      for (const line of lines) {
        maxLineWidth = Math.max(maxLineWidth, outCtx.measureText(line).width);
      }

      const padX = Math.round(10 * refScale);
      const padY = Math.round(5 * refScale);
      const boxW = maxLineWidth + padX * 2;
      const boxH = lines.length * lineHeight + padY * 2;
      const radCorner = Math.round(6 * refScale);

      // Draw semi-transparent pill background matching TextOverlay preview
      outCtx.fillStyle = txt.backgroundColor || 'rgba(0,0,0,0.65)';
      roundRect(outCtx, px, py, boxW, boxH, radCorner);
      outCtx.fill();

      outCtx.fillStyle = txt.color || '#FFFFFF';
      outCtx.shadowColor = 'rgba(0,0,0,0.75)';
      outCtx.shadowBlur = Math.max(2, 6 * refScale);
      outCtx.shadowOffsetY = Math.max(1, 2 * refScale);
      lines.forEach((line, idx) => {
        outCtx.fillText(line, px + padX, py + padY + idx * lineHeight);
      });
      outCtx.restore();
    }

    return outputCanvas;
  }

  function roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }

  function canvasToJpegBlob(canvas, quality = 0.95) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode JPEG image'));
      }, 'image/jpeg', quality);
    });
  }

  global.SnapLabEngine = {
    IDENTITY_MATRIX,
    CROP_RATIOS,
    FILTER_PRESETS,
    DRAW_COLORS,
    TEXT_COLORS,
    createDefaultBeauty,
    createDefaultAdjustments,
    createDefaultTransform,
    createDefaultState,
    cloneState,
    isBeautyDefault,
    isAdjustmentsDefault,
    createCombinedColorMatrix,
    toSvgFeColorMatrixValues,
    renderEditedCanvas,
    canvasToJpegBlob
  };
})(window);
