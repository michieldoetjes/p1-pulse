#!/usr/bin/env node
/**
 * Drill-down: the focus helpers in utils.js and the focus fetches in api.js
 * (getElectricityFocus, getCostFocus) against the captured fixtures.
 *
 * Usage: node tests/run-drilldown-tests.js
 */
process.env.TZ = 'Europe/Amsterdam';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.join(__dirname, '..');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/p1', name), 'utf8'));

const sandbox = {
    P1Logger: { log() {}, warn() {}, error() {} },
    Intl,
    Date
};
sandbox.window = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(root, 'assets/js/utils.js'), 'utf8'), sandbox);
vm.runInNewContext(fs.readFileSync(path.join(root, 'assets/js/api.js'), 'utf8'), sandbox);
const U = sandbox.P1Utils;
const api = sandbox.P1API;

/**
 * Stand-in for a P1 Monitor history endpoint: newest first, `range` as a
 * prefix filter on the local timestamp. With honourRange false it behaves
 * like an API that ignores the parameter.
 */
const endpoint = (rows, honourRange = true) => async (limit, range) => rows
    .filter(r => !honourRange || !range || r.TIMESTAMP_lOCAL.startsWith(range))
    .slice(0, limit);

let failed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('focusPeriod: a year shows months, a month days, a day hours', () => {
    assert.strictEqual(U.focusPeriod('2025'), 'months');
    assert.strictEqual(U.focusPeriod('2025-11'), 'days');
    assert.strictEqual(U.focusPeriod('2025-11-14'), 'hours');
    ['', null, '25', '2025-13', '2025-11-32', '2025-1', "2025'", '2025-11-14 10'].forEach(bad => {
        assert.strictEqual(U.focusPeriod(bad), null, String(bad));
    });
});

test('focusForBucket: the unit a bucket opens', () => {
    const ts = new Date(2025, 10, 14, 13, 0).getTime() / 1000;
    assert.strictEqual(U.focusForBucket(ts, 'years'), '2025');
    assert.strictEqual(U.focusForBucket(ts, 'months'), '2025-11');
    assert.strictEqual(U.focusForBucket(ts, 'days'), '2025-11-14');
    assert.strictEqual(U.focusForBucket(ts, 'hours'), null);
    assert.strictEqual(U.focusForBucket('2025-03-01 00:00:00', 'days'), '2025-03-01');
});

test('focusParent and focusShift', () => {
    assert.strictEqual(U.focusParent('2025-11-14'), '2025-11');
    assert.strictEqual(U.focusParent('2025-11'), '2025');
    assert.strictEqual(U.focusParent('2025'), null);
    assert.strictEqual(U.focusShift('2025-01', -1), '2024-12');
    assert.strictEqual(U.focusShift('2025-12', 1), '2026-01');
    assert.strictEqual(U.focusShift('2024-03-01', -1), '2024-02-29');
    assert.strictEqual(U.focusShift('2025-03-30', 1), '2025-03-31'); // across the change to summer time
    assert.strictEqual(U.focusShift('2025', -1), '2024');
});

test('focusBuckets and labels', () => {
    assert.strictEqual(U.focusBuckets('2025'), 12);
    assert.strictEqual(U.focusBuckets('2024-02'), 29);
    assert.strictEqual(U.focusBuckets('2025-02'), 28);
    assert.strictEqual(U.focusBuckets('2025-11-14'), 24);
    assert.strictEqual(U.focusLabel('2025-11'), 'november 2025');
    assert.strictEqual(U.focusLabel('2025-11-14'), 'vrijdag 14 november 2025');
    assert.strictEqual(U.focusCrumb('2025-11'), 'nov');
    assert.strictEqual(U.focusCrumb('2025-11-14'), '14 nov');
});

