/**
 * dxf.js — Generador DXF profesional AutoCAD AC1015 (R2000+) + Empaquetador ZIP (eTransmit)
 * para topografia.com.pa:
 *   1) Modo Plano ANATI (Panamá): Model Space 1:1 en coordenadas reales UTM +
 *      Paper Space (Layout1, lámina 620 x 470 mm) con paridad visual al PDF ANATI:
 *      - Marcos con grosores reales (lineweights), Cajetín ANATI, Sello 10x10 cm, Firmas dinámicas
 *      - Cuadro DATOS DE CAMPO, DETALLE DE AREAS formato resta, NOTAS con Ref/Aprobación
 *      - LOCALIZACION REGIONAL (1:25k/1:40k) y DETALLE DE AMARRE (1:10k/1:15k) como entidades
 *        IMAGE + IMAGEDEF vinculadas por ruta relativa (.\*_Regional.jpg, .\*_Amarre.jpg)
 *        con ticks UTM 1 km exteriores (3^42, 9^33)
 *      - Flecha Norte y Escala Gráfica con rellenos SOLID, Calles/Servidumbres y Colindantes
 *   2) Modo Simple (Model Space): Poligonal 1:1 + Cuadro de Datos de Campo al lado.
 *   3) Empaquetador ZIP nativo sin dependencias (CRC-32 IEEE) para entregar DXF + imágenes juntas.
 * Compatible con AutoCAD, Civil 3D, BricsCAD, ZWCAD, DraftSight y QCAD.
 */
