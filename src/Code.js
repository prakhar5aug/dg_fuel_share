// Apps Script side: reads and writes the sheet tabs, serves the web page.
// Calculations live in Calc.js.

var SS = SpreadsheetApp.getActiveSpreadsheet();

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('DG Fuel Share')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// A tab to fill in: created if missing, or returned if it exists but is still empty.
function emptyTab(name) {
  var sh = SS.getSheetByName(name);
  if (!sh) return SS.insertSheet(name);
  return sh.getLastRow() === 0 ? sh : null;
}

// Run once from the Apps Script editor. Fills the Setup, Settings and Ledger tabs if missing or empty.
// Setup is pre-filled from Meter_Readings: a house is DG active if its latest reading is above 0.
function setup() {
  var sh = emptyTab('Setup');
  if (sh) {
    var rows = [['Plot', 'Floor', 'Type', 'Member', 'DG Active', 'DHBVN Active']];
    var latest = {};
    readReadings().forEach(function (r) { latest[r.meterId] = r; });
    Object.keys(latest).forEach(function (id) {
      var r = latest[id];
      var common = String(r.floor) === 'C';
      rows.push([r.plot, r.floor, common ? 'common' : 'house', '',
        common ? '' : (r.value > 0 ? 'yes' : 'no'), common ? '' : 'yes']);
    });
    sh.getRange(1, 1, rows.length, 6).setValues(rows);
  }
  sh = emptyTab('Settings');
  if (sh) {
    sh.getRange(1, 1, 3, 2)
      .setValues([['Setting', 'Value'], ['Group name', 'Plots 27-28'], ['DHBVN unit rate', 8.1]]);
  }
  sh = emptyTab('Ledger');
  if (sh) {
    sh.getRange(1, 1, 1, 4)
      .setValues([['Date', 'Member', 'Amount (+ paid / - owes)', 'Note']]);
  }
}

// ---------- reading the sheet ----------

function iso(d) {
  var pad = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function toDate(isoStr) {
  var p = isoStr.split('-');
  return new Date(+p[0], +p[1] - 1, +p[2]);
}

function dataRows(name) {
  return SS.getSheetByName(name).getDataRange().getValues().slice(1);
}

function readMeters() {
  return dataRows('Setup').filter(function (r) { return r[0] !== ''; }).map(function (r) {
    var id = r[0] + '_' + r[1];
    return {
      id: id, plot: r[0], floor: r[1], type: r[2], member: r[3] || id,
      dg: r[4] === 'yes', dhbvn: r[5] === 'yes'
    };
  });
}

function readReadings() {
  return dataRows('Meter_Readings').filter(function (r) { return r[0] instanceof Date; }).map(function (r) {
    return { date: iso(r[0]), plot: r[1], floor: r[2], meterId: r[1] + '_' + r[2], value: Number(r[4]) };
  });
}

function readRefills() {
  return dataRows('Fuel_Log').filter(function (r) { return r[1] instanceof Date; }).map(function (r) {
    return { date: iso(r[1]), litres: Number(r[2]), rate: Number(r[3]) };
  });
}

function readDhbvn() {
  return dataRows('DHBVN Common').filter(function (r) { return r[0] instanceof Date; }).map(function (r) {
    return { date: iso(r[0]), value: Number(r[1]), plot: r[2] };
  });
}

function settings() {
  var s = {};
  dataRows('Settings').forEach(function (r) { s[r[0]] = r[1]; });
  return s;
}

function balances() {
  var b = {};
  readMeters().forEach(function (m) { if (m.type === 'house') b[m.member] = 0; });
  dataRows('Ledger').forEach(function (r) {
    if (r[1] !== '') b[r[1]] = (b[r[1]] || 0) + Number(r[2]);
  });
  return b;
}

// ---------- writing ----------

// First empty row in `col` (1-based), so pre-filled formula rows further right are reused.
function nextRow(sheet, col) {
  var vals = sheet.getRange(1, col, sheet.getMaxRows(), 1).getValues();
  for (var i = 1; i < vals.length; i++) if (vals[i][0] === '') return i + 1;
  return vals.length + 1;
}

// Every range a save writes is recorded, so "Undo last save" can clear exactly those cells.
var written = [];

function put(sh, row, values) {
  sh.getRange(row, 1, values.length, values[0].length).setValues(values);
  written.push([sh.getName(), row, values.length, values[0].length]);
}

function ledger(rows) {
  var sh = SS.getSheetByName('Ledger');
  put(sh, sh.getLastRow() + 1, rows);
}

// Saves are kept as a stack (last 20) in script properties; undo pops the newest one.
function recordSave(label) {
  var props = PropertiesService.getScriptProperties();
  var saves = JSON.parse(props.getProperty('saves') || '[]');
  saves.push({ label: label, ranges: written });
  props.setProperty('saves', JSON.stringify(saves.slice(-20)));
}

function undoLast() {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var props = PropertiesService.getScriptProperties();
    var saves = JSON.parse(props.getProperty('saves') || '[]');
    var last = saves.pop();
    if (last) {
      last.ranges.forEach(function (g) {
        SS.getSheetByName(g[0]).getRange(g[1], 1, g[2], g[3]).clearContent();
      });
      props.setProperty('saves', JSON.stringify(saves));
    }
    var state = getState();
    state.undone = last ? last.label : null;
    return state;
  } finally {
    lock.releaseLock();
  }
}

