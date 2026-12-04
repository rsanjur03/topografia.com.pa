/**
 * panama-geo.js — Autodetección de Ubicación Política de la República de Panamá
 * - Usa capa local oficial de 699 Corregimientos (STRI / IGNTG 2024) en data/panama_corregimientos.json
 *   con Point-in-Polygon ultra-rápido (< 2 ms, 100% offline) para Provincia, Distrito y Corregimiento.
 * - Opcionalmente sugiere el "Lugar" (comunidad/barriada/poblado) vía Nominatim (OSM) con fallback seguro.
 */
(function (global) {
  'use strict';

  const DATA_URL = 'data/panama_corregimientos.json';
  let datasetPromise = null;
  let datasetCache = null;

  function loadDataset() {
    if (datasetCache) return Promise.resolve(datasetCache);
    if (datasetPromise) return datasetPromise;

    datasetPromise = fetch(DATA_URL)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} cargando ${DATA_URL}`);
        return res.json();
      })
      .then((json) => {
        // Pre-decode delta rings lazily per polygon when BBox matches
        datasetCache = {
          q: Number(json.q) || 10000,
          provs: json.p || [],
          dists: json.d || [],
          features: json.f || [],
          decodedRings: new WeakMap()
        };
        return datasetCache;
      })
      .catch((err) => {
        datasetPromise = null;
        throw err;
      });

    return datasetPromise;
  }

  function decodeRing(delta, cacheMap) {
    let decoded = cacheMap.get(delta);
    if (decoded) return decoded;
    decoded = new Int32Array(delta.length);
    let x = 0;
    let y = 0;
    for (let i = 0; i < delta.length; i += 2) {
      x = i === 0 ? delta[0] : x + delta[i];
      y = i === 0 ? delta[1] : y + delta[i + 1];
      decoded[i] = x;
      decoded[i + 1] = y;
    }
    cacheMap.set(delta, decoded);
    return decoded;
  }

  function pointInRing(qx, qy, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
      const xi = pts[i];
      const yi = pts[i + 1];
      const xj = pts[j];
      const yj = pts[j + 1];
      const intersect = ((yi > qy) !== (yj > qy)) && (qx < ((xj - xi) * (qy - yi)) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function formatUpper(str) {
    return String(str || '').trim().toUpperCase();
  }

  /**
   * Busca Provincia, Distrito, Corregimiento y Código INEC en la capa oficial de 699 corregimientos.
   * Incluye fallback costero/fronterizo al centroide de bbox más cercano (< ~8 km) si cae sobre costa/mar.
   */
  async function lookupCorregimiento(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    // Bounding box general de la República de Panamá
    if (lat < 6.8 || lat > 10.0 || lon < -83.2 || lon > -77.0) return null;

    const ds = await loadDataset();
    const qx = lon * ds.q;
    const qy = lat * ds.q;

    // 1. Búsqueda exacta Point-in-Polygon con filtro previo de BBox
    for (let idx = 0; idx < ds.features.length; idx++) {
      const rec = ds.features[idx];
      const bbox = rec[4];
      if (qx < bbox[0] || qx > bbox[2] || qy < bbox[1] || qy > bbox[3]) continue;

      const polys = rec[5];
      for (let p = 0; p < polys.length; p++) {
        const poly = polys[p];
        const outer = decodeRing(poly[0], ds.decodedRings);
        if (!pointInRing(qx, qy, outer)) continue;

        let inHole = false;
        for (let h = 1; h < poly.length; h++) {
          if (pointInRing(qx, qy, decodeRing(poly[h], ds.decodedRings))) {
            inHole = true;
            break;
          }
        }
        if (!inHole) {
          return {
            provincia: formatUpper(ds.provs[rec[0]]),
            distrito: formatUpper(ds.dists[rec[1]]),
            corregimiento: formatUpper(rec[2]),
            codigoInec: String(rec[3] || ''),
            exact: true
          };
        }
      }
    }

    // 2. Fallback cercano para puntos sobre playas, muelles, islotes o bordes simplificados
    let bestRec = null;
    let bestDistSq = Infinity;
    for (let idx = 0; idx < ds.features.length; idx++) {
      const rec = ds.features[idx];
      const bbox = rec[4];
      // Distancia al rectángulo delimitador (0 si está dentro)
      const dx = qx < bbox[0] ? bbox[0] - qx : qx > bbox[2] ? qx - bbox[2] : 0;
      const dy = qy < bbox[1] ? bbox[1] - qy : qy > bbox[3] ? qy - bbox[3] : 0;
      const dSq = dx * dx + dy * dy;
      if (dSq > 800 * 800) continue; // > ~8 km

      // Distancia al vértice más cercano del polígono candidato
      const polys = rec[5];
      for (let p = 0; p < polys.length; p++) {
        const outer = decodeRing(polys[p][0], ds.decodedRings);
        for (let i = 0; i < outer.length; i += 2) {
          const vx = outer[i] - qx;
          const vy = outer[i + 1] - qy;
          const vd = vx * vx + vy * vy;
          if (vd < bestDistSq) {
            bestDistSq = vd;
            bestRec = rec;
          }
        }
      }
    }

    if (bestRec && bestDistSq <= 800 * 800) {
      return {
        provincia: formatUpper(ds.provs[bestRec[0]]),
        distrito: formatUpper(ds.dists[bestRec[1]]),
        corregimiento: formatUpper(bestRec[2]),
        codigoInec: String(bestRec[3] || ''),
        exact: false
      };
    }

    return null;
  }

  /**
   * Consulta ligera a Nominatim (OpenStreetMap) SOLO para sugerir el nombre local de "Lugar"
   * (barriada, comunidad, poblado, sector). Nunca bloquea ni sobreescribe Provincia/Distrito/Corregimiento.
   */
  async function suggestLugarFromOsm(lat, lon, opts = {}) {
    const timeoutMs = opts.timeoutMs || 3500;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;

    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(6)}&lon=${lon.toFixed(6)}&zoom=16&addressdetails=1&accept-language=es`;
      const res = await fetch(url, {
        signal: ctrl ? ctrl.signal : undefined,
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) return '';
      const data = await res.json();
      const addr = (data && data.address) || {};

      // Prioridad de nombre de lugar/comunidad en Panamá
      const candidate =
        addr.hamlet ||
        addr.neighbourhood ||
        addr.quarter ||
        addr.suburb ||
        addr.residential ||
        addr.village ||
        addr.locality ||
        addr.town ||
        addr.city_district ||
        '';

      return formatUpper(candidate);
    } catch {
      return '';
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Detección completa: primero resuelve Provincia/Distrito/Corregimiento desde la capa local
   * (instantáneo) y opcionalmente sugiere Lugar vía OSM.
   */
  async function detectPoliticalLocation(lat, lon, opts = {}) {
    const admin = await lookupCorregimiento(lat, lon);
    let lugarSugerido = '';
    if (opts.includeLugar !== false) {
      lugarSugerido = await suggestLugarFromOsm(lat, lon, { timeoutMs: opts.timeoutMs || 3500 });
    }
    if (!admin && !lugarSugerido) return null;

    return {
      provincia: admin ? admin.provincia : '',
      distrito: admin ? admin.distrito : '',
      corregimiento: admin ? admin.corregimiento : '',
      codigoInec: admin ? admin.codigoInec : '',
      lugar: lugarSugerido || (admin ? admin.corregimiento : ''),
      lugarFromOsm: Boolean(lugarSugerido),
      exact: admin ? admin.exact : false
    };
  }

  global.TopoPanamaGeo = {
    loadDataset,
    lookupCorregimiento,
    suggestLugarFromOsm,
    detectPoliticalLocation
  };
})(window);
