// Pure calculation functions. No sheet access here, so they run in Apps Script and in Node tests.
// Dates are 'YYYY-MM-DD' strings. A meter is
// {id, plot, floor, type: 'house' | 'common', member, dg: bool, dhbvn: bool}.

function refillCost(refill) {
  return refill.litres * refill.rate;
}

// Units each meter used in (start, end]. Each reading's units = value minus that meter's
// highest earlier reading (same as the sheet's MAXIFS); a meter's first reading counts 0.
function unitsBetween(readings, start, end) {
  var units = {};
  readings.forEach(function (r) {
    if (r.date <= start || r.date > end) return;
    var prev = null;
    readings.forEach(function (p) {
      if (p.meterId === r.meterId && p.date < r.date && (prev === null || p.value > prev)) prev = p.value;
    });
    units[r.meterId] = (units[r.meterId] || 0) + (prev === null ? 0 : r.value - prev);
  });
  return units;
}

// Cycle n (0-based) runs from refill n to refill n+1 and uses refill n's fuel.
// paidAdvance (optional): {meterId: advance that house paid in the previous bill}. Without it,
// every billed house is assumed to have paid cost / N. A house that has just joined paid nothing.
function computeCycle(meters, readings, refills, n, paidAdvance) {
  var start = refills[n].date;
  var end = refills[n + 1].date;
  var cost = refillCost(refills[n]);
  var units = unitsBetween(readings, start, end);
  var totalUnits = meters.reduce(function (s, m) { return s + (units[m.id] || 0); }, 0);
  var payers = meters.filter(function (m) { return m.type === 'house' && m.dg; });
  var N = payers.length;
  var advance = cost / N;
  var nextAdvance = refillCost(refills[n + 1]) / N;

  var own = {};
  meters.forEach(function (m) {
    // ROUNDUP like the sheet; the small epsilon stops float noise turning 886 into 887.
    own[m.id] = totalUnits ? Math.ceil(((units[m.id] || 0) * cost) / totalUnits - 1e-9) || 0 : 0; // || 0 turns -0 into 0
  });
  var commonTotal = meters
    .filter(function (m) { return m.type === 'common'; })
    .reduce(function (s, m) { return s + own[m.id]; }, 0);
  var common = commonTotal / N;

  var rows = meters.map(function (m) {
    var row = { meterId: m.id, units: units[m.id] || 0, own: own[m.id] };
    if (m.type === 'house' && m.dg) {
      row.common = common;
      row.nextAdvance = nextAdvance;
      row.total = row.own + common + nextAdvance;
      row.advancePaid = paidAdvance ? paidAdvance[m.id] || 0 : advance;
      row.bill = row.total - row.advancePaid;
    }
    return row;
  });
  return {
    n: n, start: start, end: end, cost: cost, litres: refills[n].litres, rate: refills[n].rate,
    totalUnits: totalUnits, N: N, advance: advance, common: common,
    nextRefill: refills[n + 1], nextAdvance: nextAdvance, rows: rows
  };
}

// DHBVN common electricity bill on `date`: each plot's common grid meter units since its
// previous reading, times the unit rate, split equally over the DHBVN-active houses.
function computeDhbvn(meters, dhbvnReadings, date, rate) {
  var plots = [];
  dhbvnReadings.forEach(function (r) {
    if (r.date === date && plots.indexOf(r.plot) < 0) plots.push(r.plot);
  });
  var perPlot = plots.map(function (plot) {
    var curr = 0, prev = 0;
    dhbvnReadings.forEach(function (r) {
      if (String(r.plot) !== String(plot)) return;
      if (r.date === date) curr = r.value;
      else if (r.date < date && r.value > prev) prev = r.value;
    });
    return { plot: plot, units: curr - prev, cost: (curr - prev) * rate };
  });
  var total = perPlot.reduce(function (s, p) { return s + p.cost; }, 0);
  var N = meters.filter(function (m) { return m.type === 'house' && m.dhbvn; }).length;
  return { date: date, rate: rate, perPlot: perPlot, total: total, N: N, share: total / N };
}

