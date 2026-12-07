/* Excel export for the Attendance tab. Uses ExcelJS (loaded on demand from /vendor). */
(function () {
    'use strict';

    var EXCELJS_SRC = '/vendor/exceljs.min.js';
    var loading = null;

    function loadExcelJS() {
        if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
        if (loading) return loading;
        loading = new Promise(function (resolve, reject) {
            var s = document.createElement('script');
            s.src = EXCELJS_SRC;
            s.onload = function () { window.ExcelJS ? resolve(window.ExcelJS) : reject(new Error('Excel library failed to load.')); };
            s.onerror = function () { loading = null; reject(new Error('Could not load the Excel library. Check your connection and try again.')); };
            document.head.appendChild(s);
        });
        return loading;
    }

    var HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3A5F' } };
    var TOTAL_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDF2F7' } };
    var WARN_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
    var MUTED_FONT = { color: { argb: 'FF8A94A6' } };
    var MONEY_FMT = '"$"#,##0.00;[Red]-"$"#,##0.00';

    // Excel sheet names: max 31 chars, no : \ / ? * [ ]
    function sheetName(name, used) {
        var base = String(name).replace(/[:\\\/?*\[\]]/g, ' ').trim().slice(0, 31) || 'Sheet';
        var n = base, i = 2;
        while (used[n.toLowerCase()]) { var suffix = ' (' + i++ + ')'; n = base.slice(0, 31 - suffix.length) + suffix; }
        used[n.toLowerCase()] = true;
        return n;
    }

    function safeText(v) { // stop spreadsheet formula injection from typed notes/names
        var s = String(v === null || v === undefined ? '' : v);
        return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
    }

    function colLetter(n) { var s = ''; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }

    /* Builds a styled table on a worksheet.
     * columns: [{ header, key, width, type: 'text'|'int'|'hours'|'money'|'date'|'time', total: bool }]
     */
    function addTable(ws, columns, rows, opts) {
        opts = opts || {};
        var hoursFmt = opts.hoursFormat === 'decimal' ? '0.00' : '[h]:mm';
        ws.columns = columns.map(function (c) { return { header: c.header, key: c.key, width: c.width || 14 }; });
        var startRow = 1;
        rows.forEach(function (r) {
            var values = {};
            columns.forEach(function (c) {
                var v = r[c.key];
                if (c.type === 'hours') v = (v === null || v === undefined || v === '') ? null : (opts.hoursFormat === 'decimal' ? Math.round(v / 60 * 100) / 100 : v / 1440);
                else if (c.type === 'text') v = safeText(v);
                values[c.key] = v;
            });
            var row = ws.addRow(values);
            if (r.__warn) row.eachCell(function (cell) { cell.fill = WARN_FILL; });
            if (r.__muted) row.eachCell(function (cell) { cell.font = MUTED_FONT; });
        });

        columns.forEach(function (c, i) {
            var col = ws.getColumn(i + 1);
            if (c.type === 'hours') col.numFmt = hoursFmt;
            else if (c.type === 'money') col.numFmt = MONEY_FMT;
            else if (c.type === 'int') col.numFmt = '0';
            col.alignment = c.type === 'text' || c.type === 'date' || c.type === 'time' ? { vertical: 'top', wrapText: !!c.wrap } : { vertical: 'top' };
        });

        var header = ws.getRow(startRow);
        header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        header.fill = HEADER_FILL;
        header.alignment = { vertical: 'middle' };
        header.height = 20;
        ws.views = [{ state: 'frozen', ySplit: 1 }];
        if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows.length + 1, column: columns.length } };

        if (opts.totals && rows.length) {
            var last = rows.length + 1;
            var totals = ws.addRow({});
            totals.getCell(1).value = 'Total';
            columns.forEach(function (c, i) {
                if (!c.total) return;
                var letter = colLetter(i + 1);
                var sum = 0;
                for (var r = 2; r <= last; r++) { var val = ws.getCell(letter + r).value; if (typeof val === 'number') sum += val; }
                totals.getCell(i + 1).value = { formula: 'SUBTOTAL(9,' + letter + '2:' + letter + last + ')', result: sum };
            });
            totals.font = { bold: true };
            totals.eachCell({ includeEmpty: true }, function (cell, n) { if (n <= columns.length) cell.fill = TOTAL_FILL; });
        }
    }

    function filterLabel(ctx) {
        var f = ctx.filter;
        var from = f.from ? f.from.replace('T', ' ') : 'the first punch';
        var to = f.to ? f.to.replace('T', ' ') : 'the last punch';
        return from + ' to ' + to;
    }

    /* ctx: { data, days, summary, adjustments, filter, employeeName(enNo), C }
     * options: { sheets: {summary, weekly, daily, perEmployee, adjustments, punches, about},
     *            hoursFormat: 'hmm'|'decimal', includePay, includeExcluded, fileName }
     */
    async function exportWorkbook(ctx, options) {
        var ExcelJS = await loadExcelJS();
        var C = ctx.C;
        var s = C.normalizeSettings(ctx.data.settings);
        var wb = new ExcelJS.Workbook();
        wb.creator = 'Pearl Signs dashboard';
        wb.created = new Date();
        var used = {};
        var o = options;
        var tableOpts = { hoursFormat: o.hoursFormat };
        var STATUS = { ok: 'Complete', missing: 'Missing punch', odd: 'Odd punches', edited: 'Edited', excluded: 'Excluded' };

        var days = ctx.days.filter(function (d) { return o.includeExcluded || d.status !== 'excluded'; });

        if (o.sheets.summary) {
            var ws = wb.addWorksheet(sheetName('Summary', used));
            var cols = [
                { header: 'Employee', key: 'name', width: 22, type: 'text' },
                { header: 'ID', key: 'enNo', width: 7, type: 'text' },
                { header: 'Days', key: 'days', width: 8, type: 'int', total: true },
                { header: 'Worked', key: 'spanMin', width: 11, type: 'hours', total: true },
                { header: 'Breaks', key: 'breakMin', width: 11, type: 'hours', total: true },
                { header: 'Adj. hours', key: 'adjMin', width: 11, type: 'hours', total: true },
                { header: 'Total hours', key: 'totalMin', width: 12, type: 'hours', total: true },
                { header: 'Regular', key: 'regularMin', width: 11, type: 'hours', total: true },
                { header: 'Overtime', key: 'overtimeMin', width: 11, type: 'hours', total: true }
            ];
            if (o.includePay) cols = cols.concat([
                { header: 'Rate $/h', key: 'rate', width: 10, type: 'money' },
                { header: 'Adj. $', key: 'amount', width: 11, type: 'money', total: true },
                { header: 'Pay', key: 'pay', width: 13, type: 'money', total: true }
            ]);
            cols = cols.concat([
                { header: 'Missing punch days', key: 'missingDays', width: 12, type: 'int', total: true },
                { header: 'Edited days', key: 'editedDays', width: 10, type: 'int', total: true }
            ]);
            addTable(ws, cols, ctx.summary.map(function (e) {
                return Object.assign({}, e, { amount: e.amount || null, __warn: e.missingDays > 0 });
            }), Object.assign({ totals: true }, tableOpts));
        }

        if (o.sheets.weekly) {
            var wsW = wb.addWorksheet(sheetName('Weekly', used));
            var wcols = [
                { header: 'Employee', key: 'name', width: 22, type: 'text' },
                { header: 'Week starting', key: 'week', width: 14, type: 'date' },
                { header: 'Hours', key: 'minutes', width: 11, type: 'hours', total: true },
                { header: 'Regular', key: 'regularMin', width: 11, type: 'hours', total: true },
                { header: 'Overtime', key: 'overtimeMin', width: 11, type: 'hours', total: true }
            ];
            if (o.includePay) wcols.push({ header: 'Pay (before $ adjustments)', key: 'pay', width: 16, type: 'money', total: true });
            var wrows = [];
            ctx.summary.forEach(function (e) {
                e.weekList.forEach(function (w) {
                    wrows.push({
                        name: e.name, week: w.week, minutes: w.minutes, regularMin: w.regularMin, overtimeMin: w.overtimeMin,
                        pay: e.rate === null ? null : Math.round(((w.regularMin / 60) * e.rate + (w.overtimeMin / 60) * e.rate * s.overtimeMultiplier) * 100) / 100
                    });
                });
            });
            addTable(wsW, wcols, wrows, Object.assign({ totals: true }, tableOpts));
        }

        var dayCols = [
            { header: 'Date', key: 'date', width: 12, type: 'date' },
            { header: 'Day', key: 'weekday', width: 6, type: 'text' },
            { header: 'Employee', key: 'name', width: 18, type: 'text' },
            { header: 'Punches', key: 'punches', width: 22, type: 'text' },
            { header: 'In', key: 'inTime', width: 8, type: 'time' },
            { header: 'Out', key: 'outTime', width: 8, type: 'time' },
            { header: 'Break', key: 'breakMin', width: 9, type: 'hours', total: true },
            { header: 'Break type', key: 'breakSource', width: 10, type: 'text' },
            { header: 'Hours', key: 'netMin', width: 9, type: 'hours', total: true },
            { header: 'Status', key: 'status', width: 14, type: 'text' },
            { header: 'Note', key: 'note', width: 36, type: 'text', wrap: true }
        ];
        function dayRow(d) {
            return {
                date: d.date, weekday: new Date(d.date + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'short' }),
                name: ctx.employeeName(d.enNo), punches: d.punches.join(', '), inTime: d.inTime, outTime: d.outTime,
                breakMin: d.breakMin, breakSource: d.breakSource === 'none' ? '' : d.breakSource, netMin: d.netMin,
                status: STATUS[d.status] || d.status, note: d.note,
                __warn: d.status === 'missing' || d.status === 'odd', __muted: d.status === 'excluded'
            };
        }

        if (o.sheets.daily) {
            addTable(wb.addWorksheet(sheetName('Daily records', used)), dayCols, days.map(dayRow), Object.assign({ totals: true }, tableOpts));
        }

        if (o.sheets.perEmployee) {
            ctx.summary.forEach(function (e) {
                var mine = days.filter(function (d) { return d.enNo === e.enNo; });
                if (!mine.length) return;
                addTable(wb.addWorksheet(sheetName(e.name, used)), dayCols.filter(function (c) { return c.key !== 'name'; }),
                    mine.map(dayRow), Object.assign({ totals: true }, tableOpts));
            });
        }

        if (o.sheets.adjustments) {
            var acols = [
                { header: 'Date', key: 'date', width: 12, type: 'date' },
                { header: 'Employee', key: 'name', width: 20, type: 'text' },
                { header: 'Type', key: 'kindLabel', width: 10, type: 'text' },
                { header: 'Source', key: 'source', width: 18, type: 'text' },
                { header: 'Hours', key: 'hours', width: 10, type: 'hours', total: true }
            ];
            if (o.includePay) acols.push({ header: 'Amount', key: 'amount', width: 12, type: 'money', total: true });
            acols.push({ header: 'Note', key: 'note', width: 40, type: 'text', wrap: true });
            addTable(wb.addWorksheet(sheetName('Adjustments & deductions', used)), acols, ctx.adjustments
                .filter(function (a) { return o.includePay || a.kind !== 'amount'; })
                .map(function (a) {
                    var v = Number(a.value) || 0;
                    return {
                        date: a.date, name: ctx.employeeName(a.enNo), kindLabel: a.kind === 'amount' ? 'Amount' : 'Hours',
                        source: a.auto ? 'Default deduction' : 'Manual',
                        hours: a.kind === 'amount' ? null : Math.round(v * 60), amount: a.kind === 'amount' ? v : null, note: a.note
                    };
                }), Object.assign({ totals: true }, tableOpts));
        }

        if (o.sheets.punches) {
            var f = ctx.filter;
            var fromMin = f.from ? C.toMinutes(f.from) : -Infinity, toMin = f.to ? C.toMinutes(f.to) : Infinity;
            var punches = Object.keys(ctx.data.punches || {}).map(function (k) { return ctx.data.punches[k]; })
                .filter(function (p) {
                    if (!p || !p.ts) return false;
                    if (f.enNo && String(p.enNo) !== String(f.enNo)) return false;
                    var t = C.toMinutes(p.ts);
                    return t >= fromMin && t <= toMin;
                })
                .sort(function (a, b) { return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0; })
                .map(function (p) { return { date: p.ts.slice(0, 10), time: p.ts.slice(11, 16), name: ctx.employeeName(p.enNo), enNo: p.enNo }; });
            addTable(wb.addWorksheet(sheetName('Raw punches', used)), [
                { header: 'Date', key: 'date', width: 12, type: 'date' },
                { header: 'Time', key: 'time', width: 8, type: 'time' },
                { header: 'Employee', key: 'name', width: 20, type: 'text' },
                { header: 'ID', key: 'enNo', width: 7, type: 'text' }
            ], punches, tableOpts);
        }

        if (o.sheets.about) {
            var wsA = wb.addWorksheet(sheetName('About this report', used));
            wsA.columns = [{ width: 34 }, { width: 60 }];
            var info = [
                ['Attendance report', ''],
                ['Period', filterLabel(ctx)],
                ['Employee', ctx.filter.enNo ? ctx.employeeName(ctx.filter.enNo) : 'All employees'],
                ['Generated', new Date().toLocaleString('en-CA')],
                ['Hours shown as', o.hoursFormat === 'decimal' ? 'Decimal hours (7.50 = 7 h 30 min)' : 'Hours:minutes'],
                ['Excluded days', o.includeExcluded ? 'Included (shown greyed out, 0 hours)' : 'Left out'],
                ['', ''],
                ['Calculation settings', ''],
                ['Punches read as', s.pairing === 'pairs' ? 'In / out pairs (gaps count as breaks)' : 'First punch = in, last punch = out'],
                ['Repeat punches ignored within', s.duplicateMinutes + ' min'],
                ['Unpaid break', s.autoBreakMinutes ? s.autoBreakMinutes + ' min when the shift is at least ' + s.autoBreakAfterHours + ' h' : 'None'],
                ['Counted time window', (s.windowStart || s.windowEnd) ? (s.windowStart || '00:00') + ' to ' + (s.windowEnd || '24:00') : 'All hours'],
                ['Rounding', s.roundingMinutes ? 'Nearest ' + s.roundingMinutes + ' min per day' : 'None'],
                ['Overtime', 'After ' + s.overtimeWeeklyHours + ' h per week at ' + s.overtimeMultiplier + '×'],
                ['Week starts on', s.weekStartsOn === 1 ? 'Monday' : 'Sunday'],
                ['Default deductions', deductionText(ctx.data) || 'None'],
                ['', ''],
                ['Note', 'Overtime is calculated per week inside the selected period. Rows highlighted yellow have a missing or odd punch.']
            ];
            info.forEach(function (r) { wsA.addRow(r.map(safeText)); });
            wsA.getRow(1).font = { bold: true, size: 14 };
            wsA.getRow(8).font = { bold: true };
            wsA.getColumn(1).font = { bold: true };
            wsA.getColumn(2).alignment = { wrapText: true, vertical: 'top' };
        }

        if (!wb.worksheets.length) throw new Error('Choose at least one sheet to export.');

        var buffer = await wb.xlsx.writeBuffer();
        var blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (o.fileName || 'attendance').replace(/[\\\/:*?"<>|]+/g, '-').replace(/\.xlsx$/i, '') + '.xlsx';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
        return wb.worksheets.length;
    }

    function deductionText(data) {
        var defs = data.deductions || {};
        var employees = data.employees || {};
        var per = { day: 'per worked day', week: 'per week worked', period: 'per period' };
        return Object.keys(defs).map(function (id) { return defs[id]; })
            .filter(function (d) { return d && d.active !== false; })
            .map(function (d) {
                var e = employees[d.enNo] || {};
                var who = d.enNo ? (e.displayName || e.name || '#' + d.enNo) : 'everyone';
                var amount = d.kind === 'amount' ? '$' + Number(d.value).toFixed(2) : d.value + ' h';
                return d.label + ': ' + amount + ' ' + (per[d.per] || per.day) + ' (' + who + ')';
            }).join('\n');
    }

    window.AttendanceExport = { exportWorkbook: exportWorkbook, loadExcelJS: loadExcelJS };
})();
