const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/Calc.js');
const fx = require('./fixture.json'); // readings, refills and Final_Distribution values exported from the sheet

const meters = [];
[28, 27].forEach((plot) => {
  ['1', '2', '3', '4', 'C'].forEach((floor) => {
    meters.push({
      id: plot + '_' + floor, plot, floor, member: plot + '_' + floor,
      type: floor === 'C' ? 'common' : 'house',
      dg: floor !== 'C' && floor !== '4', // floor 4 is vacant
      dhbvn: floor !== 'C'
    });
  });
});

for (let n = 0; n < 6; n++) {
  test('cycle ' + (n + 1) + ' matches the sheet', () => {
    const cycle = C.computeCycle(meters, fx.readings, fx.refills, n);
    fx.expected.filter((e) => e.cycle === n + 1).forEach((e) => {
      const row = cycle.rows.find((r) => r.meterId === e.meterId);
      assert.strictEqual(row.units, e.units, e.meterId + ' units');
      assert.strictEqual(row.own, e.own, e.meterId + ' own');
      if (e.total === null) return;
      assert.ok(Math.abs(row.common - e.common) < 0.01, e.meterId + ' common');
      assert.ok(Math.abs(row.total - e.total) < 0.01, e.meterId + ' total');
      // Cycle 1 bills used a hand-typed 2,000 initial advance, so only later bills are comparable.
      if (n > 0) assert.ok(Math.abs(row.bill - e.bill) < 0.01, e.meterId + ' bill');
    });
  });
}

test('DHBVN bill matches the sheet (19-10-2026)', () => {
  const readings = [
    ['2026-04-22', 27, 452], ['2026-04-22', 28, 70], ['2026-06-23', 27, 719], ['2026-06-23', 28, 324],
    ['2026-08-24', 27, 996], ['2026-08-24', 28, 575], ['2026-10-19', 27, 1248], ['2026-10-19', 28, 807]
  ].map(([date, plot, value]) => ({ date, plot, value }));
  const bill = C.computeDhbvn(meters, readings, '2026-10-19', 8.1);
  assert.deepStrictEqual(bill.perPlot.map((p) => p.units), [252, 232]);
  assert.strictEqual(Math.round(bill.total), 3920);
  assert.strictEqual(bill.N, 8);
  assert.strictEqual(Math.round(bill.share), 490);
});

test('settle-up clears every balance with the fewest transfers', () => {
  const balances = { A: 9564, B: -1772, C: -1949, D: -1418, E: -1241, F: -1772, G: -1412 };
  const transfers = C.settleUp(balances);
  assert.strictEqual(transfers.length, 6);
  transfers.forEach((t) => { balances[t.from] += t.amount; balances[t.to] -= t.amount; });
  Object.values(balances).forEach((b) => assert.strictEqual(b, 0));
});

test('settle-up with two payers', () => {
  const balances = { A: 6000, B: 3000, C: -4500, D: -4500 };
  const transfers = C.settleUp(balances);
  assert.strictEqual(transfers.length, 3);
  transfers.forEach((t) => { balances[t.from] += t.amount; balances[t.to] -= t.amount; });
  Object.values(balances).forEach((b) => assert.strictEqual(b, 0));
});

test('cycle message shows bills and settle-up', () => {
  const cycle = C.computeCycle(meters, fx.readings, fx.refills, 5);
  const msg = C.cycleMessage('Plots 27-28', meters, cycle, [{ from: '28_2', to: '28_1', amount: 1772 }]);
  assert.match(msg, /28-1: 5 units, Rs 886 -> Rs 1,772/);
  assert.match(msg, /27-2: 6 units, Rs 1,063 -> Rs 1,949/);
  assert.match(msg, /28_2 pays 28_1 Rs 1,772/);
  assert.doesNotMatch(msg, /28-4/); // vacant house is not billed
});

test('a house that joins mid-cycle pays its usage but gets no advance credit', () => {
  // 27_4 joins during cycle 7: it has readings now and DG active, but paid no advance in cycle 6.
  const joined = meters.map((m) => (m.id === '27_4' ? { ...m, dg: true } : m));
  const readings = fx.readings.concat(joined.map((m) => ({
    date: '2026-12-20', meterId: m.id, value: fx.readings.filter((r) => r.meterId === m.id).pop().value + (m.id === '28_4' ? 0 : 7) // 28_4 stays vacant
  })));
  const refills = fx.refills.concat([{ date: '2026-12-20', litres: 100, rate: 95 }]);
  const paid = {};
  fx.expected.filter((e) => e.cycle === 6 && e.total !== null).forEach((e) => { paid[e.meterId] = 9564 / 6; });
  const cycle = C.computeCycle(joined, readings, refills, 6, paid);
  assert.strictEqual(cycle.N, 7);
  const bill = (id) => cycle.rows.find((r) => r.meterId === id).bill;
  // Old houses get back the 1,594 they actually paid; the new house gets nothing back.
  assert.ok(Math.abs(bill('28_1') - (cycle.rows.find((r) => r.meterId === '28_1').total - 1594)) < 0.01);
  assert.ok(Math.abs(bill('27_4') - cycle.rows.find((r) => r.meterId === '27_4').total) < 0.01);
  // Everything billed covers this cycle's fuel plus the next refill (minus advances already collected).
  const billed = cycle.rows.filter((r) => r.bill !== undefined).reduce((s, r) => s + r.bill, 0);
  const own = cycle.rows.reduce((s, r) => s + r.own, 0);
  assert.ok(Math.abs(billed - (own + 9500 - 9564)) < 0.01);
});