// Fewest transfers that clear everyone. balances: {member: amount}, positive = is owed money.
// Amounts are whole rupees; anything under 1 rupee is ignored.
function settleUp(balances) {
  var creditors = [], debtors = [];
  Object.keys(balances).forEach(function (name) {
    var b = Math.round(balances[name]);
    if (b > 0) creditors.push({ name: name, amt: b });
    if (b < 0) debtors.push({ name: name, amt: -b });
  });
  var byAmt = function (a, b) { return b.amt - a.amt; };
  var transfers = [];
  creditors.sort(byAmt); debtors.sort(byAmt);
  while (creditors.length && debtors.length) {
    var c = creditors[0], d = debtors[0];
    var amt = Math.min(c.amt, d.amt);
    transfers.push({ from: d.name, to: c.name, amount: amt });
    c.amt -= amt; d.amt -= amt;
    if (!c.amt) creditors.shift();
    if (!d.amt) debtors.shift();
    creditors.sort(byAmt); debtors.sort(byAmt);
  }
  return transfers;
}

function rs(x) {
  return 'Rs ' + Math.round(x).toLocaleString('en-IN');
}

function fmtDate(iso) {
  var p = iso.split('-');
  return p[2] + '/' + p[1] + '/' + p[0];
}

function houseLabel(m) {
  var label = m.plot + '-' + m.floor;
  return m.member && m.member !== m.id ? label + ' (' + m.member + ')' : label;
}

function settleLines(transfers) {
  if (!transfers.length) return ['Settle up: all settled'];
  return ['Settle up:'].concat(transfers.map(function (t) {
    return t.from + ' pays ' + t.to + ' ' + rs(t.amount);
  }));
}

function cycleMessage(groupName, meters, cycle, transfers) {
  // The advance most houses paid goes in the header; houses that paid a different one get a note.
  var counts = {};
  cycle.rows.forEach(function (r) {
    if (r.bill !== undefined) counts[Math.round(r.advancePaid)] = (counts[Math.round(r.advancePaid)] || 0) + 1;
  });
  var usual = +Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; })[0];
  var lines = [
    groupName + ' - DG fuel: ' + fmtDate(cycle.start) + ' to ' + fmtDate(cycle.end),
    'Fuel used: ' + cycle.litres + ' L x ' + cycle.rate + ' = ' + rs(cycle.cost) + ' for ' + cycle.totalUnits + ' units',
    'New refill ' + fmtDate(cycle.nextRefill.date) + ': ' + cycle.nextRefill.litres + ' L = ' + rs(cycle.nextAdvance * cycle.N),
    '',
    'Per house = fuel + common ' + rs(cycle.common) + ' + next advance ' + rs(cycle.nextAdvance) +
      ' - advance paid ' + rs(usual)
  ];
  cycle.rows.forEach(function (row) {
    if (row.bill === undefined) return;
    var m = meters.filter(function (x) { return x.id === row.meterId; })[0];
    var due = row.bill >= 0 ? rs(row.bill) : 'gets back ' + rs(-row.bill);
    var note = Math.round(row.advancePaid) === usual ? '' : ' (advance paid ' + rs(row.advancePaid) + ')';
    lines.push(houseLabel(m) + ': ' + row.units + ' units, ' + rs(row.own) + note + ' -> ' + due);
  });
  return lines.concat([''], settleLines(transfers)).join('\n');
}

function dhbvnMessage(groupName, bill, transfers) {
  var lines = [groupName + ' - DHBVN common bill ' + fmtDate(bill.date)];
  bill.perPlot.forEach(function (p) {
    lines.push('Plot ' + p.plot + ': ' + p.units + ' units x ' + bill.rate + ' = ' + rs(p.cost));
  });
  lines.push('Total ' + rs(bill.total) + ' / ' + bill.N + ' houses = ' + rs(bill.share) + ' each');
  return lines.concat([''], settleLines(transfers)).join('\n');
}

if (typeof module !== 'undefined') {
  module.exports = {
    refillCost: refillCost, unitsBetween: unitsBetween, computeCycle: computeCycle,
    computeDhbvn: computeDhbvn, settleUp: settleUp, cycleMessage: cycleMessage, dhbvnMessage: dhbvnMessage
  };
}