(function (global) {
  'use strict';

  const C = global.TopoCOGO;

  function num(v, dec = 4) {
    return Number.isFinite(v) ? v.toFixed(dec) : '0.0000';
  }

  /** Limpia caracteres problemáticos para máxima compatibilidad ANSI/AutoCAD */
  function dxfTextSafe(str) {
    return String(str || '')
      .replace(/°/g, '%%d')
      .replace(/±/g, '%%p')
      .replace(/²/g, '2')
      .replace(/á/g, 'a').replace(/Á/g, 'A')
      .replace(/é/g, 'e').replace(/É/g, 'E')
      .replace(/í/g, 'i').replace(/Í/g, 'I')
      .replace(/ó/g, 'o').replace(/Ó/g, 'O')
      .replace(/ú/g, 'u').replace(/Ú/g, 'U')
      .replace(/ñ/g, 'n').replace(/Ñ/g, 'N')
      .replace(/[\r\n]+/g, ' ');
  }

  /** Formato oficial ANATI Panamá: "1 HAS + 9471.81 m2" o "0 HAS + 5744.55 m2" */
  function formatAnatiArea(areaM2) {
    const a = Math.max(0, Number(areaM2) || 0);
    const has = Math.floor(a / 10000);
    const rem = a - has * 10000;
    const remStr = rem.toFixed(2).padStart(7, '0');
    return `${has} HAS + ${remStr} m2`;
  }

  /** Selecciona una escala oficial ANATI Panamá (100, 200, 250, 300..1000 y múltiplos) */
  function computeBestScale(spanE, spanN, winWmm = 230, winHmm = 290) {
    const standards = [
      100, 200, 250, 300, 400, 500, 600, 700, 800, 900, 1000,
      2000, 2500, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000,
      20000, 25000, 30000, 40000, 50000
    ];
    const reqScaleE = (spanE * 1000) / (winWmm * 0.78);
    const reqScaleN = (spanN * 1000) / (winHmm * 0.78);
    const req = Math.max(reqScaleE, reqScaleN, 100);
    for (const s of standards) {
      if (s >= req) return s;
    }
    return Math.ceil(req / 10000) * 10000;
  }

  /** Calcula el signo de orientación del polígono (+1 CCW, -1 CW) para obtener normales exteriores exactas */
  function getPolygonOrientationSign(points) {
    if (!points || points.length < 3) return 1;
    let s2 = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      s2 += a.e * b.n - b.e * a.n;
    }
    return s2 >= 0 ? 1 : -1;
  }

  /** Normal unitaria hacia AFUERA del polígono para un tramo from -> to */
  function getOutwardNormal(leg, orientSign) {
    const len = Math.hypot(leg.dE, leg.dN) || 1;
    return orientSign >= 0
      ? { nx: leg.dN / len, ny: -leg.dE / len }
      : { nx: -leg.dN / len, ny: leg.dE / len };
  }

  /** Normaliza lista de propietarios / adquirientes (1 o más) */
  function normalizeAnatiParties(a = {}) {
    if (Array.isArray(a.parties) && a.parties.length > 0) {
      return a.parties
        .map(p => ({
          name: String(p.name || '').trim(),
          cedula: String(p.cedula || '').trim(),
          role: String(p.role || 'PROPIETARIO').toUpperCase()
        }))
        .filter(p => p.name || p.cedula);
    }
    const list = [];
    if (a.propietario) list.push({ name: a.propietario, cedula: a.cedPropietario || '', role: 'PROPIETARIO' });
    if (a.favorDe) list.push({ name: a.favorDe, cedula: a.cedFavorDe || '', role: 'ADQUIRIENTE' });
    return list;
  }

  function getNiceGridStep(span) {
    const raw = span / 5;
    const pow = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
    const norm = raw / pow;
    if (norm <= 1.5) return 1 * pow;
    if (norm <= 3.5) return 2 * pow;
    if (norm <= 7.5) return 5 * pow;
    return 10 * pow;
  }

  function wrapLines(text, maxChars) {
    const words = String(text || '').trim().split(/\s+/);
    const out = [];
    let cur = '';
    for (const w of words) {
      if (!cur) { cur = w; }
      else if (cur.length + 1 + w.length <= maxChars) { cur += ' ' + w; }
      else { out.push(cur); cur = w; }
    }
    if (cur) out.push(cur);
    return out;
  }

  // ==================== EMPAQUETADOR ZIP NATIVO (SIN DEPENDENCIAS, CRC-32 IEEE) ====================
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  /**
   * Empaqueta archivos [{ name, data: Uint8Array|string }] en un archivo .ZIP estándar (Store + CRC-32)
   * 100% compatible con Windows Explorer, macOS, 7-Zip, WinRAR y Android/iOS.
   */
  function createZipBytes(files) {
    const enc = new TextEncoder();
    const now = new Date();
    const dosTime = ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
    const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) | (((now.getMonth() + 1) & 0x0f) << 5) | (now.getDate() & 0x1f);

    const localChunks = [];
    const centralChunks = [];
    let localOffset = 0;

    for (const f of files) {
      const nameBytes = enc.encode(String(f.name || 'archivo.bin').replace(/^\/+/, ''));
      const dataBytes = (f.data instanceof Uint8Array) ? f.data : enc.encode(String(f.data || ''));
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      // Local File Header (30 bytes + nameBytes)
      const lh = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);         // version needed 2.0
      lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
      lv.setUint16(8, 0, true);          // method 0 = STORE
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      localChunks.push(lh, dataBytes);

      // Central Directory Header (46 bytes + nameBytes)
      const ch = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);         // version made by
      cv.setUint16(6, 20, true);         // version needed
      cv.setUint16(8, 0x0800, true);     // UTF-8 flag
      cv.setUint16(10, 0, true);         // STORE
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, localOffset, true);
      ch.set(nameBytes, 46);

      centralChunks.push(ch);
      localOffset += lh.length + dataBytes.length;
    }

    const centralOffset = localOffset;
    let centralSize = 0;
    for (const c of centralChunks) centralSize += c.length;

    // End of Central Directory Record (22 bytes)
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    ev.setUint16(20, 0, true);

    const totalLen = localOffset + centralSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const chunk of localChunks) { out.set(chunk, pos); pos += chunk.length; }
    for (const chunk of centralChunks) { out.set(chunk, pos); pos += chunk.length; }
    out.set(eocd, pos);
    return out;
  }

  // ==================== BUILDER DXF AC1015 (AUTOCAD 2000+) ====================
  const H_MODEL_BLK = '1F';
  const H_PAPER_BLK = '1B';

  class DxfBuilder {
    constructor() {
      this.lines = [];
      this._hCounter = 0x100; // Handles de entidades y objetos dinámicos desde 0x100
      this.imageDefs = [];    // { name, filename, width, height, imageHandle, defHandle, reactorHandle }
      this._handseedIdx = -1;
    }

    nextHandle() {
      const h = this._hCounter.toString(16).toUpperCase();
      this._hCounter++;
      return h;
    }

    pair(code, value) {
      this.lines.push(String(code), String(value));
    }

    markHandseed() {
      this.pair(9, '$HANDSEED');
      this._handseedIdx = this.lines.length + 1;
      this.pair(5, 'FFFF');
    }

    finalizeHandseed() {
      if (this._handseedIdx >= 0) {
        this.lines[this._handseedIdx] = (this._hCounter + 0x20).toString(16).toUpperCase();
      }
    }

    _entityHead(type, layer, space = 0, { color = null, ltype = null, lw = null } = {}) {
      const h = this.nextHandle();
      this.pair(0, type);
      this.pair(5, h);
      this.pair(330, space === 1 ? H_PAPER_BLK : H_MODEL_BLK);
      this.pair(100, 'AcDbEntity');
      if (space === 1) this.pair(67, 1);
      this.pair(8, layer);
      if (ltype) this.pair(6, ltype);
      if (color !== null) this.pair(62, color);
      if (lw !== null) this.pair(370, lw);
      return h;
    }

    addLine(layer, x1, y1, x2, y2, z1 = 0, z2 = 0, color = null, space = 0, extra = {}) {
      this._entityHead('LINE', layer, space, { color, ...extra });
      this.pair(100, 'AcDbLine');
      this.pair(10, num(x1));
      this.pair(20, num(y1));
      this.pair(30, num(z1));
      this.pair(11, num(x2));
      this.pair(21, num(y2));
      this.pair(31, num(z2));
    }

    addPoint(layer, x, y, z = 0, space = 0) {
      this._entityHead('POINT', layer, space);
      this.pair(100, 'AcDbPoint');
      this.pair(10, num(x));
      this.pair(20, num(y));
      this.pair(30, num(z));
    }

    addCircle(layer, cx, cy, r, z = 0, space = 0, extra = {}) {
      this._entityHead('CIRCLE', layer, space, extra);
      this.pair(100, 'AcDbCircle');
      this.pair(10, num(cx));
      this.pair(20, num(cy));
      this.pair(30, num(z));
      this.pair(40, num(r));
    }

    /** LWPOLYLINE AC1015 con soporte para ancho constante real (constWidth en mm o m) */
    addPolyline(layer, pts, closed = false, space = 0, constWidth = 0, extra = {}) {
      if (!pts || pts.length < 2) return;
      this._entityHead('LWPOLYLINE', layer, space, extra);
      this.pair(100, 'AcDbPolyline');
      this.pair(90, pts.length);
      this.pair(70, closed ? 1 : 0);
      if (constWidth > 0) this.pair(43, num(constWidth, 4));
      for (const p of pts) {
        this.pair(10, num(p.e));
        this.pair(20, num(p.n));
      }
    }

    /** Triángulo o cuadrilátero relleno (SOLID / AcDbTrace) — orden normal de esquina p0, p1, p2, p3 */
    addSolid(layer, p0, p1, p2, p3 = null, space = 0, extra = {}) {
      const q3 = p3 || p2;
      this._entityHead('SOLID', layer, space, extra);
      this.pair(100, 'AcDbTrace');
      // DXF SOLID usa orden bowtie: p0, p1, p3, p2 para un cuadrilátero convexo sin cruce
      this.pair(10, num(p0[0])); this.pair(20, num(p0[1])); this.pair(30, '0.0');
      this.pair(11, num(p1[0])); this.pair(21, num(p1[1])); this.pair(31, '0.0');
      this.pair(12, num(q3[0])); this.pair(22, num(q3[1])); this.pair(32, '0.0');
      this.pair(13, num(p2[0])); this.pair(23, num(p2[1])); this.pair(33, '0.0');
    }

    /**
     * hAlign: 0=Left, 1=Center, 2=Right
     * vAlign: 0=Baseline, 1=Bottom, 2=Middle, 3=Top
     * AC1015 estricto: requiere segundo marcador "100 AcDbText" antes de 73!
     */
    addText(layer, text, x, y, height, rotationDeg = 0, hAlign = 0, vAlign = 0, space = 0, style = 'ARIAL', extra = {}) {
      this._entityHead('TEXT', layer, space, extra);
      this.pair(100, 'AcDbText');
      this.pair(10, num(x));
      this.pair(20, num(y));
      this.pair(30, '0.0');
      this.pair(40, num(height));
      this.pair(1, dxfTextSafe(text));
      if (Math.abs(rotationDeg) > 1e-4) {
        this.pair(50, num(rotationDeg, 3));
      }
      this.pair(7, style || 'ARIAL');
      if (hAlign !== 0 || vAlign !== 0) {
        this.pair(72, hAlign);
        this.pair(11, num(x));
        this.pair(21, num(y));
        this.pair(31, '0.0');
      }
      this.pair(100, 'AcDbText');
      if (vAlign !== 0) {
        this.pair(73, vAlign);
      }
    }

    addRect(layer, x1, y1, x2, y2, space = 0, constWidth = 0, extra = {}) {
      this.addPolyline(layer, [
        { e: x1, n: y1 },
        { e: x2, n: y1 },
        { e: x2, n: y2 },
        { e: x1, n: y2 }
      ], true, space, constWidth, extra);
    }

    /**
     * Inserta una imagen raster referenciada (IMAGE + IMAGEDEF + IMAGEDEF_REACTOR) en Paper Space.
     * AutoCAD carga automáticamente el archivo .\<filename> desde la misma carpeta del DXF.
     */
    addRasterImage(layer, { dictName, filename, x, y, wMm, hMm, widthPx, heightPx }, space = 1) {
      const imgH = this._entityHead('IMAGE', layer, space);
      const defH = this.nextHandle();
      const reactH = this.nextHandle();

      const uStep = wMm / Math.max(1, widthPx);
      const vStep = hMm / Math.max(1, heightPx);

      this.pair(100, 'AcDbRasterImage');
      this.pair(90, 0);
      // Punto de inserción (esquina inferior izquierda en mm)
      this.pair(10, num(x, 4));
      this.pair(20, num(y, 4));
      this.pair(30, '0.0');
      // Vector U (1 píxel horizontal en mm)
      this.pair(11, num(uStep, 8));
      this.pair(21, '0.0');
      this.pair(31, '0.0');
      // Vector V (1 píxel vertical en mm)
      this.pair(12, '0.0');
      this.pair(22, num(vStep, 8));
      this.pair(32, '0.0');
      // Tamaño de imagen en píxeles
      this.pair(13, String(Math.round(widthPx)));
      this.pair(23, String(Math.round(heightPx)));
      // Referencia dura a IMAGEDEF
      this.pair(340, defH);
      this.pair(70, 7);   // Mostrar imagen + alineada + recorte
      this.pair(280, 0);  // Sin recorte adicional (rectángulo completo)
      this.pair(281, 50); // Brillo
      this.pair(282, 50); // Contraste
      this.pair(283, 0);  // Difuminado
      // Referencia al reactor
      this.pair(360, reactH);
      this.pair(71, 1);   // Rectángulo de recorte
      this.pair(91, 2);
      this.pair(14, '-0.5');
      this.pair(24, '-0.5');
      this.pair(14, num(widthPx - 0.5, 2));
      this.pair(24, num(heightPx - 0.5, 2));

      this.imageDefs.push({
        name: dictName,
        filename,
        widthPx: Math.round(widthPx),
        heightPx: Math.round(heightPx),
        imageHandle: imgH,
        defHandle: defH,
        reactorHandle: reactH
      });
    }

    toString() {
      this.finalizeHandseed();
      return this.lines.join('\r\n') + '\r\n';
    }
  }

  /** Dibuja etiquetas UTM 1 km exteriores (ej. 3^42 arriba y 9^33 a la derecha) en Paper Space */
  function drawUtmBorderLabelsDxf(dxf, boxX, boxY, boxW, boxH, utmBounds, space = 1) {
    if (!utmBounds) return;
    const { minE, maxE, minN, maxN } = utmBounds;
    const spanE = maxE - minE;
    const spanN = maxN - minN;
    if (spanE <= 0 || spanN <= 0) return;

    const firstE = Math.ceil(minE / 1000) * 1000;
    const firstN = Math.ceil(minN / 1000) * 1000;

    for (let ge = firstE; ge <= maxE; ge += 1000) {
      const px = boxX + ((ge - minE) / spanE) * boxW;
      if (px < boxX + 4 || px > boxX + boxW - 4) continue;
      dxf.addLine('TOPO_CUADRICULA', px, boxY + boxH, px, boxY + boxH + 1.5, 0, 0, 7, space);
      const km = Math.round(ge / 1000);
      const big = String(Math.floor(km / 100));
      const small = String(km % 100).padStart(2, '0');
      dxf.addText('MARCO_Y_LEYENDAS', big, px - 1.1, boxY + boxH + 3.0, 2.3, 0, 2, 2, space);
      dxf.addText('MARCO_Y_LEYENDAS', small, px - 0.8, boxY + boxH + 4.0, 1.65, 0, 0, 2, space);
    }

    for (let gn = firstN; gn <= maxN; gn += 1000) {
      const py = boxY + ((gn - minN) / spanN) * boxH;
      if (py < boxY + 4 || py > boxY + boxH - 4) continue;
      dxf.addLine('TOPO_CUADRICULA', boxX + boxW, py, boxX + boxW + 1.5, py, 0, 0, 7, space);
      const km = Math.round(gn / 1000);
      const big = String(Math.floor(km / 100));
      const small = String(km % 100).padStart(2, '0');
      dxf.addText('MARCO_Y_LEYENDAS', big, boxX + boxW + 2.2, py - 0.2, 2.3, 0, 0, 2, space);
      dxf.addText('MARCO_Y_LEYENDAS', small, boxX + boxW + 3.9, py + 0.8, 1.65, 0, 0, 2, space);
    }
  }

  /**
   * Genera el contenido completo del archivo DXF AC1015 (AutoCAD 2000+).
   * Si opts.regionalImage / opts.amarreImage están presentes, inserta entidades IMAGE/IMAGEDEF
   * con ruta relativa (.\<filename>) listas para empaquetar en .ZIP junto con los JPG.
   */
  function generateDXF(state, opts = {}) {
    const options = {
      layoutMode: 'anati', // 'anati' | 'simple'
      includePolygon: true,
      includePoints: true,
      includeBearings: true,
      includeAreaLabel: true,
      includeTable: true,
      includeNorthArrow: true,
      includeGrid: true,
      textScale: 1.0,
      anati: {},
      regionalImage: null, // { filename, width, height, scale, sheetCode, utmBounds }
      amarreImage: null,   // { filename, width, height, scale, utmBounds }
      ...opts
    };

    const points = state.points || [];
    if (points.length === 0) {
      throw new Error('No hay puntos para exportar al DXF.');
    }

    const closed = Boolean(state.closed) && points.length >= 3;
    const metrics = C.polygonMetrics(points, closed);

    let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
    for (const p of points) {
      if (p.e < minE) minE = p.e;
      if (p.e > maxE) maxE = p.e;
      if (p.n < minN) minN = p.n;
      if (p.n > maxN) maxN = p.n;
    }
    const spanE = Math.max(maxE - minE, 10);
    const spanN = Math.max(maxN - minN, 10);
    const maxSpan = Math.max(spanE, spanN);

    const baseTextH = Math.max(0.25, maxSpan * 0.018) * (Number(options.textScale) || 1.0);
    const markerR = baseTextH * 0.45;

    const isAnati = options.layoutMode === 'anati';
    const tableMargin = maxSpan * 0.14 + baseTextH * 4;
    const tableWidth = baseTextH * 68;
    const extraLotRows = (options.includeTable && state.lotDivision && state.lotDivision.ok)
      ? state.lotDivision.lots.reduce((sum, l) => sum + (l.legs ? l.legs.length : 4) + 6, 0)
      : 0;
    const extMinE = minE - maxSpan * 0.12;
    const extMinN = isAnati
      ? (minN - maxSpan * 0.12)
      : Math.min(minN - maxSpan * 0.12, maxN - (metrics.legs.length + 8 + extraLotRows) * baseTextH * 1.9);
    const extMaxE = (!isAnati && options.includeTable)
      ? (maxE + tableMargin + tableWidth + maxSpan * 0.08)
      : (maxE + maxSpan * 0.12);
    const extMaxN = maxN + maxSpan * 0.15;

    const dxf = new DxfBuilder();

    // ==================== 1. HEADER (AC1015 / AutoCAD 2000+) ====================
    dxf.pair(0, 'SECTION');
    dxf.pair(2, 'HEADER');
    dxf.pair(9, '$ACADVER'); dxf.pair(1, 'AC1015');
    dxf.pair(9, '$DWGCODEPAGE'); dxf.pair(3, 'ANSI_1252');
    dxf.markHandseed();
    dxf.pair(9, '$INSUNITS'); dxf.pair(70, 6);        // Metros
    dxf.pair(9, '$MEASUREMENT'); dxf.pair(70, 1);     // Métrico
    dxf.pair(9, '$PSTYLEMODE'); dxf.pair(290, 1);     // Estilos por color (CTB)
    dxf.pair(9, '$LWDISPLAY'); dxf.pair(290, 1);      // Mostrar grosores de línea
    dxf.pair(9, '$TILEMODE'); dxf.pair(70, isAnati ? 0 : 1);
    dxf.pair(9, '$EXTMIN');
    dxf.pair(10, num(extMinE)); dxf.pair(20, num(extMinN)); dxf.pair(30, '0.0');
    dxf.pair(9, '$EXTMAX');
    dxf.pair(10, num(extMaxE)); dxf.pair(20, num(extMaxN)); dxf.pair(30, '0.0');
    if (isAnati) {
      dxf.pair(9, '$PEXTMIN');
      dxf.pair(10, '0.0'); dxf.pair(20, '0.0'); dxf.pair(30, '0.0');
      dxf.pair(9, '$PEXTMAX');
      dxf.pair(10, '620.0'); dxf.pair(20, '470.0'); dxf.pair(30, '0.0');
      dxf.pair(9, '$PLIMMIN');
      dxf.pair(10, '0.0'); dxf.pair(20, '0.0');
      dxf.pair(9, '$PLIMMAX');
      dxf.pair(10, '620.0'); dxf.pair(20, '470.0');
    }
    dxf.pair(9, '$PDMODE'); dxf.pair(70, 34);
    dxf.pair(9, '$PDSIZE'); dxf.pair(40, num(markerR));
    dxf.pair(0, 'ENDSEC');

    // ==================== 2. CLASSES (requeridas para ACDBDICTIONARYWDFLT / ACDBPLACEHOLDER / IMAGE / IMAGEDEF / LAYOUT) ====================
    dxf.pair(0, 'SECTION');
    dxf.pair(2, 'CLASSES');
    const classes = [
      { rec: 'ACDBDICTIONARYWDFLT', cpp: 'AcDbDictionaryWithDefault', app: 'ObjectDBX Classes', flags: 0, wasProxy: 0, isEnt: 0 },
      { rec: 'ACDBPLACEHOLDER', cpp: 'AcDbPlaceHolder', app: 'ObjectDBX Classes', flags: 0, wasProxy: 0, isEnt: 0 },
      { rec: 'LAYOUT', cpp: 'AcDbLayout', app: 'ObjectDBX Classes', flags: 0, wasProxy: 0, isEnt: 0 },
      { rec: 'IMAGE', cpp: 'AcDbRasterImage', app: 'ISM', flags: 2175, wasProxy: 0, isEnt: 1 },
      { rec: 'IMAGEDEF', cpp: 'AcDbRasterImageDef', app: 'ISM', flags: 0, wasProxy: 0, isEnt: 0 },
      { rec: 'IMAGEDEF_REACTOR', cpp: 'AcDbRasterImageDefReactor', app: 'ISM', flags: 1, wasProxy: 0, isEnt: 0 },
      { rec: 'RASTERVARIABLES', cpp: 'AcDbRasterVariables', app: 'ISM', flags: 0, wasProxy: 0, isEnt: 0 }
    ];
    for (const cl of classes) {
      dxf.pair(0, 'CLASS');
      dxf.pair(1, cl.rec);
      dxf.pair(2, cl.cpp);
      dxf.pair(3, cl.app);
      dxf.pair(90, cl.flags);
      dxf.pair(280, cl.wasProxy);
      dxf.pair(281, cl.isEnt);
    }
    dxf.pair(0, 'ENDSEC');

    // ==================== 3. TABLES (9 tablas requeridas en AC1015) ====================
    dxf.pair(0, 'SECTION');
    dxf.pair(2, 'TABLES');

    // 3.1 VPORT
    dxf.pair(0, 'TABLE'); dxf.pair(2, 'VPORT'); dxf.pair(5, '8'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbSymbolTable'); dxf.pair(70, 1);
    dxf.pair(0, 'VPORT'); dxf.pair(5, '30'); dxf.pair(330, '8');
    dxf.pair(100, 'AcDbSymbolTableRecord'); dxf.pair(100, 'AcDbViewportTableRecord');
    dxf.pair(2, '*Active'); dxf.pair(70, 0);
    dxf.pair(10, '0.0'); dxf.pair(20, '0.0'); dxf.pair(11, '1.0'); dxf.pair(21, '1.0');
    dxf.pair(12, num((extMinE + extMaxE) / 2)); dxf.pair(22, num((extMinN + extMaxN) / 2));
    dxf.pair(40, num(Math.max(extMaxN - extMinN, 20) * 1.15)); dxf.pair(41, '1.5');
    dxf.pair(0, 'ENDTAB');

    // 3.2 LTYPE (AC1015 requiere ByBlock, ByLayer y Continuous)
    dxf.pair(0, 'TABLE'); dxf.pair(2, 'LTYPE'); dxf.pair(5, '5'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbSymbolTable'); dxf.pair(70, 4);
    const ltypes = [
      { h: '14', name: 'ByBlock', desc: '', elems: [] },
      { h: '15', name: 'ByLayer', desc: '', elems: [] },
      { h: '16', name: 'Continuous', desc: 'Solid line', elems: [] },
      { h: '17', name: 'DASHED', desc: 'Dashed __ __ __', elems: [2.0, -1.2] }
    ];
    for (const lt of ltypes) {
      dxf.pair(0, 'LTYPE'); dxf.pair(5, lt.h); dxf.pair(330, '5');
      dxf.pair(100, 'AcDbSymbolTableRecord'); dxf.pair(100, 'AcDbLinetypeTableRecord');
      dxf.pair(2, lt.name); dxf.pair(70, 0); dxf.pair(3, lt.desc);
      dxf.pair(72, 65); dxf.pair(73, lt.elems.length);
      const patLen = lt.elems.reduce((s, v) => s + Math.abs(v), 0);
      dxf.pair(40, num(patLen, 2));
      for (const e of lt.elems) {
        dxf.pair(49, num(e, 2));
        dxf.pair(74, 0);
      }
    }
    dxf.pair(0, 'ENDTAB');

    // 3.3 LAYER (con grosores reales 370 en centésimas de mm)
    const layers = [
      { name: '0', color: 7, ltype: 'Continuous', lw: 25 },
      { name: 'MARCO_Y_LEYENDAS', color: 7, ltype: 'Continuous', lw: 30 },
      { name: 'DATOS_DE_CAMPO', color: 7, ltype: 'Continuous', lw: 20 },
      { name: 'CUADROS', color: 7, ltype: 'Continuous', lw: 25 },
      { name: 'PLANO_ESCALA', color: 3, ltype: 'Continuous', lw: 50 },
      { name: 'TOPO_POLIGONAL', color: 3, ltype: 'Continuous', lw: 50 },
      { name: 'TOPO_PUNTOS', color: 1, ltype: 'Continuous', lw: 25 },
      { name: 'TOPO_NUM_PUNTO', color: 7, ltype: 'Continuous', lw: 20 },
      { name: 'TOPO_RUMBOS_DIST', color: 4, ltype: 'Continuous', lw: 18 },
      { name: 'TOPO_AREA_CENTRO', color: 2, ltype: 'Continuous', lw: 25 },
      { name: 'TOPO_CURVAS', color: 6, ltype: 'Continuous', lw: 30 },
      { name: 'TOPO_LOTES', color: 5, ltype: 'DASHED', lw: 30 },
      { name: 'TOPO_COGO_AUX', color: 8, ltype: 'DASHED', lw: 15 },
      { name: 'TOPO_CUADRO_DATOS', color: 7, ltype: 'Continuous', lw: 20 },
      { name: 'TOPO_CUADRO_TEXTO', color: 2, ltype: 'Continuous', lw: 18 },
      { name: 'TOPO_NORTE', color: 7, ltype: 'Continuous', lw: 25 },
      { name: 'TOPO_CUADRICULA', color: 8, ltype: 'Continuous', lw: 13 },
      { name: 'TOPO_SERVIDUMBRE', color: 8, ltype: 'DASHED', lw: 18 },
      { name: 'TOPO_RODADURA', color: 7, ltype: 'Continuous', lw: 35 },
      { name: 'TOPO_COLINDANTES', color: 2, ltype: 'Continuous', lw: 20 },
      { name: 'TOPO_IMAGENES_IGN', color: 7, ltype: 'Continuous', lw: 18 }
    ];
    dxf.pair(0, 'TABLE'); dxf.pair(2, 'LAYER'); dxf.pair(5, '2'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbSymbolTable'); dxf.pair(70, layers.length);
    layers.forEach((l, idx) => {
      dxf.pair(0, 'LAYER');
      dxf.pair(5, (0x40 + idx).toString(16).toUpperCase());
      dxf.pair(330, '2');
      dxf.pair(100, 'AcDbSymbolTableRecord');
      dxf.pair(100, 'AcDbLayerTableRecord');
      dxf.pair(2, l.name);
      dxf.pair(70, 0);
      dxf.pair(62, l.color);
      dxf.pair(6, l.ltype);
      dxf.pair(290, 1);
      dxf.pair(370, l.lw);
      dxf.pair(390, '29'); // PlotStyleName obligatorio en AC1015 -> ACDBPLACEHOLDER (Normal)
    });
    dxf.pair(0, 'ENDTAB');

    // 3.4 STYLE (Standard + ARIAL limpio estilo PDF)
    dxf.pair(0, 'TABLE'); dxf.pair(2, 'STYLE'); dxf.pair(5, '3'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbSymbolTable'); dxf.pair(70, 2);
    const styles = [
      { h: '11', name: 'Standard', font: 'txt' },
      { h: '12', name: 'ARIAL', font: 'arial.ttf' }
    ];
    for (const st of styles) {
      dxf.pair(0, 'STYLE'); dxf.pair(5, st.h); dxf.pair(330, '3');
      dxf.pair(100, 'AcDbSymbolTableRecord'); dxf.pair(100, 'AcDbTextStyleTableRecord');
      dxf.pair(2, st.name); dxf.pair(70, 0); dxf.pair(40, '0.0'); dxf.pair(41, '1.0');
      dxf.pair(50, '0.0'); dxf.pair(71, 0); dxf.pair(42, num(baseTextH));
      dxf.pair(3, st.font); dxf.pair(4, '');
    }
    dxf.pair(0, 'ENDTAB');

    // 3.5 VIEW
    dxf.pair(0, 'TABLE'); dxf.pair(2, 'VIEW'); dxf.pair(5, '6'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbSymbolTable'); dxf.pair(70, 0);
    dxf.pair(0, 'ENDTAB');

    // 3.6 UCS
    dxf.pair(0, 'TABLE'); dxf.pair(2, 'UCS'); dxf.pair(5, '7'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbSymbolTable'); dxf.pair(70, 0);
    dxf.pair(0, 'ENDTAB');

    // 3.7 APPID
    dxf.pair(0, 'TABLE'); dxf.pair(2, 'APPID'); dxf.pair(5, '9'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbSymbolTable'); dxf.pair(70, 1);
    dxf.pair(0, 'APPID'); dxf.pair(5, '13'); dxf.pair(330, '9');
    dxf.pair(100, 'AcDbSymbolTableRecord'); dxf.pair(100, 'AcDbRegAppTableRecord');
    dxf.pair(2, 'ACAD'); dxf.pair(70, 0);
    dxf.pair(0, 'ENDTAB');

    // 3.8 DIMSTYLE (IMPORTANTE AC1015: el handle de registro DIMSTYLE usa código 105, NO 5!)
    dxf.pair(0, 'TABLE'); dxf.pair(2, 'DIMSTYLE'); dxf.pair(5, 'A'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbSymbolTable'); dxf.pair(70, 1);
    dxf.pair(100, 'AcDbDimStyleTable'); dxf.pair(71, 1);
    dxf.pair(0, 'DIMSTYLE'); dxf.pair(105, '27'); dxf.pair(330, 'A');
    dxf.pair(100, 'AcDbSymbolTableRecord'); dxf.pair(100, 'AcDbDimStyleTableRecord');
    dxf.pair(2, 'Standard'); dxf.pair(70, 0);
    dxf.pair(40, '1.0'); dxf.pair(41, '2.5'); dxf.pair(140, '2.5');
    dxf.pair(0, 'ENDTAB');

    // 3.9 BLOCK_RECORD (*Model_Space = 1F -> Layout 22, *Paper_Space = 1B -> Layout 23)
    dxf.pair(0, 'TABLE'); dxf.pair(2, 'BLOCK_RECORD'); dxf.pair(5, '1'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbSymbolTable'); dxf.pair(70, 2);
    dxf.pair(0, 'BLOCK_RECORD'); dxf.pair(5, H_MODEL_BLK); dxf.pair(330, '1');
    dxf.pair(100, 'AcDbSymbolTableRecord'); dxf.pair(100, 'AcDbBlockTableRecord');
    dxf.pair(2, '*Model_Space'); dxf.pair(340, '22');
    dxf.pair(0, 'BLOCK_RECORD'); dxf.pair(5, H_PAPER_BLK); dxf.pair(330, '1');
    dxf.pair(100, 'AcDbSymbolTableRecord'); dxf.pair(100, 'AcDbBlockTableRecord');
    dxf.pair(2, '*Paper_Space'); dxf.pair(340, '23');
    dxf.pair(0, 'ENDTAB');

    dxf.pair(0, 'ENDSEC');

    // ==================== 4. BLOCKS ====================
    dxf.pair(0, 'SECTION');
    dxf.pair(2, 'BLOCKS');

    dxf.pair(0, 'BLOCK'); dxf.pair(5, '20'); dxf.pair(330, H_MODEL_BLK);
    dxf.pair(100, 'AcDbEntity'); dxf.pair(8, '0');
    dxf.pair(100, 'AcDbBlockBegin'); dxf.pair(2, '*Model_Space'); dxf.pair(70, 0);
    dxf.pair(10, '0.0'); dxf.pair(20, '0.0'); dxf.pair(30, '0.0');
    dxf.pair(3, '*Model_Space'); dxf.pair(1, '');
    dxf.pair(0, 'ENDBLK'); dxf.pair(5, '21'); dxf.pair(330, H_MODEL_BLK);
    dxf.pair(100, 'AcDbEntity'); dxf.pair(8, '0'); dxf.pair(100, 'AcDbBlockEnd');

    dxf.pair(0, 'BLOCK'); dxf.pair(5, '24'); dxf.pair(330, H_PAPER_BLK);
    dxf.pair(100, 'AcDbEntity'); dxf.pair(67, 1); dxf.pair(8, '0');
    dxf.pair(100, 'AcDbBlockBegin'); dxf.pair(2, '*Paper_Space'); dxf.pair(70, 0);
    dxf.pair(10, '0.0'); dxf.pair(20, '0.0'); dxf.pair(30, '0.0');
    dxf.pair(3, '*Paper_Space'); dxf.pair(1, '');
    dxf.pair(0, 'ENDBLK'); dxf.pair(5, '25'); dxf.pair(330, H_PAPER_BLK);
    dxf.pair(100, 'AcDbEntity'); dxf.pair(67, 1); dxf.pair(8, '0'); dxf.pair(100, 'AcDbBlockEnd');

    dxf.pair(0, 'ENDSEC');

    // ==================== 5. ENTITIES ====================
    dxf.pair(0, 'SECTION');
    dxf.pair(2, 'ENTITIES');

    // A) MODEL SPACE (Space = 0): Levantamiento 1:1 en Coordenadas Reales UTM
    drawModelSpaceSurvey(dxf, state, options, {
      points, closed, metrics, minE, maxE, minN, maxN, maxSpan, baseTextH, markerR, tableMargin, isAnati
    });

    // B) PAPER SPACE (Space = 1): Lámina Oficial ANATI Panamá (620 x 470 mm) idéntica al PDF
    if (isAnati) {
      drawAnatiPaperSpace(dxf, state, options, {
        points, closed, metrics, minE, maxE, minN, maxN, spanE, spanN
      });
    }

    dxf.pair(0, 'ENDSEC');

    // ==================== 6. OBJECTS (Diccionarios raíz, Layouts, IMAGEDEF + REACTOR) ====================
    dxf.pair(0, 'SECTION');
    dxf.pair(2, 'OBJECTS');

    // Root Dictionary (Handle C)
    dxf.pair(0, 'DICTIONARY'); dxf.pair(5, 'C'); dxf.pair(330, '0');
    dxf.pair(100, 'AcDbDictionary'); dxf.pair(281, 1);
    dxf.pair(3, 'ACAD_GROUP'); dxf.pair(350, 'D');
    dxf.pair(3, 'ACAD_LAYOUT'); dxf.pair(350, '1A');
    dxf.pair(3, 'ACAD_MLINESTYLE'); dxf.pair(350, '2A');
    dxf.pair(3, 'ACAD_PLOTSETTINGS'); dxf.pair(350, '2C');
    dxf.pair(3, 'ACAD_PLOTSTYLENAME'); dxf.pair(350, '28');
    if (dxf.imageDefs.length > 0) {
      dxf.pair(3, 'ACAD_IMAGE_DICT'); dxf.pair(350, 'E');
      dxf.pair(3, 'ACAD_IMAGE_VARS'); dxf.pair(350, 'F');
    }

    // ACAD_GROUP empty dictionary (Handle D)
    dxf.pair(0, 'DICTIONARY'); dxf.pair(5, 'D'); dxf.pair(330, 'C');
    dxf.pair(100, 'AcDbDictionary'); dxf.pair(281, 1);

    // ACAD_PLOTSTYLENAME (Handle 28 -> default ACDBPLACEHOLDER Handle 29 "Normal")
    dxf.pair(0, 'ACDBDICTIONARYWDFLT'); dxf.pair(5, '28'); dxf.pair(330, 'C');
    dxf.pair(100, 'AcDbDictionary'); dxf.pair(281, 1);
    dxf.pair(3, 'Normal'); dxf.pair(350, '29');
    dxf.pair(100, 'AcDbDictionaryWithDefault');
    dxf.pair(340, '29');

    dxf.pair(0, 'ACDBPLACEHOLDER'); dxf.pair(5, '29'); dxf.pair(330, '28');

    // ACAD_MLINESTYLE (Handle 2A -> Standard MLINESTYLE Handle 2B)
    dxf.pair(0, 'DICTIONARY'); dxf.pair(5, '2A'); dxf.pair(330, 'C');
    dxf.pair(100, 'AcDbDictionary'); dxf.pair(281, 1);
    dxf.pair(3, 'Standard'); dxf.pair(350, '2B');

    dxf.pair(0, 'MLINESTYLE'); dxf.pair(5, '2B'); dxf.pair(330, '2A');
    dxf.pair(100, 'AcDbMlineStyle');
    dxf.pair(2, 'Standard'); dxf.pair(70, 0); dxf.pair(3, '');
    dxf.pair(62, 256); dxf.pair(51, '90.0'); dxf.pair(52, '90.0');
    dxf.pair(71, 2);
    dxf.pair(49, '0.5'); dxf.pair(62, 256); dxf.pair(6, 'BYLAYER');
    dxf.pair(49, '-0.5'); dxf.pair(62, 256); dxf.pair(6, 'BYLAYER');

    // ACAD_PLOTSETTINGS empty dictionary (Handle 2C)
    dxf.pair(0, 'DICTIONARY'); dxf.pair(5, '2C'); dxf.pair(330, 'C');
    dxf.pair(100, 'AcDbDictionary'); dxf.pair(281, 1);

    // ACAD_LAYOUT dictionary (Handle 1A)
    dxf.pair(0, 'DICTIONARY'); dxf.pair(5, '1A'); dxf.pair(330, 'C');
    dxf.pair(100, 'AcDbDictionary'); dxf.pair(281, 1);
    dxf.pair(3, 'Model'); dxf.pair(350, '22');
    dxf.pair(3, 'Layout1'); dxf.pair(350, '23');

    // LAYOUT Model (Handle 22 -> BlockRecord 1F)
    dxf.pair(0, 'LAYOUT'); dxf.pair(5, '22'); dxf.pair(330, '1A');
    dxf.pair(100, 'AcDbPlotSettings');
    dxf.pair(1, ''); dxf.pair(2, 'none_device'); dxf.pair(4, 'ISO_A4_(297.00_x_210.00_MM)');
    dxf.pair(40, '0.0'); dxf.pair(41, '0.0'); dxf.pair(42, '0.0'); dxf.pair(43, '0.0');
    dxf.pair(44, '297.0'); dxf.pair(45, '210.0');
    dxf.pair(46, '0.0'); dxf.pair(47, '0.0'); dxf.pair(48, '0.0'); dxf.pair(49, '0.0');
    dxf.pair(140, '0.0'); dxf.pair(141, '0.0'); dxf.pair(142, '1.0'); dxf.pair(143, '1.0');
    dxf.pair(70, 1712); dxf.pair(72, 1); dxf.pair(73, 0); dxf.pair(74, 5);
    dxf.pair(100, 'AcDbLayout');
    dxf.pair(1, 'Model'); dxf.pair(70, 1); dxf.pair(71, 0);
    dxf.pair(10, '0.0'); dxf.pair(20, '0.0'); dxf.pair(11, '12.0'); dxf.pair(21, '9.0');
    dxf.pair(12, '0.0'); dxf.pair(22, '0.0'); dxf.pair(32, '0.0');
    dxf.pair(14, num(extMinE)); dxf.pair(24, num(extMinN)); dxf.pair(34, '0.0');
    dxf.pair(15, num(extMaxE)); dxf.pair(25, num(extMaxN)); dxf.pair(35, '0.0');
    dxf.pair(146, '0.0');
    dxf.pair(13, '0.0'); dxf.pair(23, '0.0'); dxf.pair(33, '0.0');
    dxf.pair(16, '1.0'); dxf.pair(26, '0.0'); dxf.pair(36, '0.0');
    dxf.pair(17, '0.0'); dxf.pair(27, '1.0'); dxf.pair(37, '0.0');
    dxf.pair(76, 0);
    dxf.pair(330, H_MODEL_BLK);

    // LAYOUT Layout1 (Handle 23 -> BlockRecord 1B, lámina ANATI 620 x 470 mm)
    dxf.pair(0, 'LAYOUT'); dxf.pair(5, '23'); dxf.pair(330, '1A');
    dxf.pair(100, 'AcDbPlotSettings');
    dxf.pair(1, ''); dxf.pair(2, 'none_device'); dxf.pair(4, 'ANATI_620x470_MM');
    dxf.pair(40, '0.0'); dxf.pair(41, '0.0'); dxf.pair(42, '0.0'); dxf.pair(43, '0.0');
    dxf.pair(44, '620.0'); dxf.pair(45, '470.0');
    dxf.pair(46, '0.0'); dxf.pair(47, '0.0'); dxf.pair(48, '0.0'); dxf.pair(49, '0.0');
    dxf.pair(140, '0.0'); dxf.pair(141, '0.0'); dxf.pair(142, '1.0'); dxf.pair(143, '1.0');
    dxf.pair(70, 688); dxf.pair(72, 1); dxf.pair(73, 0); dxf.pair(74, 5);
    dxf.pair(100, 'AcDbLayout');
    dxf.pair(1, 'Layout1'); dxf.pair(70, 1); dxf.pair(71, 1);
    dxf.pair(10, '0.0'); dxf.pair(20, '0.0'); dxf.pair(11, '620.0'); dxf.pair(21, '470.0');
    dxf.pair(12, '0.0'); dxf.pair(22, '0.0'); dxf.pair(32, '0.0');
    dxf.pair(14, '0.0'); dxf.pair(24, '0.0'); dxf.pair(34, '0.0');
    dxf.pair(15, '620.0'); dxf.pair(25, '470.0'); dxf.pair(35, '0.0');
    dxf.pair(146, '0.0');
    dxf.pair(13, '0.0'); dxf.pair(23, '0.0'); dxf.pair(33, '0.0');
    dxf.pair(16, '1.0'); dxf.pair(26, '0.0'); dxf.pair(36, '0.0');
    dxf.pair(17, '0.0'); dxf.pair(27, '1.0'); dxf.pair(37, '0.0');
    dxf.pair(76, 0);
    dxf.pair(330, H_PAPER_BLK);

    // Objetos Raster (ACAD_IMAGE_DICT, RASTERVARIABLES, IMAGEDEF y IMAGEDEF_REACTOR)
    if (dxf.imageDefs.length > 0) {
      dxf.pair(0, 'DICTIONARY'); dxf.pair(5, 'E'); dxf.pair(330, 'C');
      dxf.pair(100, 'AcDbDictionary'); dxf.pair(281, 1);
      for (const img of dxf.imageDefs) {
        dxf.pair(3, img.name);
        dxf.pair(350, img.defHandle);
      }

      dxf.pair(0, 'RASTERVARIABLES'); dxf.pair(5, 'F'); dxf.pair(330, 'C');
      dxf.pair(100, 'AcDbRasterVariables');
      dxf.pair(90, 0);
      dxf.pair(70, 1); // Mostrar marco de imagen
      dxf.pair(71, 1); // Alta calidad
      dxf.pair(72, 1); // Milímetros

      for (const img of dxf.imageDefs) {
        dxf.pair(0, 'IMAGEDEF');
        dxf.pair(5, img.defHandle);
        dxf.pair(102, '{ACAD_REACTORS');
        dxf.pair(330, img.reactorHandle);
        dxf.pair(102, '}');
        dxf.pair(330, 'E');
        dxf.pair(100, 'AcDbRasterImageDef');
        dxf.pair(90, 0);
        dxf.pair(1, `.\\${img.filename}`); // Ruta relativa estándar AutoCAD (misma carpeta del ZIP)
        dxf.pair(10, String(img.widthPx));
        dxf.pair(20, String(img.heightPx));
        dxf.pair(11, '1.0');
        dxf.pair(21, '1.0');
        dxf.pair(280, 1);
        dxf.pair(281, 0);

        dxf.pair(0, 'IMAGEDEF_REACTOR');
        dxf.pair(5, img.reactorHandle);
        dxf.pair(330, img.imageHandle);
        dxf.pair(100, 'AcDbRasterImageDefReactor');
        dxf.pair(90, 2);
        dxf.pair(330, img.imageHandle);
      }
    }

    dxf.pair(0, 'ENDSEC');
    dxf.pair(0, 'EOF');

    return dxf.toString();
  }

  /** Dibuja el levantamiento topográfico 1:1 en Model Space (Space = 0) */
  function drawModelSpaceSurvey(dxf, state, options, ctx) {
    const { points, closed, metrics, minE, maxE, minN, maxN, maxSpan, baseTextH, markerR, tableMargin, isAnati } = ctx;

    // 1. Cuadrícula UTM
    if (options.includeGrid) {
      const niceStep = getNiceGridStep(maxSpan);
      const startE = Math.floor((minE - niceStep * 0.5) / niceStep) * niceStep;
      const endE = Math.ceil((maxE + niceStep * 0.5) / niceStep) * niceStep;
      const startN = Math.floor((minN - niceStep * 0.5) / niceStep) * niceStep;
      const endN = Math.ceil((maxN + niceStep * 0.5) / niceStep) * niceStep;
      const tick = baseTextH * 0.8;

      for (let gx = startE; gx <= endE + 1e-6; gx += niceStep) {
        dxf.addText('TOPO_CUADRICULA', `E ${gx.toFixed(0)}`, gx, startN - baseTextH * 1.4, baseTextH * 0.65, 0, 1, 2);
        for (let gy = startN; gy <= endN + 1e-6; gy += niceStep) {
          dxf.addLine('TOPO_CUADRICULA', gx - tick, gy, gx + tick, gy);
          dxf.addLine('TOPO_CUADRICULA', gx, gy - tick, gx, gy + tick);
        }
      }
      for (let gy = startN; gy <= endN + 1e-6; gy += niceStep) {
        dxf.addText('TOPO_CUADRICULA', `N ${gy.toFixed(0)}`, startE - baseTextH * 1.2, gy, baseTextH * 0.65, 0, 2, 2);
      }
    }

    // 2. Poligonal
    if (options.includePolygon && points.length >= 2) {
      dxf.addPolyline('TOPO_POLIGONAL', points, closed, 0, 0, { lw: 50 });
    }

    // 3. Puntos, símbolos de vértice y etiquetas
    if (options.includePoints) {
      for (const p of points) {
        dxf.addPoint('TOPO_PUNTOS', p.e, p.n, p.z || 0);
        dxf.addCircle('TOPO_PUNTOS', p.e, p.n, markerR, p.z || 0);
        dxf.addText('TOPO_NUM_PUNTO', p.id, p.e + markerR * 1.6, p.n + markerR * 1.4, baseTextH * 0.9, 0, 0, 0);
        if (p.desc) {
          dxf.addText('TOPO_NUM_PUNTO', p.desc, p.e + markerR * 1.6, p.n - markerR * 1.6, baseTextH * 0.55, 0, 0, 3);
        }
      }
    }

    // 4. Rumbos y Distancias rotados
    if (options.includeBearings && metrics.legs.length > 0) {
      const legTextH = baseTextH * 0.72;
      for (const leg of metrics.legs) {
        if (leg.dist < 1e-4) continue;
        const midE = (leg.from.e + leg.to.e) / 2;
        const midN = (leg.from.n + leg.to.n) / 2;
        let cadAngle = Math.atan2(leg.dN, leg.dE) * (180 / Math.PI);
        if (cadAngle > 90) cadAngle -= 180;
        if (cadAngle < -90) cadAngle += 180;
        const rad = cadAngle * (Math.PI / 180);
        const nx = -Math.sin(rad), ny = Math.cos(rad);
        const off = legTextH * 0.85;
        dxf.addText('TOPO_RUMBOS_DIST', leg.bearing, midE + nx * off, midN + ny * off, legTextH, cadAngle, 1, 2);
        dxf.addText('TOPO_RUMBOS_DIST', `${leg.dist.toFixed(2)} m`, midE - nx * off, midN - ny * off, legTextH, cadAngle, 1, 2);
      }
    }

    // 4b. Calles / Servidumbres y Colindantes en Model Space (1:1 en metros)
    drawDxfBoundaries(dxf, {
      metrics,
      boundaries: state.boundaries || options.boundaries || {},
      orientSign: getPolygonOrientationSign(points),
      toCoord: (e, n) => ({ e, n }),
      textH: baseTextH * 0.72,
      space: 0,
      scaleFactor: 1.0
    });

    // 5. Curvas y auxiliares
    if (state.curves && state.curves.length > 0) {
      for (const curve of state.curves) {
        if (curve.arcPoints && curve.arcPoints.length >= 2) {
          dxf.addPolyline('TOPO_CURVAS', curve.arcPoints, false);
          dxf.addLine('TOPO_COGO_AUX', curve.pc.e, curve.pc.n, curve.pi.e, curve.pi.n);
          dxf.addLine('TOPO_COGO_AUX', curve.pi.e, curve.pi.n, curve.pt.e, curve.pt.n);
          dxf.addLine('TOPO_COGO_AUX', curve.center.e, curve.center.n, curve.pc.e, curve.pc.n);
          dxf.addLine('TOPO_COGO_AUX', curve.center.e, curve.center.n, curve.pt.e, curve.pt.n);
          dxf.addText('TOPO_CURVAS', `R=${curve.radius.toFixed(2)}m Lc=${curve.Lc.toFixed(2)}m`, curve.pi.e, curve.pi.n + baseTextH, baseTextH * 0.7, 0, 1, 2);
        }
      }
    }
    if (state.auxLines && state.auxLines.length > 0) {
      for (const line of state.auxLines) {
        dxf.addLine('TOPO_COGO_AUX', line.from.e, line.from.n, line.to.e, line.to.n);
      }
    }

    // 5b. División en Lotes
    if (state.lotDivision && state.lotDivision.ok) {
      for (const cp of state.lotDivision.cutPoints || []) {
        dxf.addPoint('TOPO_LOTES', cp.e, cp.n, cp.z || 0);
        dxf.addCircle('TOPO_LOTES', cp.e, cp.n, markerR * 0.85, cp.z || 0);
        dxf.addText('TOPO_LOTES', cp.id, cp.e + markerR * 1.4, cp.n + markerR * 1.2, baseTextH * 0.8, 0, 0, 0);
      }
      for (const cl of state.lotDivision.cutLines || []) {
        if (cl.from && cl.to) {
          dxf.addLine('TOPO_LOTES', cl.from.e, cl.from.n, cl.to.e, cl.to.n);
          const mx = (cl.from.e + cl.to.e) / 2;
          const my = (cl.from.n + cl.to.n) / 2;
          let cadAngle = Math.atan2(cl.to.n - cl.from.n, cl.to.e - cl.from.e) * (180 / Math.PI);
          if (cadAngle > 90) cadAngle -= 180;
          if (cadAngle < -90) cadAngle += 180;
          dxf.addText('TOPO_LOTES', `${cl.bearing} (${cl.dist.toFixed(2)}m)`, mx, my, baseTextH * 0.65, cadAngle, 1, 2);
        }
      }
      for (const lot of state.lotDivision.lots || []) {
        if (lot.centroid) {
          dxf.addText('TOPO_LOTES', `${lot.name.toUpperCase()}`, lot.centroid.e, lot.centroid.n + baseTextH * 0.55, baseTextH * 0.85, 0, 1, 2);
          dxf.addText('TOPO_LOTES', formatAnatiArea(lot.areaM2), lot.centroid.e, lot.centroid.n - baseTextH * 0.55, baseTextH * 0.72, 0, 1, 2);
        }
      }
    }

    // 6. Etiqueta de Área en centroide
    if (options.includeAreaLabel && closed && metrics.centroid && metrics.areaM2 > 0) {
      const c = metrics.centroid;
      dxf.addText('TOPO_AREA_CENTRO', `AREA = ${formatAnatiArea(metrics.areaM2)}`, c.e, c.n + baseTextH * 0.9, baseTextH * 0.95, 0, 1, 2);
      dxf.addText('TOPO_AREA_CENTRO', `PERIMETRO: ${metrics.perimeter.toFixed(2)} ml`, c.e, c.n - baseTextH * 0.6, baseTextH * 0.72, 0, 1, 2);
    }

    // 7. Flecha Norte en Model Space
    if (options.includeNorthArrow) {
      const nx = maxE + tableMargin * 0.35;
      const ny = maxN - baseTextH * 2;
      const r = baseTextH * 2.2;
      dxf.addCircle('TOPO_NORTE', nx, ny, r * 0.65);
      dxf.addLine('TOPO_NORTE', nx, ny - r, nx, ny + r * 1.3);
      dxf.addLine('TOPO_NORTE', nx - r * 0.85, ny, nx + r * 0.85, ny);
      dxf.addSolid('TOPO_NORTE', [nx, ny + r * 1.3], [nx - r * 0.32, ny + r * 0.45], [nx, ny + r * 0.62]);
      dxf.addLine('TOPO_NORTE', nx, ny + r * 1.3, nx + r * 0.32, ny + r * 0.45);
      dxf.addLine('TOPO_NORTE', nx + r * 0.32, ny + r * 0.45, nx, ny + r * 0.62);
      dxf.addText('TOPO_NORTE', 'N', nx, ny + r * 1.75, baseTextH * 1.1, 0, 1, 2);
    }

    // 8. En modo Simple, dibujar los cuadros de datos al lado del polígono en Model Space
    if (!isAnati && options.includeTable) {
      const hasLots = Boolean(state.lotDivision && state.lotDivision.ok && state.lotDivision.lots && state.lotDivision.lots.length > 0);
      const baseTitle = hasLots
        ? `${state.projectName || 'LEVANTAMIENTO'} - POLIGONO COMPLETO`
        : (state.projectName || 'LEVANTAMIENTO TOPOGRAFICO');

      let cursorY = drawFieldDataTable(dxf, {
        originX: maxE + tableMargin,
        originY: maxN,
        textH: baseTextH * 0.78,
        projectName: baseTitle,
        crsLabel: state.crsLabel || 'UTM WGS84 ZONA 17N (PANAMA)',
        points,
        metrics,
        closed,
        closureInfo: state.closureInfo || null
      });

      if (hasLots) {
        const tableGap = baseTextH * 4.5;
        for (const lot of state.lotDivision.lots) {
          cursorY -= tableGap;
          const lotMetrics = C.polygonMetrics(lot.points, true);
          cursorY = drawFieldDataTable(dxf, {
            originX: maxE + tableMargin,
            originY: cursorY,
            textH: baseTextH * 0.78,
            projectName: `${state.projectName || 'FINCA'} - ${lot.name.toUpperCase()}`,
            crsLabel: state.crsLabel || 'UTM WGS84 ZONA 17N (PANAMA)',
            points: lot.points,
            metrics: lotMetrics,
            closed: true,
            closureInfo: null
          });
        }
      }
    }
  }

  /**
   * Dibuja la lámina oficial ANATI Panamá (620 x 470 mm) en Paper Space (Space = 1)
   * Con paridad geométrica y visual exacta respecto al PDF ANATI (js/pdf.js).
   */
  function drawAnatiPaperSpace(dxf, state, options, ctx) {
    const { points, closed, metrics } = ctx;
    let { minE, maxE, minN, maxN } = ctx;
    const S = 1; // Paper Space
    const a = options.anati || {};

    // Expandir Bounding Box para incluir servidumbres viales y colindantes
    const boundaries = state.boundaries || options.boundaries || {};
    const orientSign = getPolygonOrientationSign(points);
    for (const leg of (metrics.legs || [])) {
      const bnd = boundaries[`${leg.fromId}->${leg.toId}`];
      if (!bnd || !bnd.type || bnd.type === 'none') continue;
      const out = getOutwardNormal(leg, orientSign);
      const padM = bnd.type === 'road' ? (Math.max(4, Number(bnd.servWidth) || 15) + 4) : 12;
      for (const ep of [leg.from, leg.to]) {
        const oe = ep.e + out.nx * padM;
        const on = ep.n + out.ny * padM;
        if (oe < minE) minE = oe;
        if (oe > maxE) maxE = oe;
        if (on < minN) minN = on;
        if (on > maxN) maxN = on;
      }
    }
    const spanE = Math.max(maxE - minE, 10);
    const spanN = Math.max(maxN - minN, 10);

    // Escala oficial ANATI
    const autoScale = computeBestScale(spanE, spanN, 245, 315);
    const scaleDenom = (a.scale && Number(a.scale) > 0) ? Number(a.scale) : autoScale;
    const mmPerMeter = 1000 / scaleDenom;

    // 1. MARCOS DE LÁMINA (620 x 470 mm exterior grueso, 600 x 450 mm interior)
    dxf.addRect('MARCO_Y_LEYENDAS', 0, 0, 620, 470, S, 0.7, { lw: 60 });
    dxf.addRect('MARCO_Y_LEYENDAS', 10, 10, 610, 460, S, 0.45, { lw: 40 });

    // 2. DIVISIONES PRINCIPALES (SELLO / REVISION = EXACTO 10 cm x 10 cm: x=360..460, y=10..110)
    dxf.addLine('CUADROS', 10, 110, 610, 110, 0, 0, null, S, { lw: 35 });
    dxf.addLine('CUADROS', 360, 10, 360, 110, 0, 0, null, S, { lw: 35 });
    dxf.addLine('CUADROS', 460, 10, 460, 460, 0, 0, null, S, { lw: 35 });

    // 3. FRANJA INFERIOR IZQUIERDA (x=10..360, y=10..110): APROBACIÓN ANATI + FIRMAS
    dxf.addText('MARCO_Y_LEYENDAS', 'ESPACIO RESERVADO PARA APROBACION ANATI', 110, 99, 2.4, 0, 1, 2, S);
    dxf.addRect('CUADROS', 16, 16, 204, 94, S, 0, { ltype: 'DASHED', color: 8, lw: 18 });

    // Firmas dinámicas (1 o más propietarios / adquirientes en x=208..356, y=12..106)
    const parties = normalizeAnatiParties(a);
    const sigList = parties.length > 0
      ? parties
      : [{ name: 'PROPIETARIO / ADQUIRIENTE', cedula: '', role: 'PROPIETARIO' }];
    const sigCols = sigList.length <= 2 ? 1 : 2;
    const sigRows = Math.ceil(sigList.length / sigCols);
    const areaX0 = 208, areaW = 148, areaY0 = 12, areaH = 92;
    const cellW = areaW / sigCols;
    const cellH = areaH / sigRows;
    const sFont = sigList.length <= 2 ? 2.1 : (sigList.length <= 4 ? 1.8 : 1.55);

    sigList.forEach((p, idx) => {
      const col = idx % sigCols;
      const row = Math.floor(idx / sigCols);
      const cx = areaX0 + (col + 0.5) * cellW;
      const yTop = areaY0 + areaH - row * cellH;
      const lineY = yTop - cellH * 0.44;
      const halfLine = Math.min(44, cellW * 0.42);
      dxf.addLine('MARCO_Y_LEYENDAS', cx - halfLine, lineY, cx + halfLine, lineY, 0, 0, null, S);
      const step = sFont * 1.65;
      dxf.addText('MARCO_Y_LEYENDAS', (p.name || '---').toUpperCase(), cx, lineY - step, sFont, 0, 1, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', p.cedula ? `CED. ${p.cedula.toUpperCase()}` : 'CED. ____________', cx, lineY - step * 2, sFont * 0.92, 0, 1, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', p.role.toUpperCase(), cx, lineY - step * 3, sFont * 0.88, 0, 1, 2, S);
    });

    // Sello / Revisión (EXACTO 10 cm x 10 cm)
    dxf.addText('MARCO_Y_LEYENDAS', 'SELLO / REVISION', 410, 99, 2.3, 0, 1, 2, S);

    // 4. PIE DE PLANO / CAJETÍN OFICIAL ANATI (x=460..610, y=10..110)
    dxf.addRect('MARCO_Y_LEYENDAS', 460, 10, 610, 110, S, 0.35, { lw: 35 });
    dxf.addLine('MARCO_Y_LEYENDAS', 460, 94.5, 610, 94.5, 0, 0, null, S, { lw: 30 });
    dxf.addLine('MARCO_Y_LEYENDAS', 460, 55.2, 610, 55.2, 0, 0, null, S, { lw: 30 });
    dxf.addLine('MARCO_Y_LEYENDAS', 460, 50.2, 610, 50.2, 0, 0, null, S, { lw: 30 });
    dxf.addLine('MARCO_Y_LEYENDAS', 536.3, 10, 536.3, 50.2, 0, 0, null, S, { lw: 25 });

    // 4a. Cabecera República de Panamá + Ubicación Política
    dxf.addText('MARCO_Y_LEYENDAS', 'REPUBLICA DE PANAMA', 535, 105.8, 3.8, 0, 1, 2, S);
    dxf.addText('MARCO_Y_LEYENDAS', `Provincia: ${(a.provincia || 'CHIRIQUI').toUpperCase()}`, 463, 100.5, 2.3, 0, 0, 2, S);
    dxf.addText('MARCO_Y_LEYENDAS', `Correg: ${(a.corregimiento || 'DAVID').toUpperCase()}`, 463, 96.6, 2.3, 0, 0, 2, S);
    dxf.addText('MARCO_Y_LEYENDAS', `Distrito: ${(a.distrito || 'DAVID').toUpperCase()}`, 540, 100.5, 2.3, 0, 0, 2, S);
    dxf.addText('MARCO_Y_LEYENDAS', `Lugar: ${(a.lugar || 'DAVID').toUpperCase()}`, 540, 96.6, 2.3, 0, 0, 2, S);

    // 4b. Cuerpo descriptivo (Tipo de plano, Folio Real, Propietarios y Adquirientes)
    const tipoPlano = (a.tipoPlano || 'LEVANTAMIENTO TOPOGRAFICO').toUpperCase();
    const folioStr = a.folioReal ? ` DEL FOLIO REAL ${a.folioReal}` : '';
    const codUbStr = a.codUbicacion ? `, COD. DE UBICACION ${a.codUbicacion}` : '';
    const descLines = wrapLines(`${tipoPlano}${folioStr}${codUbStr}`, 44);
    let dy = 90.0;
    const ownersList = parties.filter(p => p.role === 'PROPIETARIO' || p.role === 'PROPIETARIO Y ADQUIRIENTE');
    const buyersList = parties.filter(p => p.role === 'ADQUIRIENTE' || p.role === 'PROPIETARIO Y ADQUIRIENTE');
    const denseParties = (ownersList.length + buyersList.length) > 3;
    const pFont = denseParties ? 1.85 : 2.15;
    const pStep = denseParties ? 3.0 : 3.5;

    for (const ln of descLines.slice(0, 2)) {
      dxf.addText('MARCO_Y_LEYENDAS', ln, 535, dy, 2.35, 0, 1, 2, S);
      dy -= 3.8;
    }
    if (ownersList.length > 0) {
      const pTxt = 'PROPIEDAD DE: ' + ownersList.map(p => `${p.name.toUpperCase()}${p.cedula ? ` (CED. ${p.cedula.toUpperCase()})` : ''}`).join('; ');
      for (const ln of wrapLines(pTxt, denseParties ? 54 : 46).slice(0, 3)) {
        if (dy < 57.5) break;
        dxf.addText('MARCO_Y_LEYENDAS', ln, 535, dy, pFont, 0, 1, 2, S);
        dy -= pStep;
      }
    }
    if (buyersList.length > 0 && dy >= 60) {
      dxf.addText('MARCO_Y_LEYENDAS', 'A FAVOR DE:', 535, dy - 0.5, pFont, 0, 1, 2, S);
      dy -= pStep;
      const bTxt = buyersList.map(p => `${p.name.toUpperCase()}${p.cedula ? ` (CED. ${p.cedula.toUpperCase()})` : ''}`).join('; ');
      for (const ln of wrapLines(bTxt, denseParties ? 54 : 46).slice(0, 3)) {
        if (dy < 57.0) break;
        dxf.addText('MARCO_Y_LEYENDAS', ln, 535, dy, pFont, 0, 1, 2, S);
        dy -= pStep;
      }
    }

    // 4c. Franja de AREA oficial ANATI
    dxf.addText('MARCO_Y_LEYENDAS', `AREA = ${formatAnatiArea(metrics.areaM2)}`, 535, 52.7, 3.0, 0, 1, 2, S, 'ARIAL', { color: 3 });

    // 4d. Bloque Profesional Idóneo + Escala + Fecha
    const profTitulo = (a.profTitulo || 'ING. CIVIL').toUpperCase();
    const profNombre = (a.profNombre || 'NOMBRE DEL PROFESIONAL').toUpperCase();
    dxf.addText('MARCO_Y_LEYENDAS', `${profTitulo}: ${profNombre}`, 463, 44.5, 2.2, 0, 0, 2, S);
    dxf.addText('MARCO_Y_LEYENDAS', `CEDULA: ${a.profCedula || '---'}`, 463, 37.5, 2.2, 0, 0, 2, S);
    dxf.addText('MARCO_Y_LEYENDAS', `LICENCIA: ${a.profLicencia || '---'}`, 463, 30.5, 2.2, 0, 0, 2, S);
    dxf.addText('MARCO_Y_LEYENDAS', `ESCALA:   1 : ${scaleDenom}`, 463, 23.5, 2.3, 0, 0, 2, S);
    dxf.addText('MARCO_Y_LEYENDAS', `FECHA: ${(a.fecha || 'NOVIEMBRE 2026').toUpperCase()}`, 463, 16.5, 2.3, 0, 0, 2, S);

    // 4e. Bloque Firma / Sello Profesional y REF
    dxf.addLine('MARCO_Y_LEYENDAS', 546, 24, 600, 24, 0, 0, null, S);
    dxf.addText('MARCO_Y_LEYENDAS', 'FIRMA Y SELLO', 573, 20, 2.0, 0, 1, 2, S);
    if (a.ref) {
      dxf.addText('MARCO_Y_LEYENDAS', `REF: ${a.ref}`, 573, 13.5, 1.7, 0, 1, 2, S);
    }

    // 5. COLUMNA DERECHA SUPERIOR (x=460..610, y=110..460): DATOS DE CAMPO + DETALLE AREAS + NOTAS
    let rightY = 454;
    if (options.includeTable) {
      const hasLots = Boolean(state.lotDivision && state.lotDivision.ok && state.lotDivision.lots && state.lotDivision.lots.length > 0);
      rightY = drawAnatiFieldTablePaper(dxf, {
        x0: 465,
        yTop: rightY,
        width: 140,
        title: hasLots ? 'DATOS DE CAMPO - POLIGONO COMPLETO' : 'DATOS DE CAMPO',
        points,
        metrics,
        closed
      }, S);

      if (hasLots) {
        for (const lot of state.lotDivision.lots) {
          if (rightY < 195) break;
          rightY -= 4;
          const lm = C.polygonMetrics(lot.points, true);
          rightY = drawAnatiFieldTablePaper(dxf, {
            x0: 465,
            yTop: rightY,
            width: 140,
            title: `DATOS DE CAMPO - ${lot.name.toUpperCase()}`,
            points: lot.points,
            metrics: lm,
            closed: true
          }, S);
        }
      }
    }

    // 5b. DETALLE DE AREAS formato resta oficial ANATI
    const inscritaM2 = parseFloat(a.areaInscrita);
    if (Number.isFinite(inscritaM2) && inscritaM2 > 0) {
      const detY = Math.min(rightY - 7, 250);
      const padArea = (m2) => {
        const v = Math.max(0, Number(m2) || 0);
        const h = Math.floor(v / 10000);
        const r = v - h * 10000;
        return `${String(h).padStart(2, '0')} HAS + ${r.toFixed(2).padStart(7, '0')} m2`;
      };
      const folioLabel = a.folioReal ? ` DEL FOLIO REAL ${a.folioReal.toUpperCase()}` : '';
      const restoM2 = Math.max(0, inscritaM2 - metrics.areaM2);
      const valX = 605;

      dxf.addText('MARCO_Y_LEYENDAS', 'DETALLE DE AREAS:', 466, detY, 2.6, 0, 0, 2, S);
      dxf.addLine('MARCO_Y_LEYENDAS', 466, detY - 1.8, 502, detY - 1.8, 0, 0, null, S);

      dxf.addText('MARCO_Y_LEYENDAS', `AREA INSCRITA${folioLabel} =`, 466, detY - 7.5, 2.0, 0, 0, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', padArea(inscritaM2), valX, detY - 7.5, 2.0, 0, 2, 2, S);

      dxf.addText('MARCO_Y_LEYENDAS', 'AREA A SEGREGAR =', 466, detY - 12.2, 2.0, 0, 0, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', padArea(metrics.areaM2), valX, detY - 12.2, 2.0, 0, 2, 2, S);
      dxf.addLine('MARCO_Y_LEYENDAS', 566, detY - 14.0, valX, detY - 14.0, 0, 0, null, S);

      dxf.addText('MARCO_Y_LEYENDAS', `RESTO LIBRE${folioLabel} =`, 466, detY - 17.5, 2.1, 0, 0, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', padArea(restoM2), valX, detY - 17.5, 2.1, 0, 2, 2, S);
    }

    // 5c. NOTAS TÉCNICAS ANATI (x=465..606, y=115..205)
    let ny = 198;
    dxf.addText('MARCO_Y_LEYENDAS', 'NOTAS:', 466, ny, 2.6, 0, 0, 2, S);
    dxf.addLine('MARCO_Y_LEYENDAS', 466, ny - 2, 483, ny - 2, 0, 0, null, S);
    ny -= 6.5;

    const noteItems = [
      '- SE UTILIZO EL NORTE DE CUADRICULA.',
      `- LAS COORDENADAS ESTAN BASADAS EN EL SIST. DE PROYECCION ${state.crsLabel || 'UTM, DATUM WGS-84 ZONA 17N'}.`,
      '- LAS DISTANCIAS ESTAN DADAS EN METROS.',
      a.equipo ? `- EQUIPO UTILIZADO: ${a.equipo.toUpperCase()}.` : '- LEVANTAMIENTO REALIZADO CON EQUIPO TOPOGRAFICO DE PRECISION.',
      a.monumentacion ? `- MONUMENTACION: ${a.monumentacion.toUpperCase()}.` : '- TODOS LOS VERTICES DEBIDAMENTE MONUMENTADOS.',
      a.notaExtra ? `- ${a.notaExtra.toUpperCase()}` : '',
      `- PLANO DE REFERENCIA No: ${a.planoRef ? a.planoRef.toUpperCase() : '____________________'}`,
      `- FECHA DE APROBACION: ${a.fechaAprobacion ? a.fechaAprobacion.toUpperCase() : '____________________'}`
    ].filter(Boolean);

    for (const item of noteItems) {
      for (const ln of wrapLines(item, 58)) {
        if (ny < 113) break;
        dxf.addText('MARCO_Y_LEYENDAS', ln, 466, ny, 1.9, 0, 0, 2, S);
        ny -= 3.7;
      }
      ny -= 0.7;
    }

    // 6. CUADROS LATERALES IZQUIERDOS (paridad EXACTA con PDF: Regional 16..126 x 348..448, Amarre 16..176 x 134..282)
    const regImg = options.regionalImage || null;
    const amaImg = options.amarreImage || null;
    const hojaCode = (regImg && regImg.sheetCode) ? regImg.sheetCode : (a.hojaIgn || 'IGN PANAMA');
    const cE = (minE + maxE) / 2, cN = (minN + maxN) / 2;

    // 6a. Localización Regional (110 x 100 mm)
    const regX = 16, regY = 348, regW = 110, regH = 100;
    if (regImg && regImg.filename && regImg.width && regImg.height) {
      dxf.addRasterImage('TOPO_IMAGENES_IGN', {
        dictName: 'ANATI_REGIONAL',
        filename: regImg.filename,
        x: regX,
        y: regY,
        wMm: regW,
        hMm: regH,
        widthPx: regImg.width,
        heightPx: regImg.height
      }, S);
      dxf.addRect('CUADROS', regX, regY, regX + regW, regY + regH, S, 0.35, { lw: 35 });
      drawUtmBorderLabelsDxf(dxf, regX, regY, regW, regH, regImg.utmBounds, S);
      const regScaleLbl = Number(regImg.scale || 25000).toLocaleString('en-US');
      dxf.addText('MARCO_Y_LEYENDAS', 'LOCALIZACION REGIONAL', regX + regW / 2, regY - 5.2, 2.6, 0, 1, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', `HOJA ${hojaCode.toUpperCase()} - ESCALA 1:${regScaleLbl}`, regX + regW / 2, regY - 9.6, 2.25, 0, 1, 2, S);
    } else {
      dxf.addRect('CUADROS', regX, regY, regX + regW, regY + regH, S, 0.3);
      dxf.addLine('TOPO_CUADRICULA', regX, regY + regH / 2, regX + regW, regY + regH / 2, 0, 0, null, S);
      dxf.addLine('TOPO_CUADRICULA', regX + regW / 2, regY, regX + regW / 2, regY + regH, 0, 0, null, S);
      dxf.addCircle('TOPO_PUNTOS', regX + regW / 2, regY + regH / 2, 2.2, 0, S);
      dxf.addRect('MARCO_Y_LEYENDAS', regX + regW / 2 + 6, regY + regH / 2 + 7, regX + regW / 2 + 40, regY + regH / 2 + 15, S);
      dxf.addText('MARCO_Y_LEYENDAS', 'LOTE MEDIDO', regX + regW / 2 + 23, regY + regH / 2 + 11, 2.1, 0, 1, 2, S);
      dxf.addLine('MARCO_Y_LEYENDAS', regX + regW / 2, regY + regH / 2, regX + regW / 2 + 6, regY + regH / 2 + 8, 0, 0, null, S);
      dxf.addText('TOPO_CUADRICULA', `E:${cE.toFixed(0)}`, regX + regW / 2, regY + 4, 1.8, 0, 1, 2, S);
      dxf.addText('TOPO_CUADRICULA', `N:${cN.toFixed(0)}`, regX + regW - 2, regY + regH / 2 + 3, 1.8, 0, 2, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', 'LOCALIZACION REGIONAL', regX + regW / 2, regY - 5.2, 2.6, 0, 1, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', `HOJA ${hojaCode.toUpperCase()} - ESCALA 1:25,000`, regX + regW / 2, regY - 9.6, 2.25, 0, 1, 2, S);
    }

    // 6b. Flecha Norte de Cuadrícula (con relleno SOLID idéntico al PDF)
    drawNorthArrowPaper(dxf, 163, 395, 15.5, S);

    // 6c. Detalle de Amarre (160 x 148 mm)
    const amaX = 16, amaY = 134, amaW = 160, amaH = 148;
    if (amaImg && amaImg.filename && amaImg.width && amaImg.height) {
      dxf.addRasterImage('TOPO_IMAGENES_IGN', {
        dictName: 'ANATI_AMARRE',
        filename: amaImg.filename,
        x: amaX,
        y: amaY,
        wMm: amaW,
        hMm: amaH,
        widthPx: amaImg.width,
        heightPx: amaImg.height
      }, S);
      dxf.addRect('CUADROS', amaX, amaY, amaX + amaW, amaY + amaH, S, 0.35, { lw: 35 });
      drawUtmBorderLabelsDxf(dxf, amaX, amaY, amaW, amaH, amaImg.utmBounds, S);
      const amaScaleLbl = Number(amaImg.scale || 10000).toLocaleString('en-US');
      dxf.addText('MARCO_Y_LEYENDAS', 'DETALLE DE AMARRE', amaX + amaW / 2, amaY - 5.5, 2.65, 0, 1, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', `ESCALA 1:${amaScaleLbl}`, amaX + amaW / 2, amaY - 10.0, 2.25, 0, 1, 2, S);
    } else {
      dxf.addRect('CUADROS', amaX, amaY, amaX + amaW, amaY + amaH, S, 0.3);
      dxf.addLine('TOPO_CUADRICULA', amaX, amaY + amaH / 2, amaX + amaW, amaY + amaH / 2, 0, 0, null, S);
      dxf.addLine('TOPO_CUADRICULA', amaX + amaW / 2, amaY, amaX + amaW / 2, amaY + amaH, 0, 0, null, S);
      dxf.addCircle('TOPO_PUNTOS', amaX + amaW / 2, amaY + amaH / 2, 2.4, 0, S);
      dxf.addText('MARCO_Y_LEYENDAS', 'LOTE MEDIDO', amaX + amaW / 2 + 5, amaY + amaH / 2 + 6, 2.3, 0, 0, 2, S);
      dxf.addText('TOPO_CUADRICULA', `${points[0].id}: E ${points[0].e.toFixed(2)}  N ${points[0].n.toFixed(2)}`, amaX + amaW / 2, amaY + 5, 2.0, 0, 1, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', 'DETALLE DE AMARRE', amaX + amaW / 2, amaY - 5.5, 2.65, 0, 1, 2, S);
      dxf.addText('MARCO_Y_LEYENDAS', 'ESCALA 1:10,000', amaX + amaW / 2, amaY - 10.0, 2.25, 0, 1, 2, S);
    }

    // 7. VENTANA PRINCIPAL DE DIBUJO A ESCALA EXACTA 1:E (x=195..454, y=128..452)
    const winX1 = 195, winY1 = 128, winX2 = 454, winY2 = 452;
    const winCx = (winX1 + winX2) / 2;
    const winCy = (winY1 + winY2) / 2;
    const midWorldE = (minE + maxE) / 2;
    const midWorldN = (minN + maxN) / 2;

    const toPaper = (e, n) => ({
      e: winCx + (e - midWorldE) * mmPerMeter,
      n: winCy + (n - midWorldN) * mmPerMeter,
      z: 0
    });

    // Cuadrícula UTM
    if (options.includeGrid) {
      const niceStep = getNiceGridStep(Math.max(spanE, spanN));
      const halfWorldW = (winX2 - winX1) / (2 * mmPerMeter);
      const halfWorldH = (winY2 - winY1) / (2 * mmPerMeter);
      const gStartE = Math.ceil((midWorldE - halfWorldW + niceStep * 0.15) / niceStep) * niceStep;
      const gEndE = Math.floor((midWorldE + halfWorldW - niceStep * 0.15) / niceStep) * niceStep;
      const gStartN = Math.ceil((midWorldN - halfWorldH + niceStep * 0.15) / niceStep) * niceStep;
      const gEndN = Math.floor((midWorldN + halfWorldH - niceStep * 0.15) / niceStep) * niceStep;

      for (let gx = gStartE; gx <= gEndE + 1e-6; gx += niceStep) {
        const px = winCx + (gx - midWorldE) * mmPerMeter;
        dxf.addText('TOPO_CUADRICULA', `E ${gx.toFixed(0)}`, px, winY1 + 2.5, 1.8, 0, 1, 2, S);
        for (let gy = gStartN; gy <= gEndN + 1e-6; gy += niceStep) {
          const py = winCy + (gy - midWorldN) * mmPerMeter;
          dxf.addLine('TOPO_CUADRICULA', px - 2.2, py, px + 2.2, py, 0, 0, null, S);
          dxf.addLine('TOPO_CUADRICULA', px, py - 2.2, px, py + 2.2, 0, 0, null, S);
        }
      }
      for (let gy = gStartN; gy <= gEndN + 1e-6; gy += niceStep) {
        const py = winCy + (gy - midWorldN) * mmPerMeter;
        dxf.addText('TOPO_CUADRICULA', `N ${gy.toFixed(0)}`, winX1 + 2, py, 1.8, 0, 0, 2, S);
      }
    }

    // Calles / Servidumbres y Colindantes en Paper Space (escala exacta 1:E)
    drawDxfBoundaries(dxf, {
      metrics,
      boundaries,
      orientSign,
      toCoord: (e, n) => toPaper(e, n),
      textH: 1.85,
      space: S,
      scaleFactor: mmPerMeter
    });

    // Polígono escalado exacto con trazo grueso (0.50 mm)
    const paperPts = points.map(p => ({ ...p, ...toPaper(p.e, p.n) }));
    if (options.includePolygon && paperPts.length >= 2) {
      dxf.addPolyline('PLANO_ESCALA', paperPts, closed, S, 0.50, { lw: 50 });
    }

    // Vértices e IDs
    if (options.includePoints) {
      for (const p of paperPts) {
        dxf.addCircle('TOPO_PUNTOS', p.e, p.n, 1.3, 0, S, { lw: 25 });
        dxf.addText('TOPO_NUM_PUNTO', p.id, p.e + 2.2, p.n + 2.0, 2.4, 0, 0, 0, S);
      }
    }

    // Rumbos y Distancias sobre cada lado
    if (options.includeBearings && metrics.legs.length > 0) {
      for (const leg of metrics.legs) {
        const pa = toPaper(leg.from.e, leg.from.n);
        const pb = toPaper(leg.to.e, leg.to.n);
        const mx = (pa.e + pb.e) / 2;
        const my = (pa.n + pb.n) / 2;
        let ang = Math.atan2(pb.n - pa.n, pb.e - pa.e) * (180 / Math.PI);
        if (ang > 90) ang -= 180;
        if (ang < -90) ang += 180;
        const rad = ang * (Math.PI / 180);
        const nx = -Math.sin(rad), ny = Math.cos(rad);
        dxf.addText('TOPO_RUMBOS_DIST', leg.bearing, mx + nx * 2.2, my + ny * 2.2, 1.9, ang, 1, 2, S);
        dxf.addText('TOPO_RUMBOS_DIST', `${leg.dist.toFixed(2)} m`, mx - nx * 2.2, my - ny * 2.2, 1.9, ang, 1, 2, S);
      }
    }

    // División de lotes o Área en centroide
    if (state.lotDivision && state.lotDivision.ok) {
      for (const cp of state.lotDivision.cutPoints || []) {
        const pp = toPaper(cp.e, cp.n);
        dxf.addCircle('TOPO_LOTES', pp.e, pp.n, 1.1, 0, S);
        dxf.addText('TOPO_LOTES', cp.id, pp.e + 2.0, pp.n + 1.8, 2.0, 0, 0, 0, S);
      }
      for (const cl of state.lotDivision.cutLines || []) {
        const pa = toPaper(cl.from.e, cl.from.n);
        const pb = toPaper(cl.to.e, cl.to.n);
        dxf.addLine('TOPO_LOTES', pa.e, pa.n, pb.e, pb.n, 0, 0, null, S, { ltype: 'DASHED', lw: 30 });
      }
      for (const lot of state.lotDivision.lots || []) {
        if (lot.centroid) {
          const pc = toPaper(lot.centroid.e, lot.centroid.n);
          dxf.addText('TOPO_LOTES', lot.name.toUpperCase(), pc.e, pc.n + 2.0, 2.3, 0, 1, 2, S);
          dxf.addText('TOPO_LOTES', formatAnatiArea(lot.areaM2), pc.e, pc.n - 2.0, 1.9, 0, 1, 2, S);
        }
      }
    } else if (options.includeAreaLabel && closed && metrics.centroid && metrics.areaM2 > 0) {
      const pc = toPaper(metrics.centroid.e, metrics.centroid.n);
      dxf.addText('TOPO_AREA_CENTRO', `AREA = ${formatAnatiArea(metrics.areaM2)}`, pc.e, pc.n + 2.2, 2.7, 0, 1, 2, S);
      dxf.addText('TOPO_AREA_CENTRO', `PERIMETRO: ${metrics.perimeter.toFixed(2)} ml`, pc.e, pc.n - 2.2, 2.1, 0, 1, 2, S);
    }

    // Escala Gráfica con barras alternas SOLID debajo del dibujo principal (y = 117)
    drawGraphicScalePaper(dxf, winCx - 35, 117, scaleDenom, S);
  }

  /** Tabla DATOS DE CAMPO con el formato exacto ANATI (VERTICE | ESTACION | DIST. | RUMBO | ESTE | NORTE) */
  function drawAnatiFieldTablePaper(dxf, cfg, space = 1) {
    const x0 = cfg.x0;
    const W = cfg.width;
    const th = 2.0;
    const rowH = 5.4;
    const cols = [
      { header: 'VERTICE', w: 16, align: 1 },
      { header: 'ESTACION', w: 20, align: 1 },
      { header: 'DIST.', w: 16, align: 2 },
      { header: 'RUMBO', w: 32, align: 1 },
      { header: 'ESTE', w: 28, align: 2 },
      { header: 'NORTE', w: 28, align: 2 }
    ];

    let y = cfg.yTop;
    dxf.addRect('DATOS_DE_CAMPO', x0, y - 6, x0 + W, y, space, 0.25);
    dxf.addText('DATOS_DE_CAMPO', cfg.title, x0 + W / 2, y - 3, 2.3, 0, 1, 2, space);
    y -= 6;

    dxf.addRect('DATOS_DE_CAMPO', x0, y - rowH, x0 + W, y, space, 0.2);
    let cx = x0;
    for (let i = 0; i < cols.length; i++) {
      if (i > 0) dxf.addLine('DATOS_DE_CAMPO', cx, y, cx, y - rowH, 0, 0, null, space);
      dxf.addText('DATOS_DE_CAMPO', cols[i].header, cx + cols[i].w / 2, y - rowH / 2, th, 0, 1, 2, space);
      cx += cols[i].w;
    }
    y -= rowH;

    const bodyTop = y;
    const legs = cfg.metrics.legs || [];
    for (const leg of legs) {
      const r = [
        leg.fromId,
        `${leg.fromId} - ${leg.toId}`,
        leg.dist.toFixed(2),
        C.azimuthToBearing(leg.azimuth, 0).text,
        leg.from.e.toFixed(3),
        leg.from.n.toFixed(3)
      ];
      dxf.addLine('DATOS_DE_CAMPO', x0, y - rowH, x0 + W, y - rowH, 0, 0, null, space);
      let rx = x0;
      for (let i = 0; i < cols.length; i++) {
        const col = cols[i];
        const tx = col.align === 2 ? (rx + col.w - 1.5) : (rx + col.w / 2);
        dxf.addText('DATOS_DE_CAMPO', r[i], tx, y - rowH / 2, th, 0, col.align, 2, space);
        rx += col.w;
      }
      y -= rowH;
    }

    cx = x0;
    for (let i = 0; i <= cols.length; i++) {
      dxf.addLine('DATOS_DE_CAMPO', cx, bodyTop, cx, y, 0, 0, null, space);
      if (i < cols.length) cx += cols[i].w;
    }

    dxf.addRect('DATOS_DE_CAMPO', x0, y - rowH, x0 + W, y, space, 0.2);
    dxf.addText('DATOS_DE_CAMPO', `Area: ${formatAnatiArea(cfg.metrics.areaM2)}`, x0 + W / 2, y - rowH / 2, 2.1, 0, 1, 2, space);
    y -= rowH;

    dxf.addRect('DATOS_DE_CAMPO', x0, y - rowH, x0 + W, y, space, 0.2);
    dxf.addText('DATOS_DE_CAMPO', `Perimetro: ${cfg.metrics.perimeter.toFixed(2)} ml`, x0 + W / 2, y - rowH / 2, 2.1, 0, 1, 2, space);
    y -= rowH;

    return y;
  }

  /** Flecha Norte de Cuadrícula pulida (con punta rellena SOLID igual al PDF) */
  function drawNorthArrowPaper(dxf, cx, cy, size, space = 1) {
    dxf.addCircle('TOPO_NORTE', cx, cy, size * 0.46, 0, space);
    dxf.addLine('TOPO_NORTE', cx, cy - size * 0.78, cx, cy + size, 0, 0, null, space);
    dxf.addLine('TOPO_NORTE', cx - size * 0.65, cy, cx + size * 0.65, cy, 0, 0, null, space);
    // Punta izquierda rellena SOLID + contorno derecho
    dxf.addSolid('TOPO_NORTE', [cx, cy + size], [cx - size * 0.26, cy + size * 0.25], [cx, cy + size * 0.42], null, space);
    dxf.addLine('TOPO_NORTE', cx, cy + size, cx + size * 0.26, cy + size * 0.25, 0, 0, null, space);
    dxf.addLine('TOPO_NORTE', cx + size * 0.26, cy + size * 0.25, cx, cy + size * 0.42, 0, 0, null, space);
    dxf.addText('TOPO_NORTE', 'N', cx, cy + size + 3.2, 3.3, 0, 1, 2, space);
    dxf.addText('TOPO_NORTE', 'CUADRICULA', cx, cy - size * 0.78 - 3.2, 1.75, 0, 1, 2, space);
  }

  /** Escala Gráfica pulida con bloques alternos rellenos SOLID igual al PDF */
  function drawGraphicScalePaper(dxf, x0, y0, scaleDenom, space = 1) {
    const segW = 15;
    const h = 2.4;
    const metersPerSeg = (segW * scaleDenom) / 1000;
    dxf.addRect('MARCO_Y_LEYENDAS', x0, y0, x0 + segW * 4, y0 + h, space, 0.2);
    for (let i = 0; i < 4; i++) {
      const gx = x0 + i * segW;
      if (i % 2 === 0) {
        dxf.addSolid('MARCO_Y_LEYENDAS', [gx, y0], [gx + segW, y0], [gx + segW, y0 + h], [gx, y0 + h], space);
      }
      if (i > 0) dxf.addLine('MARCO_Y_LEYENDAS', gx, y0, gx, y0 + h, 0, 0, null, space);
    }
    for (let i = 0; i <= 4; i++) {
      const gx = x0 + i * segW;
      const val = i * metersPerSeg;
      const lbl = Number.isInteger(val) ? String(val) : val.toFixed(1);
      dxf.addText('MARCO_Y_LEYENDAS', i === 4 ? `${lbl} m` : lbl, gx, y0 + h + 2.3, 1.85, 0, 1, 2, space);
    }
    dxf.addText('MARCO_Y_LEYENDAS', `ESCALA GRAFICA 1:${scaleDenom}`, x0 + segW * 2, y0 - 2.8, 1.95, 0, 1, 2, space);
  }

  /** Cuadro de Datos de Campo genérico en Model Space (para modo Simple) */
  function drawFieldDataTable(dxf, cfg) {
    const th = cfg.textH;
    const rowH = th * 2.3;
    const titleH = th * 3.0;
    const subH = th * 2.2;

    const cols = [
      { header: 'EST', width: th * 5.5, align: 1 },
      { header: 'P.V.', width: th * 5.5, align: 1 },
      { header: 'RUMBO', width: th * 15.5, align: 1 },
      { header: 'AZIMUT', width: th * 11.5, align: 1 },
      { header: 'DIST (m)', width: th * 9.5, align: 2 },
      { header: 'NORTE (Y)', width: th * 12.5, align: 2 },
      { header: 'ESTE (X)', width: th * 12.5, align: 2 },
      { header: 'COTA (Z)', width: th * 8.5, align: 2 }
    ];

    const totalW = cols.reduce((s, c) => s + c.width, 0);
    const x0 = cfg.originX;
    let y = cfg.originY;

    dxf.addRect('TOPO_CUADRO_DATOS', x0, y - titleH, x0 + totalW, y);
    dxf.addText('TOPO_CUADRO_TEXTO', `CUADRO DE DATOS DE CAMPO - ${cfg.projectName.toUpperCase()}`, x0 + totalW / 2, y - titleH / 2, th * 1.15, 0, 1, 2);
    y -= titleH;

    dxf.addRect('TOPO_CUADRO_DATOS', x0, y - subH, x0 + totalW, y);
    dxf.addText('TOPO_CUADRO_TEXTO', `SISTEMA: ${cfg.crsLabel}   |   CALCULOS.RICARDOSANJUR.COM`, x0 + totalW / 2, y - subH / 2, th * 0.85, 0, 1, 2);
    y -= subH;

    const headerTop = y;
    const headerBot = y - rowH;
    dxf.addRect('TOPO_CUADRO_DATOS', x0, headerBot, x0 + totalW, headerTop);

    let cx = x0;
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      if (i > 0) dxf.addLine('TOPO_CUADRO_DATOS', cx, headerTop, cx, headerBot);
      dxf.addText('TOPO_CUADRO_TEXTO', col.header, cx + col.width / 2, headerTop - rowH / 2, th * 0.9, 0, 1, 2);
      cx += col.width;
    }
    y = headerBot;

    const rows = [];
    if (cfg.metrics.legs.length > 0) {
      for (const leg of cfg.metrics.legs) {
        rows.push([
          leg.fromId, leg.toId, leg.bearing, leg.azimuthText,
          leg.dist.toFixed(3), leg.from.n.toFixed(3), leg.from.e.toFixed(3), (Number(leg.from.z) || 0).toFixed(2)
        ]);
      }
      if (!cfg.closed) {
        const last = cfg.points[cfg.points.length - 1];
        rows.push([last.id, '-', 'FIN TRAZO', '-', '-', last.n.toFixed(3), last.e.toFixed(3), (Number(last.z) || 0).toFixed(2)]);
      }
    } else {
      for (const p of cfg.points) {
        rows.push([p.id, '-', '-', '-', '-', p.n.toFixed(3), p.e.toFixed(3), (Number(p.z) || 0).toFixed(2)]);
      }
    }

    const bodyTop = y;
    for (const r of rows) {
      const rowBot = y - rowH;
      dxf.addLine('TOPO_CUADRO_DATOS', x0, rowBot, x0 + totalW, rowBot);
      let rx = x0;
      for (let i = 0; i < cols.length; i++) {
        const col = cols[i];
        let tx = rx + col.width / 2;
        if (col.align === 2) tx = rx + col.width - th * 0.7;
        else if (col.align === 0) tx = rx + th * 0.7;
        dxf.addText('TOPO_CUADRO_TEXTO', r[i], tx, y - rowH / 2, th * 0.85, 0, col.align, 2);
        rx += col.width;
      }
      y = rowBot;
    }

    cx = x0;
    for (let i = 0; i <= cols.length; i++) {
      dxf.addLine('TOPO_CUADRO_DATOS', cx, bodyTop, cx, y);
      if (i < cols.length) cx += cols[i].width;
    }

    const footH = rowH * 1.25;
    dxf.addRect('TOPO_CUADRO_DATOS', x0, y - footH, x0 + totalW, y);
    const summaryText = cfg.closed
      ? `AREA: ${formatAnatiArea(cfg.metrics.areaM2)}   |   PERIMETRO: ${cfg.metrics.perimeter.toFixed(3)} m   |   VERTICES: ${cfg.points.length}`
      : `LONGITUD TOTAL: ${cfg.metrics.perimeter.toFixed(3)} m   |   PUNTOS: ${cfg.points.length} (POLIGONAL ABIERTA)`;
    dxf.addText('TOPO_CUADRO_TEXTO', summaryText, x0 + totalW / 2, y - footH / 2, th * 0.9, 0, 1, 2);
    y -= footH;

    if (cfg.closureInfo) {
      dxf.addRect('TOPO_CUADRO_DATOS', x0, y - rowH, x0 + totalW, y);
      dxf.addText('TOPO_CUADRO_TEXTO', `CIERRE LINEAL: ${cfg.closureInfo.errLinear.toFixed(4)} m  (dE=${cfg.closureInfo.errE.toFixed(4)}, dN=${cfg.closureInfo.errN.toFixed(4)})  |  PRECISION: ${cfg.closureInfo.precisionText}`, x0 + totalW / 2, y - rowH / 2, th * 0.82, 0, 1, 2);
      y -= rowH;
    }

    return y;
  }

  /** Dibuja Calles/Servidumbres (servidumbre + rodadura + material) y Colindantes Fincas en DXF (Model o Paper Space) */
  function drawDxfBoundaries(dxf, { metrics, boundaries, orientSign, toCoord, textH, space, scaleFactor }) {
    if (!boundaries || !metrics || !metrics.legs) return;
    for (const leg of metrics.legs) {
      if (leg.dist < 1e-4) continue;
      const bnd = boundaries[`${leg.fromId}->${leg.toId}`];
      if (!bnd || !bnd.type || bnd.type === 'none') continue;

      const out = getOutwardNormal(leg, orientSign);
      const tx = leg.dE / leg.dist;
      const ty = leg.dN / leg.dist;
      let ang = Math.atan2(leg.dN, leg.dE) * (180 / Math.PI);
      if (ang > 90) ang -= 180;
      if (ang < -90) ang += 180;

      if (bnd.type === 'road') {
        const servW = Math.max(2, Number(bnd.servWidth) || 15);
        const roadW = Math.min(servW - 0.3, Math.max(1, Number(bnd.roadWidth) || 6));
        const mat = String(bnd.material || 'ASFALTO').toUpperCase();
        const roadName = String(bnd.roadName || 'CALLE PUBLICA').toUpperCase();
        const extM = Math.min(leg.dist * 0.14, 14);
        const eA = leg.from.e - tx * extM, nA = leg.from.n - ty * extM;
        const eB = leg.to.e + tx * extM, nB = leg.to.n + ty * extM;

        const ptAt = (e, n, offM) => toCoord(e + out.nx * offM, n + out.ny * offM);
        const s3 = ptAt(eA, nA, servW), s2 = ptAt(eB, nB, servW);
        dxf.addLine('TOPO_SERVIDUMBRE', s3.e, s3.n, s2.e, s2.n, 0, 0, null, space, { ltype: 'DASHED' });
        const rStart = (servW - roadW) / 2, rEnd = (servW + roadW) / 2;
        const r0 = ptAt(eA, nA, rStart), r1 = ptAt(eB, nB, rStart);
        const r3 = ptAt(eA, nA, rEnd), r2 = ptAt(eB, nB, rEnd);
        dxf.addLine('TOPO_RODADURA', r0.e, r0.n, r1.e, r1.n, 0, 0, null, space, { lw: 35 });
        dxf.addLine('TOPO_RODADURA', r3.e, r3.n, r2.e, r2.n, 0, 0, null, space, { lw: 35 });
        const c0 = ptAt(eA, nA, servW / 2), c1 = ptAt(eB, nB, servW / 2);
        dxf.addLine('TOPO_SERVIDUMBRE', c0.e, c0.n, c1.e, c1.n, 0, 0, null, space, { ltype: 'DASHED' });

        const midE = (leg.from.e + leg.to.e) / 2;
        const midN = (leg.from.n + leg.to.n) / 2;
        const pLbl1 = ptAt(midE, midN, servW / 2);
        const pLbl2 = ptAt(midE, midN, servW / 2 + (textH * 1.6) / Math.max(scaleFactor, 1e-6));
        dxf.addText('TOPO_COLINDANTES', roadName, pLbl1.e, pLbl1.n, textH * 1.1, ang, 1, 2, space);
        dxf.addText('TOPO_COLINDANTES', `SERV. ${servW.toFixed(2)}m - RODADURA ${mat} ${roadW.toFixed(2)}m`, pLbl2.e, pLbl2.n, textH * 0.9, ang, 1, 2, space);
      } else if (bnd.type === 'parcel' || bnd.type === 'custom') {
        const tickM = Math.max((textH * 2.8) / Math.max(scaleFactor, 1e-6), 3);
        const f0 = toCoord(leg.from.e, leg.from.n);
        const f1 = toCoord(leg.from.e + out.nx * tickM, leg.from.n + out.ny * tickM);
        const t0 = toCoord(leg.to.e, leg.to.n);
        const t1 = toCoord(leg.to.e + out.nx * tickM, leg.to.n + out.ny * tickM);
        dxf.addLine('TOPO_SERVIDUMBRE', f0.e, f0.n, f1.e, f1.n, 0, 0, null, space);
        dxf.addLine('TOPO_SERVIDUMBRE', t0.e, t0.n, t1.e, t1.n, 0, 0, null, space);

        const lines = [];
        if (bnd.type === 'parcel') {
          if (bnd.folioReal) lines.push(`FOLIO REAL: ${String(bnd.folioReal).toUpperCase()}`);
          if (bnd.codUbicacion) lines.push(`COD. DE UBICACION: ${String(bnd.codUbicacion).toUpperCase()}`);
          if (bnd.owner) lines.push(`PROPIEDAD DE: ${String(bnd.owner).toUpperCase()}`);
          if (lines.length === 0) lines.push('FINCA COLINDANTE');
        } else if (bnd.customText) {
          lines.push(String(bnd.customText).toUpperCase());
        }

        const midE = (leg.from.e + leg.to.e) / 2;
        const midN = (leg.from.n + leg.to.n) / 2;
        const pMid = toCoord(midE, midN);
        const baseOff = textH * 4.2;
        const step = textH * 1.65;
        const outUp = out.ny >= 0;
        const ordered = outUp ? [...lines].reverse() : lines;
        ordered.forEach((ln, idx) => {
          const d = baseOff + idx * step;
          dxf.addText('TOPO_COLINDANTES', ln, pMid.e + out.nx * d, pMid.n + out.ny * d, textH, ang, 1, 2, space);
        });
      }
    }
  }

  global.TopoDXF = {
    generateDXF,
    createZipBytes,
    formatAnatiArea,
    computeBestScale,
    getPolygonOrientationSign,
    getOutwardNormal,
    normalizeAnatiParties
  };
})(window);
