(function () {
  'use strict';

  const POLL_INTERVAL_MS = 1500;
  const GRID_ROW_PX = 64;
  const MIN_WIDGET_HEIGHT_PX = 96;
  const DEFAULT_LOAD_ERROR = 'Не удалось загрузить панель.';
  const DEFAULT_ACTION_ERROR = 'Не удалось выполнить команду';
  const STATUS_LABELS = {
    live: 'онлайн',
    stale: 'устарело',
    unknown: 'нет данных',
    error: 'ошибка',
    offline: 'офлайн',
  };
  const READ_ONLY_TYPES = { info: true, custom: true, chart: true };

  const app = document.getElementById('app');
  if (!app) return;

  const params = new URLSearchParams(location.search);
  const token = (params.get('token') || '').trim();
  const routeDeviceId = (params.get('deviceId') || '').trim();

  const readPanelId = function () {
    const match = /^\/display\/([^/]+)\/?$/.exec(location.pathname);
    if (!match) return null;
    let raw = match[1];
    try {
      raw = decodeURIComponent(raw);
    } catch (error) {
      void error;
      return null;
    }
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 ? id : null;
  };

  const panelId = readPanelId();
  const state = {
    panel: null,
    entities: {},
    signature: '',
    messageKey: '',
    widgets: Object.create(null),
    pending: Object.create(null),
    errors: Object.create(null),
    inFlight: false,
    refreshQueued: false,
    queuedResolvers: [],
    stopped: false,
  };

  let bannerEl = null;
  let bannerTextEl = null;
  let contentEl = null;
  let gridEl = null;
  let pollTimer = null;

  const setText = function (el, text) {
    const value = text === undefined || text === null ? '' : String(text);
    if (el.textContent !== value) el.textContent = value;
  };

  const finiteNumber = function (value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) ? number : fallback;
  };

  const posValue = function (widget, key, fallback) {
    const pos = widget && widget.pos ? widget.pos : null;
    if (!pos) return fallback;
    return finiteNumber(pos[key], fallback);
  };

  const clampWidth = function (value) {
    const width = Math.round(finiteNumber(value, 1));
    return Math.min(12, Math.max(1, width));
  };

  const widgetKey = function (widget, index) {
    return widget && widget.id !== undefined && widget.id !== null && widget.id !== ''
      ? String(widget.id)
      : 'widget-' + index;
  };

  const buildShell = function () {
    bannerEl = document.createElement('div');
    bannerEl.className = 'banner';
    bannerEl.hidden = true;

    bannerTextEl = document.createElement('span');
    bannerTextEl.className = 'banner-text';

    const retryButton = document.createElement('button');
    retryButton.type = 'button';
    retryButton.className = 'button button-small';
    retryButton.textContent = 'Повторить';
    retryButton.addEventListener('click', function () {
      load();
    });

    bannerEl.appendChild(bannerTextEl);
    bannerEl.appendChild(retryButton);

    contentEl = document.createElement('div');
    contentEl.className = 'content';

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
    state.widgets = Object.create(null);
    gridEl = null;
    contentEl.textContent = '';

    const card = document.createElement('section');
    card.className = 'card message-card';
    const text = document.createElement('p');
    text.className = 'message-text';
    text.textContent = message;
    card.appendChild(text);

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

  const actionErrorMessage = function (result) {
    if (!result) return '';
    const error = result.error;
    if (typeof error === 'string') return error;
    if (error && typeof error.message === 'string') return error.message;
    return '';
  };

  const sortWidgets = function (widgets) {
    const list = Array.isArray(widgets) ? widgets.slice() : [];
    list.sort(function (first, second) {
      const firstY = posValue(first, 'y', 0);
      const secondY = posValue(second, 'y', 0);
      if (firstY !== secondY) return firstY - secondY;
      return posValue(first, 'x', 0) - posValue(second, 'x', 0);
    });
    return list;
  };

  const buildSignature = function (widgets) {
    const parts = [];
    for (let index = 0; index < widgets.length; index += 1) {
      const widget = widgets[index];
      parts.push([
        widgetKey(widget, index),
        widget && widget.type ? String(widget.type) : '',
        widget && widget.entityId ? String(widget.entityId) : '',
        posValue(widget, 'x', 0),
        posValue(widget, 'y', 0),
        posValue(widget, 'w', 1),
        posValue(widget, 'h', 1),
      ].join(':'));
    }
    return parts.join('|');
  };

  const displayValue = function (entity) {
    if (!entity) return '—';
    const get = entity.get;
    if (get) {
      if (get.display !== undefined && get.display !== null) return String(get.display);
      if (get.value !== undefined && get.value !== null) return String(get.value);
    }
    return '—';
  };

  const getEntityNumber = function (entity) {
    if (!entity || !entity.get) return undefined;
    const value = entity.get.value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    return undefined;
  };

  const isPendingFor = function (entityId, entity) {
    if (state.pending[entityId]) return true;
    return Boolean(entity && entity.set && entity.set.pending);
  };

  const errorFor = function (entityId, entity) {
    if (state.errors[entityId]) return state.errors[entityId];
    if (entity && entity.set && entity.set.error && typeof entity.set.error.message === 'string') {
      return entity.set.error.message;
    }
    return '';
  };

  const splitEntityId = function (value) {
    if (typeof value !== 'string') return null;
    const slash = value.indexOf('/');
    if (slash <= 0 || slash === value.length - 1) return null;
    return {
      deviceId: value.slice(0, slash),
      entityKey: value.slice(slash + 1),
    };
  };

  const actionTarget = function (entity) {
    const parts = splitEntityId(entity && entity.id ? entity.id : '');
    let deviceId = entity && typeof entity.deviceId === 'string' && entity.deviceId ? entity.deviceId : '';
    let entityKey = entity && typeof entity.key === 'string' && entity.key ? entity.key : '';
    if (!deviceId && parts) deviceId = parts.deviceId;
    if (!entityKey && parts) entityKey = parts.entityKey;
    if (!deviceId && routeDeviceId) deviceId = routeDeviceId;
    return { deviceId: deviceId, entityKey: entityKey };
  };

  const submitAction = async function (entity, value) {
    const target = actionTarget(entity);
    const response = await fetch('/api/v1/mobile/action', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      credentials: 'omit',
      body: JSON.stringify({
        deviceId: target.deviceId,
        entityKey: target.entityKey,
        value: value,
      }),
    });

    let result = null;
    try {
      result = await response.json();
    } catch (error) {
      void error;
      result = null;
    }

    if (!response.ok) {
      throw new Error(actionErrorMessage(result) || response.statusText || DEFAULT_ACTION_ERROR);
    }
    if (result && (result.status === 'failed' || result.status === 'timeout')) {
      throw new Error(actionErrorMessage(result) || DEFAULT_ACTION_ERROR);
    }

    await load();
  };

  const createControlWidget = function (widget, key) {
    const entityId = widget.entityId ? String(widget.entityId) : '';
    const type = widget.type;

    const article = document.createElement('article');
    article.className = 'card widget';

    const titleEl = document.createElement('h2');
    titleEl.className = 'widget-title';
    article.appendChild(titleEl);

    const controlWrap = document.createElement('div');
    controlWrap.className = 'control-wrap';

    const statusEl = document.createElement('div');
    statusEl.className = 'control-status';
    statusEl.setAttribute('aria-live', 'polite');

    const unavailableEl = document.createElement('p');
    unavailableEl.className = 'unavailable';
    unavailableEl.textContent = 'Недоступно';
    unavailableEl.hidden = true;
    article.appendChild(unavailableEl);

    const controller = {
      key: key,
      type: type,
      entityId: entityId,
      el: article,
      titleEl: titleEl,
      controlWrap: controlWrap,
      statusEl: statusEl,
      unavailableEl: unavailableEl,
      entity: null,
      draft: null,
      dragging: false,
      dirty: false,
      focused: false,
      sentValue: null,
      baselineValue: undefined,
      unit: '',
      items: [],
      itemsSignature: '',
      updateControl: null,
      setDisabled: null,
      onSuccess: null,
      onError: null,
    };

    const sendCommand = function (value) {
      if (state.pending[entityId]) return;
      if (!controller.entity) return;
      state.pending[entityId] = true;
      state.errors[entityId] = '';
      render();
      submitAction(controller.entity, value).then(
        function () {
          state.pending[entityId] = false;
          if (controller.onSuccess) controller.onSuccess();
          render();
        },
        function (error) {
          state.pending[entityId] = false;
          state.errors[entityId] = error && error.message ? String(error.message) : DEFAULT_ACTION_ERROR;
          if (controller.onError) controller.onError();
          render();
        }
      );
    };

    const applyStatus = function (pending, error) {
      if (pending) {
        setText(controller.statusEl, 'Отправка…');
        controller.statusEl.className = 'control-status';
        return;
      }
      setText(controller.statusEl, error);
      controller.statusEl.className = error ? 'control-status is-error' : 'control-status';
    };

    if (type === 'button') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button';
      button.textContent = 'Переключить';
      button.addEventListener('click', function () {
        if (isPendingFor(entityId, controller.entity)) return;
        const entity = controller.entity;
        const current = entity && entity.get ? entity.get.value : undefined;
        let next;
        if (typeof current === 'boolean') next = !current;
        else if (typeof current === 'number') next = current === 0 ? 1 : 0;
        else next = !current;
        sendCommand(next);
      });
      controlWrap.appendChild(button);
      controlWrap.appendChild(statusEl);
      controller.setDisabled = function (disabled) {
        button.disabled = disabled;
      };
      controller.updateControl = function (entity) {
        button.setAttribute('aria-label', entity && entity.name ? String(entity.name) : 'Переключить');
      };
      article.appendChild(controlWrap);
    } else if (type === 'dimmer') {
      const row = document.createElement('div');
      row.className = 'control-row';

      const range = document.createElement('input');
      range.type = 'range';
      range.className = 'range';

      const label = document.createElement('span');
      label.className = 'value-label';

      const updateLabel = function () {
        const value = controller.draft !== null ? controller.draft : range.value;
        setText(label, value + controller.unit);
      };

      range.addEventListener('input', function () {
        controller.draft = range.value;
        controller.dragging = true;
        updateLabel();
      });

      range.addEventListener('change', function () {
        const raw = range.value;
        controller.draft = raw;
        controller.dragging = false;
        const numeric = Number(raw);
        if (!Number.isFinite(numeric)) return;
        controller.sentValue = numeric;
        controller.baselineValue = getEntityNumber(controller.entity);
        updateLabel();
        sendCommand(numeric);
      });

      row.appendChild(range);
      row.appendChild(label);
      controlWrap.appendChild(row);
      controlWrap.appendChild(statusEl);

      controller.setDisabled = function (disabled) {
        range.disabled = disabled;
      };
      controller.onError = function () {
        controller.draft = null;
        controller.dragging = false;
        controller.sentValue = null;
        controller.baselineValue = undefined;
      };
      controller.updateControl = function (entity, pending) {
        const constraints = entity && entity.set && entity.set.constraints ? entity.set.constraints : {};
        const min = finiteNumber(constraints.min, 0);
        const max = finiteNumber(constraints.max, 100);
        const step = finiteNumber(constraints.step, 1);
        range.min = String(min);
        range.max = String(max);
        range.step = String(step);
        range.setAttribute('aria-label', entity && entity.name ? String(entity.name) : 'Значение');
        controller.unit = typeof constraints.unit === 'string' ? constraints.unit : '';

        const incoming = getEntityNumber(entity);
        if (controller.draft !== null && !controller.dragging && !pending && controller.sentValue !== null) {
          const arrived = incoming !== undefined
            && (incoming === controller.sentValue
              || (controller.baselineValue !== undefined && incoming !== controller.baselineValue));
          if (arrived) {
            controller.draft = null;
            controller.sentValue = null;
            controller.baselineValue = undefined;
          }
        }

        const target = controller.draft !== null
          ? controller.draft
          : (incoming !== undefined ? String(incoming) : String(min));

        if (controller.draft === null || !controller.dragging) {
          if (range.value !== target) range.value = target;
        }
        updateLabel();
      };
      article.appendChild(controlWrap);
    } else if (type === 'list') {
      const select = document.createElement('select');
      select.className = 'select-input';

      select.addEventListener('change', function () {
        const selected = select.value;
        const items = controller.items;
        let picked = null;
        for (let index = 0; index < items.length; index += 1) {
          if (String(items[index].value) === selected) {
            picked = items[index];
            break;
          }
        }
        controller.draft = selected;
        sendCommand(picked ? picked.value : selected);
      });

      controlWrap.appendChild(select);
      controlWrap.appendChild(statusEl);

      const setItems = function (items) {
        const normalized = [];
        for (let index = 0; index < items.length; index += 1) {
          const item = items[index] || {};
          normalized.push({
            name: item.name === undefined || item.name === null ? String(item.value) : String(item.name),
            value: item.value,
          });
        }
        const signature = JSON.stringify(normalized);
        if (signature === controller.itemsSignature) return;
        controller.itemsSignature = signature;
        controller.items = items;
        select.textContent = '';
        if (!normalized.length) {
          const empty = document.createElement('option');
          empty.value = '';
          empty.textContent = '—';
          select.appendChild(empty);
          return;
        }
        for (let index = 0; index < normalized.length; index += 1) {
          const option = document.createElement('option');
          option.value = String(normalized[index].value);
          option.textContent = normalized[index].name;
          select.appendChild(option);
        }
      };

      controller.setDisabled = function (disabled) {
        select.disabled = disabled;
      };
      controller.onError = function () {
        controller.draft = null;
      };
      controller.onSuccess = function () {
        controller.draft = null;
      };
      controller.updateControl = function (entity, pending) {
        const constraints = entity && entity.set && entity.set.constraints ? entity.set.constraints : {};
        const rawItems = Array.isArray(constraints.items) ? constraints.items : [];
        controller.items = rawItems;
        setItems(rawItems);
        select.setAttribute('aria-label', entity && entity.name ? String(entity.name) : 'Выбор');

        if (controller.draft !== null && pending) {
          if (select.value !== controller.draft) select.value = controller.draft;
          return;
        }
        controller.draft = null;

        let desired = '';
        const value = entity && entity.get ? entity.get.value : undefined;
        if (value !== undefined && value !== null && rawItems.length) {
          desired = String(value);
        }
        if (select.value !== desired) select.value = desired;
      };
      article.appendChild(controlWrap);
    } else if (type === 'input') {
      const row = document.createElement('div');
      row.className = 'control-row';

      const textInput = document.createElement('input');
      textInput.type = 'text';
      textInput.className = 'text-input';

      const submitButton = document.createElement('button');
      submitButton.type = 'button';
      submitButton.className = 'button';
      submitButton.textContent = 'Отправить';

      const sendInput = function () {
        if (isPendingFor(entityId, controller.entity)) return;
        if (!controller.entity) return;
        controller.draft = textInput.value;
        controller.dirty = true;
        sendCommand(textInput.value);
      };

      textInput.addEventListener('input', function () {
        controller.draft = textInput.value;
        controller.dirty = true;
      });
      textInput.addEventListener('focus', function () {
        controller.focused = true;
      });
      textInput.addEventListener('blur', function () {
        controller.focused = false;
        if (!state.stopped && state.panel) render();
      });
      textInput.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' || event.keyCode === 13) {
          event.preventDefault();
          sendInput();
        }
      });
      submitButton.addEventListener('click', sendInput);

      row.appendChild(textInput);
      row.appendChild(submitButton);
      controlWrap.appendChild(row);
      controlWrap.appendChild(statusEl);

      controller.setDisabled = function (disabled) {
        textInput.disabled = disabled;
        submitButton.disabled = disabled;
      };
      controller.onSuccess = function () {
        controller.dirty = false;
        controller.draft = null;
      };
      controller.updateControl = function (entity) {
        textInput.setAttribute('aria-label', entity && entity.name ? String(entity.name) : 'Значение');
        const value = entity && entity.get ? entity.get.value : undefined;
        if (controller.draft === null && !controller.dirty && !controller.focused) {
          const text = typeof value === 'string'
            ? value
            : value === undefined || value === null ? '' : String(value);
          if (textInput.value !== text) textInput.value = text;
        } else if (controller.draft !== null && !controller.focused) {
          if (textInput.value !== controller.draft) textInput.value = controller.draft;
        }
      };
      article.appendChild(controlWrap);
    } else {
      controlWrap.appendChild(statusEl);
      controller.setDisabled = function () {};
      controller.updateControl = function () {};
      article.appendChild(controlWrap);
    }

    controller.update = function (entity) {
      controller.entity = entity;
      setText(controller.titleEl, entity && entity.name ? String(entity.name) : '');
      const available = Boolean(entity && entity.set && entity.available);
      controller.controlWrap.hidden = !available;
      controller.unavailableEl.hidden = available;
      if (!available) return;

      const pending = isPendingFor(entityId, entity);
      const error = errorFor(entityId, entity);
      applyStatus(pending, error);
      if (controller.setDisabled) controller.setDisabled(pending);
      if (controller.updateControl) controller.updateControl(entity, pending);
    };

    return controller;
  };

  const createReadOnlyWidget = function (widget, key) {
    const article = document.createElement('article');
    article.className = 'card widget';

    const titleEl = document.createElement('h2');
    titleEl.className = 'widget-title';
    article.appendChild(titleEl);

    const body = document.createElement('div');
    body.className = 'widget-body';

    const statusEl = document.createElement('div');
    statusEl.className = 'status-badge';
    statusEl.hidden = true;

    const dot = document.createElement('span');
    dot.className = 'status-dot';
    const statusTextEl = document.createElement('span');
    statusEl.appendChild(dot);
    statusEl.appendChild(statusTextEl);

    const valueEl = document.createElement('p');
    valueEl.className = 'widget-value';

    body.appendChild(statusEl);
    body.appendChild(valueEl);
    article.appendChild(body);

    return {
      key: key,
      el: article,
      update: function (entity) {
        setText(titleEl, entity && entity.name ? String(entity.name) : '');
        const get = entity && entity.get ? entity.get : null;
        const status = get ? get.status : '';
        if (status && status !== 'live') {
          statusEl.hidden = false;
          statusEl.className = 'status-badge status-' + String(status);
          setText(statusTextEl, STATUS_LABELS[status] || String(status));
        } else {
          statusEl.hidden = true;
          setText(statusTextEl, '');
        }
        setText(valueEl, displayValue(entity));
      },
    };
  };

  const createWidget = function (widget, key) {
    if (READ_ONLY_TYPES[widget.type]) return createReadOnlyWidget(widget, key);
    return createControlWidget(widget, key);
  };

  const updateWidgets = function (widgets) {
    for (let index = 0; index < widgets.length; index += 1) {
      const widget = widgets[index];
      const key = widgetKey(widget, index);
      const controller = state.widgets[key];
      if (!controller) continue;
      const entity = widget.entityId && state.entities[widget.entityId]
        ? state.entities[widget.entityId]
        : null;
      controller.update(entity);
    }
  };

  const rebuildGrid = function (widgets) {
    contentEl.textContent = '';
    state.messageKey = '';
    gridEl = document.createElement('section');
    gridEl.className = 'widget-grid';

    const controllers = Object.create(null);
    for (let index = 0; index < widgets.length; index += 1) {
      const widget = widgets[index];
      const key = widgetKey(widget, index);
      const controller = createWidget(widget, key);
      const width = clampWidth(widget.pos ? widget.pos.w : 1);
      const height = posValue(widget, 'h', 0);
      const minHeight = Math.max(MIN_WIDGET_HEIGHT_PX, Math.max(0, height) * GRID_ROW_PX);
      controller.el.style.gridColumn = 'span ' + width + ' / span ' + width;
      controller.el.style.minHeight = minHeight + 'px';
      controllers[key] = controller;
      gridEl.appendChild(controller.el);
    }

    state.widgets = controllers;
    contentEl.appendChild(gridEl);
  };

  const render = function () {
    if (!state.panel) return;
    const widgets = sortWidgets(state.panel.widgets);
    if (!widgets.length) {
      showMessage('Панель пуста', false);
      return;
    }
    const signature = buildSignature(widgets);
    if (signature !== state.signature || !gridEl) {
      rebuildGrid(widgets);
      state.signature = signature;
    }
    updateWidgets(widgets);
  };

  const doLoad = async function () {
    if (panelId === null || !token) return;
    try {
      const response = await fetch('/api/v1/mobile/panels/' + encodeURIComponent(String(panelId)), {
        headers: { Authorization: 'Bearer ' + token },
        credentials: 'omit',
        cache: 'no-store',
      });
      if (!response.ok) {
        throw new Error(await readErrorMessage(response, DEFAULT_LOAD_ERROR));
      }
      const snapshot = await response.json();
      if (!snapshot || !snapshot.panel) throw new Error(DEFAULT_LOAD_ERROR);
      state.panel = snapshot.panel;
      state.entities = snapshot.entities && typeof snapshot.entities === 'object' ? snapshot.entities : {};
      hideBanner();
      render();
    } catch (error) {
      const message = error && error.message ? String(error.message) : DEFAULT_LOAD_ERROR;
      if (state.panel) showBanner(message);
      else showMessage(message, true);
    }
  };

  const load = async function () {
    if (state.stopped) return;
    if (state.inFlight) {
      state.refreshQueued = true;
      return new Promise(function (resolve) {
        state.queuedResolvers.push(resolve);
      });
    }
    state.inFlight = true;
    try {
      await doLoad();
    } finally {
      state.inFlight = false;
    }
    if (state.refreshQueued && !state.stopped) {
      state.refreshQueued = false;
      const resolvers = state.queuedResolvers;
      state.queuedResolvers = [];
      await load();
      for (let index = 0; index < resolvers.length; index += 1) resolvers[index]();
    }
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

  window.addEventListener('pagehide', stopPolling);
  window.addEventListener('beforeunload', stopPolling);

  buildShell();

  if (!token) {
    showMessage('Нет токена доступа к панели.', false);
    return;
  }
  if (panelId === null) {
    showMessage('Некорректный идентификатор панели.', false);
    return;
  }

  showMessage('Загрузка панели…', false);
  load();
  startPolling();
})();
