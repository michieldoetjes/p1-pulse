#!/usr/bin/env php
<?php
/**
 * Solar API test harness
 *
 * Exercises api/solar.php against a temporary SQLite database built from the
 * same schema the installer uses (scripts/solar-schema.sql), so its behaviour
 * can be checked without a P1 Monitor host.
 *
 * No test framework: the project has no package manager and no dependencies.
 *
 * Usage:
 *   php tests/run-solar-api-tests.php [--verbose] [--keep]
 *
 * Exits 0 when everything passes, 1 otherwise.
 */

require_once __DIR__ . '/assert.php';

define('CAPACITY_W', 3780);

// A fixed hour boundary, so every expectation is deterministic.
define('T0', 1768471200); // 2026-01-15 10:00:00 UTC

$options = getopt('', ['verbose', 'keep', 'help']);

if (isset($options['help'])) {
    echo "Usage: php tests/run-solar-api-tests.php [--verbose] [--keep]\n\n";
    echo "  --verbose  Print the response body for every request\n";
    echo "  --keep     Leave the temporary database in place for inspection\n";
    exit(0);
}

$verbose = isset($options['verbose']);
$keep    = isset($options['keep']);

// ----------------------------------------------------------------------------
// Harness
// ----------------------------------------------------------------------------

/**
 * Run one request against api/solar.php and decode the response.
 *
 * stdout and stderr are captured separately and deliberately: api/solar.php
 * calls error_log() on its failure paths, which PHP CLI sends to stderr.
 * Merging the two would corrupt the JSON on exactly the cases worth testing.
 * stderr is still reported when the response does not parse.
 */