test('focusIsCurrent', () => {
    const now = new Date();
    const thisMonth = U.focusForBucket(now.getTime() / 1000, 'months');
    assert.strictEqual(U.focusIsCurrent(thisMonth), true);
    assert.strictEqual(U.focusIsCurrent(U.focusShift(thisMonth, -1)), false);
    assert.strictEqual(U.focusIsCurrent(String(now.getFullYear() - 1)), false);
});

test('rowsInFocus drops rows outside the unit', () => {
    const rows = fixture('powergas-day.json');
    const inFocus = U.rowsInFocus(rows, '2026-01', r => r.TIMESTAMP_lOCAL);
    assert.strictEqual(inFocus.length, 7);
    assert.strictEqual(U.rowsInFocus(rows, '2025-12', r => r.TIMESTAMP_lOCAL).length, 0);
});

test('a year in months, compared with the year before', async () => {
    api.getHistoryMonth = endpoint(fixture('powergas-month.json'));
    api.getFinancialMonth = endpoint(fixture('financial-month.json'));

    const data = await api.getElectricityFocus('2025');
    assert.strictEqual(data.period, 'months');
    assert.strictEqual(data.chartData.length, 12);
    assert.ok(data.chartData[0].unixTimestamp < data.chartData[11].unixTimestamp, 'chronological');
    assert.strictEqual(data.previous, null, 'no 2024 months in the fixture');
    assert.strictEqual(data.hasOlder, false);
    assert.strictEqual(data.stats.costIsEstimate, false, 'costs from the financial rows of that year');
});

test('an API that ignores range still shows only the focus', async () => {
    api.getHistoryMonth = endpoint(fixture('powergas-month.json'), false);
    api.getFinancialMonth = endpoint(fixture('financial-month.json'), false);

    const data = await api.getElectricityFocus('2025');
    assert.strictEqual(data.chartData.length, 12);
    const none = await api.getElectricityFocus('2023');
    assert.strictEqual(none, null, 'a year without data is empty, not the newest months');
});

test('a month in days, compared with the month before', async () => {
    const days = fixture('powergas-day.json');
    // Move three days into the previous month to get a comparison
    const shifted = days.map((r, i) => i < 4 ? r : Object.assign({}, r, {
        TIMESTAMP_lOCAL: r.TIMESTAMP_lOCAL.replace('2026-01-', '2025-12-')
    }));
    api.getHistoryDay = endpoint(shifted);
    api.getFinancial = endpoint([]);

    const data = await api.getElectricityFocus('2026-01');
    assert.strictEqual(data.period, 'days');
    assert.strictEqual(data.chartData.length, 4);
    assert.ok(data.previous, 'December is the previous window');
    assert.strictEqual(data.previous.count, 3);
    assert.strictEqual(data.hasOlder, true);
});

test('a day in hours', async () => {
    const hours = fixture('powergas-hour.json');
    const day = hours[0].TIMESTAMP_lOCAL.slice(0, 10);
    api.getHistoryHour = endpoint(hours);

    const data = await api.getElectricityFocus(day);
    assert.strictEqual(data.period, 'hours');
    assert.ok(data.chartData.length > 0 && data.chartData.length <= 24);
    assert.ok(data.chartData.every(p => p.timestamp.startsWith(day)));
});

test('costs: a year in months, with the gas cost guard applied', async () => {
    api.getFinancialMonth = endpoint(fixture('financial-month.json'));
    api.getHistoryMonth = endpoint(fixture('powergas-month.json'));

    const data = await api.getCostFocus('2025');
    assert.strictEqual(data.chartData.length, 12);
    assert.ok(data.chartData.every(p => p.gas < 1000), 'the EUR 8,146 gas month is corrected');
});

(async () => {
    for (const [name, fn] of tests) {
        try {
            await fn();
            console.log('PASS ' + name);
        } catch (e) {
            failed++;
            console.log('FAIL ' + name + '\n  ' + e.message);
        }
    }
    console.log(failed ? `\n${failed} failed` : '\nAll passed');
    process.exit(failed ? 1 : 0);
})();
