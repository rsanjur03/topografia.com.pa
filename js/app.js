/**
 * app.js — Controlador principal de topografia.com.pa (Calculadora Gráfica COGO)
 */
(function (global) {
  'use strict';

  const C = global.TopoCOGO;
  const Geo = global.TopoGeodesy;
  const IO = global.TopoIO;
  const DXF = global.TopoDXF;

  // ==================== ESTADO DEL PROYECTO ====================
  const state = {
    projectName: 'Finca_Chiriqui_17N',
    crsMode: 'utm',          // 'utm' | 'local'
    utmZone: 17,
    utmHemi: 'N',
    crsLabel: 'UTM WGS84 ZONA 17N (PANAMA)',
    points: [],
    closed: true,
    curves: [],
    auxLines: [],
    lotDivision: null,
    closureInfo: null,
    boundaries: {},          // Colindantes por lado: key "fromId->toId" => { type, roadName, servWidth, roadWidth, material, folioReal, codUbicacion, owner, customText }
    traverseMode: 'bearing', // 'bearing' | 'azimuth' | 'coords'
    labelsVisible: true,
    editMode: false
  };

  let mapEngine = null;
  let toastTimer = null;
  let tryLoadFromUrlHash = null;

  // ==================== UTILIDADES UI ====================
  const $ = (id) => document.getElementById(id);

  function showToast(msg, duration = 3200) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), duration);
  }

  function nextAutoPointId() {
    let maxNum = 0;
    for (const p of state.points) {
      const m = String(p.id).match(/(\d+)$/);
      if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
    return String(Math.max(maxNum + 1, state.points.length + 1));
  }

  function getPointByIndex(idx) {
    const i = parseInt(idx, 10);
    return Number.isFinite(i) && state.points[i] ? state.points[i] : null;
  }

  function addPoint(pt, fit = false) {
    state.points.push({
      id: String(pt.id || nextAutoPointId()).trim(),
      e: Number(pt.e),
      n: Number(pt.n),
      z: Number(pt.z) || 0,
      desc: String(pt.desc || '').trim()
    });
    state.closureInfo = null;
    refreshAll(fit);
  }

  // ==================== ACTUALIZACIÓN GLOBAL ====================
  function refreshAll(fitBounds = false) {
    // 1. Actualizar contadores y selects de puntos
    $('badgePtCount').textContent = String(state.points.length);
    $('travNextId').value = nextAutoPointId();
    $('dirNewId').value = `R${state.points.length + 1}`;

    populatePointSelects();
    updateMetrics();
    renderTables();

    // 2. Renderizar en el mapa / CAD
    if (mapEngine) {
      mapEngine.render({
        points: state.points,
        closed: state.closed,
        curves: state.curves,
        auxLines: state.auxLines,
        lotDivision: state.lotDivision
      });
      if (fitBounds) mapEngine.fitBounds();
    }
  }

  function populatePointSelects() {
    const travSel = $('travFromSelect');
    const prevTrav = travSel.value;
    travSel.innerHTML = '';

    if (state.points.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(Fije coordenada inicial primero)';
      travSel.appendChild(opt);
    } else {
      state.points.forEach((p, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = `${p.id} (E:${p.e.toFixed(2)}, N:${p.n.toFixed(2)})`;
        travSel.appendChild(opt);
      });
      // Por defecto seleccionar siempre el último punto agregado para avanzar la poligonal
      travSel.value = String(state.points.length - 1);
    }

    // Todos los selects COGO (.pt-select)
    document.querySelectorAll('.pt-select').forEach((sel, sIdx) => {
      const prev = sel.value;
      sel.innerHTML = '';
      state.points.forEach((p, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = `${p.id} — (${p.e.toFixed(2)}, ${p.n.toFixed(2)})`;
        sel.appendChild(opt);
      });
      if (prev && state.points[Number(prev)]) {
        sel.value = prev;
      } else if (state.points.length > 1 && (sel.id.endsWith('B') || sel.id.endsWith('2'))) {
        sel.value = '1';
      } else if (state.points.length > 0) {
        sel.value = '0';
      }
    });

    // Poblar selector de lados para División de Lotes
    const sideSel = $('lotsSideSelect');
    if (sideSel) {
      const prevSide = sideSel.value;
      sideSel.innerHTML = '';
      const metrics = C.polygonMetrics(state.points, state.points.length >= 3);
      metrics.legs.forEach((leg, idx) => {
        const opt = document.createElement('option');
        opt.value = String(leg.azimuth);
        opt.textContent = `Lado ${leg.fromId} → ${leg.toId} (${leg.bearing})`;
        sideSel.appendChild(opt);
      });
      if (prevSide && Array.from(sideSel.options).some(o => o.value === prevSide)) {
        sideSel.value = prevSide;
      }
    }

    // Actualizar selects dentro de las filas de control Helmert 2D en COGO
    document.querySelectorAll('.cogo-helmert-pt').forEach((sel, idx) => {
      const prev = sel.value;
      sel.innerHTML = '';
      state.points.forEach((p, pIdx) => {
        const opt = document.createElement('option');
        opt.value = String(pIdx);
        opt.textContent = `${p.id} (${p.e.toFixed(2)}, ${p.n.toFixed(2)})`;
        sel.appendChild(opt);
      });
      if (prev && state.points[Number(prev)]) sel.value = prev;
      else if (state.points[idx]) sel.value = String(idx);
    });
  }

  function updateMetrics() {
    const metrics = C.polygonMetrics(state.points, state.closed && state.points.length >= 3);
    $('statAreaM2').textContent = metrics.areaM2.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    $('statAreaHa').textContent = metrics.areaHa.toFixed(4);
    $('statPerim').textContent = metrics.perimeter.toFixed(3);
    $('statAcres').textContent = metrics.areaAcres.toFixed(4);
  }

  function renderTables() {
    const closed = state.closed && state.points.length >= 3;
    const metrics = C.polygonMetrics(state.points, closed);

    // 1. Cuadro de Datos de Campo (Polígono completo + Cuadros de cada Lote si hay división)
    const hasLots = Boolean(state.lotDivision && state.lotDivision.ok && state.lotDivision.lots && state.lotDivision.lots.length > 0);
    const mainHead = $('mainPolyTableHead');
    if (mainHead) {
      mainHead.classList.toggle('hidden', !hasLots);
      if (hasLots) {
        $('mainPolyTableArea').textContent = `${metrics.areaM2.toFixed(2)} m² · Perím: ${metrics.perimeter.toFixed(2)} m`;
      }
    }

    const fieldBody = $('fieldTableBody');
    fieldBody.innerHTML = '';
    if (metrics.legs.length === 0) {
      fieldBody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:14px;">Agrega al menos 2 puntos para ver el cuadro de campo</td></tr>`;
    } else {
      for (const leg of metrics.legs) {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td><strong>${leg.fromId}</strong></td>
          <td>${leg.toId}</td>
          <td>${leg.bearing}</td>
          <td>${leg.dist.toFixed(3)}</td>
          <td>${leg.from.n.toFixed(3)}</td>
          <td>${leg.from.e.toFixed(3)}</td>
        `;
        fieldBody.appendChild(tr);
      }
      if (!closed && state.points.length > 0) {
        const last = state.points[state.points.length - 1];
        const tr = document.createElement('tr');
        tr.innerHTML = `<td><strong>${last.id}</strong></td><td>-</td><td>FIN</td><td>-</td><td>${last.n.toFixed(3)}</td><td>${last.e.toFixed(3)}</td>`;
        fieldBody.appendChild(tr);
      }
    }

    // Cuadros de Datos de Campo individuales de cada Lote
    const lotContainer = $('lotTablesContainer');
    if (lotContainer) {
      lotContainer.innerHTML = '';
      if (hasLots) {
        state.lotDivision.lots.forEach((lot, idx) => {
          const legs = lot.legs || C.polygonMetrics(lot.points, true).legs;
          const block = document.createElement('div');
          block.className = 'lot-table-block';
          const rowsHtml = legs.map(leg => `
            <tr>
              <td><strong>${leg.fromId}</strong></td>
              <td>${leg.toId}</td>
              <td>${leg.bearing}</td>
              <td>${leg.dist.toFixed(3)}</td>
              <td>${leg.from.n.toFixed(3)}</td>
              <td>${leg.from.e.toFixed(3)}</td>
            </tr>
          `).join('');
          block.innerHTML = `
            <div class="lot-table-head lot-head-amber">
              <span>${lot.name} (Datos de Campo)</span>
              <button type="button" class="chip-btn" data-copy-lot="${idx}" title="Copiar cuadro de ${lot.name}">📋 Copiar</button>
            </div>
            <table class="data-table">
              <thead>
                <tr>
                  <th>Est.</th>
                  <th>P.V.</th>
                  <th>Rumbo</th>
                  <th>Dist (m)</th>
                  <th>Norte (Y)</th>
                  <th>Este (X)</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
            <div class="lot-table-foot">
              <span>Área: ${lot.areaM2.toFixed(2)} m² (${lot.areaHa.toFixed(4)} ha)</span>
              <span>Perím: ${lot.perimeter.toFixed(3)} m</span>
            </div>
          `;
          lotContainer.appendChild(block);
        });

        lotContainer.querySelectorAll('[data-copy-lot]').forEach(btn => {
          btn.addEventListener('click', async () => {
            const lot = state.lotDivision.lots[Number(btn.dataset.copyLot)];
            if (!lot) return;
            const tsv = IO.fieldTableToTSV(lot.points, true, null);
            try {
              await navigator.clipboard.writeText(`${lot.name.toUpperCase()}\r\n${tsv}`);
              showToast(`Cuadro de ${lot.name} copiado para Excel`);
            } catch {
              IO.downloadFile(`${state.projectName}_${lot.name.replace(/\s+/g, '_')}.tsv`, tsv, 'text/tab-separated-values');
              showToast(`Cuadro de ${lot.name} descargado`);
            }
          });
        });
      }
    }

    // 2. Lista de Puntos
    const ptsBody = $('pointsTableBody');
    ptsBody.innerHTML = '';
    if (state.points.length === 0) {
      ptsBody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:14px;">Sin puntos cargados</td></tr>`;
    } else {
      state.points.forEach((p, idx) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td><strong>${p.id}</strong></td>
          <td>${p.e.toFixed(3)}</td>
          <td>${p.n.toFixed(3)}</td>
          <td>${(Number(p.z) || 0).toFixed(2)}</td>
          <td>
            <button class="tbl-act-btn" data-zoom="${idx}" title="Centrar en mapa">🎯</button>
            <button class="tbl-act-btn del" data-del="${idx}" title="Eliminar punto">✕</button>
          </td>
        `;
        ptsBody.appendChild(tr);
      });
    }
  }

  // ==================== POLIGONAL DE EJEMPLO (DAVID, CHIRIQUÍ, UTM 17N) ====================
  function loadPanamaDemo() {
    // Parcela realista en David, Chiriquí, Panamá (UTM WGS84 Zona 17N, ~8.433° N, 82.433° W)
    state.crsMode = 'utm';
    state.utmZone = 17;
    state.utmHemi = 'N';
    state.crsLabel = 'UTM WGS84 ZONA 17N (CHIRIQUI, PANAMA)';
    $('crsSelect').value = 'utm17N';
    $('hudCrsBadge').textContent = 'UTM WGS84 · 17N';
    $('projectNameInput').value = 'Finca_Chiriqui_17N';
    state.projectName = 'Finca_Chiriqui_17N';

    const p1 = { id: '1', e: 342527.835, n: 932597.318, z: 0.00, desc: 'MOJON 1' };
    const p2 = { id: '2', e: 342604.985, n: 932534.131, z: 0.00, desc: 'MOJON 2' };
    const p3 = { id: '3', e: 342643.398, n: 932579.153, z: 0.00, desc: 'MOJON 3' };
    const p4 = { id: '4', e: 342564.762, n: 932639.872, z: 0.00, desc: 'MOJON 4' };

    state.points = [p1, p2, p3, p4];
    state.closed = true;
    state.curves = [];
    state.auxLines = [];
    state.lotDivision = null;
    state.closureInfo = null;
    $('chkClosedPoly').checked = true;

    $('initId').value = p1.id;
    $('initE').value = p1.e.toFixed(3);
    $('initN').value = p1.n.toFixed(3);
    $('initZ').value = p1.z.toFixed(2);
    $('initDesc').value = p1.desc;

    mapEngine.setCRS('utm', 17, 'N');
    refreshAll(true);
    showToast('Poligonal de ejemplo cargada en David, Chiriquí (UTM Zona 17N)');
  }

  // ==================== MODO CAPTURA / DIBUJO / EDICIÓN EN MAPA ====================
  function setEditMode(enabled) {
    state.editMode = Boolean(enabled);
    if (state.editMode && mapEngine.pickMode) {
      mapEngine.setPickMode(null);
      $('btnPickInitial').classList.remove('active');
      $('btnMapAddPoint').classList.remove('active');
      $('btnStartDrawPoly').classList.remove('active');
    }
    mapEngine.setEditMode(state.editMode);
    $('btnToggleEditMode').classList.toggle('active', state.editMode);
    $('btnMapEditVertices').classList.toggle('active', state.editMode);

    const banner = $('pickBanner');
    const finishBtn = $('btnFinishDraw');
    if (state.editMode) {
      finishBtn.classList.add('hidden');
      $('pickBannerText').textContent = 'Modo Edición activo — Arrastra cualquier vértice (1, 2...) sobre el mapa para moverlo';
      banner.classList.remove('hidden');
      showToast('Modo edición activado: arrastra cualquier vértice para moverlo');
    } else if (!mapEngine.pickMode) {
      banner.classList.add('hidden');
    }
  }

  function setMapPickMode(mode) {
    if (mode && state.editMode) {
      state.editMode = false;
      mapEngine.setEditMode(false);
      $('btnToggleEditMode').classList.remove('active');
      $('btnMapEditVertices').classList.remove('active');
    }
    mapEngine.setPickMode(mode);
    const banner = $('pickBanner');
    const finishBtn = $('btnFinishDraw');
    $('btnPickInitial').classList.toggle('active', mode === 'initial');
    $('btnMapAddPoint').classList.toggle('active', mode === 'addPoint');
    $('btnStartDrawPoly').classList.toggle('active', mode === 'drawPoly');
    finishBtn.classList.toggle('hidden', mode !== 'drawPoly');

    if (mode === 'initial') {
      $('pickBannerText').textContent = 'Haz clic en el mapa para fijar la Coordenada Inicial';
      banner.classList.remove('hidden');
    } else if (mode === 'addPoint') {
      $('pickBannerText').textContent = 'Modo clic activo: haz clic en el mapa para agregar puntos';
      banner.classList.remove('hidden');
    } else if (mode === 'drawPoly') {
      $('pickBannerText').textContent = `Dibujando polígono (${state.points.length} pts) — Clic en vértices, doble clic o Terminar`;
      banner.classList.remove('hidden');
    } else if (mode === 'moveDest') {
      $('pickBannerText').textContent = 'Haz clic en el mapa para elegir la nueva ubicación del vértice base';
      banner.classList.remove('hidden');
    } else if (mode === 'tie1' || mode === 'tie2') {
      $('pickBannerText').textContent = `Haz clic sobre una intersección de calles cercana para el Amarre Vial ${mode === 'tie1' ? '1' : '2'}`;
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }

  function finishDrawPolygon() {
    setMapPickMode(null);
    if (state.points.length >= 3) {
      state.closed = true;
      $('chkClosedPoly').checked = true;
      refreshAll(true);
      showToast(`Polígono cerrado con ${state.points.length} vértices — Cuadro de datos listo`);
    } else if (state.points.length > 0) {
      refreshAll(true);
      showToast(`Trazo finalizado con ${state.points.length} punto(s)`);
    }
  }

  // ==================== INICIALIZACIÓN DE EVENTOS ====================
  function bindEvents() {
    // 1. Navegación de pestañas principales
    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        $(`tab-${btn.dataset.tab}`).classList.add('active');
      });
    });

    // Sidebar móvil
    $('btnToggleSidebar').addEventListener('click', () => {
      $('sidebar').classList.toggle('collapsed');
      setTimeout(() => mapEngine.invalidateSize(), 260);
    });

    // Nombre del proyecto
    $('projectNameInput').addEventListener('input', (e) => {
      state.projectName = e.target.value.trim() || 'Levantamiento';
    });

    // Selector CRS (UTM 17N / 18N / Local)
    $('crsSelect').addEventListener('change', (e) => {
      const val = e.target.value;
      if (val === 'utm17N') {
        state.crsMode = 'utm'; state.utmZone = 17; state.utmHemi = 'N';
        state.crsLabel = 'UTM WGS84 ZONA 17N (PANAMA)';
        $('hudCrsBadge').textContent = 'UTM WGS84 · 17N';
        $('hudLatLonWrap').classList.remove('hidden');
      } else if (val === 'utm18N') {
        state.crsMode = 'utm'; state.utmZone = 18; state.utmHemi = 'N';
        state.crsLabel = 'UTM WGS84 ZONA 18N (PANAMA ESTE)';
        $('hudCrsBadge').textContent = 'UTM WGS84 · 18N';
        $('hudLatLonWrap').classList.remove('hidden');
      } else {
        state.crsMode = 'local';
        state.crsLabel = 'COORDENADAS LOCALES (PLANO CAD)';
        $('hudCrsBadge').textContent = 'SISTEMA LOCAL · CAD';
        $('hudLatLonWrap').classList.add('hidden');
      }
      mapEngine.setCRS(state.crsMode, state.utmZone, state.utmHemi);
      showToast(`Sistema cambiado a: ${state.crsLabel}`);
    });

    // Idioma ES / EN
    $('btnLangToggle').addEventListener('click', () => {
      if (!global.TopoI18n) return;
      const lang = global.TopoI18n.toggleLanguage();
      if (global.TopoCalculators && global.TopoCalculators.refreshGpsLanguage) {
        global.TopoCalculators.refreshGpsLanguage();
      }
      showToast(lang === 'en' ? 'Language switched to English' : 'Idioma cambiado a Español');
    });

    // Tema Claro / Oscuro
    $('btnThemeToggle').addEventListener('click', () => {
      const root = document.documentElement;
      const next = root.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      root.setAttribute('data-theme', next);
      mapEngine.render({ points: state.points, closed: state.closed, curves: state.curves, auxLines: state.auxLines });
      showToast(next === 'light' ? 'Modo Claro activado (ideal para campo)' : 'Modo Oscuro CAD activado');
    });

    // Botones Topbar
    $('btnLoadDemo').addEventListener('click', loadPanamaDemo);
    $('btnStartDrawPoly').addEventListener('click', () => {
      if (mapEngine.pickMode === 'drawPoly') {
        finishDrawPolygon();
        return;
      }
      state.points = [];
      state.curves = [];
      state.auxLines = [];
      state.lotDivision = null;
      state.closureInfo = null;
      state.closed = false;
      $('chkClosedPoly').checked = false;
      refreshAll(false);
      setMapPickMode('drawPoly');
      showToast('Haz clic sobre el mapa satelital para dibujar cada vértice del polígono');
    });
    $('btnFinishDraw').addEventListener('click', finishDrawPolygon);
    $('btnToggleEditMode').addEventListener('click', () => setEditMode(!state.editMode));
    $('btnMapEditVertices').addEventListener('click', () => setEditMode(!state.editMode));

    $('btnClearAll').addEventListener('click', () => {
      state.points = [];
      state.curves = [];
      state.auxLines = [];
      state.lotDivision = null;
      state.closureInfo = null;
      $('bowditchResult').classList.add('hidden');
      refreshAll(false);
      showToast('Proyecto limpiado');
    });

    // Basemap Switcher
    document.querySelectorAll('.bm-btn[data-bm]').forEach(btn => {
      btn.addEventListener('click', () => {
        const bm = btn.dataset.bm;
        if (!bm) return;
        if (state.crsMode === 'local' && bm !== 'cad') {
          showToast('En Sistema Local solo se usa Plano CAD. Cambia a UTM 17N/18N para ver Satelital o StreetMap.');
          return;
        }
        document.querySelectorAll('.bm-btn[data-bm]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        mapEngine.setBasemap(bm);
      });
    });

    // Herramientas flotantes del mapa
    $('btnZoomIn').addEventListener('click', () => mapEngine.zoomIn());
    $('btnZoomOut').addEventListener('click', () => mapEngine.zoomOut());
    $('btnFitBounds').addEventListener('click', () => mapEngine.fitBounds());
    $('btnToggleLabels').addEventListener('click', (e) => {
      state.labelsVisible = !state.labelsVisible;
      e.currentTarget.classList.toggle('active', state.labelsVisible);
      mapEngine.setLabelsVisible(state.labelsVisible);
    });
    $('btnMapAddPoint').addEventListener('click', () => {
      setMapPickMode(mapEngine.pickMode === 'addPoint' ? null : 'addPoint');
    });
    $('btnPickInitial').addEventListener('click', () => {
      setMapPickMode(mapEngine.pickMode === 'initial' ? null : 'initial');
    });
    $('btnCancelPick').addEventListener('click', () => {
      if (state.editMode) setEditMode(false);
      setMapPickMode(null);
    });

    global.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (state.editMode) setEditMode(false);
        if (mapEngine && mapEngine.pickMode) setMapPickMode(null);
      }
    });

    // ==================== TAB 1: POLIGONAL ====================
    $('btnSetInitial').addEventListener('click', () => {
      const id = $('initId').value.trim() || '1';
      const e = parseFloat($('initE').value);
      const n = parseFloat($('initN').value);
      const z = parseFloat($('initZ').value) || 0;
      const desc = $('initDesc').value.trim();
      if (!Number.isFinite(e) || !Number.isFinite(n)) {
        showToast('Ingresa coordenadas Este (X) y Norte (Y) válidas.');
        return;
      }

      // Auto-detectar si parecen locales cuando está en UTM
      if (state.crsMode === 'utm' && !Geo.isPlausibleUtm(e, n)) {
        state.crsMode = 'local';
        state.crsLabel = 'COORDENADAS LOCALES (PLANO CAD)';
        $('crsSelect').value = 'local';
        $('hudCrsBadge').textContent = 'SISTEMA LOCAL · CAD';
        mapEngine.setCRS('local');
        showToast('Coordenadas locales detectadas: cambiado automáticamente a Plano CAD.');
      }

      if (state.points.length === 0) {
        addPoint({ id, e, n, z, desc }, true);
      } else {
        state.points[0] = { id, e, n, z, desc };
        refreshAll(true);
      }
      showToast(`Punto inicial ${id} establecido en E:${e.toFixed(3)}, N:${n.toFixed(3)}`);
    });

    // Selector de modo de tramo (Rumbo / Azimut / Coordenadas)
    $('traverseModeToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      state.traverseMode = btn.dataset.mode;
      $('traverseModeToggle').querySelectorAll('.seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      $('travBearingBox').classList.toggle('hidden', state.traverseMode !== 'bearing');
      $('travAzimuthBox').classList.toggle('hidden', state.traverseMode !== 'azimuth');
      $('travDistBox').classList.toggle('hidden', state.traverseMode === 'coords');
      $('travDirectCoordsBox').classList.toggle('hidden', state.traverseMode !== 'coords');
    });

    // Sincronizar campo rápido de rumbo con los campos estructurados
    $('travQuickDir').addEventListener('change', (e) => {
      const parsed = C.parseDirectionString(e.target.value);
      if (!parsed) return;
      const b = C.azimuthToBearing(parsed.azimuth, 1);
      $('travNS').value = b.ns;
      $('travEW').value = b.ew;
      $('travDeg').value = b.dms.d;
      $('travMin').value = b.dms.m;
      $('travSec').value = b.dms.s;
    });

    // Submit de nuevo tramo / punto
    $('traverseForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const newId = $('travNextId').value.trim() || nextAutoPointId();

      if (state.traverseMode === 'coords') {
        const ex = parseFloat($('travDirectE').value);
        const ny = parseFloat($('travDirectN').value);
        const cz = parseFloat($('travDirectZ').value) || 0;
        const desc = $('travDirectDesc').value.trim();
        if (!Number.isFinite(ex) || !Number.isFinite(ny)) {
          showToast('Ingresa Este (X) y Norte (Y) válidos.');
          return;
        }
        addPoint({ id: newId, e: ex, n: ny, z: cz, desc }, true);
        showToast(`Punto ${newId} agregado por coordenadas.`);
        return;
      }

      // Si no hay punto inicial aún, creamos automáticamente el punto inicial primero
      if (state.points.length === 0) {
        const ie = parseFloat($('initE').value);
        const ino = parseFloat($('initN').value);
        if (!Number.isFinite(ie) || !Number.isFinite(ino)) {
          showToast('Primero establece una coordenada inicial válida.');
          return;
        }
        state.points.push({
          id: $('initId').value.trim() || '1',
          e: ie,
          n: ino,
          z: parseFloat($('initZ').value) || 0,
          desc: $('initDesc').value.trim()
        });
      }

      const baseIdx = $('travFromSelect').value !== '' ? parseInt($('travFromSelect').value, 10) : state.points.length - 1;
      const fromPt = state.points[baseIdx] || state.points[state.points.length - 1];
      const dist = parseFloat($('travDist').value);
      const dz = parseFloat($('travDz').value) || 0;
      const desc = $('travDesc').value.trim();

      if (!Number.isFinite(dist) || dist <= 0) {
        showToast('Ingresa una distancia horizontal mayor a 0.');
        return;
      }

      let azDeg;
      if (state.traverseMode === 'bearing') {
        const quick = $('travQuickDir').value.trim();
        if (quick) {
          const parsed = C.parseDirectionString(quick);
          if (!parsed) {
            showToast('Formato de rumbo rápido inválido. Ej: N 45 30 15 E');
            return;
          }
          azDeg = parsed.azimuth;
          $('travQuickDir').value = '';
        } else {
          const ns = $('travNS').value;
          const ew = $('travEW').value;
          const deg = C.dmsToDeg($('travDeg').value, $('travMin').value, $('travSec').value);
          if (deg < 0 || deg > 90) {
            showToast('El ángulo de rumbo debe estar entre 0° y 90°.');
            return;
          }
          azDeg = C.bearingToAzimuth(ns, ew, deg);
        }
      } else {
        azDeg = C.normAzimuth(C.dmsToDeg($('travAzDeg').value, $('travAzMin').value, $('travAzSec').value));
      }

      const res = C.direct(fromPt, azDeg, dist, dz);
      addPoint({ id: newId, e: res.e, n: res.n, z: res.z, desc }, true);
      showToast(`${fromPt.id} → ${newId}: ${res.bearing} · ${dist.toFixed(2)} m`);
    });

    $('btnUndoPoint').addEventListener('click', () => {
      if (state.points.length === 0) return;
      const removed = state.points.pop();
      refreshAll(false);
      showToast(`Punto ${removed.id} eliminado`);
    });

    $('chkClosedPoly').addEventListener('change', (e) => {
      state.closed = e.target.checked;
      refreshAll(false);
    });

    // Ajuste Bowditch
    $('btnBowditch').addEventListener('click', () => {
      const box = $('bowditchResult');
      if (state.points.length < 4) {
        box.className = 'result-box error mt-xs';
        box.innerHTML = 'Para ajustar por Bowditch necesitas una poligonal que vuelva al punto inicial (al menos 4 puntos: P1 → P2 → P3 → P1\').';
        box.classList.remove('hidden');
        return;
      }
      const adj = C.bowditchAdjust(state.points, state.points[0]);
      if (!adj.ok) {
        box.className = 'result-box error mt-xs';
        box.textContent = adj.error;
        box.classList.remove('hidden');
        return;
      }

      state.closureInfo = adj;
      box.className = 'result-box mt-xs';
      box.innerHTML = `
        <div class="result-kv"><span>Error ΔE / ΔN:</span><code>${adj.errE.toFixed(4)} / ${adj.errN.toFixed(4)} m</code></div>
        <div class="result-kv"><span>Error Lineal:</span><code>${adj.errLinear.toFixed(4)} m</code></div>
        <div class="result-kv"><span>Precisión:</span><code>${adj.precisionText}</code></div>
        <button id="btnApplyBowditch" class="btn btn-primary btn-full mt-xs">Aplicar Compensación y Cerrar</button>
      `;
      box.classList.remove('hidden');

      $('btnApplyBowditch').addEventListener('click', () => {
        // Reemplaza por vértices compensados y quita el vértice final repetido que ya cerró exactamente sobre P1
        state.points = adj.adjusted.slice(0, -1);
        state.closed = true;
        $('chkClosedPoly').checked = true;
        refreshAll(true);
        showToast(`Poligonal compensada por Bowditch (${adj.precisionText})`);
      });
    });

    // ==================== TAB 2: FUNCIONES COGO ====================
    $('cogoToolSelect').addEventListener('change', (e) => {
      document.querySelectorAll('.cogo-panel').forEach(p => p.classList.add('hidden'));
      $(`cogo-${e.target.value}`).classList.remove('hidden');
    });

    // 1. Inverso
    const runInverse = (drawAux = false) => {
      const a = getPointByIndex($('invPtA').value);
      const b = getPointByIndex($('invPtB').value);
      const box = $('resInverse');
      if (!a || !b) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'Selecciona dos puntos válidos.';
        box.classList.remove('hidden');
        return;
      }
      const inv = C.inverse(a, b);
      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Rumbo (${a.id} → ${b.id}):</span><code>${inv.bearing}</code></div>
        <div class="result-kv"><span>Azimut:</span><code>${inv.azimuthText}</code></div>
        <div class="result-kv"><span>Distancia Horizontal:</span><code>${inv.dist.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Distancia Inclinada:</span><code>${inv.slopeDist.toFixed(3)} m</code></div>
        <div class="result-kv"><span>ΔE / ΔN / ΔZ:</span><code>${inv.dE.toFixed(3)} / ${inv.dN.toFixed(3)} / ${inv.dZ.toFixed(3)}</code></div>
        <div class="result-kv"><span>Pendiente:</span><code>${inv.slopePct.toFixed(2)} % (${inv.vertAngleDeg.toFixed(2)}°)</code></div>
      `;
      box.classList.remove('hidden');
      if (drawAux) {
        state.auxLines.push({ from: a, to: b, color: '#f59e0b' });
        refreshAll(false);
        showToast(`Línea auxiliar ${a.id} → ${b.id} trazada`);
      }
    };
    $('btnCalcInverse').addEventListener('click', () => runInverse(false));
    $('btnDrawInverse').addEventListener('click', () => runInverse(true));

    // 2. Directo / Radiación
    $('btnCalcDirect').addEventListener('click', () => {
      const base = getPointByIndex($('dirPtBase').value);
      const parsed = C.parseDirectionString($('dirAngle').value);
      const dist = parseFloat($('dirDist').value);
      const dz = parseFloat($('dirDz').value) || 0;
      const box = $('resDirect');
      if (!base || !parsed || !Number.isFinite(dist) || dist <= 0) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'Verifica estación base, rumbo/azimut válido y distancia > 0.';
        box.classList.remove('hidden');
        return;
      }
      const res = C.direct(base, parsed.azimuth, dist, dz);
      const id = $('dirNewId').value.trim() || `R${state.points.length + 1}`;
      state.auxLines.push({ from: base, to: res, color: '#38bdf8' });
      addPoint({ id, e: res.e, n: res.n, z: res.z, desc: $('dirDesc').value.trim() }, true);
      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Punto creado:</span><code>${id}</code></div>
        <div class="result-kv"><span>Este (X):</span><code>${res.e.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Norte (Y):</span><code>${res.n.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Rumbo / Azimut:</span><code>${res.bearing}</code></div>
      `;
      box.classList.remove('hidden');
    });

    // 3. Intersección Rumbo - Rumbo
    $('btnCalcBB').addEventListener('click', () => {
      const p1 = getPointByIndex($('bbPt1').value);
      const p2 = getPointByIndex($('bbPt2').value);
      const d1 = C.parseDirectionString($('bbDir1').value);
      const d2 = C.parseDirectionString($('bbDir2').value);
      const box = $('resBB');
      if (!p1 || !p2 || !d1 || !d2) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'Verifica los dos puntos y sus rumbos/azimuts.';
        box.classList.remove('hidden');
        return;
      }
      const res = C.intersectBearingBearing(p1, d1.azimuth, p2, d2.azimuth);
      if (!res.ok) {
        box.className = 'result-box error mt-sm';
        box.textContent = res.error;
        box.classList.remove('hidden');
        return;
      }
      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Este (X):</span><code>${res.point.e.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Norte (Y):</span><code>${res.point.n.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Dist. desde ${p1.id}:</span><code>${res.distFrom1.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Dist. desde ${p2.id}:</span><code>${res.distFrom2.toFixed(3)} m</code></div>
        ${res.warning ? `<div style="color:var(--amber);margin-top:4px;">⚠ ${res.warning}</div>` : ''}
        <button id="btnAddBBPt" class="btn btn-primary btn-full mt-xs">+ Agregar Intersección al Dibujo</button>
      `;
      box.classList.remove('hidden');
      $('btnAddBBPt').addEventListener('click', () => {
        state.auxLines.push({ from: p1, to: res.point, color: '#f59e0b' });
        state.auxLines.push({ from: p2, to: res.point, color: '#f59e0b' });
        addPoint({ id: `INT_${state.points.length + 1}`, ...res.point, desc: 'INT R-R' }, true);
        showToast('Punto de intersección Rumbo–Rumbo agregado');
      });
    });

    // 4. Intersección Distancia - Distancia
    $('btnCalcDD').addEventListener('click', () => {
      const p1 = getPointByIndex($('ddPt1').value);
      const p2 = getPointByIndex($('ddPt2').value);
      const r1 = parseFloat($('ddR1').value);
      const r2 = parseFloat($('ddR2').value);
      const box = $('resDD');
      if (!p1 || !p2 || !Number.isFinite(r1) || !Number.isFinite(r2)) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'Verifica puntos base y radios válidos.';
        box.classList.remove('hidden');
        return;
      }
      const res = C.intersectDistDist(p1, r1, p2, r2);
      if (!res.ok) {
        box.className = 'result-box error mt-sm';
        box.textContent = res.error;
        box.classList.remove('hidden');
        return;
      }
      box.className = 'result-box mt-sm';
      box.innerHTML = res.solutions.map((sol, idx) => `
        <div style="margin-bottom:8px;">
          <strong>${sol.label}</strong>
          <div class="result-kv"><span>E / N:</span><code>${sol.e.toFixed(3)}, ${sol.n.toFixed(3)}</code></div>
          <button class="btn btn-secondary btn-full mt-xs" data-dd-sol="${idx}">+ Agregar Solución ${idx + 1}</button>
        </div>
      `).join('');
      box.classList.remove('hidden');
      box.querySelectorAll('[data-dd-sol]').forEach(b => {
        b.addEventListener('click', () => {
          const sol = res.solutions[Number(b.dataset.ddSol)];
          state.auxLines.push({ from: p1, to: sol, color: '#f59e0b' });
          state.auxLines.push({ from: p2, to: sol, color: '#f59e0b' });
          addPoint({ id: `TRIL_${state.points.length + 1}`, ...sol, desc: 'TRILATERACION' }, true);
          showToast('Solución de trilateración agregada');
        });
      });
    });

    // 5. Intersección Rumbo - Distancia
    $('btnCalcBD').addEventListener('click', () => {
      const p1 = getPointByIndex($('bdPt1').value);
      const p2 = getPointByIndex($('bdPt2').value);
      const d1 = C.parseDirectionString($('bdDir1').value);
      const r2 = parseFloat($('bdR2').value);
      const box = $('resBD');
      if (!p1 || !p2 || !d1 || !Number.isFinite(r2)) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'Verifica puntos, dirección y distancia.';
        box.classList.remove('hidden');
        return;
      }
      const res = C.intersectBearingDist(p1, d1.azimuth, p2, r2);
      if (!res.ok) {
        box.className = 'result-box error mt-sm';
        box.textContent = res.error;
        box.classList.remove('hidden');
        return;
      }
      box.className = 'result-box mt-sm';
      box.innerHTML = res.solutions.map((sol, idx) => `
        <div style="margin-bottom:8px;">
          <strong>${sol.label}</strong>
          <div class="result-kv"><span>E / N:</span><code>${sol.e.toFixed(3)}, ${sol.n.toFixed(3)}</code></div>
          <button class="btn btn-secondary btn-full mt-xs" data-bd-sol="${idx}">+ Agregar Solución ${idx + 1}</button>
        </div>
      `).join('');
      box.classList.remove('hidden');
      box.querySelectorAll('[data-bd-sol]').forEach(b => {
        b.addEventListener('click', () => {
          const sol = res.solutions[Number(b.dataset.bdSol)];
          state.auxLines.push({ from: p1, to: sol, color: '#f59e0b' });
          state.auxLines.push({ from: p2, to: sol, color: '#f59e0b' });
          addPoint({ id: `IBD_${state.points.length + 1}`, ...sol, desc: 'INT R-D' }, true);
          showToast('Intersección Rumbo–Distancia agregada');
        });
      });
    });

    // 6. Estación y Offset
    $('btnCalcOffsetPt').addEventListener('click', () => {
      const a = getPointByIndex($('offPtA').value);
      const b = getPointByIndex($('offPtB').value);
      const st = parseFloat($('offStation').value);
      const off = parseFloat($('offDist').value) || 0;
      const box = $('resOffset');
      if (!a || !b || !Number.isFinite(st)) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'Verifica línea base y estación.';
        box.classList.remove('hidden');
        return;
      }
      const res = C.stationOffsetPoint(a, b, st, off);
      if (!res.ok) {
        box.className = 'result-box error mt-sm';
        box.textContent = res.error;
        box.classList.remove('hidden');
        return;
      }
      state.auxLines.push({ from: a, to: b, color: '#38bdf8' });
      addPoint({ id: `OFF_${state.points.length + 1}`, ...res.point, desc: `ST ${st.toFixed(1)} OFF ${off.toFixed(1)}` }, true);
      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Este (X):</span><code>${res.point.e.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Norte (Y):</span><code>${res.point.n.toFixed(3)} m</code></div>
      `;
      box.classList.remove('hidden');
    });

    $('btnProjPoint').addEventListener('click', () => {
      const a = getPointByIndex($('offPtA').value);
      const b = getPointByIndex($('offPtB').value);
      const p = getPointByIndex($('offPtP').value);
      const box = $('resOffset');
      if (!a || !b || !p) return;
      const res = C.projectPointToLine(a, b, p);
      if (!res.ok) {
        box.className = 'result-box error mt-sm';
        box.textContent = res.error;
        box.classList.remove('hidden');
        return;
      }
      state.auxLines.push({ from: p, to: res.foot, color: '#f59e0b' });
      refreshAll(false);
      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Estación (Abscisa):</span><code>${res.station.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Offset:</span><code>${res.offset.toFixed(3)} m (${res.offset >= 0 ? 'Derecha' : 'Izquierda'})</code></div>
        <div class="result-kv"><span>Pie Perpendicular:</span><code>E ${res.foot.e.toFixed(3)}, N ${res.foot.n.toFixed(3)}</code></div>
      `;
      box.classList.remove('hidden');
    });

    // 7. Subdividir Línea
    $('btnSubdivide').addEventListener('click', () => {
      const a = getPointByIndex($('subPtA').value);
      const b = getPointByIndex($('subPtB').value);
      const nSeg = parseInt($('subCount').value, 10) || 2;
      const box = $('resSubdivide');
      if (!a || !b || nSeg < 2) return;
      const pts = C.subdivideLine(a, b, nSeg);
      pts.forEach((pt, idx) => {
        state.points.push({ id: `SUB_${idx + 1}`, ...pt, desc: `DIV ${a.id}-${b.id}` });
      });
      refreshAll(true);
      box.className = 'result-box mt-sm';
      box.textContent = `Se agregaron ${pts.length} puntos intermedios equidistantes entre ${a.id} y ${b.id}.`;
      box.classList.remove('hidden');
    });

    // 8. Curva Horizontal Simple
    $('btnCalcCurve').addEventListener('click', () => {
      const pi = getPointByIndex($('curvPtPI').value);
      const azIn = C.parseDirectionString($('curvAzIn').value);
      const azOut = C.parseDirectionString($('curvAzOut').value);
      const radius = parseFloat($('curvRadius').value);
      const step = parseFloat($('curvStep').value) || 5;
      const box = $('resCurve');
      if (!pi || !azIn || !azOut || !Number.isFinite(radius)) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'Verifica el punto PI, rumbos de entrada/salida y radio.';
        box.classList.remove('hidden');
        return;
      }
      const res = C.simpleHorizontalCurve(pi, azIn.azimuth, azOut.azimuth, radius, step);
      if (!res.ok) {
        box.className = 'result-box error mt-sm';
        box.textContent = res.error;
        box.classList.remove('hidden');
        return;
      }
      state.curves.push(res);
      refreshAll(true);
      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Deflexión Δ:</span><code>${C.formatDms(res.absDelta)} ${res.direction}</code></div>
        <div class="result-kv"><span>Tangente (T):</span><code>${res.T.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Long. Curva (Lc):</span><code>${res.Lc.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Cuerda Larga (C):</span><code>${res.C.toFixed(3)} m</code></div>
        <div class="result-kv"><span>Externa (E) / Med (M):</span><code>${res.E.toFixed(3)} / ${res.M.toFixed(3)} m</code></div>
        <div class="result-kv"><span>PC:</span><code>E ${res.pc.e.toFixed(2)}, N ${res.pc.n.toFixed(2)}</code></div>
        <div class="result-kv"><span>PT:</span><code>E ${res.pt.e.toFixed(2)}, N ${res.pt.n.toFixed(2)}</code></div>
        <button id="btnAddCurvePts" class="btn btn-secondary btn-full mt-xs">+ Añadir PC, PT y replanteo a puntos</button>
      `;
      box.classList.remove('hidden');
      $('btnAddCurvePts').addEventListener('click', () => {
        res.arcPoints.forEach((ap) => {
          state.points.push({ id: ap.label, e: ap.e, n: ap.n, z: ap.z, desc: `CURVA R=${radius}` });
        });
        refreshAll(true);
        showToast(`Se agregaron ${res.arcPoints.length} puntos de replanteo de curva`);
      });
    });

    $('btnClearCurves').addEventListener('click', () => {
      state.curves = [];
      refreshAll(false);
      showToast('Curvas limpiadas');
    });

    // 9. Girar Polígono / Puntos
    const executeRotate = (signedAngleDeg) => {
      const pivot = getPointByIndex($('rotPivotSelect').value);
      const box = $('resRotate');
      if (!pivot || state.points.length < 2 || !Number.isFinite(signedAngleDeg)) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'Se necesitan al menos 2 puntos y un vértice pivote válido.';
        box.classList.remove('hidden');
        return;
      }
      state.points = C.rotatePoints(state.points, pivot, signedAngleDeg);
      state.lotDivision = null;
      refreshAll(false);
      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Pivote:</span><code>${pivot.id}</code></div>
        <div class="result-kv"><span>Giro aplicado:</span><code>${signedAngleDeg > 0 ? '+' : ''}${signedAngleDeg.toFixed(2)}° (${signedAngleDeg >= 0 ? 'Horario' : 'Antihorario'})</code></div>
      `;
      box.classList.remove('hidden');
      showToast(`Polígono girado ${signedAngleDeg > 0 ? '+' : ''}${signedAngleDeg.toFixed(2)}° desde ${pivot.id}`);
    };

    $('btnApplyRotate').addEventListener('click', () => {
      const mag = parseFloat($('rotAngleDeg').value);
      const dir = parseFloat($('rotDir').value) || 1;
      if (!Number.isFinite(mag)) return;
      executeRotate(mag * dir);
    });

    document.querySelectorAll('[data-rot]').forEach(btn => {
      btn.addEventListener('click', () => executeRotate(parseFloat(btn.dataset.rot)));
    });

    // 10. Mover / Trasladar Todos los Puntos
    $('btnMoveDelta').addEventListener('click', () => {
      const de = parseFloat($('moveDe').value) || 0;
      const dn = parseFloat($('moveDn').value) || 0;
      const dz = parseFloat($('moveDz').value) || 0;
      const box = $('resMove');
      if (state.points.length === 0) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'No hay puntos para mover.';
        box.classList.remove('hidden');
        return;
      }
      state.points = C.translatePoints(state.points, de, dn, dz);
      state.lotDivision = null;
      refreshAll(true);
      box.className = 'result-box mt-sm';
      box.innerHTML = `<div class="result-kv"><span>Desplazamiento aplicado:</span><code>ΔE ${de.toFixed(3)}, ΔN ${dn.toFixed(3)}, ΔZ ${dz.toFixed(2)}</code></div>`;
      box.classList.remove('hidden');
      showToast(`Se movieron ${state.points.length} puntos`);
    });

    $('btnPickMoveDest').addEventListener('click', () => {
      setMapPickMode(mapEngine.pickMode === 'moveDest' ? null : 'moveDest');
    });

    $('btnMoveToCoord').addEventListener('click', () => {
      const base = getPointByIndex($('moveBasePt').value);
      const destE = parseFloat($('moveDestE').value);
      const destN = parseFloat($('moveDestN').value);
      const box = $('resMove');
      if (!base || !Number.isFinite(destE) || !Number.isFinite(destN)) {
        box.className = 'result-box error mt-sm';
        box.textContent = 'Selecciona un vértice base y coordenadas destino válidas.';
        box.classList.remove('hidden');
        return;
      }
      const de = destE - base.e;
      const dn = destN - base.n;
      state.points = C.translatePoints(state.points, de, dn, 0);
      state.lotDivision = null;
      refreshAll(true);
      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Vértice movido:</span><code>${base.id} → (${destE.toFixed(3)}, ${destN.toFixed(3)})</code></div>
        <div class="result-kv"><span>Desplazamiento:</span><code>ΔE ${de.toFixed(3)} m, ΔN ${dn.toFixed(3)} m</code></div>
      `;
      box.classList.remove('hidden');
      showToast(`Todos los puntos trasladados con base en ${base.id}`);
    });

    // 11. Dividir Polígono en Lotes Iguales
    $('lotsDirMode').addEventListener('change', (e) => {
      const v = e.target.value;
      $('lotsSideWrap').classList.toggle('hidden', v !== 'side');
      $('lotsCustomWrap').classList.toggle('hidden', v !== 'custom');
    });

    document.querySelectorAll('[data-lots]').forEach(btn => {
      btn.addEventListener('click', () => {
        $('lotsCount').value = btn.dataset.lots;
        $('btnCalcLots').click();
      });
    });

    $('btnCalcLots').addEventListener('click', () => {
      const box = $('resLots');
      const nLots = parseInt($('lotsCount').value, 10) || 2;
      const mode = $('lotsDirMode').value;
      let cutAz = 0;

      if (mode === 'side') {
        cutAz = parseFloat($('lotsSideSelect').value);
        if (!Number.isFinite(cutAz)) cutAz = 0;
      } else if (mode === 'ns') {
        cutAz = 0;
      } else if (mode === 'ew') {
        cutAz = 90;
      } else {
        const parsed = C.parseDirectionString($('lotsCustomDir').value);
        if (!parsed) {
          box.className = 'result-box error mt-sm';
          box.textContent = 'Rumbo o azimut personalizado inválido.';
          box.classList.remove('hidden');
          return;
        }
        cutAz = parsed.azimuth;
      }

      const res = C.subdividePolygonEqualArea(state.points, nLots, cutAz);
      if (!res.ok) {
        box.className = 'result-box error mt-sm';
        box.textContent = res.error;
        box.classList.remove('hidden');
        return;
      }

      state.closed = true;
      $('chkClosedPoly').checked = true;
      state.lotDivision = res;
      refreshAll(true);

      const lotsHtml = res.lots.map((l, idx) => `
        <div class="result-kv">
          <span><strong>${l.name}</strong> (${l.areaHa.toFixed(4)} ha):</span>
          <span>
            <code>${l.areaM2.toFixed(2)} m²</code>
            <button type="button" class="tbl-act-btn" data-load-lot="${idx}" title="Cargar solo este lote como poligonal activa">↗</button>
          </span>
        </div>
      `).join('');

      const cutsHtml = res.cutLines.map(cl => `
        <div class="result-kv">
          <span>Corte ${cl.index}:</span>
          <code>${cl.bearing} · ${cl.dist.toFixed(2)} m</code>
        </div>
      `).join('');

      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Total / Cada Lote:</span><code>${res.totalAreaM2.toFixed(2)} / ${res.targetAreaM2.toFixed(2)} m²</code></div>
        ${lotsHtml}
        <hr class="sep" style="margin:6px 0;" />
        ${cutsHtml}
      `;
      box.classList.remove('hidden');

      box.querySelectorAll('[data-load-lot]').forEach(b => {
        b.addEventListener('click', () => {
          const lot = res.lots[Number(b.dataset.loadLot)];
          if (!lot) return;
          state.points = lot.points.map((p, i) => ({
            ...p,
            id: p.id || `V${i + 1}`
          }));
          state.lotDivision = null;
          state.closed = true;
          $('chkClosedPoly').checked = true;
          refreshAll(true);
          showToast(`${lot.name} cargado como poligonal activa (${lot.areaM2.toFixed(2)} m²)`);
        });
      });

      showToast(`Polígono dividido en ${nLots} lotes iguales de ${res.targetAreaM2.toFixed(2)} m²`);
    });

    $('btnClearLots').addEventListener('click', () => {
      state.lotDivision = null;
      $('resLots').classList.add('hidden');
      refreshAll(false);
      showToast('División de lotes limpiada');
    });

    // 12. Georreferenciar / Ajustar a Puntos de Control (Helmert 2D en COGO)
    const helmertRowsContainer = $('cogoHelmertRows');
    let lastCogoHelmertFit = null;

    function addCogoHelmertRow(defaultIdx = 0) {
      if (!helmertRowsContainer) return;
      const row = document.createElement('div');
      row.className = 'helmert-mini-row';
      row.innerHTML = `
        <div class="helmert-mini-row-top">
          <select class="cogo-helmert-pt" title="Punto local del dibujo"></select>
          <button type="button" class="tbl-act-btn del cogo-helmert-del" title="Quitar punto de control">✕</button>
        </div>
        <div class="grid-3">
          <input type="number" step="0.001" class="ch-te" placeholder="Este UTM (X)" />
          <input type="number" step="0.001" class="ch-tn" placeholder="Norte UTM (Y)" />
          <input type="number" step="0.01" class="ch-tz" placeholder="Cota Z (opc)" />
        </div>
      `;
      helmertRowsContainer.appendChild(row);
      const sel = row.querySelector('.cogo-helmert-pt');
      state.points.forEach((p, i) => {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = `${p.id} (${p.e.toFixed(2)}, ${p.n.toFixed(2)})`;
        sel.appendChild(opt);
      });
      if (state.points[defaultIdx]) sel.value = String(defaultIdx);

      row.querySelector('.cogo-helmert-del').addEventListener('click', () => {
        if (helmertRowsContainer.children.length <= 2) {
          showToast('Se requieren al menos 2 puntos de control.');
          return;
        }
        row.remove();
      });
    }

    addCogoHelmertRow(0);
    addCogoHelmertRow(1);

    $('btnCogoAddCtrl').addEventListener('click', () => {
      addCogoHelmertRow(Math.min(helmertRowsContainer.children.length, Math.max(0, state.points.length - 1)));
    });

    function computeCogoHelmert() {
      const box = $('resCogoHelmert');
      const pairs = [];
      helmertRowsContainer.querySelectorAll('.helmert-mini-row').forEach((row) => {
        const idx = parseInt(row.querySelector('.cogo-helmert-pt').value, 10);
        const pt = state.points[idx];
        const te = parseFloat(row.querySelector('.ch-te').value);
        const tn = parseFloat(row.querySelector('.ch-tn').value);
        const tzRaw = row.querySelector('.ch-tz').value;
        const tz = tzRaw !== '' ? parseFloat(tzRaw) : NaN;
        if (pt && Number.isFinite(te) && Number.isFinite(tn)) {
          pairs.push({
            id: pt.id,
            localE: pt.e,
            localN: pt.n,
            localZ: Number(pt.z) || 0,
            targetE: te,
            targetN: tn,
            targetZ: tz
          });
        }
      });

      const fixedScale = $('cogoHelmertMode').value === 'rigid';
      const fit = C.helmert2D(pairs, { fixedScale });
      if (!fit.ok) {
        lastCogoHelmertFit = null;
        box.className = 'result-box error mt-sm';
        box.textContent = fit.error;
        box.classList.remove('hidden');
        return null;
      }

      lastCogoHelmertFit = fit;
      const resRows = fit.residuals.map(r =>
        `<div class="result-kv"><span>${r.id} (vE/vN):</span><code>${r.vE.toFixed(4)} / ${r.vN.toFixed(4)} m (Err ${r.vH.toFixed(4)} m)</code></div>`
      ).join('');

      box.className = 'result-box mt-sm';
      box.innerHTML = `
        <div class="result-kv"><span>Puntos de control:</span><code>${fit.count} (${fixedScale ? 'Rígido' : 'Helmert 2D'})</code></div>
        <div class="result-kv"><span>Rotación Horaria:</span><code>${fit.rotCwDms} (${fit.rotCwDeg.toFixed(5)}°)</code></div>
        <div class="result-kv"><span>Factor de Escala:</span><code>${fit.scale.toFixed(8)} (${fit.ppm >= 0 ? '+' : ''}${fit.ppm.toFixed(1)} ppm)</code></div>
        ${fit.hasVerticalShift ? `<div class="result-kv"><span>Ajuste Vertical ΔZ:</span><code>${fit.dZ >= 0 ? '+' : ''}${fit.dZ.toFixed(3)} m</code></div>` : ''}
        <div class="result-kv"><span>RMSE Horizontal:</span><code>${fit.rmseH.toFixed(4)} m</code></div>
        <hr class="sep" style="margin:6px 0;" />
        ${resRows}
      `;
      box.classList.remove('hidden');
      return fit;
    }

    $('btnCogoHelmertCalc').addEventListener('click', computeCogoHelmert);

    $('btnCogoHelmertApply').addEventListener('click', () => {
      const fit = computeCogoHelmert();
      if (!fit) return;
      state.points = C.applyHelmert2D(state.points, fit);
      state.lotDivision = null;
      state.curves = [];
      state.auxLines = [];
      state.closureInfo = null;

      const targetCrs = $('cogoHelmertCrs').value;
      if (targetCrs === 'utm17N' || targetCrs === 'utm18N') {
        const z = targetCrs === 'utm18N' ? 18 : 17;
        state.crsMode = 'utm';
        state.utmZone = z;
        state.utmHemi = 'N';
        state.crsLabel = `UTM WGS84 ZONA ${z}N (PANAMA)`;
        $('crsSelect').value = targetCrs;
        $('hudCrsBadge').textContent = `UTM WGS84 · ${z}N`;
        $('hudLatLonWrap').classList.remove('hidden');
        mapEngine.setCRS('utm', z, 'N');
        if (mapEngine.basemap === 'cad') {
          document.querySelectorAll('.bm-btn').forEach(b => b.classList.toggle('active', b.dataset.bm === 'satellite'));
          mapEngine.setBasemap('satellite');
        }
      }

      if (state.points[0]) {
        $('initE').value = state.points[0].e.toFixed(3);
        $('initN').value = state.points[0].n.toFixed(3);
        $('initZ').value = (Number(state.points[0].z) || 0).toFixed(2);
      }

      refreshAll(true);
      showToast(`Levantamiento reproyectado (${state.points.length} pts · RMSE ${fit.rmseH.toFixed(4)} m)`);
    });

    $('btnClearAux').addEventListener('click', () => {
      state.auxLines = [];
      refreshAll(false);
      showToast('Líneas auxiliares COGO limpiadas');
    });

    // ==================== TAB 3: CUADRO DE CAMPO Y PUNTOS ====================
    $('tableSubToggle').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      $('tableSubToggle').querySelectorAll('.seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const isField = btn.dataset.sub === 'field';
      $('subFieldTable').classList.toggle('hidden', !isField);
      $('subPointsTable').classList.toggle('hidden', isField);
    });

    $('pointsTableBody').addEventListener('click', (e) => {
      const zoomBtn = e.target.closest('[data-zoom]');
      if (zoomBtn) {
        const pt = state.points[Number(zoomBtn.dataset.zoom)];
        if (pt) mapEngine.focusPoint(pt);
        return;
      }
      const delBtn = e.target.closest('[data-del]');
      if (delBtn) {
        const idx = Number(delBtn.dataset.del);
        state.points.splice(idx, 1);
        refreshAll(false);
      }
    });

    $('btnCopyTable').addEventListener('click', async () => {
      if (state.points.length === 0) return showToast('No hay datos para copiar');
      const hasLots = Boolean(state.lotDivision && state.lotDivision.ok);
      const tsv = IO.fieldTableToTSV(state.points, state.closed && state.points.length >= 3, state.lotDivision);
      try {
        await navigator.clipboard.writeText(tsv);
        showToast(hasLots
          ? `Cuadro del polígono completo + ${state.lotDivision.lots.length} lotes copiados para Excel`
          : 'Cuadro de datos copiado (listo para pegar en Excel)');
      } catch {
        IO.downloadFile(`${state.projectName}_cuadro.tsv`, tsv, 'text/tab-separated-values');
        showToast('Cuadro descargado en formato TSV');
      }
    });

    $('btnExportCsv').addEventListener('click', () => {
      if (state.points.length === 0) return showToast('No hay puntos para exportar');
      const csv = IO.pointsToCSV(state.points, 'PNEZD');
      IO.downloadFile(`${state.projectName}_puntos.csv`, csv, 'text/csv;charset=utf-8');
      showToast('Archivo CSV descargado');
    });

    // ==================== MODAL IMPORTAR CSV / TXT ====================
    const importDialog = $('importDialog');
    const dropZone = $('dropZone');
    const fileInput = $('fileInput');
    const importTextarea = $('importTextarea');

    const updateImportPreview = () => {
      const text = importTextarea.value.trim();
      const preview = $('importPreview');
      if (!text) {
        preview.innerHTML = '';
        return;
      }
      const res = IO.parsePointsText(text, {
        format: $('importFormat').value,
        delimiter: $('importDelim').value
      });
      const sample = res.points.slice(0, 4).map(p => `${p.id}: E=${p.e.toFixed(2)}, N=${p.n.toFixed(2)}, Z=${p.z.toFixed(2)}`).join(' · ');
      preview.innerHTML = `
        <div class="result-box ${res.points.length === 0 ? 'error' : ''}">
          <div><strong>${res.points.length} puntos válidos detectados</strong> ${res.skippedHeader ? '(encabezado omitido)' : ''}</div>
          ${sample ? `<div style="margin-top:4px;font-family:var(--font-mono);font-size:11px;">${sample}${res.points.length > 4 ? ' ...' : ''}</div>` : ''}
          ${res.errors.length > 0 ? `<div style="color:var(--amber);margin-top:4px;">⚠ ${res.errors.length} línea(s) omitida(s): ${res.errors[0]}</div>` : ''}
        </div>
      `;
    };

    $('btnOpenImport').addEventListener('click', () => {
      importDialog.showModal();
      updateImportPreview();
    });

    dropZone.addEventListener('click', () => fileInput.click());
    dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag-over'); });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('drag-over');
      const file = e.dataTransfer.files[0];
      if (file) readImportFile(file);
    });
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (file) readImportFile(file);
      fileInput.value = '';
    });

    function readImportFile(file) {
      const reader = new FileReader();
      reader.onload = () => {
        importTextarea.value = reader.result || '';
        updateImportPreview();
      };
      reader.readAsText(file, 'utf-8');
    }

    ['input', 'change'].forEach(ev => {
      importTextarea.addEventListener(ev, updateImportPreview);
      $('importFormat').addEventListener(ev, updateImportPreview);
      $('importDelim').addEventListener(ev, updateImportPreview);
    });

    $('btnConfirmImport').addEventListener('click', () => {
      const text = importTextarea.value.trim();
      if (!text) return showToast('Carga un archivo o pega coordenadas primero.');
      const res = IO.parsePointsText(text, {
        format: $('importFormat').value,
        delimiter: $('importDelim').value
      });
      if (res.points.length === 0) {
        return showToast('No se encontraron puntos válidos. Revisa el formato de columnas.');
      }

      if ($('importAction').value === 'replace') {
        state.points = res.points;
        state.curves = [];
        state.auxLines = [];
      } else {
        state.points.push(...res.points);
      }

      state.closed = $('importAutoClose').checked;
      $('chkClosedPoly').checked = state.closed;

      // Auto-cambio a Local si los puntos no son UTM plausibles
      if (state.crsMode === 'utm' && !Geo.isPlausibleUtm(state.points[0].e, state.points[0].n)) {
        state.crsMode = 'local';
        state.crsLabel = 'COORDENADAS LOCALES (PLANO CAD)';
        $('crsSelect').value = 'local';
        $('hudCrsBadge').textContent = 'SISTEMA LOCAL · CAD';
        mapEngine.setCRS('local');
      }

      importDialog.close();
      refreshAll(true);
      showToast(`${res.points.length} puntos importados correctamente`);
    });

    // ==================== MODAL EXPORTAR PLANO ANATI (DXF / PDF) ====================
    const dxfDialog = $('dxfDialog');

    const ANATI_STORAGE_KEY = 'topo_anati_profile_v1';
    const anatiFieldIds = {
      provincia: 'anatiProvincia',
      distrito: 'anatiDistrito',
      corregimiento: 'anatiCorregimiento',
      lugar: 'anatiLugar',
      tipoPlano: 'anatiTipoPlano',
      folioReal: 'anatiFolio',
      codUbicacion: 'anatiCodUbic',
      areaInscrita: 'anatiAreaInscrita',
      profTitulo: 'anatiProfTitulo',
      profNombre: 'anatiProfNombre',
      profCedula: 'anatiProfCedula',
      profLicencia: 'anatiProfLicencia',
      scale: 'anatiScale',
      fecha: 'anatiFecha',
      ref: 'anatiRef',
      hojaIgn: 'anatiHojaIgn',
      equipo: 'anatiEquipo',
      monumentacion: 'anatiMonumentacion',
      planoRef: 'anatiPlanoRef',
      fechaAprobacion: 'anatiFechaAprobacion',
      notaExtra: 'anatiNotaExtra'
    };

    // Lista dinámica de Propietarios / Adquirientes (1 o más personas, cada una con Nombre, Cédula y Rol)
    let anatiParties = [
      { name: '', cedula: '', role: 'PROPIETARIO' }
    ];

    function renderAnatiPartiesList() {
      const container = $('anatiPartiesList');
      if (!container) return;
      container.innerHTML = '';
      anatiParties.forEach((p, idx) => {
        const row = document.createElement('div');
        row.className = 'anati-party-row';
        row.innerHTML = `
          <label class="field">
            <span>${idx === 0 ? 'Nombre Completo' : `Persona ${idx + 1} · Nombre`}</span>
            <input type="text" data-party-idx="${idx}" data-party-field="name" value="${(p.name || '').replace(/"/g, '&quot;')}" placeholder="Ej. Juan Pérez" />
          </label>
          <label class="field">
            <span>Cédula / RUC</span>
            <input type="text" data-party-idx="${idx}" data-party-field="cedula" value="${(p.cedula || '').replace(/"/g, '&quot;')}" placeholder="Ej. 4-716-307" />
          </label>
          <label class="field">
            <span>Calidad / Rol</span>
            <select data-party-idx="${idx}" data-party-field="role">
              <option value="PROPIETARIO" ${p.role === 'PROPIETARIO' ? 'selected' : ''}>Propietario</option>
              <option value="ADQUIRIENTE" ${p.role === 'ADQUIRIENTE' ? 'selected' : ''}>Adquiriente</option>
              <option value="PROPIETARIO Y ADQUIRIENTE" ${p.role === 'PROPIETARIO Y ADQUIRIENTE' ? 'selected' : ''}>Propietario y Adquiriente</option>
            </select>
          </label>
          <button type="button" class="tbl-act-btn del" data-party-del="${idx}" title="Quitar persona" ${anatiParties.length <= 1 ? 'disabled style="opacity:0.35;cursor:not-allowed;"' : ''}>✕</button>
        `;
        container.appendChild(row);
      });

      container.querySelectorAll('[data-party-idx]').forEach(el => {
        const sync = () => {
          const idx = Number(el.dataset.partyIdx);
          const field = el.dataset.partyField;
          if (anatiParties[idx]) anatiParties[idx][field] = el.value;
        };
        el.addEventListener('input', sync);
        el.addEventListener('change', sync);
      });

      container.querySelectorAll('[data-party-del]').forEach(btn => {
        btn.addEventListener('click', () => {
          if (anatiParties.length <= 1) return;
          anatiParties.splice(Number(btn.dataset.partyDel), 1);
          renderAnatiPartiesList();
        });
      });
    }

    $('btnAddAnatiParty')?.addEventListener('click', () => {
      anatiParties.push({ name: '', cedula: '', role: 'ADQUIRIENTE' });
      renderAnatiPartiesList();
    });

    // Lista dinámica de Colindantes y Calles (1 tarjeta por lado de la poligonal)
    function getLegBoundaryKey(leg, idx) {
      return `${leg.fromId}->${leg.toId}`;
    }

    function renderAnatiBoundariesList() {
      const container = $('anatiBoundariesList');
      if (!container) return;
      const closed = Boolean(state.closed) && state.points.length >= 3;
      const metrics = C.polygonMetrics(state.points, closed);
      container.innerHTML = '';

      if (!metrics.legs || metrics.legs.length === 0) {
        container.innerHTML = '<div class="muted-meta">Agrega al menos 2 puntos en la poligonal para definir colindantes y calles.</div>';
        return;
      }

      metrics.legs.forEach((leg, idx) => {
        const key = getLegBoundaryKey(leg, idx);
        const cur = state.boundaries[key] || {
          type: 'none',
          roadName: 'CALLE PUBLICA',
          servWidth: 15,
          roadWidth: 6,
          material: 'ASFALTO',
          folioReal: '',
          codUbicacion: '',
          owner: '',
          customText: ''
        };

        const card = document.createElement('div');
        card.className = `boundary-card${cur.type === 'road' ? ' is-road' : cur.type === 'parcel' ? ' is-parcel' : ''}`;
        card.innerHTML = `
          <div class="boundary-card-head">
            <span class="boundary-leg-tag">Lado ${idx + 1}: ${leg.fromId} → ${leg.toId} · ${leg.dist.toFixed(2)} m · ${leg.bearing}</span>
            <select data-b-key="${key}" data-b-field="type" style="width:auto;min-width:190px;padding:4px 8px;font-size:12px;">
              <option value="none" ${cur.type === 'none' ? 'selected' : ''}>Sin definir</option>
              <option value="road" ${cur.type === 'road' ? 'selected' : ''}>🛣️ Calle / Servidumbre Vial</option>
              <option value="parcel" ${cur.type === 'parcel' ? 'selected' : ''}>🏡 Finca Colindante (Folio Real)</option>
              <option value="custom" ${cur.type === 'custom' ? 'selected' : ''}>📝 Otro (Río / Quebrada / Resto Libre)</option>
            </select>
          </div>
          ${cur.type === 'road' ? `
            <div class="grid-4 mt-xs">
              <label class="field">
                <span>Nombre de la Calle / Vía</span>
                <input type="text" data-b-key="${key}" data-b-field="roadName" value="${(cur.roadName || '').replace(/"/g, '&quot;')}" placeholder="Ej. CALLE PUBLICA" />
              </label>
              <label class="field">
                <span>Ancho Servidumbre (m)</span>
                <input type="number" step="0.1" min="2" max="100" data-b-key="${key}" data-b-field="servWidth" value="${cur.servWidth ?? 15}" />
              </label>
              <label class="field">
                <span>Ancho Rodadura (m)</span>
                <input type="number" step="0.1" min="1" max="60" data-b-key="${key}" data-b-field="roadWidth" value="${cur.roadWidth ?? 6}" />
              </label>
              <label class="field">
                <span>Material de Rodadura</span>
                <select data-b-key="${key}" data-b-field="material">
                  <option value="ASFALTO" ${cur.material === 'ASFALTO' ? 'selected' : ''}>Asfalto</option>
                  <option value="CONCRETO" ${cur.material === 'CONCRETO' ? 'selected' : ''}>Concreto</option>
                  <option value="TIERRA" ${cur.material === 'TIERRA' ? 'selected' : ''}>Tierra</option>
                  <option value="TOSCA" ${cur.material === 'TOSCA' ? 'selected' : ''}>Tosca / Grava</option>
                  <option value="ADOQUIN" ${cur.material === 'ADOQUIN' ? 'selected' : ''}>Adoquín</option>
                </select>
              </label>
            </div>
          ` : ''}
          ${cur.type === 'parcel' ? `
            <div class="grid-3 mt-xs">
              <label class="field">
                <span>Folio Real</span>
                <input type="text" data-b-key="${key}" data-b-field="folioReal" value="${(cur.folioReal || '').replace(/"/g, '&quot;')}" placeholder="Ej. 12345" />
              </label>
              <label class="field">
                <span>Código de Ubicación</span>
                <input type="text" data-b-key="${key}" data-b-field="codUbicacion" value="${(cur.codUbicacion || '').replace(/"/g, '&quot;')}" placeholder="Ej. 4105" />
              </label>
              <label class="field">
                <span>Propiedad de</span>
                <input type="text" data-b-key="${key}" data-b-field="owner" value="${(cur.owner || '').replace(/"/g, '&quot;')}" placeholder="Ej. Juan Pérez" />
              </label>
            </div>
          ` : ''}
          ${cur.type === 'custom' ? `
            <label class="field mt-xs">
              <span>Texto del Colindante</span>
              <input type="text" data-b-key="${key}" data-b-field="customText" value="${(cur.customText || '').replace(/"/g, '&quot;')}" placeholder="Ej. QUEBRADA SIN NOMBRE / RESTO LIBRE" />
            </label>
          ` : ''}
        `;
        container.appendChild(card);
      });

      container.querySelectorAll('[data-b-key]').forEach(el => {
        const handler = () => {
          const k = el.dataset.bKey;
          const field = el.dataset.bField;
          const base = state.boundaries[k] || {
            type: 'none', roadName: 'CALLE PUBLICA', servWidth: 15, roadWidth: 6,
            material: 'ASFALTO', folioReal: '', codUbicacion: '', owner: '', customText: ''
          };
          if (field === 'servWidth' || field === 'roadWidth') {
            base[field] = parseFloat(el.value) || 0;
          } else {
            base[field] = el.value;
          }
          state.boundaries[k] = base;
          if (field === 'type') renderAnatiBoundariesList();
        };
        el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', handler);
      });
    }

    const loadSavedAnatiProfile = () => {
      try {
        const raw = localStorage.getItem(ANATI_STORAGE_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw);
        for (const [k, id] of Object.entries(anatiFieldIds)) {
          if (saved[k] !== undefined && $(id)) $(id).value = saved[k];
        }
        if (Array.isArray(saved.parties) && saved.parties.length > 0) {
          anatiParties = saved.parties.map(p => ({
            name: p.name || '',
            cedula: p.cedula || '',
            role: p.role || 'PROPIETARIO'
          }));
        }
      } catch {}
    };

    const readAnatiForm = (persistProfile = true) => {
      const data = {};
      for (const [k, id] of Object.entries(anatiFieldIds)) {
        data[k] = $(id) ? $(id).value.trim() : '';
      }
      if (data.scale === 'auto') data.scale = null;
      const cleanParties = anatiParties
        .map(p => ({ name: (p.name || '').trim(), cedula: (p.cedula || '').trim(), role: p.role || 'PROPIETARIO' }))
        .filter(p => p.name || p.cedula);
      data.parties = cleanParties;
      // Compatibilidad hacia atrás
      const props = cleanParties.filter(p => p.role === 'PROPIETARIO' || p.role === 'PROPIETARIO Y ADQUIRIENTE');
      const buyers = cleanParties.filter(p => p.role === 'ADQUIRIENTE' || p.role === 'PROPIETARIO Y ADQUIRIENTE');
      data.propietario = props.map(p => p.name).filter(Boolean).join(', ');
      data.cedPropietario = props.map(p => p.cedula).filter(Boolean).join(', ');
      data.favorDe = buyers.map(p => p.name).filter(Boolean).join(', ');
      data.cedFavorDe = buyers.map(p => p.cedula).filter(Boolean).join(', ');
      if (persistProfile) {
        try {
          localStorage.setItem(ANATI_STORAGE_KEY, JSON.stringify({
            provincia: data.provincia,
            distrito: data.distrito,
            corregimiento: data.corregimiento,
            lugar: data.lugar,
            profTitulo: data.profTitulo,
            profNombre: data.profNombre,
            profCedula: data.profCedula,
            profLicencia: data.profLicencia,
            hojaIgn: data.hojaIgn,
            equipo: data.equipo,
            monumentacion: data.monumentacion,
            parties: anatiParties
          }));
        } catch {}
      }
      return data;
    };

    loadSavedAnatiProfile();
    renderAnatiPartiesList();

    // Sub-pestañas dentro del modal DXF/PDF (Pie de Plano | Colindantes y Calles | Capas y Papel)
    $('dxfModalTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.seg-btn');
      if (!btn) return;
      $('dxfModalTabs').querySelectorAll('.seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const tab = btn.dataset.dxfTab;
      $('dxfTabAnati').classList.toggle('hidden', tab !== 'anati');
      $('dxfTabBoundaries').classList.toggle('hidden', tab !== 'boundaries');
      $('dxfTabLayers').classList.toggle('hidden', tab !== 'layers');
      if (tab === 'boundaries') renderAnatiBoundariesList();
    });

    // Autodetección de Ubicación Política (Provincia, Distrito, Corregimiento + sugerencia de Lugar)
    let lastAutoLocKey = '';
    let lugarEditedManually = false;

    $('anatiLugar')?.addEventListener('input', () => {
      lugarEditedManually = true;
    });

    function getPolygonCentroidLatLon() {
      if (state.crsMode !== 'utm' || !global.TopoGeodesy) return null;
      const valid = state.points.filter(p => global.TopoGeodesy.isPlausibleUtm(p.e, p.n));
      if (valid.length === 0) return null;
      const avgE = valid.reduce((s, p) => s + p.e, 0) / valid.length;
      const avgN = valid.reduce((s, p) => s + p.n, 0) / valid.length;
      return global.TopoGeodesy.utmToLatLon(avgE, avgN, state.utmZone, state.utmHemi, 'WGS84');
    }

    async function autoDetectPoliticalLocation({ force = false, focusLugar = false } = {}) {
      const statusEl = $('anatiLocStatus');
      if (!global.TopoPanamaGeo) return false;

      const g = getPolygonCentroidLatLon();
      if (!g) {
        if (force && statusEl) {
          statusEl.textContent = '⚠ La autodetección requiere coordenadas UTM WGS84 dentro de Panamá.';
        }
        return false;
      }

      const locKey = `${g.lat.toFixed(3)},${g.lon.toFixed(3)}`;
      if (!force && lastAutoLocKey === locKey) {
        return false;
      }

      if (statusEl) statusEl.textContent = 'Detectando Provincia, Distrito y Corregimiento...';
      lugarEditedManually = false;

      try {
        // Paso 1: Capa local oficial (699 corregimientos 2024, < 2 ms offline)
        const admin = await global.TopoPanamaGeo.lookupCorregimiento(g.lat, g.lon);
        if (!admin) {
          if (statusEl) {
            statusEl.textContent = '⚠ El polígono cae fuera de los límites terrestres de Panamá. Completa la ubicación manualmente.';
          }
          return false;
        }

        if ($('anatiProvincia')) $('anatiProvincia').value = admin.provincia;
        if ($('anatiDistrito')) $('anatiDistrito').value = admin.distrito;
        if ($('anatiCorregimiento')) $('anatiCorregimiento').value = admin.corregimiento;
        if ($('anatiLugar')) $('anatiLugar').value = admin.corregimiento;
        lastAutoLocKey = locKey;
        readAnatiForm(true);

        const codeNote = admin.codigoInec ? ` · INEC ${admin.codigoInec}` : '';
        if (statusEl) {
          statusEl.textContent = `✓ Detectado: ${admin.provincia} / ${admin.distrito} / ${admin.corregimiento}${codeNote} · Buscando nombre de Lugar...`;
        }

        // Paso 2: Sugerir Lugar local (comunidad/barriada) en segundo plano sin sobreescribir si el usuario ya editó
        const lugarSug = await global.TopoPanamaGeo.suggestLugarFromOsm(g.lat, g.lon, { timeoutMs: 3500 });
        if (lugarSug && !lugarEditedManually && lastAutoLocKey === locKey && $('anatiLugar')) {
          $('anatiLugar').value = lugarSug;
          readAnatiForm(true);
          if (statusEl) {
            statusEl.textContent = `✓ Detectado: ${admin.provincia} / ${admin.distrito} / ${admin.corregimiento}${codeNote} · Lugar sugerido: ${lugarSug} (corrígelo si aplica)`;
          }
        } else if (statusEl && lastAutoLocKey === locKey) {
          statusEl.textContent = `✓ Detectado: ${admin.provincia} / ${admin.distrito} / ${admin.corregimiento}${codeNote} · Revisa o corrige el campo Lugar.`;
        }

        if (focusLugar && $('anatiLugar')) {
          $('anatiLugar').focus();
          $('anatiLugar').select();
        }
        return true;
      } catch (err) {
        console.warn('Error en autodetección política:', err);
        if (statusEl) statusEl.textContent = '⚠ No se pudo cargar la capa de corregimientos. Completa los campos manualmente.';
        return false;
      }
    }

    $('btnAutoDetectLoc')?.addEventListener('click', () => {
      autoDetectPoliticalLocation({ force: true, focusLugar: true });
    });

    $('btnOpenDxf').addEventListener('click', () => {
      if (state.points.length === 0) {
        return showToast('Agrega o importa puntos antes de exportar el plano.');
      }
      const cleanName = (state.projectName || 'Plano_ANATI').replace(/[^a-zA-Z0-9_-]/g, '_');
      $('dxfFilename').value = cleanName;
      const metrics = C.polygonMetrics(state.points, state.closed && state.points.length >= 3);
      const lotNote = (state.lotDivision && state.lotDivision.ok) ? ` + ${state.lotDivision.lots.length} lotes` : '';
      $('dxfSummaryMeta').textContent = `${state.points.length} pts · ${DXF.formatAnatiArea(metrics.areaM2)}${lotNote}`;
      renderAnatiPartiesList();
      renderAnatiBoundariesList();

      // Auto-detectar Ubicación Política de Panamá (699 corregimientos 2024 + Lugar sugerido)
      autoDetectPoliticalLocation({ force: false });

      // Auto-actualizar código de Hoja IGN según la ubicación real del polígono actual
      if (global.TopoIGN && state.crsMode === 'utm' && global.TopoGeodesy) {
        const g = getPolygonCentroidLatLon();
        if (g) {
          const sh = global.TopoIGN.findCoveringSheet(g.lat, g.lon);
          if (sh && $('anatiHojaIgn')) $('anatiHojaIgn').value = sh.code;

          // Pre-buscar en segundo plano 2 intersecciones viales si los campos están vacíos (no bloquea nada)
          if (readAnatiTiePoints().length === 0) {
            const statusEl = $('anatiTieStatus');
            if (statusEl) statusEl.textContent = 'Buscando automáticamente 2 intersecciones de calles cercanas...';
            global.TopoIGN.findNearbyRoadIntersections(g.lat, g.lon, state.utmZone, state.utmHemi, 1200, { timeoutMs: 4500 })
              .then((ties) => {
                if (readAnatiTiePoints().length > 0) return; // Usuario ya los llenó manualmente
                if (ties.length > 0) {
                  if (ties[0]) { $('anatiTie1E').value = Math.round(ties[0].e); $('anatiTie1N').value = Math.round(ties[0].n); }
                  if (ties[1]) { $('anatiTie2E').value = Math.round(ties[1].e); $('anatiTie2N').value = Math.round(ties[1].n); }
                  if (statusEl) {
                    const desc = ties.map((t, i) => `Cruce ${i + 1}: E ${Math.round(t.e)}, N ${Math.round(t.n)} (${Math.round(t.dist)} m)`).join(' · ');
                    statusEl.textContent = `✓ ${ties.length} intersección(es) lista(s): ${desc}`;
                  }
                } else if (statusEl) {
                  statusEl.textContent = 'Sin cruces OSM automáticos. Puedes marcarlos directo sobre la hoja IGN con "📍 Elegir en mapa" o descargar el PDF igual.';
                }
              })
              .catch(() => {});
          }
        }
      }
      dxfDialog.showModal();
    });

    const readAnatiTiePoints = () => {
      const ties = [];
      const e1 = parseFloat($('anatiTie1E')?.value), n1 = parseFloat($('anatiTie1N')?.value);
      const e2 = parseFloat($('anatiTie2E')?.value), n2 = parseFloat($('anatiTie2N')?.value);
      if (Number.isFinite(e1) && Number.isFinite(n1)) ties.push({ e: e1, n: n1 });
      if (Number.isFinite(e2) && Number.isFinite(n2)) ties.push({ e: e2, n: n2 });
      return ties;
    };

    $('btnAutoDetectTies')?.addEventListener('click', async () => {
      if (!global.TopoIGN || state.crsMode !== 'utm' || !global.TopoGeodesy) {
        return showToast('La búsqueda de calles cercanas requiere coordenadas UTM WGS84.');
      }
      const valid = state.points.filter(p => global.TopoGeodesy.isPlausibleUtm(p.e, p.n));
      if (valid.length === 0) return showToast('No hay puntos UTM válidos para buscar intersecciones.');
      const btn = $('btnAutoDetectTies');
      const statusEl = $('anatiTieStatus');
      btn.disabled = true;
      statusEl.textContent = 'Buscando intersecciones de calles cercanas en OpenStreetMap...';
      try {
        const avgE = valid.reduce((s, p) => s + p.e, 0) / valid.length;
        const avgN = valid.reduce((s, p) => s + p.n, 0) / valid.length;
        const g = global.TopoGeodesy.utmToLatLon(avgE, avgN, state.utmZone, state.utmHemi, 'WGS84');
        const ties = await global.TopoIGN.findNearbyRoadIntersections(g.lat, g.lon, state.utmZone, state.utmHemi, 1400);
        if (ties.length === 0) {
          statusEl.textContent = 'No se detectaron cruces viales cercanos en OSM. Puedes marcarlos manualmente con "📍 Elegir en mapa".';
        } else {
          if (ties[0]) { $('anatiTie1E').value = Math.round(ties[0].e); $('anatiTie1N').value = Math.round(ties[0].n); }
          if (ties[1]) { $('anatiTie2E').value = Math.round(ties[1].e); $('anatiTie2N').value = Math.round(ties[1].n); }
          const desc = ties.map((t, i) => `Cruce ${i + 1}: E ${Math.round(t.e)}, N ${Math.round(t.n)} (${Math.round(t.dist)} m)`).join(' · ');
          statusEl.textContent = `✓ ${ties.length} intersección(es) detectada(s): ${desc}`;
          showToast(`${ties.length} intersecciones viales detectadas`);
        }
      } catch (err) {
        statusEl.textContent = `Error consultando calles: ${err.message}. Usa "📍 Elegir en mapa".`;
      } finally {
        btn.disabled = false;
      }
    });

    $('btnPickTie1')?.addEventListener('click', () => {
      dxfDialog.close();
      setMapPickMode('tie1');
    });
    $('btnPickTie2')?.addEventListener('click', () => {
      dxfDialog.close();
      setMapPickMode('tie2');
    });

    $('dxfTextScale').addEventListener('input', (e) => {
      $('dxfScaleVal').textContent = `${Number(e.target.value).toFixed(1)}x`;
    });

    const getExportOpts = () => ({
      layoutMode: $('dxfLayoutMode').value || 'anati',
      paperSize: $('pdfPaperSize').value || 'anati',
      includePolygon: $('dxfOptPoly').checked,
      includePoints: $('dxfOptPts').checked,
      includeBearings: $('dxfOptBearings').checked,
      includeAreaLabel: $('dxfOptArea').checked,
      includeTable: $('dxfOptTable').checked,
      includeNorthArrow: $('dxfOptNorth').checked,
      includeGrid: $('dxfOptGrid').checked,
      textScale: parseFloat($('dxfTextScale').value) || 1.0,
      anati: readAnatiForm()
    });

    let lastPdfBlobUrl = null;
    let lastDxfBlobUrl = null;
    let lastDxfOnlyBlobUrl = null;

    const setDxfExportStatus = (html, isError = false) => {
      const box = $('dxfExportStatus');
      if (!box) return;
      if (!html) {
        box.classList.add('hidden');
        box.innerHTML = '';
        return;
      }
      box.style.background = isError ? 'rgba(239, 68, 68, 0.14)' : 'rgba(0, 229, 160, 0.10)';
      box.style.color = isError ? '#fca5a5' : 'var(--text-main)';
      box.innerHTML = html;
      box.classList.remove('hidden');
    };

    const generateAnatiIgnMaps = async (opts) => {
      if (!global.TopoIGN || state.crsMode !== 'utm') return null;
      let maps = null;
      if (typeof global.TopoIGN.generateAnatiMapsForPdf === 'function') {
        maps = await global.TopoIGN.generateAnatiMapsForPdf(state.points, {
          utmZone: state.utmZone,
          utmHemi: state.utmHemi,
          regionalScale: $('anatiRegScale')?.value || 'auto',
          amarreScale: $('anatiAmarreScale')?.value || 'auto',
          tiePoints: readAnatiTiePoints(),
          autoDetectTies: true,
          tieTimeoutMs: 2500,
          regionalBoxWmm: 110,
          regionalBoxHmm: 100,
          amarreBoxWmm: 160,
          amarreBoxHmm: 148
        });
      } else if (typeof global.TopoIGN.generateRegionalCropForPdf === 'function') {
        const reg = await global.TopoIGN.generateRegionalCropForPdf(state.points, state.utmZone, state.utmHemi);
        if (reg) maps = { regional: reg, amarre: null, sheetCode: reg.sheetCode, tiePoints: [] };
      }
      if (maps) {
        if (maps.sheetCode) {
          opts.anati.hojaIgn = maps.sheetCode;
          if ($('anatiHojaIgn')) $('anatiHojaIgn').value = maps.sheetCode;
        }
        if (maps.tiePoints && maps.tiePoints.length > 0 && readAnatiTiePoints().length === 0) {
          if (maps.tiePoints[0] && $('anatiTie1E')) {
            $('anatiTie1E').value = Math.round(maps.tiePoints[0].e);
            $('anatiTie1N').value = Math.round(maps.tiePoints[0].n);
          }
          if (maps.tiePoints[1] && $('anatiTie2E')) {
            $('anatiTie2E').value = Math.round(maps.tiePoints[1].e);
            $('anatiTie2N').value = Math.round(maps.tiePoints[1].n);
          }
        }
      }
      return maps;
    };

    $('btnDownloadDxf').addEventListener('click', async () => {
      const btn = $('btnDownloadDxf');
      const prevTxt = btn.textContent;
      try {
        btn.disabled = true;
        const opts = getExportOpts();
        let base = ($('dxfFilename').value.trim() || 'Plano_ANATI').replace(/\.(dxf|pdf|zip)$/i, '');

        let maps = null;
        if (opts.layoutMode === 'anati' && global.TopoIGN && state.crsMode === 'utm') {
          btn.textContent = 'Generando DXF + mapas IGN...';
          setDxfExportStatus('<span>⏳ Empaquetando DXF AutoCAD + Localización Regional y Detalle de Amarre en .ZIP...</span>');
          maps = await generateAnatiIgnMaps(opts);
        }

        const regFileName = `${base}_Regional.jpg`;
        const amaFileName = `${base}_Amarre.jpg`;
        if (maps && maps.regional && maps.regional.jpegBytes) {
          opts.regionalImage = {
            filename: regFileName,
            width: maps.regional.width,
            height: maps.regional.height,
            scale: maps.regional.scale,
            sheetCode: maps.regional.sheetCode,
            utmBounds: maps.regional.utmBounds
          };
        }
        if (maps && maps.amarre && maps.amarre.jpegBytes) {
          opts.amarreImage = {
            filename: amaFileName,
            width: maps.amarre.width,
            height: maps.amarre.height,
            scale: maps.amarre.scale,
            utmBounds: maps.amarre.utmBounds
          };
        }

        const dxfContent = DXF.generateDXF(state, opts);
        const dxfFilename = opts.layoutMode === 'anati' ? `${base}_ANATI.dxf` : `${base}.dxf`;

        // Guardar también enlace de solo .DXF
        if (lastDxfOnlyBlobUrl) URL.revokeObjectURL(lastDxfOnlyBlobUrl);
        lastDxfOnlyBlobUrl = URL.createObjectURL(new Blob([dxfContent], { type: 'application/dxf' }));

        const hasRasterImgs = Boolean((opts.regionalImage && maps.regional?.jpegBytes) || (opts.amarreImage && maps.amarre?.jpegBytes));
        if (hasRasterImgs && typeof DXF.createZipBytes === 'function') {
          const zipEntries = [
            { name: dxfFilename, data: dxfContent }
          ];
          if (maps.regional && maps.regional.jpegBytes) {
            zipEntries.push({ name: regFileName, data: maps.regional.jpegBytes });
          }
          if (maps.amarre && maps.amarre.jpegBytes) {
            zipEntries.push({ name: amaFileName, data: maps.amarre.jpegBytes });
          }
          zipEntries.push({
            name: 'LEEME_AUTOCAD.txt',
            data: [
              'PLANO ANATI PANAMA - PAQUETE CAD (calculos.ricardosanjur.com)',
              '====================================================',
              `Archivo CAD : ${dxfFilename} (AutoCAD AC1015 / R2000+)`,
              maps.regional ? `Regional    : ${regFileName} (Hoja ${maps.regional.sheetCode}, 1:${maps.regional.scale})` : '',
              maps.amarre ? `Amarre      : ${amaFileName} (1:${maps.amarre.scale})` : '',
              '',
              'INSTRUCCIONES:',
              '1. Extrae TODOS los archivos de este ZIP en la misma carpeta.',
              `2. Abre ${dxfFilename} en AutoCAD, Civil 3D, BricsCAD o QCAD.`,
              '3. La pestana Layout1 mostrara el plano ANATI (620x470 mm) con las',
              '   imagenes de Localizacion Regional y Detalle de Amarre ya insertadas',
              '   y escaladas automaticamente.'
            ].filter(Boolean).join('\r\n') + '\r\n'
          });

          const zipBytes = DXF.createZipBytes(zipEntries);
          const zipFilename = `${base}_ANATI_CAD.zip`;
          if (lastDxfBlobUrl) URL.revokeObjectURL(lastDxfBlobUrl);
          lastDxfBlobUrl = URL.createObjectURL(new Blob([zipBytes], { type: 'application/zip' }));

          const a = document.createElement('a');
          a.href = lastDxfBlobUrl;
          a.download = zipFilename;
          a.style.display = 'none';
          dxfDialog.appendChild(a);
          a.click();
          dxfDialog.removeChild(a);

          const kb = Math.round(zipBytes.length / 1024);
          const imgCnt = (maps.regional ? 1 : 0) + (maps.amarre ? 1 : 0);
          setDxfExportStatus(`
            <span><strong>✓ Paquete CAD .ZIP listo (${kb} KB)</strong> · DXF AC1015 + ${imgCnt} mapa(s) IGN (${maps.sheetCode || 'IGN'})</span>
            <span class="row-actions" style="gap:6px;">
              <a href="${lastDxfBlobUrl}" download="${zipFilename}" class="chip-btn" style="text-decoration:none;background:#059669;color:#fff;border-color:#059669;font-weight:700;">⬇ Guardar .ZIP</a>
              <a href="${lastDxfOnlyBlobUrl}" download="${dxfFilename}" class="chip-btn" style="text-decoration:none;">Solo .DXF</a>
            </span>
          `);
          showToast(`Paquete CAD "${zipFilename}" generado (${kb} KB · DXF + ${imgCnt} mapas IGN)`);
        } else {
          IO.downloadFile(dxfFilename, dxfContent, 'application/dxf');
          setDxfExportStatus(`
            <span><strong>✓ DXF listo</strong> · ${dxfFilename}</span>
            <span class="row-actions" style="gap:6px;">
              <a href="${lastDxfOnlyBlobUrl}" download="${dxfFilename}" class="chip-btn" style="text-decoration:none;background:#059669;color:#fff;border-color:#059669;font-weight:700;">⬇ Guardar .DXF</a>
            </span>
          `);
          showToast(opts.layoutMode === 'anati'
            ? `DXF ANATI "${dxfFilename}" descargado (Model 1:1 + Layout 620×470 mm)`
            : `DXF Simple "${dxfFilename}" descargado`);
        }
      } catch (err) {
        console.error('Error al generar DXF/ZIP:', err);
        setDxfExportStatus(`<span><strong>⚠ Error al generar DXF:</strong> ${err.message}</span>`, true);
        showToast(`Error al generar DXF: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = prevTxt;
      }
    });

    $('btnDownloadPdf').addEventListener('click', async () => {
      const btn = $('btnDownloadPdf');
      const prevTxt = btn.textContent;
      try {
        if (!global.TopoPDF) throw new Error('Módulo PDF no disponible. Recarga la página con Ctrl+F5.');
        btn.disabled = true;
        btn.textContent = 'Generando mapas IGN...';
        setDxfExportStatus('<span>⏳ Generando Localización Regional y Detalle de Amarre desde el mosaico IGN...</span>');
        const opts = getExportOpts();

        // Generar Localización Regional (1:25k / 1:40k) + Detalle de Amarre (1:10k / 1:15k) con Hojas IGN Tommy Guardia
        const maps = await generateAnatiIgnMaps(opts);
        if (maps) {
          if (maps.regional) opts.regionalCrop = maps.regional;
          if (maps.amarre) opts.amarreCrop = maps.amarre;
        }
        const pdfBytes = global.TopoPDF.generateAnatiPDF(state, opts);
        let base = ($('dxfFilename').value.trim() || 'Plano_ANATI').replace(/\.(dxf|pdf)$/i, '');
        const filename = `${base}_ANATI.pdf`;

        // Crear Blob URL persistente para descarga directa + botón de Vista Previa / Guardar
        if (lastPdfBlobUrl) URL.revokeObjectURL(lastPdfBlobUrl);
        const pdfBlob = new Blob([pdfBytes], { type: 'application/pdf' });
        lastPdfBlobUrl = URL.createObjectURL(pdfBlob);

        // Disparar descarga automática
        const a = document.createElement('a');
        a.href = lastPdfBlobUrl;
        a.download = filename;
        a.style.display = 'none';
        dxfDialog.appendChild(a);
        a.click();
        dxfDialog.removeChild(a);

        const kb = Math.round(pdfBytes.length / 1024);
        const extra = opts.regionalCrop
          ? `Hoja ${opts.regionalCrop.sheetCode} · Reg 1:${opts.regionalCrop.scale.toLocaleString('en-US')}${opts.amarreCrop ? ` · Amarre 1:${opts.amarreCrop.scale.toLocaleString('en-US')}` : ''}`
          : 'Vectorial';

        setDxfExportStatus(`
          <span><strong>✓ PDF listo (${kb} KB)</strong> · ${extra}</span>
          <span class="row-actions" style="gap:6px;">
            <a href="${lastPdfBlobUrl}" target="_blank" rel="noopener" class="chip-btn" style="text-decoration:none;background:#0ea5e9;color:#082f49;border-color:#0ea5e9;font-weight:700;">👁️ Ver / Imprimir PDF</a>
            <a href="${lastPdfBlobUrl}" download="${filename}" class="chip-btn" style="text-decoration:none;background:#059669;color:#fff;border-color:#059669;font-weight:700;">⬇ Guardar PDF</a>
          </span>
        `);
        showToast(`PDF ANATI "${filename}" generado (${kb} KB)`);
      } catch (err) {
        console.error('Error al generar PDF ANATI:', err);
        setDxfExportStatus(`<span><strong>⚠ Error al generar PDF:</strong> ${err.message}</span>`, true);
        showToast(`Error al generar PDF: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = prevTxt;
      }
    });

    // ==================== GESTOR DE HOJAS IGN / MOSAICOS ====================
    const ignDialog = $('ignDialog');
    const IGN = global.TopoIGN;

    function syncIgnMapOverlay() {
      if (!IGN || !mapEngine) return;
      const allSheets = IGN.getSheets();
      const activeCount = allSheets.filter(s => s.enabled).length;
      const op = IGN.getOpacity();
      mapEngine.setIgnSheets(allSheets, op);

      $('btnOpenIgnModal').classList.toggle('has-active', activeCount > 0);
      $('ignOpacityBar').classList.toggle('hidden', activeCount === 0 || state.crsMode === 'local');
      $('ignQuickOpacity').value = String(Math.round(op * 100));
      $('ignQuickOpacityVal').textContent = `${Math.round(op * 100)}%`;
      $('ignModalOpacity').value = String(Math.round(op * 100));
      $('ignModalOpacityVal').textContent = `${Math.round(op * 100)}%`;
      $('ignStatusNote').textContent = activeCount > 0
        ? `${activeCount} hoja(s) activa(s) sobre el mapa`
        : 'Ninguna hoja activa en el mapa';
    }

    function renderIgnSheetsList() {
      const container = $('ignSheetsList');
      if (!container || !IGN) return;
      const allSheets = IGN.getSheets();
      const countEl = $('ignSheetsCount');
      if (countEl) countEl.textContent = String(allSheets.length);
      container.innerHTML = '';

      allSheets.forEach((s) => {
        const div = document.createElement('div');
        div.className = `ign-sheet-item${s.enabled ? ' active' : ''}`;
        const b = s.bounds;
        div.innerHTML = `
          <label class="ign-sheet-info" style="cursor:pointer;">
            <input type="checkbox" class="ign-chk" data-ign-id="${s.id}" ${s.enabled ? 'checked' : ''} />
            <div>
              <strong>${s.code} — ${s.name} ${s.builtin ? '<span class="badge">Incluida</span>' : ''}</strong>
              <small>Lat ${b.south.toFixed(4)}°..${b.north.toFixed(4)}° · Lon ${b.west.toFixed(4)}°..${b.east.toFixed(4)}°</small>
            </div>
          </label>
          <div class="row-actions">
            <button type="button" class="tbl-act-btn" data-ign-zoom="${s.id}" title="Centrar mapa en esta hoja">🎯</button>
            ${!s.builtin ? `<button type="button" class="tbl-act-btn" data-ign-dl="${s.id}" title="Descargar JPG recortado para servidor/GitHub">💾</button>` : ''}
            ${!s.builtin ? `<button type="button" class="tbl-act-btn del" data-ign-del="${s.id}" title="Eliminar hoja">✕</button>` : ''}
          </div>
        `;
        container.appendChild(div);
      });

      container.querySelectorAll('.ign-chk').forEach(chk => {
        chk.addEventListener('change', (e) => {
          IGN.setSheetEnabled(e.target.dataset.ignId, e.target.checked);
          syncIgnMapOverlay();
          renderIgnSheetsList();
        });
      });

      container.querySelectorAll('[data-ign-zoom]').forEach(btn => {
        btn.addEventListener('click', () => {
          const s = IGN.getSheets().find(item => item.id === btn.dataset.ignZoom);
          if (!s) return;
          if (!s.enabled) { IGN.setSheetEnabled(s.id, true); syncIgnMapOverlay(); renderIgnSheetsList(); }
          mapEngine.fitLatLngBounds(s.bounds);
          ignDialog.close();
        });
      });

      container.querySelectorAll('[data-ign-dl]').forEach(btn => {
        btn.addEventListener('click', () => {
          const s = IGN.getSheets().find(item => item.id === btn.dataset.ignDl);
          if (!s || !s.url) return;
          const a = document.createElement('a');
          a.href = s.url;
          a.download = `${s.code.replace(/\s+/g, '_')}_${s.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.jpg`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          showToast(`JPG recortado de hoja ${s.code} descargado`);
        });
      });

      container.querySelectorAll('[data-ign-del]').forEach(btn => {
        btn.addEventListener('click', async () => {
          await IGN.deleteUserSheet(btn.dataset.ignDel);
          syncIgnMapOverlay();
          renderIgnSheetsList();
          showToast('Hoja eliminada del mosaico');
        });
      });
    }

    if (IGN) {
      // Detectar automáticamente qué hoja(s) IGN cubren el polígono actual o el centro del mapa
      const detectSuggestedIgnSheets = () => {
        if (state.crsMode === 'local') return { sheets: [], source: 'local' };
        const validPts = (state.points || []).filter(p => Geo && Geo.isPlausibleUtm(p.e, p.n));
        if (validPts.length > 0 && Geo) {
          let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
          for (const p of validPts) {
            const g = Geo.utmToLatLon(p.e, p.n, state.utmZone, state.utmHemi, 'WGS84');
            if (g.lat < minLat) minLat = g.lat;
            if (g.lat > maxLat) maxLat = g.lat;
            if (g.lon < minLon) minLon = g.lon;
            if (g.lon > maxLon) maxLon = g.lon;
          }
          const pad = 0.0018; // ~200 m de holgura por si el lote colinda con otra hoja
          const hits = IGN.findCoveringSheetsInBounds({
            south: minLat - pad,
            north: maxLat + pad,
            west: minLon - pad,
            east: maxLon + pad
          });
          return { sheets: hits, source: 'dibujo' };
        }
        const center = mapEngine && mapEngine.getCenterLatLng ? mapEngine.getCenterLatLng() : null;
        if (center) {
          const sh = IGN.findCoveringSheet(center.lat, center.lon);
          return { sheets: sh ? [sh] : [], source: 'mapa' };
        }
        return { sheets: [], source: 'mapa' };
      };

      const updateSuggestedIgnBanner = () => {
        const res = detectSuggestedIgnSheets();
        const titleEl = $('ignSuggestedTitle');
        const subEl = $('ignSuggestedSub');
        const btnEl = $('btnIgnActivateSuggested');
        const quickBtn = $('btnAutoIgnSheet');

        if (res.source === 'local') {
          if (titleEl) titleEl.textContent = '📍 Sistema Local activo (sin coordenadas geográficas)';
          if (subEl) subEl.textContent = 'Cambia a UTM WGS84 Zona 17N/18N para detectar automáticamente la hoja IGN.';
          if (btnEl) btnEl.disabled = true;
          return res;
        }

        if (res.sheets.length > 0) {
          const names = res.sheets.map(s => `${s.code} (${s.name})`).join(' · ');
          const where = res.source === 'dibujo' ? 'tu dibujo' : 'el centro del mapa';
          if (titleEl) titleEl.textContent = `📍 Hoja sugerida para ${where}: ${names}`;
          if (subEl) subEl.textContent = res.sheets.length === 1
            ? 'Pulsa el botón para activar únicamente esta hoja sin cargar las demás.'
            : `Tu polígono toca ${res.sheets.length} hojas contiguas; se activarán automáticamente para cubrirlo completo.`;
          if (btnEl) {
            btnEl.disabled = false;
            btnEl.textContent = res.sheets.length === 1
              ? `🎯 Activar ${res.sheets[0].code}`
              : `🎯 Activar ${res.sheets.length} Hojas`;
          }
          if (quickBtn) quickBtn.title = `Activar automáticamente la hoja IGN sugerida: ${names}`;
        } else {
          if (titleEl) titleEl.textContent = '📍 Ubicación fuera de las 56 hojas IGN de Chiriquí';
          if (subEl) subEl.textContent = 'Puedes subir el PDF oficial IGN de esa zona en la sección 2 de abajo.';
          if (btnEl) {
            btnEl.disabled = true;
            btnEl.textContent = 'Sin hoja local';
          }
        }
        return res;
      };

      const activateSuggestedIgnSheets = (closeModal = false) => {
        if (state.crsMode === 'local') {
          return showToast('Cambia a UTM WGS84 (Zona 17N/18N) para activar hojas IGN Tommy Guardia.');
        }
        const res = updateSuggestedIgnBanner();
        if (!res.sheets || res.sheets.length === 0) {
          return showToast('Esta zona está fuera de las 56 hojas de Chiriquí cargadas. Puedes subir tu hoja PDF en "Hojas IGN".', 4500);
        }
        const wantedIds = new Set(res.sheets.map(s => s.id));
        IGN.getSheets().forEach(s => IGN.setSheetEnabled(s.id, wantedIds.has(s.id)));
        // Asegurar basemap geográfico si estaba en Plano CAD
        if (mapEngine && mapEngine.basemap === 'cad') {
          document.querySelectorAll('.bm-btn[data-bm]').forEach(b => b.classList.toggle('active', b.dataset.bm === 'satellite'));
          mapEngine.setBasemap('satellite');
        }
        syncIgnMapOverlay();
        renderIgnSheetsList();
        if (closeModal && ignDialog.open) ignDialog.close();
        const names = res.sheets.map(s => `${s.code} — ${s.name}`).join(', ');
        showToast(`✓ Hoja IGN activada: ${names}`, 4000);
      };

      $('btnAutoIgnSheet')?.addEventListener('click', () => activateSuggestedIgnSheets(false));
      $('btnIgnActivateSuggested')?.addEventListener('click', () => activateSuggestedIgnSheets(true));

      // Poblar selector de cuadrantes IGN de Chiriquí
      const qSel = $('ignQuadrantSelect');
      IGN.CHIRIQUI_QUADRANTS.forEach((q, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = `${q.code} — ${q.name} (1:25,000)`;
        qSel.appendChild(opt);
      });
      qSel.addEventListener('change', (e) => {
        if (e.target.value === 'custom') return;
        const q = IGN.CHIRIQUI_QUADRANTS[Number(e.target.value)];
        if (!q) return;
        $('ignNewCode').value = q.code;
        $('ignNewName').value = q.name;
        $('ignSouth').value = q.south.toFixed(6);
        $('ignNorth').value = q.north.toFixed(6);
        $('ignWest').value = q.west.toFixed(6);
        $('ignEast').value = q.east.toFixed(6);
      });

      $('btnOpenIgnModal').addEventListener('click', () => {
        updateSuggestedIgnBanner();
        renderIgnSheetsList();
        syncIgnMapOverlay();
        ignDialog.showModal();
      });

      const handleOpacityChange = (valPct) => {
        const op = IGN.setOpacity(Number(valPct) / 100);
        mapEngine.setIgnOpacity(op);
        $('ignQuickOpacity').value = String(valPct);
        $('ignQuickOpacityVal').textContent = `${valPct}%`;
        $('ignModalOpacity').value = String(valPct);
        $('ignModalOpacityVal').textContent = `${valPct}%`;
      };
      $('ignQuickOpacity').addEventListener('input', (e) => handleOpacityChange(e.target.value));
      $('ignModalOpacity').addEventListener('input', (e) => handleOpacityChange(e.target.value));
      $('btnIgnQuickHide').addEventListener('click', () => {
        IGN.getSheets().forEach(s => IGN.setSheetEnabled(s.id, false));
        syncIgnMapOverlay();
        renderIgnSheetsList();
      });

      const computeMosaicBounds = (list) => {
        if (!list || list.length === 0) return null;
        return {
          south: Math.min(...list.map(s => s.bounds.south)),
          north: Math.max(...list.map(s => s.bounds.north)),
          west: Math.min(...list.map(s => s.bounds.west)),
          east: Math.max(...list.map(s => s.bounds.east))
        };
      };

      $('btnIgnEnableAll').addEventListener('click', () => {
        const all = IGN.getSheets();
        all.forEach(s => IGN.setSheetEnabled(s.id, true));
        syncIgnMapOverlay();
        renderIgnSheetsList();
        showToast(`${all.length} hojas IGN activadas en el mosaico`);
      });

      $('btnIgnDisableAll').addEventListener('click', () => {
        IGN.getSheets().forEach(s => IGN.setSheetEnabled(s.id, false));
        syncIgnMapOverlay();
        renderIgnSheetsList();
        showToast('Capas IGN ocultadas');
      });

      $('btnIgnFitAll').addEventListener('click', () => {
        let active = IGN.getEnabledSheets();
        if (active.length === 0) {
          IGN.getSheets().forEach(s => IGN.setSheetEnabled(s.id, true));
          active = IGN.getEnabledSheets();
          syncIgnMapOverlay();
          renderIgnSheetsList();
        }
        const mb = computeMosaicBounds(active);
        if (mb) mapEngine.fitLatLngBounds(mb);
        ignDialog.close();
      });

      $('btnIgnAddSheet').addEventListener('click', async () => {
        const fileInputEl = $('ignUploadFile');
        const file = fileInputEl.files[0];
        const statusEl = $('ignUploadStatus');
        const south = parseFloat($('ignSouth').value);
        const north = parseFloat($('ignNorth').value);
        const west = parseFloat($('ignWest').value);
        const east = parseFloat($('ignEast').value);

        if (!file) return showToast('Selecciona primero el archivo PDF, JPG o PNG de la hoja IGN.');
        if (![south, north, west, east].every(Number.isFinite) || north <= south || east <= west) {
          return showToast('Selecciona un cuadrante IGN o ingresa las 4 esquinas Lat/Lon válidas.');
        }

        const btn = $('btnIgnAddSheet');
        btn.disabled = true;
        statusEl.textContent = 'Procesando y georreferenciando hoja...';
        try {
          const processed = await IGN.processUploadedSheetFile(file, {
            autoCropIgn25k: $('ignAutoCropPdf').checked
          });
          const code = $('ignNewCode').value.trim() || file.name.replace(/\.[^.]+$/, '');
          const name = $('ignNewName').value.trim() || 'Hoja IGN';
          const saved = await IGN.saveUserSheet({
            code,
            name,
            scale: '1:25,000',
            url: processed.dataUrl,
            bounds: { south, north, west, east },
            enabled: true
          });
          fileInputEl.value = '';
          statusEl.textContent = `✓ ${saved.code} agregada (${processed.width}×${processed.height} px)`;
          renderIgnSheetsList();
          syncIgnMapOverlay();
          mapEngine.fitLatLngBounds(saved.bounds);
          showToast(`Hoja IGN ${saved.code} (${saved.name}) georreferenciada y activada`);
        } catch (err) {
          statusEl.textContent = `Error: ${err.message}`;
          showToast(`Error procesando hoja IGN: ${err.message}`);
        } finally {
          btn.disabled = false;
        }
      });

      // Cargar hojas guardadas en IndexedDB al inicio
      IGN.loadSavedSheets().then(() => {
        if (pendingSharedIgn) applySharedIgn(pendingSharedIgn);
        else syncIgnMapOverlay();
      });
    }

    // ==================== COMPARTIR PLANO (#p=...) Y MIS PLANOS ====================
    const Share = global.TopoShare;
    const shareDialog = $('shareDialog');
    const projectsDialog = $('projectsDialog');
    let pendingSharedIgn = null;

    function applySharedIgn(ignCfg) {
      if (!IGN || !ignCfg) return;
      const wanted = new Set((ignCfg.codes || []).map(c => String(c || '').trim().toUpperCase()));
      IGN.getSheets().forEach(s => {
        const match = wanted.has(String(s.code || '').trim().toUpperCase());
        IGN.setSheetEnabled(s.id, match);
      });
      if (Number.isFinite(Number(ignCfg.opacity))) {
        IGN.setOpacity(Number(ignCfg.opacity));
      }
      syncIgnMapOverlay();
      renderIgnSheetsList();
    }

    function collectProjectPayload({ includeAnati = true, includeIgn = true } = {}) {
      const activeIgnCodes = (includeIgn && IGN)
        ? IGN.getEnabledSheets().map(s => s.code).filter(Boolean)
        : [];
      return {
        projectName: state.projectName || 'Plano_ANATI',
        crsMode: state.crsMode,
        utmZone: state.utmZone,
        utmHemi: state.utmHemi,
        closed: Boolean(state.closed),
        basemap: (includeIgn && mapEngine) ? (mapEngine.basemap || 'satellite') : 'satellite',
        points: state.points.map(p => ({
          id: String(p.id || ''),
          e: Number(p.e) || 0,
          n: Number(p.n) || 0,
          z: Number(p.z) || 0,
          desc: String(p.desc || '')
        })),
        ign: (includeIgn && IGN && activeIgnCodes.length > 0)
          ? { codes: activeIgnCodes, opacity: IGN.getOpacity() }
          : null,
        lotDivision: (state.lotDivision && state.lotDivision.ok)
          ? { numLots: state.lotDivision.numLots, cutAzimuth: state.lotDivision.cutAzimuth }
          : null,
        boundaries: includeAnati ? JSON.parse(JSON.stringify(state.boundaries || {})) : {},
        anati: includeAnati ? readAnatiForm(false) : null,
        tiePoints: includeAnati ? readAnatiTiePoints() : []
      };
    }

    function loadProjectPayload(payload, sourceLabel = 'Plano cargado') {
      if (!payload || !Array.isArray(payload.points) || payload.points.length === 0) {
        showToast('El plano no contiene puntos válidos.');
        return false;
      }

      // Asegurar vista COGO activa si el usuario estaba en Calculadoras
      const cogoNavBtn = document.querySelector('[data-view="cogo"]');
      if (cogoNavBtn && !cogoNavBtn.classList.contains('active')) {
        cogoNavBtn.click();
      }

      state.projectName = payload.projectName || 'Plano_Compartido';
      if ($('projectNameInput')) $('projectNameInput').value = state.projectName;

      state.crsMode = payload.crsMode === 'local' ? 'local' : 'utm';
      state.utmZone = Number(payload.utmZone) || 17;
      state.utmHemi = payload.utmHemi || 'N';
      if (state.crsMode === 'local') {
        state.crsLabel = 'SISTEMA LOCAL (PLANO CAD)';
        if ($('crsSelect')) $('crsSelect').value = 'local';
        if ($('hudCrsBadge')) $('hudCrsBadge').textContent = 'SISTEMA LOCAL';
        $('hudLatLonWrap')?.classList.add('hidden');
      } else {
        state.crsLabel = `UTM WGS84 ZONA ${state.utmZone}${state.utmHemi} (PANAMA)`;
        if ($('crsSelect')) $('crsSelect').value = state.utmZone === 18 ? 'utm18N' : 'utm17N';
        if ($('hudCrsBadge')) $('hudCrsBadge').textContent = `UTM WGS84 · ${state.utmZone}${state.utmHemi}`;
        $('hudLatLonWrap')?.classList.remove('hidden');
      }

      state.points = payload.points.map((p, idx) => ({
        id: String(p.id || (idx + 1)),
        e: Number(p.e) || 0,
        n: Number(p.n) || 0,
        z: Number(p.z) || 0,
        desc: String(p.desc || '')
      }));
      state.closed = payload.closed !== false && state.points.length >= 3;
      state.curves = [];
      state.auxLines = [];
      state.closureInfo = null;
      state.boundaries = payload.boundaries ? JSON.parse(JSON.stringify(payload.boundaries)) : {};
      if ($('chkClosedPoly')) $('chkClosedPoly').checked = state.closed;
      $('bowditchResult')?.classList.add('hidden');

      if (state.points[0]) {
        $('initId').value = state.points[0].id;
        $('initE').value = state.points[0].e.toFixed(3);
        $('initN').value = state.points[0].n.toFixed(3);
        $('initZ').value = (Number(state.points[0].z) || 0).toFixed(2);
        $('initDesc').value = state.points[0].desc || '';
      }

      // Restaurar división de lotes si aplica
      if (payload.lotDivision && payload.lotDivision.numLots >= 2 && state.points.length >= 3) {
        const div = C.subdividePolygonEqualArea(state.points, payload.lotDivision.numLots, payload.lotDivision.cutAzimuth || 0);
        state.lotDivision = div.ok ? div : null;
        if ($('divLotsCount')) $('divLotsCount').value = String(payload.lotDivision.numLots);
      } else {
        state.lotDivision = null;
      }

      // Restaurar datos ANATI (Pie de Plano + Propietarios/Adquirientes + Amarres)
      if (payload.anati && typeof payload.anati === 'object') {
        for (const [k, id] of Object.entries(anatiFieldIds)) {
          if (!$(id)) continue;
          if (k === 'scale') {
            $(id).value = payload.anati.scale ? String(payload.anati.scale) : 'auto';
          } else if (payload.anati[k] !== undefined && payload.anati[k] !== null) {
            $(id).value = String(payload.anati[k]);
          }
        }
        if (Array.isArray(payload.anati.parties) && payload.anati.parties.length > 0) {
          anatiParties = payload.anati.parties.map(p => ({
            name: p.name || '',
            cedula: p.cedula || '',
            role: p.role || 'PROPIETARIO'
          }));
          renderAnatiPartiesList();
        }
        // Si el proyecto guardado/compartido ya trae su propia ubicación política explícita, no la sobreescribir
        if (payload.anati.provincia && payload.anati.corregimiento) {
          const gSaved = getPolygonCentroidLatLon();
          if (gSaved) lastAutoLocKey = `${gSaved.lat.toFixed(3)},${gSaved.lon.toFixed(3)}`;
        } else {
          lastAutoLocKey = '';
        }
      } else {
        lastAutoLocKey = '';
      }

      // Restaurar intersecciones viales de amarre
      const ties = Array.isArray(payload.tiePoints) ? payload.tiePoints : [];
      if ($('anatiTie1E')) $('anatiTie1E').value = ties[0] ? Math.round(ties[0].e) : '';
      if ($('anatiTie1N')) $('anatiTie1N').value = ties[0] ? Math.round(ties[0].n) : '';
      if ($('anatiTie2E')) $('anatiTie2E').value = ties[1] ? Math.round(ties[1].e) : '';
      if ($('anatiTie2N')) $('anatiTie2N').value = ties[1] ? Math.round(ties[1].n) : '';
      renderAnatiBoundariesList();

      // Aplicar CRS y mapa base
      if (mapEngine) {
        mapEngine.setCRS(state.crsMode, state.utmZone, state.utmHemi);
        const rawBm = state.crsMode === 'local' ? 'cad' : (payload.basemap || 'satellite');
        const desiredBm = rawBm === 'streets' ? 'osm' : rawBm;
        const validBm = ['satellite', 'hybrid', 'osm', 'topo', 'cad'].includes(desiredBm) ? desiredBm : 'satellite';
        document.querySelectorAll('.bm-btn[data-bm]').forEach(b => b.classList.toggle('active', b.dataset.bm === validBm));
        mapEngine.setBasemap(validBm);
      }

      // Restaurar hojas IGN activas si el enlace/plano las incluye
      if (payload.ign && Array.isArray(payload.ign.codes)) {
        pendingSharedIgn = payload.ign;
        applySharedIgn(payload.ign);
      } else {
        pendingSharedIgn = null;
      }

      refreshAll(false);
      setTimeout(() => {
        if (mapEngine) {
          mapEngine.invalidateSize();
          mapEngine.fitBounds();
        }
      }, 160);
      showToast(`✓ ${sourceLabel}: "${state.projectName}" (${state.points.length} pts)`, 4200);
      return true;
    }

    async function refreshShareUrl() {
      if (!Share || !$('shareUrlOutput')) return;
      if (state.points.length === 0) {
        $('shareUrlOutput').value = '';
        if ($('shareUrlMeta')) $('shareUrlMeta').textContent = 'Agrega al menos un punto para generar un enlace compartible.';
        return;
      }
      const includeAnati = $('shareOptAnati') ? $('shareOptAnati').checked : true;
      const includeIgn = $('shareOptIgn') ? $('shareOptIgn').checked : true;
      const payload = collectProjectPayload({ includeAnati, includeIgn });
      try {
        const res = await Share.encodeProjectToUrl(payload);
        $('shareUrlOutput').value = res.url;
        const metrics = C.polygonMetrics(state.points, state.closed && state.points.length >= 3);
        const areaTxt = DXF ? DXF.formatAnatiArea(metrics.areaM2) : `${metrics.areaM2.toFixed(2)} m²`;
        const ignNote = (payload.ign && payload.ign.codes.length > 0) ? ` · ${payload.ign.codes.length} hoja(s) IGN` : '';
        if ($('shareUrlMeta')) {
          $('shareUrlMeta').textContent = `✓ Enlace listo (${res.length} caracteres · compresión ${res.method}) · ${state.points.length} pts · ${areaTxt}${ignNote}`;
        }
        if ($('btnShareWhatsApp')) {
          const waText = `📐 Te comparto el plano interactivo "${state.projectName}" (${state.points.length} vértices · ${areaTxt}) en calculos.ricardosanjur.com:\n${res.url}`;
          $('btnShareWhatsApp').href = `https://wa.me/?text=${encodeURIComponent(waText)}`;
        }
      } catch (err) {
        if ($('shareUrlMeta')) $('shareUrlMeta').textContent = `⚠ Error generando enlace: ${err.message}`;
      }
    }

    function copyTextToClipboard(text, okMsg) {
      if (!text) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text)
          .then(() => showToast(okMsg))
          .catch(() => {
            const ta = $('shareUrlOutput');
            if (ta) { ta.select(); document.execCommand('copy'); }
            showToast(okMsg);
          });
      } else {
        const ta = $('shareUrlOutput');
        if (ta) { ta.select(); document.execCommand('copy'); }
        showToast(okMsg);
      }
    }

    function renderSavedProjectsList() {
      const container = $('savedProjectsList');
      if (!container || !Share) return;
      const list = Share.listProjects();
      if ($('savedProjectsCount')) $('savedProjectsCount').textContent = String(list.length);
      container.innerHTML = '';

      if (list.length === 0) {
        container.innerHTML = '<div class="muted-meta" style="padding:12px 0;">Aún no tienes planos guardados en este navegador. Escribe un nombre arriba y pulsa "Guardar Plano Actual".</div>';
        return;
      }

      list.forEach((item) => {
        const card = document.createElement('div');
        card.className = 'saved-proj-card';
        const d = new Date(item.updatedAt || Date.now());
        const dateStr = d.toLocaleDateString('es-PA', { day: '2-digit', month: 'short', year: 'numeric' })
          + ' ' + d.toLocaleTimeString('es-PA', { hour: '2-digit', minute: '2-digit' });
        const areaTxt = DXF ? DXF.formatAnatiArea(item.areaM2 || 0) : `${(item.areaM2 || 0).toFixed(2)} m²`;
        const crsTxt = item.crsMode === 'local' ? 'Local' : `UTM ${item.utmZone || 17}N`;
        const safeName = String(item.name || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');

        card.innerHTML = `
          <div class="saved-proj-info">
            <strong>${safeName}</strong>
            <small>${item.pointsCount || 0} pts · ${areaTxt} · ${crsTxt} · ${dateStr}</small>
          </div>
          <div class="row-actions" style="gap:6px;">
            <button type="button" class="chip-btn" data-proj-open="${item.id}" title="Abrir este plano en el mapa">📂 Abrir</button>
            <button type="button" class="chip-btn" data-proj-link="${item.id}" title="Copiar enlace compartible (#p=...)">🔗 Link</button>
            <button type="button" class="tbl-act-btn del" data-proj-del="${item.id}" title="Eliminar de Mis Planos">✕</button>
          </div>
        `;
        container.appendChild(card);
      });

      container.querySelectorAll('[data-proj-open]').forEach(btn => {
        btn.addEventListener('click', () => {
          const item = Share.listProjects().find(p => p.id === btn.dataset.projOpen);
          if (!item || !item.payload) return;
          loadProjectPayload(item.payload, 'Plano abierto');
          projectsDialog.close();
        });
      });

      container.querySelectorAll('[data-proj-link]').forEach(btn => {
        btn.addEventListener('click', async () => {
          const item = Share.listProjects().find(p => p.id === btn.dataset.projLink);
          if (!item || !item.payload) return;
          try {
            const res = await Share.encodeProjectToUrl(item.payload);
            copyTextToClipboard(res.url, `🔗 Enlace de "${item.name}" copiado al portapapeles`);
          } catch (err) {
            showToast(`Error generando enlace: ${err.message}`);
          }
        });
      });

      container.querySelectorAll('[data-proj-del]').forEach(btn => {
        btn.addEventListener('click', () => {
          Share.deleteProject(btn.dataset.projDel);
          renderSavedProjectsList();
          showToast('Plano eliminado de este navegador');
        });
      });
    }

    if (Share) {
      $('btnOpenShare')?.addEventListener('click', async () => {
        if (state.points.length === 0) {
          return showToast('Agrega o dibuja al menos un punto antes de compartir el plano.');
        }
        shareDialog.showModal();
        await refreshShareUrl();
      });

      $('shareOptAnati')?.addEventListener('change', refreshShareUrl);
      $('shareOptIgn')?.addEventListener('change', refreshShareUrl);

      $('btnCopyShareUrl')?.addEventListener('click', () => {
        const val = $('shareUrlOutput')?.value || '';
        if (!val) return showToast('No hay enlace para copiar.');
        copyTextToClipboard(val, '🔗 Enlace del plano copiado al portapapeles');
      });

      $('btnOpenCadPro')?.addEventListener('click', async () => {
        const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
        const cadBase = isLocal ? 'http://localhost:5175/' : 'https://cad.ricardosanjur.com/';
        if (!Share || state.points.length === 0) {
          window.open(cadBase, '_blank', 'noopener');
          return;
        }
        try {
          const payload = collectProjectPayload({ includeAnati: false, includeIgn: false });
          const res = await Share.encodeProjectToUrl(payload);
          const cadUrl = `${cadBase}${res.hash}`;
          window.open(cadUrl, '_blank', 'noopener');
          showToast(`⚡ Abriendo "${state.projectName}" en CAD Pro (${state.points.length} puntos)...`);
        } catch (err) {
          showToast(`Error abriendo CAD Pro: ${err.message}`);
        }
      });

      $('btnQuickSaveFromShare')?.addEventListener('click', () => {
        if (state.points.length === 0) return showToast('No hay puntos para guardar.');
        const metrics = C.polygonMetrics(state.points, state.closed && state.points.length >= 3);
        const payload = collectProjectPayload({ includeAnati: true, includeIgn: true });
        const saved = Share.saveProject(state.projectName, payload, metrics.areaM2);
        renderSavedProjectsList();
        showToast(`💾 Plano "${saved.name}" guardado en Mis Planos`);
      });

      $('btnOpenProjects')?.addEventListener('click', () => {
        if ($('projSaveName')) $('projSaveName').value = state.projectName || 'Plano_ANATI';
        renderSavedProjectsList();
        projectsDialog.showModal();
      });

      $('btnSaveCurrentProj')?.addEventListener('click', () => {
        if (state.points.length === 0) return showToast('Agrega puntos antes de guardar el plano.');
        const name = ($('projSaveName')?.value || state.projectName || 'Plano_ANATI').trim();
        state.projectName = name;
        if ($('projectNameInput')) $('projectNameInput').value = name;
        const metrics = C.polygonMetrics(state.points, state.closed && state.points.length >= 3);
        const payload = collectProjectPayload({ includeAnati: true, includeIgn: true });
        const saved = Share.saveProject(name, payload, metrics.areaM2);
        renderSavedProjectsList();
        showToast(`💾 Plano "${saved.name}" guardado localmente`);
      });

      $('btnExportProjJson')?.addEventListener('click', () => {
        if (state.points.length === 0) return showToast('No hay puntos para exportar.');
        const payload = collectProjectPayload({ includeAnati: true, includeIgn: true });
        const jsonText = Share.exportProjectJson(payload);
        const clean = (state.projectName || 'Plano_ANATI').replace(/[^a-zA-Z0-9_-]/g, '_');
        IO.downloadFile(`${clean}.topo.json`, jsonText, 'application/json;charset=utf-8');
        showToast(`Respaldo "${clean}.topo.json" descargado`);
      });

      $('btnImportProjJson')?.addEventListener('click', () => {
        $('projJsonFileInput')?.click();
      });

      $('projJsonFileInput')?.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const payload = Share.parseProjectJson(reader.result);
            if (!payload || !payload.points || payload.points.length === 0) {
              return showToast('El archivo JSON no contiene un plano válido.');
            }
            loadProjectPayload(payload, 'Respaldo JSON cargado');
            projectsDialog.close();
          } catch (err) {
            showToast(`Error leyendo JSON: ${err.message}`);
          } finally {
            e.target.value = '';
          }
        };
        reader.readAsText(file);
      });

      tryLoadFromUrlHash = async () => {
        try {
          if (!global.location.hash || !global.location.hash.includes('p=')) return false;
          const decoded = await Share.decodeProjectFromHash(global.location.hash);
          if (!decoded || !decoded.points || decoded.points.length === 0) return false;
          return loadProjectPayload(decoded, 'Plano compartido');
        } catch (err) {
          console.error('Error abriendo enlace compartido:', err);
          showToast(`No se pudo abrir el enlace compartido: ${err.message}`);
          return false;
        }
      };

      global.addEventListener('hashchange', () => {
        if (tryLoadFromUrlHash) tryLoadFromUrlHash();
      });
    }

    // ==================== CENTRO DE AYUDA Y MANUAL INTERACTIVO ====================
    const helpDialog = $('helpDialog');
    if (helpDialog) {
      let activeHelpTab = 'start';
      const setHelpTab = (tabId) => {
        activeHelpTab = tabId;
        helpDialog.querySelectorAll('.help-tab-btn').forEach(b => {
          b.classList.toggle('active', b.dataset.helpTab === tabId);
        });
        helpDialog.querySelectorAll('.help-pane').forEach(p => {
          p.classList.remove('search-visible');
          p.classList.toggle('active', p.dataset.helpPane === tabId);
        });
        helpDialog.querySelectorAll('[data-help-item]').forEach(el => el.classList.remove('hidden'));
      };

      const filterHelp = (queryRaw) => {
        const q = String(queryRaw || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        const countEl = $('helpSearchCount');
        if (!q) {
          if (countEl) countEl.textContent = '';
          setHelpTab(activeHelpTab);
          return;
        }
        let hits = 0;
        helpDialog.querySelectorAll('.help-pane').forEach(pane => {
          let paneHits = 0;
          pane.querySelectorAll('[data-help-item]').forEach(item => {
            const norm = item.textContent.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            const ok = norm.includes(q);
            item.classList.toggle('hidden', !ok);
            if (ok) {
              paneHits++;
              hits++;
              if (item.tagName === 'DETAILS') item.open = true;
            }
          });
          pane.classList.remove('active');
          pane.classList.toggle('search-visible', paneHits > 0);
        });
        if (countEl) {
          countEl.textContent = hits > 0 ? `${hits} resultado(s)` : 'Sin coincidencias';
        }
      };

      $('btnOpenHelp')?.addEventListener('click', () => {
        if ($('helpSearchInput')) $('helpSearchInput').value = '';
        if ($('helpSearchCount')) $('helpSearchCount').textContent = '';
        setHelpTab(activeHelpTab);
        helpDialog.showModal();
      });

      $('helpTabs')?.addEventListener('click', (e) => {
        const btn = e.target.closest('.help-tab-btn');
        if (!btn) return;
        if ($('helpSearchInput')) $('helpSearchInput').value = '';
        if ($('helpSearchCount')) $('helpSearchCount').textContent = '';
        setHelpTab(btn.dataset.helpTab);
      });

      $('helpSearchInput')?.addEventListener('input', (e) => filterHelp(e.target.value));
    }

    // Cerrar modales
    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.addEventListener('click', () => $(btn.dataset.close).close());
    });
  }

  // ==================== ARRANQUE ====================
  function init() {
    mapEngine = new global.TopoMapEngine('leafletMap', 'cadCanvas', {
      onCursorMove: ({ e, n, lat, lon }) => {
        $('hudE').textContent = Number.isFinite(e) ? e.toFixed(3) : '-';
        $('hudN').textContent = Number.isFinite(n) ? n.toFixed(3) : '-';
        if (lat !== null && lon !== null) {
          $('hudLatLon').textContent = `${lat.toFixed(6)}°, ${lon.toFixed(6)}°`;
        }
      },
      onMapPick: (mode, coord) => {
        if (mode === 'initial') {
          $('initE').value = coord.e.toFixed(3);
          $('initN').value = coord.n.toFixed(3);
          if (state.points.length === 0) {
            addPoint({ id: $('initId').value.trim() || '1', e: coord.e, n: coord.n, z: parseFloat($('initZ').value) || 0, desc: $('initDesc').value.trim() }, false);
          } else {
            state.points[0].e = coord.e;
            state.points[0].n = coord.n;
            refreshAll(false);
          }
          setMapPickMode(null);
          showToast(`Coordenada inicial capturada: E ${coord.e.toFixed(3)}, N ${coord.n.toFixed(3)}`);
        } else if (mode === 'addPoint') {
          addPoint({ id: nextAutoPointId(), e: coord.e, n: coord.n, z: 0, desc: 'MAPA' }, false);
          showToast(`Punto agregado en E ${coord.e.toFixed(2)}, N ${coord.n.toFixed(2)}`);
        } else if (mode === 'drawPoly') {
          addPoint({ id: nextAutoPointId(), e: coord.e, n: coord.n, z: 0, desc: 'DIBUJO MAPA' }, false);
          $('pickBannerText').textContent = `Dibujando polígono (${state.points.length} pts) — Clic en vértices, doble clic o Terminar`;
        } else if (mode === 'moveDest') {
          $('moveDestE').value = coord.e.toFixed(3);
          $('moveDestN').value = coord.n.toFixed(3);
          setMapPickMode(null);
          showToast(`Destino capturado: E ${coord.e.toFixed(3)}, N ${coord.n.toFixed(3)}. Pulsa "Trasladar Vértice a Destino".`);
        } else if (mode === 'tie1' || mode === 'tie2') {
          const isFirst = mode === 'tie1';
          const eId = isFirst ? 'anatiTie1E' : 'anatiTie2E';
          const nId = isFirst ? 'anatiTie1N' : 'anatiTie2N';
          if ($(eId)) $(eId).value = Math.round(coord.e);
          if ($(nId)) $(nId).value = Math.round(coord.n);
          setMapPickMode(null);
          if ($('anatiTieStatus')) {
            $('anatiTieStatus').textContent = `✓ Intersección ${isFirst ? '1' : '2'} marcada en mapa: E ${Math.round(coord.e)}, N ${Math.round(coord.n)}`;
          }
          showToast(`Intersección vial ${isFirst ? '1' : '2'} capturada: E ${Math.round(coord.e)}, N ${Math.round(coord.n)}`);
          $('dxfDialog')?.showModal();
        }
      },
      onFinishDraw: () => finishDrawPolygon(),
      onVertexDragMove: (idx, coord) => {
        if (!state.points[idx]) return;
        state.points[idx].e = coord.e;
        state.points[idx].n = coord.n;
        updateMetrics();
      },
      onVertexDragEnd: (idx, coord) => {
        if (!state.points[idx]) return;
        state.points[idx].e = coord.e;
        state.points[idx].n = coord.n;
        if (idx === 0) {
          $('initE').value = coord.e.toFixed(3);
          $('initN').value = coord.n.toFixed(3);
        }
        // Recalcular división de lotes automáticamente si estaba activa
        if (state.lotDivision && state.lotDivision.ok) {
          const updated = C.subdividePolygonEqualArea(state.points, state.lotDivision.numLots, state.lotDivision.cutAzimuth);
          state.lotDivision = updated.ok ? updated : null;
        }
        state.closureInfo = null;
        refreshAll(false);
        showToast(`${state.points[idx].id} movido a E ${coord.e.toFixed(3)}, N ${coord.n.toFixed(3)}`);
      }
    });

    bindEvents();
    if (global.TopoI18n) global.TopoI18n.applyLanguage();
    Promise.resolve(tryLoadFromUrlHash ? tryLoadFromUrlHash() : false).then((loadedFromHash) => {
      if (!loadedFromHash) loadPanamaDemo();
    });

    // Puente para que las Calculadoras Geodésicas puedan graficar puntos directo en el mapa COGO
    global.TopoAppBridge = {
      getCogoPoints: () => state.points.map(p => ({ ...p })),
      onReturnToCogo: () => {
        setTimeout(() => { if (mapEngine) mapEngine.invalidateSize(); }, 60);
      },
      plotPointOnMap: (e, n, z = 0, zone = 17, hemi = 'N', label = 'CALC') => {
        state.crsMode = 'utm';
        state.utmZone = Number(zone) || 17;
        state.utmHemi = hemi || 'N';
        state.crsLabel = `UTM WGS84 ZONA ${state.utmZone}${state.utmHemi}`;
        if (state.utmZone === 17) $('crsSelect').value = 'utm17N';
        else if (state.utmZone === 18) $('crsSelect').value = 'utm18N';
        $('hudCrsBadge').textContent = `UTM WGS84 · ${state.utmZone}${state.utmHemi}`;
        mapEngine.setCRS('utm', state.utmZone, state.utmHemi);
        addPoint({ id: label, e, n, z, desc: 'CALCULADORA' }, false);
        setTimeout(() => {
          mapEngine.invalidateSize();
          mapEngine.focusPoint({ e, n });
        }, 120);
        showToast(`Punto ${label} ubicado en mapa: E ${e.toFixed(3)}, N ${n.toFixed(3)}`);
      },
      loadSurveyOnMap: (pts, zone = 17, hemi = 'N', title = 'Reproyectado_UTM') => {
        if (!pts || pts.length === 0) return;
        state.crsMode = 'utm';
        state.utmZone = Number(zone) || 17;
        state.utmHemi = hemi || 'N';
        state.crsLabel = `UTM WGS84 ZONA ${state.utmZone}${state.utmHemi}`;
        state.projectName = title;
        $('projectNameInput').value = title;
        if (state.utmZone === 17) $('crsSelect').value = 'utm17N';
        else if (state.utmZone === 18) $('crsSelect').value = 'utm18N';
        $('hudCrsBadge').textContent = `UTM WGS84 · ${state.utmZone}${state.utmHemi}`;
        $('hudLatLonWrap').classList.remove('hidden');

        state.points = pts.map(p => ({ ...p }));
        state.closed = pts.length >= 3;
        state.curves = [];
        state.auxLines = [];
        state.lotDivision = null;
        state.closureInfo = null;
        $('chkClosedPoly').checked = state.closed;

        if (state.points[0]) {
          $('initId').value = state.points[0].id;
          $('initE').value = state.points[0].e.toFixed(3);
          $('initN').value = state.points[0].n.toFixed(3);
          $('initZ').value = (Number(state.points[0].z) || 0).toFixed(2);
          $('initDesc').value = state.points[0].desc || '';
        }

        mapEngine.setCRS('utm', state.utmZone, state.utmHemi);
        if (mapEngine.basemap === 'cad') {
          document.querySelectorAll('.bm-btn').forEach(b => b.classList.toggle('active', b.dataset.bm === 'satellite'));
          mapEngine.setBasemap('satellite');
        }
        refreshAll(false);
        setTimeout(() => {
          mapEngine.invalidateSize();
          mapEngine.fitBounds();
        }, 120);
        showToast(`${pts.length} puntos reproyectados cargados en COGO Gráfico`);
      }
    };
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
