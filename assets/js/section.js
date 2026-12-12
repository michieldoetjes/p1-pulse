/**
 * P1Section - controller for a section page (Elektriciteit, Gas, Zon, ...)
 *
 * Drives the markup from components/section.php:
 *   - toolbar: period tabs, back/forward through history, range, temperature
 *   - KPI cards: value, subtitle and change vs the previous period
 *   - chart card: loading / ready / empty / error states, retry
 *   - the live "Nu" card, refreshed while the page is visible
 *
 * State (period, range, page back, temperature) is kept in the URL so a
 * view can be shared or reloaded, and the last period/range/temperature
 * per section is remembered in localStorage.
 *
 * Usage:
 *   const section = P1Section.create({
 *       id: 'gas',
 *       chart,                 // the page's P1Chart, for "Toon als tabel"
 *       load: async (state, isCurrent) => {
 *           // fetch, then if (!isCurrent()) return; render chart + KPIs
 *           return { empty: false, from, to, hasOlder: true };
 *       },
 *       live: async () => { section.setKpi('now', { ... }); }
 *   });
 *   section.init();
 *
 * state = { period, zoom, page, temperature, focus }. page 0 is the newest
 * window, page 1 the one before it, and so on.
 *
 * Drill-down: clicking a bar (or its row in the table view) opens that
 * bucket in the next finer period: a year in months, a month in days, a
 * day in hours. state.focus is then that unit ('2025', '2025-11',
 * '2025-11-14', see P1Utils.focusPeriod), prev/next step through units of
 * the same size and a breadcrumb leads back up. Drilling adds a browser
 * history entry, so the back button goes up a level too. The page's load()
 * receives the focus in state and fetches that unit (P1 Monitor `range`).
 * Pass `drill: false` to turn this off for a page.
 */

