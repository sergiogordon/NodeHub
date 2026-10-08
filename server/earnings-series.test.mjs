import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const bundle = await build({ stdin: { contents: "export * from './src/lib/reward-format'; export * from './src/lib/earnings-series'; export * from './src/lib/earning-license-series'; export * from './src/lib/chart-paths';", resolveDir: process.cwd(), loader: "ts" }, bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent" });
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { parseMicros, formatRewards, formatRewardsUsd, formatDate, formatTimestampUtc, utcDay, earningsSeries, earningsGeometry, overviewEarningsBuckets, mergeOverviewEarnings, consecutiveOverviewBuckets, buildEarningLicenseWindows, buildObservedEarningLicenseHistory, linePath, areaPath, DAY_MS } = compiled.exports;
const now = new Date("2026-09-12T12:00:00.000Z");
const row = (date, amountMicros) => ({ date, amountMicros });

test("reward displays round to two decimals without losing source precision", () => {
  for (const [value, expected] of [["1", "0.00"], ["21000", "0.02"], ["1234567", "1.23"], ["1000000", "1.00"], ["0", "0.00"], ["-1", "0.00"], ["999999", "1.00"], ["5000", "0.01"], ["-5000", "−0.01"], ["9007199254740993123456", "9,007,199,254,740,993.12"]]) assert.equal(formatRewards(value), expected);
  assert.equal(formatRewards("1234567890", "de-DE"), "1.234,57");
  assert.equal(parseMicros("1234567"), 1234567n);
  assert.equal(formatRewardsUsd("22536075"), "$22.54");
  assert.equal(formatRewardsUsd("-5000"), "−$0.01");
  assert.equal(formatRewardsUsd(null), "—");
});

test("provider timestamps are rendered as explicit UTC evidence", () => {
  assert.match(formatTimestampUtc("2026-09-13T18:30:00.000Z"), /Sep 13, 2026/);
  assert.match(formatTimestampUtc("2026-09-13T18:30:00.000Z"), /6:30/);
  assert.equal(formatTimestampUtc("not-a-timestamp"), "—");
});

test("combined windows preserve real reward precision and never invent missing license history", () => {
  const rows = buildEarningLicenseWindows({ daily: [{ date: "2026-09-12", amountMicros: "1234567" }, { date: "2026-09-11", amountMicros: "2000000" }], rewardWindows: { todayMicros: "1234567", last7DaysMicros: "3234567" }, counts: { last24h: 2, last7Days: 3, last30Days: 4 } }, now);
  assert.deepEqual(rows.map(row => row.key), ["24H", "7D", "30D"]);
  assert.deepEqual(rows.map(row => row.rewardsMicros), [1234567n, 3234567n, 3234567n]);
  assert.deepEqual(rows.map(row => row.licenseCount), [2, 3, 4]);
  assert.equal(buildEarningLicenseWindows({ daily: null, counts: { last24h: 0, last7Days: 0, last30Days: 0 } }, now)[2].rewardsMicros, null);
  assert.equal(buildEarningLicenseWindows({ daily: [{ date: "2026-09-12", amountMicros: null }, { date: "2026-09-12", amountMicros: "100" }], counts: { last24h: 1, last7Days: 1, last30Days: 1 } }, now)[2].rewardsMicros, null);
});

test("observed earning-license history pairs only real scan dates with real rewards", () => {
  const history = buildObservedEarningLicenseHistory({
    daily: [{ date: "2026-09-11", amountMicros: "1000000" }, { date: "2026-09-12", amountMicros: "1000000" }],
    history: [
      { date: "2026-09-12", observedAt: "2026-09-12T12:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: 4, last30Days: 7 },
      { date: "2026-09-10", observedAt: "2026-09-10T12:00:00.000Z", totalLicenses: 10, last24h: 1, last7Days: 3, last30Days: 5 },
      { date: "2026-09-13", observedAt: "2026-09-13T12:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: 4, last30Days: 7 },
    ],
  });
  assert.deepEqual(history.map(row => [row.date, row.licenseCount, row.rewardsMicros]), [["2026-09-10", 3, null], ["2026-09-12", 4, 1000000n], ["2026-09-13", 4, null]]);
  assert.doesNotMatch(history.map(row => row.date).join(","), /2026-09-11/); // no scan, no invented count point
});

test("observed earning-license history uses the selected rolling window", () => {
  const input = {
    daily: null,
    history: [{ date: "2026-09-12", observedAt: "2026-09-12T12:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: 4, last30Days: 7 }],
  };
  assert.equal(buildObservedEarningLicenseHistory(input, "24H")[0].licenseCount, 2);
  assert.equal(buildObservedEarningLicenseHistory(input, "7D")[0].licenseCount, 4);
  assert.equal(buildObservedEarningLicenseHistory(input, "30D")[0].licenseCount, 7);
});

test("observed earning-license history validates the selected window field", () => {
  const input = {
    daily: null,
    history: [{ date: "2026-09-12", observedAt: "2026-09-12T12:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: "invalid", last30Days: 7 }],
  };
  assert.equal(buildObservedEarningLicenseHistory(input, "24H")[0].licenseCount, 2);
  assert.equal(buildObservedEarningLicenseHistory(input, "30D")[0].licenseCount, 7);
  assert.deepEqual(buildObservedEarningLicenseHistory(input, "7D"), []);
});

test("one-day chart means the current UTC calendar day, not fabricated hourly points", () => {
  const result = earningsSeries([row("2026-09-11", "100"), row("2026-09-12", "200"), row("2026-09-13", "300")], "1D", false, now);
  assert.deepEqual(result.points.map(point => point.date), ["2026-09-12"]);
  assert.equal(result.points[0].amountMicros, 200n);
});

test("bar and area geometries retain missing-day gaps and the zero baseline", () => {
  const geometry = earningsGeometry(earningsSeries([row("2026-09-01", "1000000"), row("2026-09-02", "-1000000"), row("2026-09-04", "0")], "All", false, now).points);
  assert.equal((geometry.area.match(/Z/g) ?? []).length, 2);
  assert.equal(geometry.bars.length, 3);
  assert.equal(geometry.bars[2].height, 0);
  assert.ok(geometry.bars[0].y < geometry.zeroY);
  assert.equal(geometry.bars[1].y, geometry.zeroY);
  for (const bar of geometry.bars) assert.ok(bar.height >= 0 && Number.isFinite(bar.x));
});

test("combined reward and license paths keep unavailable windows as visible gaps", () => {
  const points = [{ x: 10, y: 100 }, null, { x: 30, y: 120 }];
  const line = linePath(points);
  const area = areaPath(points, 180);
  assert.equal((line.match(/M/g) ?? []).length, 2);
  assert.doesNotMatch(line, /L30,120/);
  assert.equal((area.match(/Z/g) ?? []).length, 2);
  assert.equal((area.match(/M/g) ?? []).length, 4);
});

test("invalid or already-imprecise amounts are unavailable, never coerced to zero", () => {
  for (const value of [null, undefined, "", " ", "1.5", "1e6", "NaN", NaN, Infinity, 1.1, Number.MAX_SAFE_INTEGER + 1, "9".repeat(129)]) {
    assert.equal(parseMicros(value), null);
    assert.equal(formatRewards(value), "—");
  }
});

test("calendar dates stay on the reported day in negative-offset time zones", () => {
  for (const timeZone of ["America/Chicago", "Pacific/Honolulu", "Asia/Tokyo"]) {
    const result = spawnSync(process.execPath, ["-e", bundle.outputFiles[0].text + '; process.stdout.write(module.exports.formatDate("2026-09-12"));'], { encoding: "utf8", env: { ...process.env, TZ: timeZone } });
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "Sep 12, 2026");
  }
  for (const value of [null, "bad-date", "2026-02-30", "2026-02-30T12:00:00Z", "2026-13-01"]) assert.equal(formatDate(value), "—");
  assert.notEqual(utcDay("2024-02-29"), null);
  assert.equal(utcDay("2025-02-29"), null);
});

test("chart windows use UTC inclusive boundaries and exclude future or malformed dates", () => {
  const result = earningsSeries([row("2026-09-05", "1"), row("2026-09-06", "2"), row("2026-09-12", "3"), row("2026-09-13", "4"), row("2026-02-30", "5")], "7D", false, now);
  assert.deepEqual(result.points.map(point => point.date), ["2026-09-06", "2026-09-12"]);
  assert.equal(result.invalidRecords, 2);
});

test("duplicate days and cumulative totals use exact integer arithmetic without mutating input", () => {
  const input = [row("2026-09-12", "9007199254740991"), row("2026-09-11", "1"), row("2026-09-12", "1")];
  const before = JSON.stringify(input);
  const daily = earningsSeries(input, "All", false, now);
  assert.equal(daily.points[1].amountMicros, 9007199254740992n);
  const cumulative = earningsSeries(input, "All", true, now);
  assert.equal(cumulative.points[1].amountMicros, 9007199254740993n);
  assert.equal(JSON.stringify(input), before);
});

test("missing amounts create gaps and cannot silently become a cumulative zero", () => {
  const data = [row("2026-09-10", "1"), row("2026-09-11", null), row("2026-09-12", "2")];
  const daily = earningsSeries(data, "All", false, now);
  assert.deepEqual(daily.points.map(point => point.amountMicros), [1n, null, 2n]);
  const cumulative = earningsSeries(data, "All", true, now);
  assert.deepEqual(cumulative.points.map(point => point.amountMicros), [1n, null, null]);
  const duplicate = earningsSeries([row("2026-09-12", null), row("2026-09-12", "1")], "All", false, now);
  assert.equal(duplicate.points[0].amountMicros, null);
});

test("daily allocation counts are exposed per point and summed for duplicate day records, without inventing values for missing days", () => {
  const points = earningsSeries([
    { date: "2026-09-10", amountMicros: "1", allocationCount: 3 },
    { date: "2026-09-11", amountMicros: "1", allocationCount: null },
    { date: "2026-09-12", amountMicros: "1", allocationCount: 2 },
    { date: "2026-09-12", amountMicros: "1", allocationCount: 1 },
  ], "All", false, now).points;
  assert.deepEqual(points.map(point => point.allocationCount), [3, null, 3]);
});

test("allocation counts accept only nonnegative safe integers", () => {
  const points = earningsSeries([
    { date: "2026-09-09", amountMicros: "1", allocationCount: -1 },
    { date: "2026-09-10", amountMicros: "1", allocationCount: 1.5 },
    { date: "2026-09-11", amountMicros: "1", allocationCount: Number.MAX_SAFE_INTEGER + 1 },
    { date: "2026-09-12", amountMicros: "1", allocationCount: Number.MAX_SAFE_INTEGER },
  ], "All", false, now).points;
  assert.deepEqual(points.map(point => point.allocationCount), [null, null, null, Number.MAX_SAFE_INTEGER]);
});

test("chart x positions represent elapsed days, and missing dates break the line", () => {
  const points = earningsSeries([row("2026-09-01", "1"), row("2026-09-02", "2"), row("2026-09-12", "3")], "All", false, now).points;
  const geometry = earningsGeometry(points);
  assert.ok(Math.abs((geometry.plot[1].x - geometry.plot[0].x) / (geometry.plot[2].x - geometry.plot[0].x) - 1 / 11) < 1e-10);
  assert.equal((geometry.line.match(/M/g) ?? []).length, 2);
  assert.equal((geometry.line.match(/L/g) ?? []).length, 1);
  assert.ok(geometry.bars[0].width > 24);
  assert.equal(geometry.hitAreas.length, geometry.plot.length);
  assert.ok(geometry.hitAreas[0].width > 0);
});

test("negative, zero, huge and single-day values remain inside the plot", () => {
  for (const amounts of [["-1000000", "0", "2000000"], ["0"], ["9007199254740993123456"], [null]]) {
    const data = amounts.map((amount, i) => row("2026-09-" + String(i + 10).padStart(2, "0"), amount));
    const geometry = earningsGeometry(earningsSeries(data, "All", false, now).points);
    for (const point of geometry.plot) {
      assert.ok(Number.isFinite(point.x));
      if (point.y !== null) assert.ok(point.y >= 30 && point.y <= 180);
    }
    assert.doesNotMatch(geometry.line, /NaN|Infinity/);
    if (amounts.length === 1) assert.equal(geometry.plot[0].x, 410);
  }
});

test("long histories preserve every data point with bounded tooltip DOM", () => {
  const points = Array.from({ length: 5000 }, (_, i) => ({ date: new Date(i * DAY_MS).toISOString().slice(0, 10), timestamp: i * DAY_MS, amountMicros: BigInt(i) }));
  const geometry = earningsGeometry(points);
  assert.equal(geometry.plot.length, 5000);
  assert.equal((geometry.markers.match(/M/g) ?? []).length, 5000);
  assert.ok(geometry.tooltipPoints.length <= 121);
});

test("Overview windows use inclusive UTC dates across timezone/DST/month boundaries", () => {
  const utcNow = new Date('2026-11-01T23:30:00-08:00');
  const today = Date.UTC(2026, 10, 2);
  const data = Array.from({length: 500}, (_, i) => row(new Date(today - i * DAY_MS).toISOString().slice(0,10), String(i + 1)));
  data.push(row('2026-11-03', '999999999'));
  for (const [range, days] of [['7D',7],['30D',30],['90D',90],['All',500]]) {
    const series = earningsSeries(data, range, false, utcNow);
    assert.equal(series.points.length, days);
    assert.equal(series.points.at(-1).date, '2026-11-02');
    assert.equal(series.points[0].timestamp, today - (days - 1) * DAY_MS);
    assert.equal(series.points.reduce((sum,p)=>sum+p.amountMicros,0n), BigInt(days*(days+1)/2));
  }
});

test("Overview weekly/monthly buckets retain every returned day and exact signed/large rewards", () => {
  for (const [count, granularity] of [[90,'daily'],[200,'weekly'],[5000,'monthly']]) {
    const data = Array.from({length:count}, (_,i)=>row(new Date(Date.UTC(2026,8,12)-i*DAY_MS).toISOString().slice(0,10), i%2 ? '-999999999999999999' : '1000000000000000000'));
    const raw = earningsSeries(data, 'All', false, now).points;
    const grouped = overviewEarningsBuckets(raw);
    assert.equal(grouped.granularity, granularity);
    assert.equal(grouped.points.reduce((sum,p)=>sum+p.amountMicros,0n),raw.reduce((sum,p)=>sum+p.amountMicros,0n));
    assert.deepEqual([...grouped.periods.values()].flatMap(p=>p.dates),raw.map(p=>p.date));
    if(granularity==='monthly')assert.ok(grouped.points.length<170);
    if(granularity==='weekly')for(const p of grouped.points)assert.equal(new Date(p.timestamp).getUTCDay(),1);
  }
});

test("Overview aggregation never counts unknown amounts as zero or fills unreturned days", () => {
  const raw = earningsSeries(Array.from({length:200},(_,i)=>row(new Date(Date.UTC(2026,8,12)-i*DAY_MS).toISOString().slice(0,10),i===10?null:'1')).filter((_,i)=>i!==20),'All',false,now).points;
  const grouped = overviewEarningsBuckets(raw);
  assert.equal(grouped.points.filter(p=>p.amountMicros===null).length,1);
  assert.equal([...grouped.periods.values()].flatMap(p=>p.dates).length,199);
  assert.equal(overviewEarningsBuckets([]).points.length,0);
});

test("Overview keeps longer statistics history when a bounded allocation read succeeds", () => {
  const daily=Array.from({length:200},(_,i)=>row(new Date(Date.UTC(2026,8,12)-i*DAY_MS).toISOString().slice(0,10),'1'));
  const allocations=daily.slice(0,31).map(p=>({...p,amountMicros:'2'}));
  const combined=earningsSeries(mergeOverviewEarnings(daily,allocations),'All',false,now).points;
  assert.equal(combined.length,200);
  assert.equal(combined.reduce((sum,p)=>sum+p.amountMicros,0n),231n);
  assert.equal(combined[0].amountMicros,1n);
  assert.equal(combined.at(-1).amountMicros,2n);
});

test("Aggregated line/area paths break on absent UTC weeks or months",()=>{
  assert.equal(consecutiveOverviewBuckets(Date.UTC(2026,8,7),Date.UTC(2026,8,14),'weekly'),true);
  assert.equal(consecutiveOverviewBuckets(Date.UTC(2026,8,7),Date.UTC(2026,8,21),'weekly'),false);
  assert.equal(consecutiveOverviewBuckets(Date.UTC(2026,0,1),Date.UTC(2026,1,1),'monthly'),true);
  assert.equal(consecutiveOverviewBuckets(Date.UTC(2026,11,1),Date.UTC(2027,0,1),'monthly'),true);
  assert.equal(consecutiveOverviewBuckets(Date.UTC(2026,0,1),Date.UTC(2026,2,1),'monthly'),false);
});
