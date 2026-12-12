/**
 * P1Utils - shared helpers for all pages
 *
 * Period configuration, Dutch date formatting, number formatting, design
 * token access and small DOM helpers. Charts live in p1chart.js, the
 * period/range controls in section.js.
 */

(function() {
    'use strict';

    const P1Utils = {
        // Range options per period (first one is the default)
        zoomOptions: {
            hours: [
                { value: 24, label: '24 uur' },
                { value: 48, label: '48 uur' },
                { value: 72, label: '72 uur' }
            ],
            days: [
                { value: 7, label: '7 dagen' },
                { value: 14, label: '14 dagen' },
                { value: 30, label: '30 dagen' }
            ],
            months: [
                { value: 12, label: '12 maanden' },
                { value: 24, label: '24 maanden' }
            ],
            years: [
                { value: 5, label: '5 jaar' },
                { value: 10, label: '10 jaar' }
            ]
        },

        defaultZooms: {
            hours: 24,
            days: 7,
            months: 12,
            years: 5
        },

        periodLabels: {
            hours: 'uren',
            days: 'dagen',
            months: 'maanden',
            years: 'jaren'
        },

        periodLabelsSingular: {
            hours: 'uur',
            days: 'dag',
            months: 'maand',
            years: 'jaar'
        },

        dayNames: ['Zondag', 'Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag'],
        monthNamesShort: ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'],
        monthNamesFull: ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'],
        monthNamesCapitalized: ['Januari', 'Februari', 'Maart', 'April', 'Mei', 'Juni', 'Juli', 'Augustus', 'September', 'Oktober', 'November', 'December'],

        /**
         * "Laatste 24 uren", "Laatste 12 maanden"
         */
        rangeLabel(period, zoom) {
            return `Laatste ${zoom} ${this.periodLabels[period] || 'periodes'}`;
        },

        /**
         * Parse a timestamp as P1 Monitor and the solar API deliver them:
         * unix seconds (number or numeric string) or 'YYYY-MM-DD HH:MM:SS'.
         */
        toDate(value) {
            if (value === null || value === undefined || value === '') return null;
            if (typeof value === 'number' || /^\d+$/.test(String(value))) {
                return new Date(parseInt(value, 10) * 1000);
            }
            const date = new Date(String(value).replace(' ', 'T'));
            return isNaN(date.getTime()) ? null : date;
        },

        /**
         * Short label for chart axes
         */
        formatXAxisLabel(date, period, isPhone) {
            if (period === 'hours') {
                return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
            } else if (period === 'days') {
                return `${date.getDate()} ${this.monthNamesShort[date.getMonth()]}`;
            } else if (period === 'months') {
                return isPhone
                    ? this.monthNamesShort[date.getMonth()]
                    : `${this.monthNamesShort[date.getMonth()]} ${date.getFullYear()}`;
            } else if (period === 'years') {
                return `${date.getFullYear()}`;
            }
            return '';
        },

        /**
         * Full label for tooltip titles
         */
        formatTooltipTime(date, period) {
            if (period === 'hours') {
                const hours = String(date.getHours()).padStart(2, '0');
                const minutes = String(date.getMinutes()).padStart(2, '0');
                return `${this.dayNames[date.getDay()]} ${hours}:${minutes}`;
            } else if (period === 'days') {
                return `${date.getDate()} ${this.monthNamesFull[date.getMonth()]} ${date.getFullYear()}`;
            } else if (period === 'months') {
                return `${this.monthNamesCapitalized[date.getMonth()]} ${date.getFullYear()}`;
            } else if (period === 'years') {
                return `${date.getFullYear()}`;
            }
            return date.toLocaleString('nl-NL');
        },

        /**
         * When a peak happened, at the precision of the period:
         * "17:00", "27 apr", "apr 2025", "2025".
         * withTime: for momentary peaks (power), always give the moment:
         * "17:00" within hours, otherwise "27 apr 13:05".
         */
        formatPeakTime(value, period, withTime = false) {
            const date = this.toDate(value);
            if (!date) return '--';

            const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
            if (period === 'hours') {
                return time;
            } else if (withTime) {
                return `${date.getDate()} ${this.monthNamesShort[date.getMonth()]} ${time}`;
            } else if (period === 'days') {
                return `${date.getDate()} ${this.monthNamesShort[date.getMonth()]}`;
            } else if (period === 'months') {
                return `${this.monthNamesShort[date.getMonth()]} ${date.getFullYear()}`;
            }
            return String(date.getFullYear());
        },

        /**
         * Label for the window shown in the toolbar, from the first and last
         * bucket timestamps (unix seconds):
         *   hours   "14 jan 10:00 – 15 jan 09:00" (one date if on the same day)
         *   days    "8 – 14 jan", "28 dec 2025 – 3 jan 2026"
         *   months  "jan – dec 2025", "feb 2024 – jan 2025"
         *   years   "2021 – 2025"
         */
        formatRange(from, to, period) {
            const a = this.toDate(from);
            const b = this.toDate(to);
            if (!a || !b) return '';

            const nowYear = new Date().getFullYear();
            const mon = (d) => this.monthNamesShort[d.getMonth()];
            const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
            const sameDay = a.toDateString() === b.toDateString();
            const sameYear = a.getFullYear() === b.getFullYear();

            if (period === 'hours') {
                return sameDay
                    ? `${a.getDate()} ${mon(a)} ${hm(a)} – ${hm(b)}`
                    : `${a.getDate()} ${mon(a)} ${hm(a)} – ${b.getDate()} ${mon(b)} ${hm(b)}`;
            }
            if (period === 'days') {
                if (sameYear && a.getMonth() === b.getMonth()) {
                    return `${a.getDate()} – ${b.getDate()} ${mon(b)}${b.getFullYear() !== nowYear ? ' ' + b.getFullYear() : ''}`;
                }
                if (sameYear) {
                    return `${a.getDate()} ${mon(a)} – ${b.getDate()} ${mon(b)}${b.getFullYear() !== nowYear ? ' ' + b.getFullYear() : ''}`;
                }
                return `${a.getDate()} ${mon(a)} ${a.getFullYear()} – ${b.getDate()} ${mon(b)} ${b.getFullYear()}`;
            }
            if (period === 'months') {
                return sameYear
                    ? `${mon(a)} – ${mon(b)} ${b.getFullYear()}`
                    : `${mon(a)} ${a.getFullYear()} – ${mon(b)} ${b.getFullYear()}`;
            }
            return a.getFullYear() === b.getFullYear() ? `${a.getFullYear()}` : `${a.getFullYear()} – ${b.getFullYear()}`;
        },

        /**
         * Key that identifies the bucket a timestamp falls in, used to join
         * weather data onto energy data
         */
        getPeriodKey(timestamp, period) {
            const date = new Date(timestamp * 1000);
            if (period === 'hours') {
                return Math.floor(timestamp / 3600);
            } else if (period === 'days') {
                return date.toDateString();
            } else if (period === 'months') {
                return date.getFullYear() + '-' + (date.getMonth() + 1);
            } else if (period === 'years') {
                return date.getFullYear();
            }
            return timestamp;
        },

        // ====================================================================
        // Drill-down ("focus"): one calendar unit shown in its sub-buckets.
        //   'YYYY'        a year in months
        //   'YYYY-MM'     a month in days
        //   'YYYY-MM-DD'  a day in hours
        // The same string is P1 Monitor's `range` filter, which selects every
        // record whose local timestamp starts with it.
        // ====================================================================

        /**
         * Period the focus is shown in, or null for an invalid focus
         */
        focusPeriod(focus) {
            if (typeof focus !== 'string') return null;
            if (/^\d{4}$/.test(focus)) return 'months';
            if (/^\d{4}-(0[1-9]|1[0-2])$/.test(focus)) return 'days';
            if (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(focus)) return 'hours';
            return null;
        },

        /**
         * Focus to open when a bucket of `period` is selected (the bucket's
         * own calendar unit), or null when the period has no finer level
         */
        focusForBucket(timestamp, period) {
            const date = this.toDate(timestamp);
            if (!date) return null;
            const y = String(date.getFullYear());
            const m = String(date.getMonth() + 1).padStart(2, '0');
            const d = String(date.getDate()).padStart(2, '0');
            if (period === 'years') return y;
            if (period === 'months') return `${y}-${m}`;
            if (period === 'days') return `${y}-${m}-${d}`;
            return null;
        },

        /**
         * The focus one level up ('2025-11-14' → '2025-11'), null above a year
         */
        focusParent(focus) {
            if (!this.focusPeriod(focus)) return null;
            return focus.length > 4 ? focus.slice(0, focus.length - 3) : null;
        },

        /**
         * The same unit `n` steps later (or earlier for negative n):
         * focusShift('2025-01', -1) → '2024-12'
         */
        focusShift(focus, n) {
            const parts = focus.split('-').map(Number);
            const date = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);
            if (parts.length === 1) date.setFullYear(date.getFullYear() + n);
            else if (parts.length === 2) date.setMonth(date.getMonth() + n);
            else date.setDate(date.getDate() + n);
            return this.focusForBucket(date.getTime() / 1000, ['years', 'months', 'days'][parts.length - 1]);
        },

        /**
         * True when the focus is the unit we are in now, or later
         */
        focusIsCurrent(focus) {
            const now = this.focusForBucket(Date.now() / 1000, ['years', 'months', 'days'][focus.split('-').length - 1]);
            return focus >= now;
        },

        /**
         * Number of buckets in the focus: 12 months, 28-31 days, 24 hours
         */
        focusBuckets(focus) {
            const parts = focus.split('-').map(Number);
            if (parts.length === 1) return 12;
            if (parts.length === 2) return new Date(parts[0], parts[1], 0).getDate();
            return 24;
        },

        /**
         * Toolbar label: "2025", "november 2025", "vrijdag 14 november 2025"
         */
        focusLabel(focus) {
            const parts = focus.split('-').map(Number);
            if (parts.length === 1) return String(parts[0]);
            if (parts.length === 2) return `${this.monthNamesFull[parts[1] - 1]} ${parts[0]}`;
            const date = new Date(parts[0], parts[1] - 1, parts[2]);
            return `${this.dayNames[date.getDay()].toLowerCase()} ${parts[2]} ${this.monthNamesFull[parts[1] - 1]} ${parts[0]}`;
        },

        /**
         * Short label for one level of the breadcrumb: "2025", "nov", "14 nov"
         */
        focusCrumb(focus) {
            const parts = focus.split('-').map(Number);
            if (parts.length === 1) return String(parts[0]);
            if (parts.length === 2) return this.monthNamesShort[parts[1] - 1];
            return `${parts[2]} ${this.monthNamesShort[parts[1] - 1]}`;
        },

        /**
         * Rows (P1 Monitor or solar API) that fall inside the focus. Guards
         * against an API that ignores `range`: rows outside it are dropped
         * rather than shown under the wrong label.
         * @param {Array} rows
         * @param {string} focus
         * @param {Function} timeOf - row → timestamp (unix seconds or local string)
         */
        rowsInFocus(rows, focus, timeOf) {
            if (!Array.isArray(rows)) return [];
            const period = { 4: 'years', 7: 'months', 10: 'days' }[focus.length];
            return rows.filter(row => this.focusForBucket(timeOf(row), period) === focus);
        },

        /**
         * Tariffs in EUR, as configured in P1 Monitor (see config.php):
         * { import, export } per kWh, { gas, water } per m³.
         * Used only for estimates when P1 Monitor has no financial data.
         */
        tariffs() {
            const c = window.P1MonConfig || {};
            return {
                import: c.electricityCostPerKwh ?? 0.30,
                export: c.electricityExportPerKwh ?? c.electricityCostPerKwh ?? 0.30,
                gas: c.gasCostPerM3 ?? 1.50,
                water: c.waterCostPerM3 ?? 0
            };
        },

        /**
         * Estimated net electricity cost: bought minus delivered back
         */
        estimateElectricityCost(importKWh, exportKWh) {
            const t = this.tariffs();
            return importKWh * t.import - exportKWh * t.export;
        },

        /**
         * Decimals for energy amounts (kWh, m³) at the precision of the
         * period: small hourly values need 3 (0,032 kWh), monthly and yearly
         * totals read better with 1 (576,5 kWh). Money always uses 2.
         */
        amountDecimals(period) {
            return { hours: 3, days: 2, months: 1, years: 1 }[period] ?? 2;
        },

        /**
         * Dutch number formatting with a fixed number of decimals:
         * formatNumber(1234.5, 2) → "1.234,50". For display only; never
         * parse the result back into a number.
         */
        formatNumber(value, decimals = 2) {
            const n = Number(value) || 0;
            // Values that round to zero print as 0, not -0
            const rounded = Math.abs(n) < 0.5 * Math.pow(10, -decimals) ? 0 : n;
            return this.numberFormat(decimals, decimals).format(rounded);
        },

        /**
         * Axis ticks and other compact numbers: at most `maxDecimals`,
         * trailing zeros dropped ("1,5", "2")
         */
        formatCompact(value, maxDecimals = 2) {
            const n = Number(value) || 0;
            return this.numberFormat(0, maxDecimals).format(Math.abs(n) < 1e-9 ? 0 : n);
        },

        numberFormat(min, max) {
            const key = `${min}-${max}`;
            this._formats = this._formats || {};
            if (!this._formats[key]) {
                this._formats[key] = new Intl.NumberFormat('nl-NL', {
                    minimumFractionDigits: min,
                    maximumFractionDigits: max
                });
            }
            return this._formats[key];
        },

        /**
         * Read a design token from CSS, e.g. color('series-gas').
         * Series colours live in variables.css; never hard-code them in JS.
         */
        color(name) {
            return getComputedStyle(document.documentElement).getPropertyValue('--' + name).trim();
        },

        /**
         * Phone breakpoint, matches the 600px breakpoint in the CSS
         */
        isPhone() {
            return window.innerWidth < 600;
        },

        updateElement(id, value) {
            const el = document.getElementById(id);
            if (el) el.textContent = value;
        },

        showError(message) {
            const el = document.getElementById('error-container');
            if (!el) return;
            el.textContent = '';
            const div = document.createElement('div');
            div.className = 'error';
            div.setAttribute('role', 'alert');
            div.textContent = message;
            el.appendChild(div);
        },

        hideError() {
            const el = document.getElementById('error-container');
            if (el) el.textContent = '';
        }
    };

    window.P1Utils = P1Utils;

})();
