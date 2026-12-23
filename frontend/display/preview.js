(function () {
  'use strict';

  const POLL_INTERVAL_MS = 1500;
  const RESIZE_DELAY_MS = 120;
  const TOAST_DURATION_MS = 2600;
  const DEFAULT_LOAD_ERROR = 'Не удалось загрузить панель.';
  const ACTION_TOAST = 'Действие виджета выполнено';
  const CHART_VALUES = [12, 18, 9, 22, 17, 25, 20, 28, 24, 30, 26, 33];
  const BMS_CELLS = [3248, 3251, 3246, 3249];
  const BMS_TEMPERATURES = [221, 224, 219, 222];
  const CELL_RANGE_MIN = 2500;
  const CELL_RANGE_MAX = 3650;

  const FALLBACK_TITLES = {
    bms: 'BMS',
    info: 'Информация',
    chart: 'График',
    switch: 'Переключатель',
    button: 'Действие',
  };

  const DEFAULT_TITLES = {
    bms: "'BMS'",
    info: "'Информация'",
    chart: "'График'",
    switch: "'Переключатель'",
    button: "'Действие'",
  };

  const ICONS = {
    bms: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="7" width="17" height="10" rx="2"></rect><path d="M22 10.5v3"></path><path d="M6 10v4M10 10v4M14 10v4"></path></svg>',
    info: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M12 11v5"></path><path d="M12 8v.5"></path></svg>',
    chart: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19V5"></path><path d="M4 19h16"></path><path d="M7 15l4-4 3 3 5-6"></path></svg>',
    switch: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 3L5 14h6l-1 7 9-12h-6z"></path></svg>',
    button: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 3L5 14h6l-1 7 9-12h-6z"></path></svg>',
    default: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"></rect></svg>',
  };

  const app = document.getElementById('app');
  if (!app) return;

  const params = new URLSearchParams(location.search);
  const token = (params.get('token') || '').trim();

  const state = {
    tiles: [],
    signature: '',
    hasContent: false,
    inFlight: false,
    stopped: false,
    messageKey: '',
  };

  const widgetState = Object.create(null);

  let bannerEl = null;
  let bannerTextEl = null;
  let contentEl = null;
  let gridEl = null;
  let rendered = [];
  let pollTimer = null;
  let resizeTimer = null;
  let toastEl = null;
  let toastTimer = null;

  const makeEl = function (tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  };

  const setText = function (el, text) {
    const value = text === undefined || text === null ? '' : String(text);
    if (el.textContent !== value) el.textContent = value;
  };

  const finiteNumber = function (value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) ? number : fallback;
  };

  const clampNumber = function (value, min, max) {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  };

  const parseStringLiteral = function (value, fallback) {
    let source = '';
    if (typeof value === 'string') {
      source = value;
    } else if (value && typeof value === 'object' && typeof value.expr === 'string') {
      source = value.expr;
    } else {
      return fallback;
    }

    const trimmed = source.trim();
    if (trimmed.length >= 2) {
      const quote = trimmed.charAt(0);
      if ((quote === "'" || quote === '"') && trimmed.charAt(trimmed.length - 1) === quote) {
        return trimmed.slice(1, -1).replace(/\\(['"\\])/g, '$1');
      }
    }
    return fallback;
  };

  const tileBindings = function (tile) {
    const config = tile && tile.config && typeof tile.config === 'object' ? tile.config : {};
    return config.bindings && typeof config.bindings === 'object' ? config.bindings : {};
  };

  const tileTitle = function (tile) {
    const fallback = FALLBACK_TITLES[tile.type] || tile.type || 'Плитка';
    return parseStringLiteral(tileBindings(tile).title, fallback);
  };

  const tileSubtitle = function (tile) {
    return parseStringLiteral(tileBindings(tile).subtitle, '');
  };

  const defaultTiles = function () {
    const layout = [
      { type: 'bms', x: 0, y: 0, w: 6, h: 4 },
      { type: 'info', x: 6, y: 0, w: 3, h: 3 },
      { type: 'chart', x: 9, y: 0, w: 3, h: 3 },
      { type: 'switch', x: 6, y: 3, w: 3, h: 2 },
      { type: 'button', x: 9, y: 3, w: 3, h: 2 },
    ];
    const tiles = [];
    for (let index = 0; index < layout.length; index += 1) {
      const item = layout[index];
      const id = 'default-' + item.type;
      const bindings = {
        title: DEFAULT_TITLES[item.type],
        subtitle: "''",
      };
      if (item.type === 'button') bindings.label = "'Выполнить действие'";
      tiles.push({
        id: id,
        type: item.type,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        config: {
          id: id,
          type: item.type,
          provider: 'demo',
          bindings: bindings,
          units: {},
        },
      });
    }
    return tiles;
  };

  const parseTiles = function (raw) {
    if (!Array.isArray(raw)) return null;
    const tiles = [];
    for (let index = 0; index < raw.length; index += 1) {
      const item = raw[index];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const type = typeof item.type === 'string' && item.type ? item.type : 'unknown';
      const id = typeof item.id === 'string' && item.id
        ? item.id
        : 'tile-' + index + '-' + type;
      const config = item.config && typeof item.config === 'object' && !Array.isArray(item.config)
        ? item.config
        : { id: id, type: type, bindings: {} };
      tiles.push({
        id: id,
        type: type,
        x: Math.max(0, Math.round(finiteNumber(item.x, 0))),
        y: Math.max(0, Math.round(finiteNumber(item.y, 0))),
        w: Math.max(1, Math.round(finiteNumber(item.w, 1))),
        h: Math.max(1, Math.round(finiteNumber(item.h, 1))),
        config: config,
      });
    }
    return tiles.length ? tiles : null;
  };

  const sortTiles = function (tiles) {
    const list = tiles.slice();
    list.sort(function (first, second) {
      if (first.y !== second.y) return first.y - second.y;
      if (first.x !== second.x) return first.x - second.x;
      if (first.id === second.id) return 0;
      return first.id < second.id ? -1 : 1;
    });
    return list;
  };

  const buildSignature = function (tiles) {
    const parts = [];
    for (let index = 0; index < tiles.length; index += 1) {
      const tile = tiles[index];
      let configText = '';
      try {
        configText = JSON.stringify(tile.config || {});
      } catch (error) {
        void error;
        configText = '';
      }
      parts.push([
        tile.id,
        tile.type,
        tile.x,
        tile.y,
        tile.w,
        tile.h,
        configText,
      ].join(':'));
    }
    return parts.join('|');
  };

  const layoutMode = function () {
    const width = window.innerWidth || document.documentElement.clientWidth || 0;
    if (width >= 1000) return 'wide';
    if (width >= 640) return 'medium';
    return 'phone';
  };

  const phoneMinHeight = function (height) {
    const value = 64 + height * 20;
    return clampNumber(value, 96, 140);
  };

  const applyLayout = function () {
    if (!gridEl) return;
    const mode = layoutMode();
    gridEl.className = 'tiles-grid layout-' + mode;

    for (let index = 0; index < rendered.length; index += 1) {
      const entry = rendered[index];
      const tile = entry.tile;
      const el = entry.el;

      if (mode === 'wide') {
        const x = clampNumber(Math.round(tile.x), 0, 11);
        let w = clampNumber(Math.round(tile.w), 1, 12);
        if (x + w > 12) w = 12 - x;
        const y = clampNumber(Math.round(tile.y), 0, 99);
        const h = clampNumber(Math.round(tile.h), 1, 24);
        el.style.gridColumn = (x + 1) + ' / span ' + w;
        el.style.gridRow = (y + 1) + ' / span ' + h;
        el.style.minHeight = '';
      } else if (mode === 'medium') {
        let span = Math.round(tile.w * 6 / 12);
        span = clampNumber(span, 1, 6);
        el.style.gridColumn = 'span ' + span;
        el.style.gridRow = '';
        el.style.minHeight = phoneMinHeight(tile.h) + 'px';
      } else {
        const span = tile.w >= 6 ? 4 : tile.w >= 3 ? 2 : 1;
        el.style.gridColumn = 'span ' + span;
        el.style.gridRow = '';
        el.style.minHeight = phoneMinHeight(tile.h) + 'px';
      }
    }
  };

  const createHeader = function (tile) {
    const header = makeEl('header', 'tile-header');
    const icon = makeEl('span', 'tile-icon tile-icon-' + tile.type);
    icon.innerHTML = ICONS[tile.type] || ICONS.default;
    header.appendChild(icon);

    const heading = makeEl('div', 'tile-heading');
    heading.appendChild(makeEl('h2', 'tile-title', tileTitle(tile)));
    const subtitle = tileSubtitle(tile);
    if (subtitle) heading.appendChild(makeEl('p', 'tile-subtitle', subtitle));

    header.appendChild(heading);
    return header;
  };

  const createMetric = function (item, className) {
    const metric = makeEl('div', className || 'metric');
    metric.appendChild(makeEl('span', 'metric-label', item.label));
    const row = makeEl('div', 'metric-value-row');
    row.appendChild(makeEl('span', 'metric-value', item.value));
    if (item.unit) row.appendChild(makeEl('span', 'metric-unit', item.unit));
    metric.appendChild(row);
    return metric;
  };

  const createBmsBody = function () {
    const body = makeEl('div', 'tile-body bms-body');

    const voltage = 12984 / 1000;
    const current = -125 / 100;
    const soc = 78;
    const capacity = 5200 / 100;
    const fullCapacity = 10000 / 100;
    const power = Math.round(voltage * current);
    const remainingMinutes = Math.round((capacity / Math.abs(current)) * 60);
    const hours = Math.floor(remainingMinutes / 60);
    const minutes = remainingMinutes % 60;

    const summary = makeEl('div', 'bms-summary');
    const gauge = makeEl('div', 'gauge');
    const radius = 30;
    const circumference = 2 * Math.PI * radius;
    const dash = (soc / 100) * circumference;
    gauge.innerHTML = '<svg viewBox="0 0 76 76" aria-hidden="true">'
      + '<circle cx="38" cy="38" r="' + radius + '" fill="none" stroke="rgba(255,255,255,0.12)" stroke-width="7"></circle>'
      + '<circle cx="38" cy="38" r="' + radius + '" fill="none" stroke="#28b7f0" stroke-width="7" stroke-linecap="round" stroke-dasharray="' + dash.toFixed(1) + ' ' + circumference.toFixed(1) + '" transform="rotate(-90 38 38)"></circle>'
      + '</svg>';
    const gaugeCenter = makeEl('div', 'gauge-center');
    gaugeCenter.appendChild(makeEl('span', 'gauge-value', soc + '%'));
    gaugeCenter.appendChild(makeEl('span', 'gauge-label', 'Заряд'));
    gauge.appendChild(gaugeCenter);
    summary.appendChild(gauge);

    const info = makeEl('div', 'bms-info');
    const statusRow = makeEl('div', 'bms-status-row');
    const badge = makeEl('span', 'badge badge-info');
    badge.appendChild(makeEl('span', 'badge-dot'));
    badge.appendChild(document.createTextNode('Разряд'));
    statusRow.appendChild(badge);
    info.appendChild(statusRow);

    const capacityLine = makeEl('p', 'bms-capacity');
    capacityLine.appendChild(makeEl('strong', '', capacity.toFixed(1)));
    capacityLine.appendChild(document.createTextNode(' / ' + fullCapacity.toFixed(1) + ' Ah'));
    info.appendChild(capacityLine);
    info.appendChild(makeEl('p', 'bms-time', 'До разряда: ' + hours + ' h ' + minutes + ' m'));
    summary.appendChild(info);
    body.appendChild(summary);

    const metrics = makeEl('div', 'metrics-row');
    metrics.appendChild(createMetric({ label: 'Напряжение', value: voltage.toFixed(2), unit: 'V' }));
    metrics.appendChild(createMetric({ label: 'Ток', value: current.toFixed(2), unit: 'A' }));
    metrics.appendChild(createMetric({ label: 'Мощность', value: String(power), unit: 'W' }));
    body.appendChild(metrics);

    const cellsSection = makeEl('div', 'bms-section');
    cellsSection.appendChild(makeEl('div', 'section-label', 'Ячейки'));
    const cellsGrid = makeEl('div', 'cell-grid');
    for (let index = 0; index < BMS_CELLS.length; index += 1) {
      const cell = BMS_CELLS[index];
      const cellEl = makeEl('div', 'cell-item');
      const row = makeEl('div', 'cell-row');
      row.appendChild(makeEl('span', 'cell-index', '#' + (index + 1)));
      row.appendChild(makeEl('span', 'cell-value', (cell / 1000).toFixed(3) + ' V'));
      cellEl.appendChild(row);
      const bar = makeEl('div', 'bar');
      const fill = makeEl('div', 'bar-fill');
      const percent = clampNumber(((cell - CELL_RANGE_MIN) / (CELL_RANGE_MAX - CELL_RANGE_MIN)) * 100, 0, 100);
      fill.style.width = percent.toFixed(1) + '%';
      bar.appendChild(fill);
      cellEl.appendChild(bar);
      cellsGrid.appendChild(cellEl);
    }
    cellsSection.appendChild(cellsGrid);
    body.appendChild(cellsSection);

    const tempsSection = makeEl('div', 'bms-section');
    tempsSection.appendChild(makeEl('div', 'section-label', 'Температуры'));
    const tempsGrid = makeEl('div', 'temps-grid');
    for (let index = 0; index < BMS_TEMPERATURES.length; index += 1) {
      const tempEl = makeEl('div', 'temp-item');
      tempEl.appendChild(makeEl('span', 'temp-label', 'T' + (index + 1)));
      tempEl.appendChild(makeEl('span', 'temp-value', (BMS_TEMPERATURES[index] / 10).toFixed(1) + ' °C'));
      tempsGrid.appendChild(tempEl);
    }
    tempsSection.appendChild(tempsGrid);
    body.appendChild(tempsSection);

    return body;
  };

  const createInfoBody = function () {
    const body = makeEl('div', 'tile-body info-body');
    const grid = makeEl('div', 'info-grid');
    const items = [
      { label: 'Температура', value: '23.4', unit: '°C' },
      { label: 'Влажность', value: '46', unit: '%' },
      { label: 'CO₂', value: '612', unit: 'ppm' },
      { label: 'Мощность', value: '1.8', unit: 'kW' },
    ];
    for (let index = 0; index < items.length; index += 1) {
      grid.appendChild(createMetric(items[index]));
    }
    body.appendChild(grid);
    return body;
  };

  const createChartBody = function (tile) {
    const body = makeEl('div', 'tile-body chart-body');
    const lastValue = CHART_VALUES[CHART_VALUES.length - 1];
    const minValue = Math.min.apply(Math, CHART_VALUES);
    const maxValue = Math.max.apply(Math, CHART_VALUES);
    const unit = parseStringLiteral(tileBindings(tile).unit, '');

    const valueRow = makeEl('div', 'chart-value-row');
    valueRow.appendChild(makeEl('span', 'chart-value', String(lastValue)));
    if (unit) valueRow.appendChild(makeEl('span', 'chart-unit', unit));
    body.appendChild(valueRow);

    const range = maxValue - minValue || 1;
    const points = [];
    for (let index = 0; index < CHART_VALUES.length; index += 1) {
      const x = (index / (CHART_VALUES.length - 1)) * 100;
      const y = 100 - ((CHART_VALUES[index] - minValue) / range) * 100;
      points.push(x.toFixed(2) + ',' + y.toFixed(2));
    }
    const polyline = points.join(' ');
    const areaPath = 'M0,100 L' + points.join(' L') + ' L100,100 Z';
    const sparkline = makeEl('div', 'sparkline-wrap');
    sparkline.innerHTML = '<svg class="sparkline" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="График: ' + minValue + ' … ' + maxValue + '">'
      + '<path d="' + areaPath + '" fill="rgba(40,183,240,0.12)"></path>'
      + '<polyline points="' + polyline + '" fill="none" stroke="#28b7f0" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"></polyline>'
      + '</svg>';
    body.appendChild(sparkline);

    const labels = makeEl('div', 'chart-labels');
    labels.appendChild(makeEl('span', '', String(minValue)));
    labels.appendChild(makeEl('span', '', String(maxValue)));
    body.appendChild(labels);
    return body;
  };

  const createSwitchBody = function (tile) {
    const body = makeEl('div', 'tile-body switch-body');
    if (!widgetState[tile.id]) widgetState[tile.id] = { on: true };
    const local = widgetState[tile.id];

    const row = makeEl('div', 'switch-row');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'switch-toggle';
    toggle.setAttribute('role', 'switch');
    toggle.appendChild(makeEl('span', 'switch-knob'));
    const stateLabel = makeEl('span', 'switch-state');

    const renderToggle = function () {
      toggle.className = 'switch-toggle' + (local.on ? ' is-on' : '');
      toggle.setAttribute('aria-checked', local.on ? 'true' : 'false');
      setText(stateLabel, local.on ? 'Вкл' : 'Выкл');
    };

    toggle.addEventListener('click', function () {
      local.on = !local.on;
      renderToggle();
    });
    renderToggle();

    row.appendChild(toggle);
    row.appendChild(stateLabel);
    body.appendChild(row);
    return body;
  };

  const createButtonBody = function (tile) {
    const body = makeEl('div', 'tile-body button-body');
    const label = parseStringLiteral(tileBindings(tile).label, 'Выполнить действие');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'action-button';
    button.textContent = label;
    button.addEventListener('click', function () {
      showToast(ACTION_TOAST);
    });
    body.appendChild(button);
    return body;
  };

  const createUnknownBody = function (tile) {
    const body = makeEl('div', 'tile-body');
    body.appendChild(makeEl('p', 'muted', 'Тип: ' + tile.type));
    return body;
  };

  const createTile = function (tile) {
    const article = makeEl('article', 'tile tile-' + tile.type);
    article.appendChild(createHeader(tile));

    if (tile.type === 'bms') article.appendChild(createBmsBody());
    else if (tile.type === 'info') article.appendChild(createInfoBody());
    else if (tile.type === 'chart') article.appendChild(createChartBody(tile));
    else if (tile.type === 'switch') article.appendChild(createSwitchBody(tile));
    else if (tile.type === 'button') article.appendChild(createButtonBody(tile));
    else article.appendChild(createUnknownBody(tile));

    return article;
  };

  const showToast = function (message) {
    if (!toastEl) {
      toastEl = makeEl('div', 'toast');
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      app.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.className = 'toast is-visible';
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = null;
      if (toastEl) toastEl.className = 'toast';
    }, TOAST_DURATION_MS);
  };

  const buildShell = function () {
    bannerEl = makeEl('div', 'banner');
    bannerEl.hidden = true;
    bannerTextEl = makeEl('span', 'banner-text');
    const retryButton = document.createElement('button');
    retryButton.type = 'button';
    retryButton.className = 'button button-small';
    retryButton.textContent = 'Повторить';
    retryButton.addEventListener('click', function () {
      load();
    });
    bannerEl.appendChild(bannerTextEl);
    bannerEl.appendChild(retryButton);

    contentEl = makeEl('div', 'content');
    app.appendChild(bannerEl);
    app.appendChild(contentEl);
  };

  const showBanner = function (message) {
    setText(bannerTextEl, message);
    bannerEl.hidden = false;
  };

  const hideBanner = function () {
    bannerEl.hidden = true;
    setText(bannerTextEl, '');
  };

  const showMessage = function (message, withRetry) {
    const key = message + '|' + (withRetry ? '1' : '0');
    if (state.messageKey === key && contentEl.firstChild) return;
    state.messageKey = key;
    state.signature = '';
    state.hasContent = false;
    gridEl = null;
    rendered = [];
    contentEl.textContent = '';

    const card = makeEl('section', 'card message-card');
    card.appendChild(makeEl('p', 'message-text', message));

    if (withRetry) {
      const retryButton = document.createElement('button');
      retryButton.type = 'button';
      retryButton.className = 'button';
      retryButton.textContent = 'Повторить';
      retryButton.addEventListener('click', function () {
        load();
      });
      card.appendChild(retryButton);
    }

    contentEl.appendChild(card);
  };

  const readErrorMessage = async function (response, fallback) {
    try {
      const body = await response.json();
      if (body) {
        if (typeof body.error === 'string' && body.error) return body.error;
        if (body.error && typeof body.error.message === 'string' && body.error.message) return body.error.message;
        if (typeof body.message === 'string' && body.message) return body.message;
      }
    } catch (error) {
      // Response body may not be JSON.
      void error;
    }
    return response.statusText || fallback;
  };

  const rebuildGrid = function (tiles) {
    contentEl.textContent = '';
    state.messageKey = '';
    gridEl = makeEl('section', 'tiles-grid');
    rendered = [];

    for (let index = 0; index < tiles.length; index += 1) {
      const tile = tiles[index];
      const el = createTile(tile);
      rendered.push({ tile: tile, el: el });
      gridEl.appendChild(el);
    }

    contentEl.appendChild(gridEl);
    applyLayout();
  };

  const renderTiles = function (tiles) {
    const sorted = sortTiles(tiles);
    state.tiles = sorted;
    const signature = buildSignature(sorted);
    if (!gridEl || signature !== state.signature) {
      rebuildGrid(sorted);
      state.signature = signature;
    }
    state.hasContent = true;
  };

  const load = async function () {
    if (state.stopped || state.inFlight) return;
    state.inFlight = true;
    try {
      const response = await fetch('/api/v1/mobile/preview', {
        headers: { Authorization: 'Bearer ' + token },
        credentials: 'omit',
        cache: 'no-store',
      });
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, DEFAULT_LOAD_ERROR));
      }
      const body = await response.json();
      let rawTiles = null;
      if (body && Array.isArray(body.tiles)) rawTiles = body.tiles;
      else if (Array.isArray(body)) rawTiles = body;

      const parsed = parseTiles(rawTiles);
      hideBanner();
      renderTiles(parsed || defaultTiles());
    } catch (error) {
      const message = error && error.message ? String(error.message) : DEFAULT_LOAD_ERROR;
      if (state.hasContent) showBanner(message);
      else showMessage(message, true);
    } finally {
      state.inFlight = false;
    }
  };

  const onResize = function () {
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      resizeTimer = null;
      applyLayout();
    }, RESIZE_DELAY_MS);
  };

  const startPolling = function () {
    if (pollTimer !== null) return;
    pollTimer = setInterval(function () {
      load();
    }, POLL_INTERVAL_MS);
  };

  const stopPolling = function () {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    state.stopped = true;
  };

  window.addEventListener('resize', onResize);
  window.addEventListener('pagehide', stopPolling);
  window.addEventListener('beforeunload', stopPolling);

  buildShell();

  if (!token) {
    showMessage('Нет токена доступа к панели.', false);
    return;
  }

  showMessage('Загрузка панели…', false);
  load();
  startPolling();
})();