function request($dbPath, $query, $capacity = CAPACITY_W) {
    global $verbose;

    $cmd = sprintf(
        'php %s %s %s %d',
        escapeshellarg(__DIR__ . '/solar-api-request.php'),
        escapeshellarg($dbPath),
        escapeshellarg($query),
        $capacity
    );

    $descriptors = [1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
    $process = proc_open($cmd, $descriptors, $pipes);

    if (!is_resource($process)) {
        fail("could not run the request for '$query'");
        return null;
    }

    $stdout = stream_get_contents($pipes[1]);
    $stderr = stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    proc_close($process);

    if ($verbose) {
        echo "    > $query\n    < " . trim($stdout) . "\n";
        if (trim($stderr) !== '') {
            echo "    ! " . trim($stderr) . "\n";
        }
    }

    $decoded = json_decode($stdout, true);

    if (json_last_error() !== JSON_ERROR_NONE) {
        $detail = trim($stdout);
        if (trim($stderr) !== '') {
            $detail .= ' [stderr: ' . trim($stderr) . ']';
        }
        fail("response was not JSON for '$query': " . $detail);
        return null;
    }

    return $decoded;
}

// ----------------------------------------------------------------------------
// Database construction
// ----------------------------------------------------------------------------

function buildDatabase($path) {
    $schemaPath = dirname(__DIR__) . '/scripts/solar-schema.sql';

    if (!is_readable($schemaPath)) {
        fwrite(STDERR, "ERROR: schema not found at $schemaPath\n");
        exit(2);
    }

    if (file_exists($path)) {
        unlink($path);
    }

    $db = new PDO('sqlite:' . $path);
    $db->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $db->exec(file_get_contents($schemaPath));

    return $db;
}

function seed(PDO $db) {
    // Latest realtime reading. Energy columns are Wh, power is W.
    $db->prepare(
        'INSERT INTO solar_realtime
            (timestamp, power_current, energy_today, energy_month, energy_total,
             inverter_status, collected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)'
    )->execute([T0 + 3000, 2335, 8500, 285000, 4821350, 1, T0 + 3000]);

    // An older reading, to prove the API takes the newest.
    $db->prepare(
        'INSERT INTO solar_realtime
            (timestamp, power_current, energy_today, energy_month, energy_total,
             inverter_status, collected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)'
    )->execute([T0, 100, 1000, 277500, 4813850, 1, T0]);

    // Three hours, inserted newest first to prove the API re-sorts them.
    $hourly = $db->prepare(
        'INSERT INTO solar_hourly
            (timestamp, energy_produced, power_avg, power_max, power_min, samples, aggregated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    $hourly->execute([T0,        3000, 1500, 2700, 300, 6, T0]);
    $hourly->execute([T0 - 3600, 2000, 1000, 1800, 200, 6, T0]);
    $hourly->execute([T0 - 7200, 1000,  500,  900, 100, 6, T0]);

    // Two days.
    $daily = $db->prepare(
        'INSERT INTO solar_daily
            (date, timestamp, energy_produced, power_peak, power_peak_time,
             hours_sunlight, capacity_factor, aggregated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $daily->execute(['2026-01-14', T0 - 86400, 6000, 2400, T0 - 43200, 7.5, 6.61, T0]);
    $daily->execute(['2026-01-15', T0,        12000, 3000, T0 + 3000,  9.25, 13.23, T0]);

    // One month and one year.
    $db->prepare(
        'INSERT INTO solar_monthly
            (year, month, timestamp, energy_produced, power_peak, days_with_data,
             avg_daily_production, capacity_factor, aggregated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )->execute([2026, 1, T0, 180000, 3000, 15, 12000, 10.5, T0]);

    $db->prepare(
        'INSERT INTO solar_yearly
            (year, timestamp, energy_produced, power_peak, months_with_data,
             avg_monthly_production, capacity_factor, aggregated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )->execute([2026, T0, 180000, 3000, 1, 180000, 10.5, T0]);
}

// ----------------------------------------------------------------------------
// Tests
// ----------------------------------------------------------------------------

$tmpDir      = sys_get_temp_dir() . '/p1-pulse-tests';
$seededDb    = $tmpDir . '/solar-seeded.db';
$emptyDb     = $tmpDir . '/solar-empty.db';
$missingDb   = $tmpDir . '/solar-does-not-exist.db';

if (!is_dir($tmpDir) && !mkdir($tmpDir, 0755, true) && !is_dir($tmpDir)) {
    fwrite(STDERR, "ERROR: could not create $tmpDir\n");
    exit(2);
}

$db = buildDatabase($seededDb);
seed($db);
buildDatabase($emptyDb);

if (file_exists($missingDb)) {
    unlink($missingDb);
}

echo "Solar API harness\n";
echo str_repeat('=', 78) . "\n\n";

test('action=current returns the newest reading, converted to kWh', function () use ($seededDb) {
    $r = request($seededDb, 'action=current');
    if ($r === null) return;

    assertSame(2335, $r['power'] ?? null, 'power stays in W');
    assertClose(4821.35, $r['energy'] ?? null, 'energy (lifetime Wh -> kWh)');
    assertClose(8.5, $r['energyToday'] ?? null, 'energyToday (Wh -> kWh)');
    assertClose(285.0, $r['energyMonth'] ?? null, 'energyMonth (Wh -> kWh)');
    assertSame('normal', $r['status'] ?? null, 'status maps 1 -> normal');
    assertSame(date('Y-m-d H:i:s', T0 + 3000), $r['timestamp'] ?? null, 'timestamp of newest row');
});

test('action=current reports offline for a non-normal inverter status', function () use ($tmpDir) {
    $path = $tmpDir . '/solar-offline.db';
    $db = buildDatabase($path);
    $db->prepare(
        'INSERT INTO solar_realtime
            (timestamp, power_current, energy_today, energy_month, energy_total,
             inverter_status, collected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)'
    )->execute([T0, 0, 0, 0, 4813850, 3, T0]);

    $r = request($path, 'action=current');
    if ($r === null) return;

    assertSame('offline', $r['status'] ?? null, 'status maps 3 -> offline');
});

test('period=hours converts Wh to kWh and returns oldest first', function () use ($seededDb) {
    $r = request($seededDb, 'period=hours&zoom=3');
    if ($r === null) return;

    $chart = $r['chartData'] ?? [];
    assertSame(3, count($chart), 'three buckets returned');
    if (count($chart) !== 3) return;

    assertSame(T0 - 7200, $chart[0]['unixTimestamp'], 'first bucket is the oldest');
    assertSame(T0, $chart[2]['unixTimestamp'], 'last bucket is the newest');

    assertClose(1.0, $chart[0]['production'], 'oldest production kWh');
    assertClose(3.0, $chart[2]['production'], 'newest production kWh');
    assertSame(1500, $chart[2]['power'], 'power is the hourly average, in W');
    assertSame(2700, $chart[2]['powerMax'], 'powerMax is the hourly peak, in W');
});

test('period=hours statistics', function () use ($seededDb) {
    $r = request($seededDb, 'period=hours&zoom=3');
    if ($r === null) return;

    $stats = $r['stats'] ?? [];
    assertClose(6.0, $stats['totalEnergy'] ?? null, 'totalEnergy is the sum in kWh');
    assertSame(1000, $stats['avgPower'] ?? null, 'avgPower is the mean of power_avg');
    assertSame(2700, $stats['peakPower']['value'] ?? null, 'peakPower.value');
    assertSame(date('Y-m-d H:i:s', T0), $stats['peakPower']['time'] ?? null, 'peakPower.time');

    // Denominator is the REQUESTED zoom, not the span actually covered by data:
    // 6 kWh / (3.78 kW x 3 h) = 52.91%.
    assertClose(52.91, $stats['capacityFactor'] ?? null, 'capacityFactor uses zoom as the window');
});

test('capacity factor tracks the configured system capacity', function () use ($seededDb) {
    // Halving capacity must double the capacity factor for the same energy.
    $r = request($seededDb, 'period=hours&zoom=3', 1890);
    if ($r === null) return;

    assertClose(105.82, $r['stats']['capacityFactor'] ?? null, 'capacityFactor at half capacity');
});

test('period=days exposes stored per-day values', function () use ($seededDb) {
    $r = request($seededDb, 'period=days&zoom=7');
    if ($r === null) return;

    $chart = $r['chartData'] ?? [];
    assertSame(2, count($chart), 'two days returned');
    if (count($chart) !== 2) return;

    assertSame('2026-01-14', $chart[0]['timestamp'], 'day timestamp is the date column');
    assertClose(6.0, $chart[0]['production'], 'day production kWh');
    assertSame(2400, $chart[0]['power'], 'day power is the stored peak');
    assertClose(7.5, $chart[0]['sunlightHours'], 'sunlightHours passed through');
    assertClose(6.61, $chart[0]['capacityFactor'], 'per-day capacityFactor passed through');

    $stats = $r['stats'] ?? [];
    assertClose(18.0, $stats['totalEnergy'] ?? null, 'totalEnergy across both days');
    assertClose(9.0, $stats['avgDaily'] ?? null, 'avgDaily');
    assertSame(3000, $stats['peakPower']['value'] ?? null, 'peak across both days');
    // Mean of the stored daily values, unlike the hours path which recomputes.
    assertClose(9.92, $stats['capacityFactor'] ?? null, 'capacityFactor is the mean of stored values');
});

test('period=months and period=years return their own stat shapes', function () use ($seededDb) {
    $months = request($seededDb, 'period=months&zoom=12');
    if ($months !== null) {
        assertSame('2026-01', $months['chartData'][0]['timestamp'] ?? null, 'month timestamp is YYYY-MM');
        assertClose(180.0, $months['chartData'][0]['production'] ?? null, 'month production kWh');
        assertClose(12.0, $months['chartData'][0]['avgDaily'] ?? null, 'month avgDaily kWh');
        assertSame(15, $months['chartData'][0]['daysWithData'] ?? null, 'daysWithData');
        assertClose(180.0, $months['stats']['avgMonthly'] ?? null, 'stats.avgMonthly');
        assertSame(false, array_key_exists('capacityFactor', $months['stats'] ?? []),
            'months omits capacityFactor');
    }

    $years = request($seededDb, 'period=years&zoom=5');
    if ($years !== null) {
        // Known quirk: JSON_NUMERIC_CHECK turns the year string into a JSON number,
        // so this one period returns a numeric timestamp where the others return
        // strings. Asserted so a change in that behaviour is noticed.
        assertSame(2026, $years['chartData'][0]['timestamp'] ?? null,
            'year timestamp arrives as a number, not a string');
        assertClose(180.0, $years['chartData'][0]['production'] ?? null, 'year production kWh');
        assertClose(180.0, $years['stats']['avgYearly'] ?? null, 'stats.avgYearly');
    }
});

test('zoom is clamped per period and echoed back', function () use ($seededDb) {
    $cases = [
        ['period=hours&zoom=999',  168, 'hours clamps to 168'],
        ['period=days&zoom=9999',  365, 'days clamps to 365'],
        ['period=months&zoom=999',  24, 'months clamps to 24'],
        ['period=years&zoom=999',   10, 'years clamps to 10'],
        ['period=hours&zoom=0',     24, 'zoom below 1 falls back to 24'],
        ['period=hours&zoom=-5',    24, 'negative zoom falls back to 24'],
    ];

    foreach ($cases as [$query, $expected, $what]) {
        $r = request($seededDb, $query);
        if ($r === null) continue;
        assertSame($expected, $r['zoom'] ?? null, $what);
    }
});

test('offset skips the newest buckets, for paging back', function () use ($seededDb) {
    $r = request($seededDb, 'period=hours&zoom=2&offset=1');
    if ($r === null) return;

    $chart = $r['chartData'] ?? [];
    assertSame(1, $r['offset'] ?? null, 'offset is echoed back');
    assertSame(2, count($chart), 'two buckets returned');
    if (count($chart) !== 2) return;

    assertSame(T0 - 7200, $chart[0]['unixTimestamp'], 'window starts two hours back');
    assertSame(T0 - 3600, $chart[1]['unixTimestamp'], 'the newest hour is skipped');
    assertClose(3.0, $r['stats']['totalEnergy'] ?? null, 'stats cover only the returned window');

    $days = request($seededDb, 'period=days&zoom=1&offset=1');
    if ($days !== null) {
        assertSame(T0 - 86400, $days['chartData'][0]['unixTimestamp'] ?? null, 'days page back too');
    }
});

test('offset defaults to 0 and is clamped', function () use ($seededDb) {
    $cases = [
        ['period=hours&zoom=3',              0, 'no offset means 0'],
        ['period=hours&zoom=3&offset=-4',    0, 'negative offset falls back to 0'],
        ['period=hours&zoom=3&offset=999999', 100000, 'huge offset is clamped'],
    ];

    foreach ($cases as [$query, $expected, $what]) {
        $r = request($seededDb, $query);
        if ($r === null) continue;
        assertSame($expected, $r['offset'] ?? null, $what);
    }

    $past = request($seededDb, 'period=hours&zoom=3&offset=50');
    if ($past !== null) {
        assertSame([], $past['chartData'] ?? null, 'an offset past the data returns no buckets');
    }
});

test('range selects one calendar unit, for drilling down', function () use ($seededDb) {
    $day = request($seededDb, 'period=hours&zoom=25&range=2026-01-15');
    if ($day !== null) {
        assertSame(3, count($day['chartData'] ?? []), 'the hours of that day');
        assertSame('2026-01-15', $day['range'] ?? null, 'range is echoed back');
        assertClose(6.0, $day['stats']['totalEnergy'] ?? null, 'stats cover that day');
    }

    $otherDay = request($seededDb, 'period=hours&zoom=25&range=2026-01-14');
    if ($otherDay !== null) {
        assertSame([], $otherDay['chartData'] ?? null, 'no hours on a day without data');
    }

    $month = request($seededDb, 'period=days&zoom=32&range=2026-01');
    if ($month !== null) {
        assertSame(['2026-01-14', '2026-01-15'], array_column($month['chartData'] ?? [], 'timestamp'), 'the days of that month');
    }

    $emptyMonth = request($seededDb, 'period=days&zoom=32&range=2025-12');
    if ($emptyMonth !== null) {
        assertSame([], $emptyMonth['chartData'] ?? null, 'no days in a month without data');
    }

    $year = request($seededDb, 'period=months&zoom=13&range=2026');
    if ($year !== null) {
        assertSame(['2026-01'], array_column($year['chartData'] ?? [], 'timestamp'), 'the months of that year');
    }

    $paged = request($seededDb, 'period=hours&zoom=25&offset=2&range=2026-01-15');
    if ($paged !== null) {
        assertSame(0, $paged['offset'] ?? null, 'a range ignores offset');
        assertSame(3, count($paged['chartData'] ?? []), 'and still returns the whole unit');
    }

    $plain = request($seededDb, 'period=hours&zoom=3');
    if ($plain !== null) {
        assertSame(false, array_key_exists('range', $plain), 'no range key without a range');
    }
});

test('a range that does not fit the period is rejected', function () use ($seededDb) {
    $cases = [
        'period=days&range=2026-01-15'  => 'a day is not a range for days',
        'period=hours&range=2026-02-30' => 'a date that does not exist',
        'period=months&range=2026-01'   => 'a month is not a range for months',
        'period=years&range=2026'       => 'years have no range',
        'period=hours&range=2026-01-15%27' => 'trailing characters',
    ];
    foreach ($cases as $query => $what) {
        $r = request($seededDb, $query);
        if ($r === null) continue;
        assertSame('Invalid range', $r['error'] ?? null, $what);
    }
});

test('an unknown period is rejected rather than silently defaulted', function () use ($seededDb) {
    $r = request($seededDb, 'period=fortnights&zoom=5');
    if ($r === null) return;

    assertSame([], $r['chartData'] ?? null, 'no chart data for an invalid period');
});

test('no parameters is an error, not an empty success', function () use ($seededDb) {
    $r = request($seededDb, '');
    if ($r === null) return;

    assertSame('Missing required parameters', $r['error'] ?? null, 'error message');
});

test('an empty database yields empty data, not an error', function () use ($emptyDb) {
    $r = request($emptyDb, 'period=hours&zoom=24');
    if ($r === null) return;

    assertSame([], $r['chartData'] ?? null, 'chartData is empty');
    assertSame(0, $r['stats']['totalEnergy'] ?? null, 'totalEnergy is zero');

    // Not `?? 'unset'`: the null coalescing operator cannot tell a null value
    // from an absent key, which is exactly the distinction under test.
    $peak = $r['stats']['peakPower'] ?? [];
    assertSame(true, array_key_exists('time', $peak), 'peakPower.time is present');
    assertSame(null, $peak['time'] ?? null, 'peakPower.time is null');
});

test('a missing database says so on both routes', function () use ($missingDb) {
    $r = request($missingDb, 'action=current');
    if ($r === null) return;

    // Deliberately hedged: file_exists() is also false when the web server user
    // cannot traverse the directory, so the API must not claim the file is absent.
    assertSame('Database not found, or not readable by the web server',
        $r['error'] ?? null, 'current reports the unavailable database');

    $hours = request($missingDb, 'period=hours&zoom=24');
    if ($hours === null) return;

    assertSame([], $hours['chartData'] ?? null, 'history still degrades to empty chartData');
    assertSame('Database not found, or not readable by the web server',
        $hours['error'] ?? null, 'history now reports why it is empty');
});

test('a schemaless database is reported as such, not as no data', function () use ($tmpDir) {
    // Exactly the state a collector run against a missing database used to
    // leave behind: the file exists and opens, but has no tables.
    $path = $tmpDir . '/solar-schemaless.db';
    if (file_exists($path)) {
        unlink($path);
    }
    new PDO('sqlite:' . $path);

    $r = request($path, 'period=hours&zoom=24');
    if ($r === null) return;

    assertSame([], $r['chartData'] ?? null, 'chartData is empty');
    assertSame('Database schema is missing or incomplete', $r['error'] ?? null,
        'the schema problem is named');

    $current = request($path, 'action=current');
    if ($current === null) return;

    assertSame('Database schema is missing or incomplete', $current['error'] ?? null,
        'current names it too');
});

test('a genuinely empty database is NOT reported as an error', function () use ($emptyDb, $missingDb) {
    // The distinction that was missing: no rows yet is a normal state, an
    // unavailable database is not. These used to be identical responses.
    $fromEmpty = request($emptyDb, 'period=hours&zoom=24');
    if ($fromEmpty === null) return;

    assertSame([], $fromEmpty['chartData'] ?? null, 'chartData is empty');
    assertSame(false, array_key_exists('error', $fromEmpty), 'no error key for an initialised database');

    $fromMissing = request($missingDb, 'period=hours&zoom=24');
    if ($fromMissing === null) return;

    assertSame(true, array_key_exists('error', $fromMissing), 'but an unavailable one is flagged');
});

test('the committed fixture is reproduced, plus the keys added since', function () use ($missingDb) {
    // The fixtures were captured before the API could explain itself or page
    // back. Their data is still exactly what it produces; only the diagnosis
    // (error) and the echoed paging offset are new.
    $fixturePath = dirname(__DIR__) . '/tests/fixtures/solar/hours-24.json';

    if (!is_readable($fixturePath)) {
        fail('fixture not found at ' . $fixturePath);
        return;
    }

    $fixture = json_decode(file_get_contents($fixturePath), true);
    $live    = request($missingDb, 'period=hours&zoom=24');

    if ($live === null) return;

    assertSame(false, array_key_exists('error', $fixture), 'the fixture predates error reporting');

    assertSame(0, $live['offset'] ?? null, 'the default offset is echoed');

    $liveWithoutNewKeys = $live;
    unset($liveWithoutNewKeys['error'], $liveWithoutNewKeys['offset']);

    assertEquals($fixture, $liveWithoutNewKeys, 'the data itself is unchanged');
});

// ----------------------------------------------------------------------------
// Summary
// ----------------------------------------------------------------------------

$exitCode = testSummary();

if ($keep) {
    echo "\nDatabases kept in $tmpDir\n";
} else {
    foreach (glob($tmpDir . '/*.db') as $f) {
        unlink($f);
    }
}

exit($exitCode);