(function() {
    'use strict';

    const PERIODS = ['hours', 'days', 'months', 'years'];
    // The finer period a bucket opens in
    const CHILD = { years: 'months', months: 'days', days: 'hours' };
    const STORAGE_PREFIX = 'p1pulse.section.';

    function readStorage(key) {
        try {
            return JSON.parse(localStorage.getItem(key) || 'null');
        } catch (e) {
            return null;
        }
    }

    function writeStorage(key, value) {
        try {
            localStorage.setItem(key, JSON.stringify(value));
        } catch (e) {
            // Storage unavailable (private mode): the URL still carries the state
        }
    }

    function validZoom(period, zoom) {
        return (P1Utils.zoomOptions[period] || []).some(o => o.value === zoom);
    }

    /**
     * Update one KPI card.
     * @param {string} key - data-kpi attribute
     * @param {Object} kpi - { value, sub, delta: { current, previous, goodWhen, previousText, format } }
     *   goodWhen: 'down' (usage, cost) or 'up' (production); omit for neutral
     *   format: formats an absolute difference, shown instead of a
     *   percentage when a percentage means nothing: the previous value is
     *   zero or below (net costs), or so small that the change passes
     *   ±MAX_PERCENT (1,5 → 21,9 kWh is "▲ 20,4 kWh", not "▲ 1360%")
     *   compareLabel: what `previous` is, for the tooltip (default "de vorige periode")
     *   compareText: shown in the card's .kpi-compare line, if it has one
     */
    function setKpi(key, kpi) {
        const el = document.querySelector(`[data-kpi="${key}"]`);
        if (!el) return;

        if (kpi.value !== undefined) el.querySelector('.kpi-value').textContent = kpi.value;
        if (kpi.sub !== undefined) el.querySelector('.kpi-sub').textContent = kpi.sub;
        if (kpi.tone) {
            el.classList.remove('is-import', 'is-export', 'is-net', 'is-solar', 'is-gas', 'is-water', 'is-cost', 'is-neutral');
            el.classList.add(kpi.tone);
        }

        const deltaEl = el.querySelector('.kpi-delta');
        if (deltaEl && 'delta' in kpi) {
            renderDelta(deltaEl, kpi.delta);
            const compareEl = el.querySelector('.kpi-compare');
            if (compareEl) {
                const text = (kpi.delta && kpi.delta.compareText) || '';
                compareEl.textContent = text;
                compareEl.hidden = deltaEl.hidden || !text;
            }
        }
    }

    // Beyond this a percentage stops being readable ("▲ 1385%"), which
    // happens when the previous value is small; show the difference instead
    const MAX_PERCENT = 200;

    function renderDelta(el, delta) {
        el.classList.remove('is-better', 'is-worse', 'is-same');

        const hide = () => {
            el.hidden = true;
            el.textContent = '';
            el.removeAttribute('title');
            el.removeAttribute('aria-label');
        };

        if (!delta || !Number.isFinite(delta.current) || !Number.isFinite(delta.previous)) {
            return hide();
        }

        // A percentage of a zero or negative base means nothing (net costs
        // can be negative), nor does one of a tiny base: show the
        // difference instead, or nothing when there is no way to format it
        const diff = delta.current - delta.previous;
        const percent = delta.previous > 1e-9 ? Math.round((diff / delta.previous) * 100) : null;
        const percentage = percent !== null && Math.abs(percent) <= MAX_PERCENT;
        const format = typeof delta.format === 'function' ? delta.format : null;
        if (!percentage && !format) {
            return hide();
        }

        const change = percentage ? percent : (Math.abs(diff) < 0.005 ? 0 : diff);
        const amount = percentage ? `${Math.abs(change)}%` : format(Math.abs(diff));

        let arrow = '→';
        let direction = 'gelijk aan';
        let cls = 'is-same';

        if (change !== 0) {
            const up = change > 0;
            arrow = up ? '▲' : '▼';
            direction = up ? 'hoger dan' : 'lager dan';
            if (delta.goodWhen) {
                const good = (delta.goodWhen === 'up') === up;
                cls = good ? 'is-better' : 'is-worse';
            }
        }

        el.hidden = false;
        el.classList.add(cls);
        el.textContent = `${arrow} ${amount}`;

        // With a formatter, name both values: "20,41 kWh hoger dan gisteren (21,88 kWh vs 1,47 kWh)"
        const values = delta.previousText
            || (format ? `${format(delta.current)} vs ${format(delta.previous)}` : '');
        const context = `${amount} ${direction} ${delta.compareLabel || 'de vorige periode'}`
            + (values ? ` (${values})` : '');
        el.title = context;
        el.setAttribute('aria-label', context);
    }

    const P1Section = {
        create(config) {
            const root = document;
            const toolbar = root.querySelector('[data-section-toolbar]');
            const card = root.querySelector('[data-chart-card]');

            const section = {
                state: null,
                loadId: 0,
                hasOlder: true,
                liveTimer: null,

                init() {
                    this.state = this.initialState();
                    this.bindToolbar();
                    this.renderToolbar();

                    if (card) {
                        const retry = card.querySelector('[data-retry]');
                        if (retry) retry.addEventListener('click', () => this.reload());
                        this.bindTableToggle();
                    }

                    this.bindDrill();

                    this.reload();
                    this.startLive();
                },

                /**
                 * Drill-down wiring: bar clicks on the chart, and the back
                 * button restoring an earlier level from the URL
                 */
                bindDrill() {
                    if (config.drill === false) return;

                    if (config.chart && typeof config.chart.setSelectable === 'function') {
                        config.chart.setSelectable(
                            (period) => this.canDrill(period),
                            (point, period) => this.drillInto(P1Utils.focusForBucket(point.unixTimestamp, period))
                        );
                    }

                    window.addEventListener('popstate', () => {
                        const next = this.initialState();
                        if (next.focus === this.state.focus && next.period === this.state.period) return;
                        this.state = next;
                        this.hasOlder = true;
                        this.renderToolbar();
                        this.reload();
                    });
                },

                /**
                 * True when buckets of `period` can be opened: the finer
                 * period is one this page offers
                 */
                canDrill(period) {
                    return config.drill !== false && !!CHILD[period] && this.periods().includes(CHILD[period]);
                },

                drillInto(focus) {
                    const period = P1Utils.focusPeriod(focus);
                    if (!period || !this.periods().includes(period)) return;
                    this.navigate({ focus, period }, true);
                },

                /**
                 * One level up: day → month → year → the years overview
                 */
                drillUp() {
                    const { focus } = this.state;
                    if (!focus) return;
                    const parent = P1Utils.focusParent(focus);
                    if (parent && this.periods().includes(P1Utils.focusPeriod(parent))) {
                        this.navigate({ focus: parent, period: P1Utils.focusPeriod(parent) }, true);
                    } else {
                        this.navigate({ focus: null, period: 'years' }, true);
                    }
                },

                /**
                 * Switch focus/period. push: add a history entry (drilling in
                 * or out), otherwise replace the current one.
                 */
                navigate({ focus, period }, push) {
                    if (!this.periods().includes(period)) period = this.periods()[this.periods().length - 1];
                    const leavingFocus = this.state.focus && !focus;
                    this.state.focus = focus || null;
                    this.state.period = period;
                    this.state.page = 0;
                    if (leavingFocus || !validZoom(period, this.state.zoom)) {
                        const stored = readStorage(STORAGE_PREFIX + config.id) || {};
                        this.state.zoom = stored.period === period && validZoom(period, stored.zoom)
                            ? stored.zoom
                            : P1Utils.defaultZooms[period];
                    }
                    this.hasOlder = true;
                    if (push) {
                        try {
                            window.history.pushState(null, '', this.stateUrl());
                        } catch (e) {
                            // History unavailable: reload() still replaces the URL
                        }
                    }
                    this.renderToolbar();
                    this.reload();
                },

                /**
                 * "Toon als tabel": swap the canvas for a table of the same
                 * data (config.chart), remembered per section
                 */
                bindTableToggle() {
                    const button = card.querySelector('[data-table-toggle]');
                    const tableEl = card.querySelector('[data-chart-table]');
                    if (!button || !tableEl || !config.chart) return;

                    const apply = (on) => {
                        button.setAttribute('aria-pressed', on ? 'true' : 'false');
                        card.classList.toggle('shows-table', on);
                        tableEl.hidden = !on;
                        config.chart.showTable(on ? tableEl : null);
                    };

                    apply(!!(readStorage(STORAGE_PREFIX + config.id) || {}).table);

                    button.addEventListener('click', () => {
                        const on = button.getAttribute('aria-pressed') !== 'true';
                        apply(on);
                        const stored = readStorage(STORAGE_PREFIX + config.id) || {};
                        writeStorage(STORAGE_PREFIX + config.id, { ...stored, table: on });
                    });
                },

                /**
                 * URL first, then the remembered choice, then defaults
                 */
                initialState() {
                    const params = new URLSearchParams(window.location.search);
                    const stored = readStorage(STORAGE_PREFIX + config.id) || {};
                    const periods = this.periods();

                    let period = params.get('period') || stored.period || periods[0];
                    if (!periods.includes(period)) period = periods[0];

                    let zoom = parseInt(params.get('range') || stored.zoom, 10);
                    if (!validZoom(period, zoom)) zoom = P1Utils.defaultZooms[period];

                    const page = Math.max(0, parseInt(params.get('offset'), 10) || 0);

                    const temperature = params.has('temp')
                        ? params.get('temp') === '1'
                        : !!stored.temperature;

                    // A drilled-down view: the focus decides the period
                    let focus = params.get('focus');
                    const focusPeriod = P1Utils.focusPeriod(focus);
                    if (config.drill !== false && focusPeriod && periods.includes(focusPeriod)) {
                        period = focusPeriod;
                        if (!validZoom(period, zoom)) zoom = P1Utils.defaultZooms[period];
                    } else {
                        focus = null;
                    }

                    return { period, zoom, page: focus ? 0 : page, temperature, focus };
                },

                /**
                 * Periods this page offers: the tabs section_toolbar() rendered
                 */
                periods() {
                    const tabs = toolbar ? [...toolbar.querySelectorAll('.period-tab')].map(t => t.dataset.period) : [];
                    const offered = PERIODS.filter(p => tabs.includes(p));
                    return offered.length ? offered : PERIODS;
                },

                persistState() {
                    const { period, zoom, temperature, focus } = this.state;
                    const stored = readStorage(STORAGE_PREFIX + config.id) || {};
                    // A drilled-down view lives in the URL only: the next
                    // visit opens the overview that was chosen last
                    writeStorage(STORAGE_PREFIX + config.id, focus
                        ? { ...stored, temperature }
                        : { ...stored, period, zoom, temperature });

                    try {
                        window.history.replaceState(null, '', this.stateUrl());
                    } catch (e) {
                        // Some embedded viewers disallow history changes; state still works
                    }
                },

                stateUrl() {
                    const { period, zoom, page, temperature, focus } = this.state;
                    const params = new URLSearchParams(window.location.search);
                    params.set('period', period);
                    if (focus) {
                        params.set('focus', focus);
                        params.delete('range');
                        params.delete('offset');
                    } else {
                        params.delete('focus');
                        params.set('range', zoom);
                        if (page > 0) params.set('offset', page); else params.delete('offset');
                    }
                    if (temperature) params.set('temp', '1'); else params.delete('temp');
                    return `${window.location.pathname}?${params.toString()}`;
                },

                bindToolbar() {
                    if (!toolbar) return;

                    const tabs = [...toolbar.querySelectorAll('.period-tab')];
                    tabs.forEach((tab, i) => {
                        tab.addEventListener('click', () => this.setPeriod(tab.dataset.period));
                        tab.addEventListener('keydown', (e) => {
                            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                            e.preventDefault();
                            const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
                            next.focus();
                            this.setPeriod(next.dataset.period);
                        });
                    });

                    toolbar.querySelector('[data-nav="prev"]')?.addEventListener('click', () => this.step(1));
                    toolbar.querySelector('[data-nav="next"]')?.addEventListener('click', () => this.step(-1));

                    toolbar.querySelector('[data-drill-crumbs]')?.addEventListener('click', (e) => {
                        const target = e.target.closest('[data-crumb]');
                        if (!target) return;
                        if (target.dataset.crumb === 'up') {
                            this.drillUp();
                        } else if (target.dataset.crumb === 'root') {
                            this.navigate({ focus: null, period: target.dataset.period }, true);
                        } else {
                            this.drillInto(target.dataset.crumb);
                        }
                    });

                    toolbar.querySelector('[data-range-select]')?.addEventListener('change', (e) => {
                        this.setZoom(parseInt(e.target.value, 10));
                    });

                    toolbar.querySelector('[data-toggle="temperature"]')?.addEventListener('click', () => {
                        this.state.temperature = !this.state.temperature;
                        this.renderToolbar();
                        this.reload();
                    });
                },

                renderToolbar() {
                    if (!toolbar) return;
                    const { period, zoom, page, temperature, focus } = this.state;
                    toolbar.classList.toggle('is-focused', !!focus);
                    this.renderCrumbs();

                    toolbar.querySelectorAll('.period-tab').forEach(tab => {
                        const active = tab.dataset.period === period;
                        tab.classList.toggle('active', active);
                        tab.setAttribute('aria-selected', active ? 'true' : 'false');
                        tab.tabIndex = active ? 0 : -1;
                    });

                    const options = P1Utils.zoomOptions[period] || [];

                    const select = toolbar.querySelector('[data-range-select]');
                    if (select) {
                        select.replaceChildren(...options.map(opt => {
                            const o = document.createElement('option');
                            o.value = opt.value;
                            o.textContent = opt.label;
                            o.selected = opt.value === zoom;
                            return o;
                        }));
                    }

                    const buttons = toolbar.querySelector('[data-range-buttons]');
                    if (buttons) {
                        buttons.replaceChildren(...options.map(opt => {
                            const btn = document.createElement('button');
                            btn.type = 'button';
                            btn.className = 'control-button';
                            btn.textContent = opt.label;
                            const active = opt.value === zoom;
                            btn.classList.toggle('active', active);
                            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
                            btn.addEventListener('click', () => this.setZoom(opt.value));
                            return btn;
                        }));
                    }

                    const next = toolbar.querySelector('[data-nav="next"]');
                    if (next) next.disabled = focus ? P1Utils.focusIsCurrent(focus) : page === 0;
                    const prev = toolbar.querySelector('[data-nav="prev"]');
                    if (prev) prev.disabled = !this.hasOlder;

                    const temp = toolbar.querySelector('[data-toggle="temperature"]');
                    if (temp) temp.setAttribute('aria-pressed', temperature ? 'true' : 'false');
                },

                setPeriod(period) {
                    if (!this.periods().includes(period)) return;
                    // A tab leaves a drilled-down view, also its own tab
                    if (this.state.focus) {
                        this.navigate({ focus: null, period }, false);
                        return;
                    }
                    if (period === this.state.period) return;
                    this.state.period = period;
                    this.state.zoom = P1Utils.defaultZooms[period];
                    this.state.page = 0;
                    this.hasOlder = true;
                    this.renderToolbar();
                    this.reload();
                },

                setZoom(zoom) {
                    if (zoom === this.state.zoom || !validZoom(this.state.period, zoom)) return;
                    this.state.zoom = zoom;
                    this.state.page = 0;
                    this.hasOlder = true;
                    this.renderToolbar();
                    this.reload();
                },

                /**
                 * Back (+1) or forward (-1) one window, or with a focus one
                 * unit of the same size (the previous or next month)
                 */
                step(direction) {
                    const { focus } = this.state;
                    if (!focus) {
                        this.setPage(this.state.page + direction);
                        return;
                    }
                    const target = P1Utils.focusShift(focus, -direction);
                    if (direction < 0 && P1Utils.focusIsCurrent(focus)) return;
                    this.state.focus = target;
                    this.hasOlder = true;
                    this.renderToolbar();
                    this.reload();
                },

                /**
                 * Breadcrumb for a drilled-down view:
                 * [↑] Alle jaren / 2025 / nov / 14 nov
                 */
                renderCrumbs() {
                    const el = toolbar.querySelector('[data-drill-crumbs]');
                    if (!el) return;
                    const { focus } = this.state;
                    el.hidden = !focus;
                    if (!focus) {
                        el.replaceChildren();
                        return;
                    }

                    const levels = [];
                    for (let f = focus; f; f = P1Utils.focusParent(f)) levels.unshift(f);

                    const parent = P1Utils.focusParent(focus);
                    const up = document.createElement('button');
                    up.type = 'button';
                    up.className = 'icon-button drill-up';
                    up.dataset.crumb = 'up';
                    const upLabel = `Terug naar ${parent ? P1Utils.focusLabel(parent) : 'alle jaren'}`;
                    up.setAttribute('aria-label', upLabel);
                    up.title = upLabel;
                    up.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="14 9 9 4 4 9"/><path d="M20 20h-7a4 4 0 0 1-4-4V4"/></svg>';

                    const list = document.createElement('ol');
                    list.className = 'drill-crumb-list';

                    const item = (content) => {
                        const li = document.createElement('li');
                        li.appendChild(content);
                        list.appendChild(li);
                    };
                    const button = (label, crumb, extra = {}) => {
                        const b = document.createElement('button');
                        b.type = 'button';
                        b.className = 'drill-crumb';
                        b.dataset.crumb = crumb;
                        Object.assign(b.dataset, extra);
                        b.textContent = label;
                        return b;
                    };

                    if (this.periods().includes('years')) {
                        item(button('Alle jaren', 'root', { period: 'years' }));
                    }
                    levels.forEach(f => {
                        if (f === focus) {
                            const span = document.createElement('span');
                            span.className = 'drill-crumb is-current';
                            span.setAttribute('aria-current', 'page');
                            span.textContent = P1Utils.focusCrumb(f);
                            item(span);
                        } else if (this.periods().includes(P1Utils.focusPeriod(f))) {
                            item(button(P1Utils.focusCrumb(f), f));
                        }
                    });

                    el.replaceChildren(up, list);
                },

                setPage(page) {
                    if (page < 0 || page === this.state.page) return;
                    this.state.page = page;
                    this.renderToolbar();
                    this.reload();
                },

                setCardState(state, message) {
                    if (!card) return;
                    card.dataset.state = state;
                    if (state === 'error') {
                        const text = card.querySelector('[data-error-text]');
                        if (text) text.textContent = message || 'Fout bij ophalen data';
                    }
                },

                setPeriodLabel(from, to) {
                    const label = toolbar && toolbar.querySelector('[data-period-label]');
                    if (!label) return;
                    if (this.state.focus) {
                        label.textContent = P1Utils.focusLabel(this.state.focus);
                        return;
                    }
                    label.textContent = from && to
                        ? P1Utils.formatRange(from, to, this.state.period)
                        : P1Utils.rangeLabel(this.state.period, this.state.zoom);
                },

                /**
                 * Load data for the current state. The page's load() must
                 * check isCurrent() before rendering: a slower response for
                 * an older request is dropped.
                 */
                async reload() {
                    const id = ++this.loadId;
                    const isCurrent = () => id === this.loadId;

                    this.persistState();
                    if (card) card.classList.add('is-busy');
                    this.setCardState(card && card.classList.contains('has-data') ? 'ready' : 'loading');

                    try {
                        const result = await config.load({ ...this.state }, isCurrent);
                        if (!isCurrent()) return;

                        const r = result || {};
                        this.hasOlder = r.hasOlder !== false;
                        this.setPeriodLabel(r.from, r.to);
                        this.renderToolbar();

                        if (r.empty) {
                            this.setCardState('empty');
                        } else {
                            if (card) card.classList.add('has-data');
                            this.setCardState('ready');
                        }
                    } catch (error) {
                        if (!isCurrent()) return;
                        P1Logger.error(`[${config.id}] load failed:`, error);
                        this.setCardState('error', error && error.userMessage);
                    } finally {
                        if (isCurrent() && card) card.classList.remove('is-busy');
                    }
                },

                setKpi(key, kpi) {
                    P1Section.setKpi(key, kpi);
                },

                /**
                 * Refresh the live "Nu" card while the page is visible
                 */
                startLive() {
                    if (!config.live) return;

                    const interval = Math.max(window.P1MonConfig?.updateInterval || 10000, 10000);
                    const tick = () => config.live().catch(err => P1Logger.warn(`[${config.id}] live update failed:`, err));

                    const start = () => {
                        if (this.liveTimer) return;
                        tick();
                        this.liveTimer = setInterval(tick, interval);
                    };
                    const stop = () => {
                        clearInterval(this.liveTimer);
                        this.liveTimer = null;
                    };

                    document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
                    window.addEventListener('beforeunload', stop);
                    if (!document.hidden) start();
                }
            };

            return section;
        },

        /**
         * Update any KPI card (section pages and dashboard), see setKpi() above
         */
        setKpi,

        /**
         * Error with a message meant for the user (shown in the chart card)
         */
        userError(message) {
            const error = new Error(message);
            error.userMessage = message;
            return error;
        }
    };

    window.P1Section = P1Section;

})();