// ---------- called from the page ----------

function getState() {
  var meters = readMeters();
  var readings = readReadings();
  var last = {};
  readings.forEach(function (r) { last[r.meterId] = r.value; });
  var dhbvnLast = {};
  readDhbvn().forEach(function (r) { dhbvnLast[r.plot] = r.value; });
  var b = balances();
  return {
    group: settings()['Group name'],
    meters: meters.map(function (m) { m.last = last[m.id] || 0; return m; }),
    members: Object.keys(b),
    plots: Object.keys(dhbvnLast).map(function (p) { return { plot: p, last: dhbvnLast[p] }; }),
    balances: b,
    transfers: settleUp(b)
  };
}

// form: {date, readings: {meterId: value}, refill: null | {litres, rate, payers: [{member, amount}]}}
function saveReadings(form) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var meters = readMeters();
    var readings = readReadings();
    var date = toDate(form.date);

    var mr = SS.getSheetByName('Meter_Readings');
    var row = nextRow(mr, 1);
    var rows = meters.map(function (m) {
      var value = Number(form.readings[m.id]);
      var prev = 0;
      readings.forEach(function (r) { if (r.meterId === m.id && r.date < form.date && r.value > prev) prev = r.value; });
      readings.push({ date: form.date, meterId: m.id, value: value });
      return [date, m.plot, m.floor, m.id, value, '', prev, value, value - prev];
    });
    put(mr, row, rows);

    if (!form.refill) {
      recordSave('readings of ' + form.date);
      return { message: null };
    }

    var fl = SS.getSheetByName('Fuel_Log');
    var refills = readRefills();
    var litres = Number(form.refill.litres), rate = Number(form.refill.rate);
    put(fl, nextRow(fl, 2), [[refills.length + 1, date, litres, rate, litres * rate]]);
    refills.push({ date: form.date, litres: litres, rate: rate });

    // The new refill closes the previous cycle. Each house gets credit for the advance it was
    // actually billed in the cycle before (column H), so a house that just joined gets none.
    var n = refills.length - 2;
    var fd = SS.getSheetByName('Final_Distribution');
    var paidAdvance = {};
    dataRows('Final_Distribution').forEach(function (r) {
      if (Number(r[1]) === n) paidAdvance[r[0]] = Number(r[7]) || 0;
    });
    var cycle = computeCycle(meters, readings, refills, n, paidAdvance);
    var out = cycle.rows.map(function (r) {
      var billed = r.bill !== undefined;
      return [r.meterId, cycle.n + 1, r.units, cycle.totalUnits, cycle.cost,
        cycle.totalUnits ? r.units / cycle.totalUnits : 0, r.own,
        billed ? r.nextAdvance : '', billed ? r.common : '', billed ? r.total : '', billed ? r.bill : ''];
    });
    put(fd, nextRow(fd, 1), out);

    var note = 'DG cycle ' + (cycle.n + 1);
    var entries = cycle.rows.filter(function (r) { return r.bill !== undefined; }).map(function (r) {
      var m = meters.filter(function (x) { return x.id === r.meterId; })[0];
      return [date, m.member, -r.bill, note + ' bill ' + m.id];
    });
    form.refill.payers.forEach(function (p) {
      entries.push([date, p.member, Number(p.amount), 'Paid refill ' + refills.length]);
    });
    ledger(entries);
    recordSave('readings and refill of ' + form.date);

    return { message: cycleMessage(settings()['Group name'], meters, cycle, settleUp(balances())) };
  } finally {
    lock.releaseLock();
  }
}

// form: {date, plots: [{plot, reading, payer}]}
function saveDhbvn(form) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var date = toDate(form.date);
    var sh = SS.getSheetByName('DHBVN Common');
    var row = nextRow(sh, 1);
    put(sh, row, form.plots.map(function (p) {
      return [date, Number(p.reading), isNaN(p.plot) ? p.plot : Number(p.plot)];
    }));

    var meters = readMeters();
    var s = settings();
    var bill = computeDhbvn(meters, readDhbvn(), form.date, Number(s['DHBVN unit rate']));
    var entries = meters.filter(function (m) { return m.type === 'house' && m.dhbvn; }).map(function (m) {
      return [date, m.member, -bill.share, 'DHBVN share ' + m.id];
    });
    bill.perPlot.forEach(function (p) {
      var payer = form.plots.filter(function (x) { return String(x.plot) === String(p.plot); })[0].payer;
      entries.push([date, payer, p.cost, 'Paid DHBVN plot ' + p.plot]);
    });
    ledger(entries);
    recordSave('DHBVN bill of ' + form.date);

    return { message: dhbvnMessage(s['Group name'], bill, settleUp(balances())) };
  } finally {
    lock.releaseLock();
  }
}

// A settle-up transfer was made: the payer's debt goes down, the receiver's credit goes down.
function markPaid(t) {
  var today = new Date();
  ledger([
    [today, t.from, t.amount, 'Paid ' + t.to],
    [today, t.to, -t.amount, 'Received from ' + t.from]
  ]);
  recordSave('Mark paid: ' + t.from + ' to ' + t.to + ' Rs ' + t.amount);
  return getState();
}
