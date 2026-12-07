/* Attendance tab of the admin dashboard. Needs attendance-calc.js loaded first. */
(function () {
    'use strict';

    var C = window.AttendanceCalc;
    var state = {
        data: null,
        upload: null,      // { text, fileName, preview }
        editingKey: null,  // employee-day being edited inline
        editingDeduction: null, // id of the default deduction loaded into the form
        lastAdjustments: [], // one-off adjustments + expanded default deductions
        lastDays: [],
        lastSummary: []
    };
    var initialised = false;

    // ---------- helpers ----------
    function $(id) { return document.getElementById(id); }

    function esc(value) {
        return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function localDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
    function addDays(d, n) { var x = new Date(d); x.setDate(x.getDate() + n); return x; }
    function money(v) {
        if (v === null || v === undefined) return '—';
        return (v < 0 ? '-$' : '$') + Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }
    function hours(min) { return C.formatHours(min); }
    function weekday(date) { return new Date(date + 'T12:00:00').toLocaleDateString('en-CA', { weekday: 'short' }); }

    function setStatus(message, isError) {
        var el = $('att-status');
        el.textContent = message || '';
        el.className = isError ? 'att-error' : 'att-muted';
    }

    async function api(path, body) {
        var options = body === undefined
            ? { cache: 'no-store' }
            : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
        var res = await fetch('/api/attendance' + path, options);
        var json = {};
        try { json = await res.json(); } catch (e) { /* empty body */ }
        if (res.status === 401) throw new Error('Your session has expired. Please reload the page and log in again.');
        if (!res.ok) throw new Error(json.error || ('Request failed (' + res.status + ')'));
        return json;
    }

    function employeeName(enNo) {
        var e = (state.data.employees || {})[enNo] || {};
        return e.displayName || e.name || ('#' + enNo);
    }

    function employeeList() {
        var map = {};
        Object.keys(state.data.employees || {}).forEach(function (k) { map[k] = true; });
        Object.keys(state.data.punches || {}).forEach(function (k) {
            var p = state.data.punches[k];
            if (p && p.enNo) map[p.enNo] = true;
        });
        return Object.keys(map).sort(function (a, b) { return employeeName(a).localeCompare(employeeName(b)); });
    }

    function filter() {
        return {
            from: $('att-from').value || '',
            to: $('att-to').value || '',
            enNo: $('att-employee').value || ''
        };
    }

    // ---------- period presets ----------
    function applyPreset(preset) {
        var today = new Date();
        var start = null, end = null;
        var weekStart = state.data ? C.normalizeSettings(state.data.settings).weekStartsOn : 0;
        var offset = (today.getDay() - weekStart + 7) % 7;
        if (preset === 'this-week') { start = addDays(today, -offset); end = addDays(start, 6); }
        else if (preset === 'last-week') { start = addDays(today, -offset - 7); end = addDays(start, 6); }
        else if (preset === 'this-month') { start = new Date(today.getFullYear(), today.getMonth(), 1); end = new Date(today.getFullYear(), today.getMonth() + 1, 0); }
        else if (preset === 'last-month') { start = new Date(today.getFullYear(), today.getMonth() - 1, 1); end = new Date(today.getFullYear(), today.getMonth(), 0); }
        else if (preset === 'last-30') { start = addDays(today, -29); end = today; }
        if (preset === 'custom') return;
        $('att-from').value = start ? localDate(start) + 'T00:00' : '';
        $('att-to').value = end ? localDate(end) + 'T23:59' : '';
    }

    // ---------- loading ----------
    async function load() {
        if (!initialised) { bindEvents(); initialised = true; }
        setStatus('Loading attendance…');
        try {
            state.data = await api('/data');
            fillEmployeeSelects();
            fillSettingsForm();
            if (!$('att-from').value && !$('att-to').value) applyPreset($('att-preset').value);
            render();
            var count = Object.keys(state.data.punches).length;
            setStatus(count ? count.toLocaleString() + ' punches loaded' : 'No punches yet. Upload a time-clock log to get started.');
        } catch (err) {
            setStatus(err.message, true);
        }
    }

    function fillEmployeeSelects() {
        var list = employeeList();
        var current = $('att-employee').value;
        $('att-employee').innerHTML = '<option value="">All employees</option>' + list.map(function (enNo) {
            return '<option value="' + esc(enNo) + '">' + esc(employeeName(enNo)) + ' (#' + esc(enNo) + ')</option>';
        }).join('');
        if (list.indexOf(current) !== -1) $('att-employee').value = current;

        var adjCurrent = $('att-adj-employee').value;
        $('att-adj-employee').innerHTML = list.map(function (enNo) {
            return '<option value="' + esc(enNo) + '">' + esc(employeeName(enNo)) + '</option>';
        }).join('');
        if (list.indexOf(adjCurrent) !== -1) $('att-adj-employee').value = adjCurrent;
        if (!$('att-adj-date').value) $('att-adj-date').value = localDate(new Date());

        var dedCurrent = $('att-ded-employee').value;
        $('att-ded-employee').innerHTML = '<option value="">Everyone</option>' + list.map(function (enNo) {
            return '<option value="' + esc(enNo) + '">' + esc(employeeName(enNo)) + '</option>';
        }).join('');
        if (list.indexOf(dedCurrent) !== -1) $('att-ded-employee').value = dedCurrent;
    }

    function fillSettingsForm() {
        var s = C.normalizeSettings(state.data.settings);
        Object.keys(C.DEFAULT_SETTINGS).forEach(function (k) {
            var el = $('set-' + k);
            if (el) el.value = s[k];
        });
    }

    // ---------- rendering ----------
    function render() {
        if (!state.data) return;
        var f = filter();
        var days = C.computeDays(state.data, f);
        var adjustments = C.adjustmentsInRange(state.data, f);
        var deductions = C.expandDeductions(state.data, days);
        var all = adjustments.concat(deductions).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
        var summary = C.summarize(state.data, days, all);
        state.lastDays = days;
        state.lastSummary = summary;
        state.lastAdjustments = all;
        renderSummary(summary);
        renderDays(days);
        renderDeductions(deductions);
        renderAdjustments(adjustments);
        renderImports();
    }

    function renderSummary(rows) {
        if (!rows.length) {
            $('att-summary').innerHTML = '<p class="att-muted">No attendance in this period.</p>';
            return;
        }
        var t = { days: 0, spanMin: 0, breakMin: 0, adjMin: 0, totalMin: 0, regularMin: 0, overtimeMin: 0, amount: 0, pay: 0, payKnown: true };
        var body = rows.map(function (e) {
            t.days += e.days; t.spanMin += e.spanMin; t.breakMin += e.breakMin; t.adjMin += e.adjMin;
            t.totalMin += e.totalMin; t.regularMin += e.regularMin; t.overtimeMin += e.overtimeMin; t.amount += e.amount;
            if (e.pay === null) t.payKnown = false; else t.pay += e.pay;
            var flags = [];
            if (e.missingDays) flags.push('<span class="att-badge att-badge-missing" title="Days with a missing or odd punch">' + e.missingDays + ' missing</span>');
            if (e.editedDays) flags.push('<span class="att-badge att-badge-edited">' + e.editedDays + ' edited</span>');
            return '<tr>' +
                '<td><button class="att-link" data-action="filter-employee" data-enno="' + esc(e.enNo) + '">' + esc(e.name) + '</button>' +
                ' <button class="att-link att-tag" data-action="rename" data-enno="' + esc(e.enNo) + '" title="Rename">✎</button></td>' +
                '<td class="num">' + e.days + '</td>' +
                '<td class="num">' + hours(e.spanMin) + '</td>' +
                '<td class="num">' + hours(e.breakMin) + '</td>' +
                '<td class="num">' + (e.adjMin ? hours(e.adjMin) : '—') + '</td>' +
                '<td class="num"><strong>' + hours(e.totalMin) + '</strong></td>' +
                '<td class="num">' + hours(e.regularMin) + '</td>' +
                '<td class="num">' + (e.overtimeMin ? hours(e.overtimeMin) : '—') + '</td>' +
                '<td class="num"><input type="number" min="0" step="0.01" placeholder="—" aria-label="Hourly rate for ' + esc(e.name) + '" data-action="rate" data-enno="' + esc(e.enNo) + '" value="' + (e.rate === null ? '' : esc(e.rate)) + '"></td>' +
                '<td class="num">' + (e.amount ? money(e.amount) : '—') + '</td>' +
                '<td class="num"><strong>' + money(e.pay) + '</strong></td>' +
                '<td>' + flags.join(' ') + '</td>' +
                '</tr>';
        }).join('');
        $('att-summary').innerHTML =
            '<table class="att-table"><thead><tr>' +
            '<th>Employee</th><th class="num">Days</th><th class="num">Worked</th><th class="num">Breaks</th>' +
            '<th class="num">Adj. hrs</th><th class="num">Total hrs</th><th class="num">Regular</th><th class="num">Overtime</th>' +
            '<th class="num">Rate $/h</th><th class="num">Adj. $</th><th class="num">Pay</th><th></th>' +
            '</tr></thead><tbody>' + body + '</tbody>' +
            '<tfoot><tr><td>Total</td><td class="num">' + t.days + '</td><td class="num">' + hours(t.spanMin) + '</td>' +
            '<td class="num">' + hours(t.breakMin) + '</td><td class="num">' + (t.adjMin ? hours(t.adjMin) : '—') + '</td>' +
            '<td class="num">' + hours(t.totalMin) + '</td><td class="num">' + hours(t.regularMin) + '</td>' +
            '<td class="num">' + (t.overtimeMin ? hours(t.overtimeMin) : '—') + '</td><td></td>' +
            '<td class="num">' + (t.amount ? money(t.amount) : '—') + '</td>' +
            '<td class="num">' + (t.payKnown ? money(Math.round(t.pay * 100) / 100) : '<span class="att-muted" title="Set a rate for every employee to see total pay">—</span>') + '</td><td></td></tr></tfoot></table>';
    }

    function statusMatches(d, wanted) {
        if (!wanted) return true;
        if (wanted === 'problem') return d.status === 'missing' || d.status === 'odd';
        return d.status === wanted;
    }

    var STATUS_LABEL = { ok: 'Complete', missing: 'Missing punch', odd: 'Odd punches', edited: 'Edited', excluded: 'Excluded' };
    var BREAK_LABEL = { auto: 'auto', punched: 'punched', manual: 'manual', none: '' };

    function renderDays(days) {
        var wanted = $('att-status-filter').value;
        var shown = days.filter(function (d) { return statusMatches(d, wanted); }).reverse(); // newest first
        if (!shown.length) {
            $('att-days').innerHTML = '<p class="att-muted">No days match these filters.</p>';
            return;
        }
        var rows = shown.map(function (d) {
            if (d.key === state.editingKey) return editRow(d);
            return '<tr class="' + (d.status === 'excluded' ? 'att-row-excluded' : '') + '">' +
                '<td>' + esc(d.date) + ' <span class="att-tag">' + esc(weekday(d.date)) + '</span></td>' +
                '<td>' + esc(employeeName(d.enNo)) + '</td>' +
                '<td>' + (d.punches.length ? esc(d.punches.join(', ')) : '<span class="att-muted">manual</span>') + '</td>' +
                '<td>' + esc(d.inTime || '—') + '</td>' +
                '<td>' + esc(d.outTime || '—') + '</td>' +
                '<td class="num">' + (d.breakMin ? d.breakMin + 'm' : '—') + (BREAK_LABEL[d.breakSource] ? '<span class="att-tag">' + BREAK_LABEL[d.breakSource] + '</span>' : '') + '</td>' +
                '<td class="num"><strong>' + hours(d.netMin) + '</strong></td>' +
                '<td class="att-keep"><span class="att-badge att-badge-' + esc(d.status) + '">' + esc(STATUS_LABEL[d.status] || d.status) + '</span></td>' +
                '<td class="att-note att-keep">' + esc(d.note) + '</td>' +
                '<td><button class="att-btn att-btn-sm" data-action="edit-day" data-key="' + esc(d.key) + '">Edit</button></td>' +
                '</tr>';
        }).join('');
        $('att-days').innerHTML =
            '<div class="att-days-scroll"><table class="att-table"><thead><tr>' +
            '<th>Date</th><th>Employee</th><th>Punches</th><th>In</th><th>Out</th><th class="num">Break</th>' +
            '<th class="num">Hours</th><th>Status</th><th>Note</th><th></th>' +
            '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
            '<p class="att-muted att-small">' + shown.length + ' day' + (shown.length === 1 ? '' : 's') + ' shown.</p>';
    }

    function editRow(d) {
        var o = d.override || {};
        return '<tr class="att-edit-row"><td colspan="10">' +
            '<div><strong>' + esc(employeeName(d.enNo)) + ' – ' + esc(d.date) + '</strong> ' +
            '<span class="att-muted">Punches: ' + esc(d.punches.join(', ') || 'none') + '</span></div>' +
            '<div class="att-edit-fields" style="margin-top:8px">' +
            '<label>In <input type="time" id="att-edit-in" value="' + esc(o.in || d.inTime || '') + '"></label>' +
            '<label>Out <input type="time" id="att-edit-out" value="' + esc(o.out || d.outTime || '') + '"></label>' +
            '<label>Break (min) <input type="number" min="0" max="1440" id="att-edit-break" placeholder="auto" value="' + (o.breakMinutes !== undefined ? esc(o.breakMinutes) : '') + '"></label>' +
            '<label style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" id="att-edit-excluded"' + (o.excluded ? ' checked' : '') + '> Exclude this day</label>' +
            '<label style="flex:1;min-width:200px">Note <input type="text" maxlength="300" id="att-edit-note" value="' + esc(o.note || '') + '"></label>' +
            '</div>' +
            '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">' +
            '<button class="att-btn att-btn-primary att-btn-sm" data-action="save-day" data-enno="' + esc(d.enNo) + '" data-date="' + esc(d.date) + '">Save</button>' +
            (d.override ? '<button class="att-btn att-btn-sm" data-action="reset-day" data-enno="' + esc(d.enNo) + '" data-date="' + esc(d.date) + '">Undo all changes</button>' : '') +
            '<button class="att-btn att-btn-sm" data-action="cancel-edit">Cancel</button>' +
            '</div>' +
            '<p class="att-muted att-small">Changing In or Out replaces the punch times for this day. Leave Break empty to use the automatic break.</p>' +
            '</td></tr>';
    }

    var PER_LABEL = { day: 'Every worked day', week: 'Once per week worked', period: 'Once per period' };

    function renderDeductions(applied) {
        var defs = state.data.deductions || {};
        var ids = Object.keys(defs).filter(function (id) { return defs[id]; })
            .sort(function (a, b) { return String(defs[a].label).localeCompare(String(defs[b].label)); });
        if (!ids.length) {
            $('att-deductions').innerHTML = '<p class="att-muted" style="margin-top:12px">No default deductions yet.</p>';
            return;
        }
        var totals = {};
        applied.forEach(function (a) {
            var t = totals[a.deductionId] = totals[a.deductionId] || { count: 0, value: 0 };
            t.count++; t.value += -Number(a.value);
        });
        $('att-deductions').innerHTML = '<table class="att-table"><thead><tr>' +
            '<th>Name</th><th>Applies to</th><th class="num">Deducts</th><th>How often</th><th class="num">In this period</th><th>Active</th><th></th></tr></thead><tbody>' +
            ids.map(function (id) {
                var d = defs[id];
                var v = Number(d.value) || 0;
                var t = totals[id];
                var inPeriod = d.active === false ? '<span class="att-muted">off</span>' :
                    !t ? '—' : (d.kind === 'amount' ? money(-t.value) : '-' + hours(Math.round(t.value * 60))) +
                        ' <span class="att-muted">(' + t.count + '×)</span>';
                return '<tr' + (d.active === false ? ' class="att-row-excluded"' : '') + '>' +
                    '<td>' + esc(d.label) + '</td>' +
                    '<td>' + (d.enNo ? esc(employeeName(d.enNo)) : 'Everyone') + '</td>' +
                    '<td class="num">' + (d.kind === 'amount' ? money(v) : v + ' h') + '</td>' +
                    '<td>' + (PER_LABEL[d.per] || PER_LABEL.day) + '</td>' +
                    '<td class="num">' + inPeriod + '</td>' +
                    '<td><input type="checkbox" data-action="toggle-deduction" data-id="' + esc(id) + '"' + (d.active === false ? '' : ' checked') + ' aria-label="Active"></td>' +
                    '<td><button class="att-btn" data-action="edit-deduction" data-id="' + esc(id) + '">Edit</button> ' +
                    '<button class="delete-btn" data-action="delete-deduction" data-id="' + esc(id) + '">Delete</button></td></tr>';
            }).join('') + '</tbody></table>';
    }

    function resetDeductionForm() {
        state.editingDeduction = null;
        $('att-ded-label').value = '';
        $('att-ded-value').value = '';
        $('att-ded-save').textContent = 'Add default deduction';
        $('att-ded-cancel').hidden = true;
    }

    function updateValueLabels() {
        var dedAmount = $('att-ded-kind').value === 'amount';
        $('att-ded-value-label').textContent = dedAmount ? 'Dollars to deduct' : 'Hours to deduct';
        $('att-ded-value').placeholder = dedAmount ? '10.00' : '0.25';
        var adjAmount = $('att-adj-kind').value === 'amount';
        $('att-adj-value-label').textContent = adjAmount ? 'Value ($, − to deduct)' : 'Value (hours, − to deduct)';
        $('att-adj-value').placeholder = adjAmount ? '-25 or 50' : '-0.5 or 2';
    }

    function saveDeduction() {
        var body = {
            label: $('att-ded-label').value.trim(), enNo: $('att-ded-employee').value, kind: $('att-ded-kind').value,
            per: $('att-ded-per').value, value: $('att-ded-value').value
        };
        if (!body.label || !(Number(body.value) > 0)) return alert('Give the deduction a name and enter how much to deduct (a positive number).');
        if (state.editingDeduction) {
            body.id = state.editingDeduction;
            var existing = (state.data.deductions || {})[body.id];
            if (existing) body.active = existing.active !== false;
        }
        var editing = !!state.editingDeduction;
        run(function () { return api('/deduction', body); }, editing ? 'Deduction updated' : 'Default deduction added').then(function (ok) { if (ok) resetDeductionForm(); });
    }

    function renderAdjustments(list) {
        if (!list.length) {
            $('att-adjustments').innerHTML = '<p class="att-muted" style="margin-top:12px">No adjustments in this period.</p>';
            return;
        }
        $('att-adjustments').innerHTML = '<table class="att-table"><thead><tr>' +
            '<th>Date</th><th>Employee</th><th>Type</th><th class="num">Value</th><th>Note</th><th></th></tr></thead><tbody>' +
            list.map(function (a) {
                var v = Number(a.value) || 0;
                return '<tr><td>' + esc(a.date) + '</td><td>' + esc(employeeName(a.enNo)) + '</td>' +
                    '<td>' + (a.kind === 'amount' ? 'Amount' : 'Hours') + '</td>' +
                    '<td class="num">' + (a.kind === 'amount' ? money(v) : (v > 0 ? '+' : '') + v + ' h') + '</td>' +
                    '<td class="att-note">' + esc(a.note) + '</td>' +
                    '<td><button class="delete-btn" data-action="delete-adjustment" data-id="' + esc(a.id) + '">Delete</button></td></tr>';
            }).join('') + '</tbody></table>';
    }

    function renderImports() {
        var imports = state.data.imports || {};
        var ids = Object.keys(imports).sort(function (a, b) { return (imports[b].importedAt || 0) - (imports[a].importedAt || 0); });
        if (!ids.length) { $('att-imports').innerHTML = '<p class="att-muted">No imports yet.</p>'; return; }
        $('att-imports').innerHTML = '<table class="att-table"><thead><tr><th>Uploaded</th><th>File</th><th class="num">Added</th><th class="num">Already there</th><th>Range</th><th></th></tr></thead><tbody>' +
            ids.map(function (id) {
                var i = imports[id];
                return '<tr><td>' + esc(new Date(i.importedAt).toLocaleString('en-CA')) + '</td><td>' + esc(i.fileName) + '</td>' +
                    '<td class="num">' + esc(i.added) + '</td><td class="num">' + esc(i.skippedExisting) + '</td>' +
                    '<td>' + esc(i.from ? i.from.replace('T', ' ') + ' → ' + i.to.replace('T', ' ') : '—') + '</td>' +
                    '<td>' + (i.added ? '<button class="delete-btn" data-action="undo-import" data-id="' + esc(id) + '">Undo</button>' : '') + '</td></tr>';
            }).join('') + '</tbody></table>';
    }

    // ---------- upload ----------
    async function onFileChosen() {
        var file = $('att-file').files[0];
        $('att-import-btn').disabled = true;
        state.upload = null;
        if (!file) { $('att-preview').innerHTML = ''; return; }
        if (file.size > 9 * 1024 * 1024) { $('att-preview').innerHTML = '<p class="att-error">That file is too large (max 9 MB).</p>'; return; }
        $('att-preview').innerHTML = '<p class="att-muted">Reading file…</p>';
        try {
            var text = await file.text();
            var preview = await api('/preview', { text: text, fileName: file.name });
            state.upload = { text: text, fileName: file.name, preview: preview };
            var skipped = preview.skippedLines
                ? '<li class="att-warn">' + preview.skippedLines + ' line(s) could not be read and will be ignored, e.g. line ' +
                esc(preview.skippedExamples[0].line) + ': <code>' + esc(preview.skippedExamples[0].text) + '</code></li>' : '';
            $('att-preview').innerHTML = '<div class="att-preview"><strong>' + esc(file.name) + '</strong><ul>' +
                '<li>' + preview.totalPunches.toLocaleString() + ' punches from ' + esc(preview.from.replace('T', ' ')) + ' to ' + esc(preview.to.replace('T', ' ')) + '</li>' +
                '<li><strong>' + preview.newPunches.toLocaleString() + ' new</strong>, ' + preview.alreadyUploaded.toLocaleString() + ' already uploaded</li>' +
                (preview.duplicatesInFile ? '<li>' + preview.duplicatesInFile + ' exact duplicate line(s) in the file ignored</li>' : '') +
                '<li>Employees: ' + preview.employees.map(function (e) { return esc(e.name) + ' (#' + esc(e.enNo) + ', ' + e.punches + ')'; }).join(', ') + '</li>' +
                skipped + '</ul></div>';
            $('att-import-btn').disabled = preview.newPunches === 0;
            $('att-import-btn').textContent = preview.newPunches ? 'Upload ' + preview.newPunches.toLocaleString() + ' new punches' : 'Nothing new to upload';
        } catch (err) {
            $('att-preview').innerHTML = '<p class="att-error">' + esc(err.message) + '</p>';
        }
    }

    async function doImport() {
        if (!state.upload) return;
        var btn = $('att-import-btn');
        btn.disabled = true;
        btn.textContent = 'Uploading…';
        try {
            var result = await api('/import', { text: state.upload.text, fileName: state.upload.fileName });
            $('att-preview').innerHTML = '<div class="att-preview">✅ Uploaded ' + result.added.toLocaleString() + ' new punches' +
                (result.skippedExisting ? ' (' + result.skippedExisting.toLocaleString() + ' were already there)' : '') + '.</div>';
            $('att-file').value = '';
            state.upload = null;
            btn.textContent = 'Upload';
            await load();
        } catch (err) {
            btn.disabled = false;
            btn.textContent = 'Upload';
            $('att-preview').insertAdjacentHTML('beforeend', '<p class="att-error">' + esc(err.message) + '</p>');
        }
    }

    // ---------- actions ----------
    async function run(action, successMessage) {
        try {
            setStatus('Saving…');
            await action();
            await load();
            if (successMessage) setStatus(successMessage);
            return true;
        } catch (err) {
            setStatus(err.message, true);
            alert(err.message);
            return false;
        }
    }

    function saveDay(enNo, date) {
        var inT = $('att-edit-in').value, outT = $('att-edit-out').value;
        var day = state.lastDays.find(function (d) { return d.key === enNo + '_' + date; });
        // Only store in/out when they differ from what the punches already give
        var o = (day && day.override) || {};
        var changedTimes = !!(o.in) || (day && (inT !== day.inTime || outT !== day.outTime));
        var body = {
            enNo: enNo, date: date,
            in: changedTimes ? inT : '', out: changedTimes ? outT : '',
            breakMinutes: $('att-edit-break').value,
            excluded: $('att-edit-excluded').checked,
            note: $('att-edit-note').value
        };
        state.editingKey = null;
        run(function () { return api('/override', body); }, 'Day saved');
    }

    function showAddDayForm() {
        var form = $('att-add-day-form');
        if (!form.hidden) { form.hidden = true; return; }
        var options = employeeList().map(function (enNo) {
            return '<option value="' + esc(enNo) + '">' + esc(employeeName(enNo)) + '</option>';
        }).join('');
        form.innerHTML = '<div class="att-preview"><strong>Add a day</strong> <span class="att-muted">for a forgotten shift or a day the clock missed</span>' +
            '<div class="att-edit-fields" style="margin-top:8px">' +
            '<label>Employee <select id="att-new-enno">' + options + '</select></label>' +
            '<label>Date <input type="date" id="att-new-date" value="' + localDate(new Date()) + '"></label>' +
            '<label>In <input type="time" id="att-new-in" value="08:30"></label>' +
            '<label>Out <input type="time" id="att-new-out" value="17:00"></label>' +
            '<label>Break (min) <input type="number" min="0" id="att-new-break" placeholder="auto"></label>' +
            '<label style="flex:1;min-width:200px">Note <input type="text" maxlength="300" id="att-new-note"></label>' +
            '<button class="att-btn att-btn-primary att-btn-sm" data-action="save-new-day">Add</button>' +
            '</div></div>';
        form.hidden = false;
    }

    function exportCsv(filename, header, rows) {
        function cell(v) {
            var s = String(v === null || v === undefined ? '' : v);
            if (/^[=+\-@]/.test(s) && !/^-?\d/.test(s)) s = "'" + s; // stop spreadsheet formula injection
            return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
        }
        var csv = [header].concat(rows).map(function (r) { return r.map(cell).join(','); }).join('\r\n');
        var blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
    }

    function periodLabel() {
        var f = filter();
        return (f.from ? f.from.slice(0, 10) : 'start') + '_to_' + (f.to ? f.to.slice(0, 10) : 'now');
    }

    function exportSummary() {
        var dec = C.decimalHours;
        exportCsv('attendance-summary_' + periodLabel() + '.csv',
            ['Employee', 'ID', 'Days', 'Worked (h)', 'Breaks (h)', 'Adjusted hours', 'Total (h)', 'Regular (h)', 'Overtime (h)', 'Rate', 'Adjusted amount', 'Pay', 'Missing punch days', 'Edited days'],
            state.lastSummary.map(function (e) {
                return [e.name, e.enNo, e.days, dec(e.spanMin), dec(e.breakMin), dec(e.adjMin), dec(e.totalMin), dec(e.regularMin), dec(e.overtimeMin),
                    e.rate === null ? '' : e.rate, e.amount || '', e.pay === null ? '' : e.pay, e.missingDays, e.editedDays];
            }));
    }

    function exportDays() {
        var wanted = $('att-status-filter').value;
        exportCsv('attendance-days_' + periodLabel() + '.csv',
            ['Date', 'Employee', 'ID', 'Punches', 'In', 'Out', 'Break (min)', 'Break type', 'Hours', 'Hours (decimal)', 'Status', 'Note'],
            state.lastDays.filter(function (d) { return statusMatches(d, wanted); }).map(function (d) {
                return [d.date, employeeName(d.enNo), d.enNo, d.punches.join(' '), d.inTime, d.outTime, d.breakMin, d.breakSource,
                    hours(d.netMin), C.decimalHours(d.netMin), STATUS_LABEL[d.status] || d.status, d.note];
            }));
    }

    // ---------- Excel export ----------
    var EXCEL_PREFS_KEY = 'pearl-attendance-excel-options';

    function openExcelDialog() {
        if (!state.data) return;
        var form = $('att-excel-form');
        var f = filter();
        try { // restore last-used choices on this browser
            var saved = JSON.parse(localStorage.getItem(EXCEL_PREFS_KEY) || 'null');
            if (saved) Object.keys(saved).forEach(function (k) {
                var el = form.elements[k];
                if (!el || k === 'fileName') return;
                if (el.type === 'checkbox') el.checked = !!saved[k]; else el.value = saved[k];
            });
        } catch (e) { /* storage unavailable */ }
        form.elements.fileName.value = 'attendance_' + (f.enNo ? employeeName(f.enNo).replace(/\s+/g, '-') + '_' : '') + periodLabel();
        $('att-excel-scope').textContent = 'Uses the current filters: ' +
            (f.from ? f.from.replace('T', ' ') : 'all dates') + ' → ' + (f.to ? f.to.replace('T', ' ') : 'latest') + ', ' +
            (f.enNo ? employeeName(f.enNo) : 'all employees') + '.';
        $('att-excel-error').hidden = true;
        $('att-excel-go').disabled = false;
        $('att-excel-go').textContent = 'Download .xlsx';
        $('att-excel-dialog').showModal();
        window.AttendanceExport.loadExcelJS().catch(function () { /* reported on submit */ });
    }

    async function submitExcel(event) {
        event.preventDefault();
        var form = $('att-excel-form');
        var el = form.elements;
        var options = {
            sheets: {
                summary: el.summary.checked, weekly: el.weekly.checked, daily: el.daily.checked,
                perEmployee: el.perEmployee.checked, adjustments: el.adjustments.checked,
                punches: el.punches.checked, about: el.about.checked
            },
            hoursFormat: el.hoursFormat.value,
            includePay: el.includePay.checked,
            includeExcluded: el.includeExcluded.checked,
            fileName: el.fileName.value.trim() || 'attendance'
        };
        try {
            var prefs = Object.assign({ hoursFormat: options.hoursFormat, includePay: options.includePay, includeExcluded: options.includeExcluded }, options.sheets);
            localStorage.setItem(EXCEL_PREFS_KEY, JSON.stringify(prefs));
        } catch (e) { /* storage unavailable */ }

        $('att-excel-go').disabled = true;
        $('att-excel-go').textContent = 'Building…';
        try {
            var f = filter();
            await window.AttendanceExport.exportWorkbook({
                C: C, data: state.data, filter: f, days: state.lastDays, summary: state.lastSummary,
                adjustments: state.lastAdjustments, employeeName: employeeName
            }, options);
            $('att-excel-dialog').close();
            setStatus('Excel file downloaded');
        } catch (err) {
            $('att-excel-error').textContent = err.message;
            $('att-excel-error').hidden = false;
            $('att-excel-go').disabled = false;
            $('att-excel-go').textContent = 'Download .xlsx';
        }
    }

    function bindEvents() {
        $('att-file').addEventListener('change', onFileChosen);
        $('att-export-excel').addEventListener('click', openExcelDialog);
        $('att-excel-form').addEventListener('submit', submitExcel);
        $('att-excel-cancel').addEventListener('click', function () { $('att-excel-dialog').close(); });
        $('att-import-btn').addEventListener('click', doImport);

        $('att-preset').addEventListener('change', function () { applyPreset(this.value); render(); });
        ['att-from', 'att-to'].forEach(function (id) {
            $(id).addEventListener('change', function () { $('att-preset').value = 'custom'; render(); });
        });
        $('att-employee').addEventListener('change', render);
        $('att-status-filter').addEventListener('change', function () { renderDays(state.lastDays); });

        $('att-export-summary').addEventListener('click', exportSummary);
        $('att-export-days').addEventListener('click', exportDays);
        $('att-add-day').addEventListener('click', showAddDayForm);

        $('att-ded-save').addEventListener('click', saveDeduction);
        $('att-ded-cancel').addEventListener('click', resetDeductionForm);
        $('att-ded-kind').addEventListener('change', updateValueLabels);
        $('att-adj-kind').addEventListener('change', updateValueLabels);

        $('att-adj-add').addEventListener('click', function () {
            var body = {
                enNo: $('att-adj-employee').value, date: $('att-adj-date').value, kind: $('att-adj-kind').value,
                value: $('att-adj-value').value, note: $('att-adj-note').value
            };
            if (!body.enNo || !body.date || !body.value) return alert('Choose an employee and a date, and enter a value.');
            run(function () { return api('/adjustment', body); }, 'Adjustment added').then(function (ok) {
                if (!ok) return;
                $('att-adj-value').value = '';
                $('att-adj-note').value = '';
            });
        });

        $('att-settings-save').addEventListener('click', function () {
            var body = {};
            Object.keys(C.DEFAULT_SETTINGS).forEach(function (k) {
                var el = $('set-' + k);
                if (el) body[k] = el.type === 'number' || k === 'weekStartsOn' ? (el.value === '' ? null : Number(el.value)) : el.value;
            });
            run(function () { return api('/settings', body); }, 'Settings saved');
        });

        // Delegated clicks for buttons inside rendered tables
        $('attendance').addEventListener('click', function (event) {
            var el = event.target.closest('[data-action]');
            if (!el || el.tagName === 'INPUT') return;
            var a = el.getAttribute('data-action');
            var enNo = el.getAttribute('data-enno');
            var date = el.getAttribute('data-date');
            var id = el.getAttribute('data-id');

            if (a === 'filter-employee') { $('att-employee').value = enNo; render(); }
            else if (a === 'rename') {
                var name = prompt('Display name for #' + enNo + ' (leave empty to use the name from the time clock):', employeeName(enNo));
                if (name !== null) run(function () { return api('/employee', { enNo: enNo, displayName: name }); }, 'Name saved');
            }
            else if (a === 'edit-day') { state.editingKey = el.getAttribute('data-key'); renderDays(state.lastDays); }
            else if (a === 'cancel-edit') { state.editingKey = null; renderDays(state.lastDays); }
            else if (a === 'save-day') saveDay(enNo, date);
            else if (a === 'reset-day') {
                state.editingKey = null;
                run(function () { return api('/override/delete', { enNo: enNo, date: date }); }, 'Day reset to punches');
            }
            else if (a === 'save-new-day') {
                var body = {
                    enNo: $('att-new-enno').value, date: $('att-new-date').value, in: $('att-new-in').value,
                    out: $('att-new-out').value, breakMinutes: $('att-new-break').value, note: $('att-new-note').value
                };
                if (!body.enNo || !body.date || !body.in || !body.out) return alert('Choose an employee, date, in and out time.');
                $('att-add-day-form').hidden = true;
                run(function () { return api('/override', body); }, 'Day added');
            }
            else if (a === 'edit-deduction') {
                var d = (state.data.deductions || {})[id];
                if (!d) return;
                state.editingDeduction = id;
                $('att-ded-label').value = d.label || '';
                $('att-ded-employee').value = d.enNo || '';
                $('att-ded-kind').value = d.kind === 'amount' ? 'amount' : 'hours';
                $('att-ded-per').value = d.per || 'day';
                $('att-ded-value').value = d.value;
                $('att-ded-save').textContent = 'Save changes';
                $('att-ded-cancel').hidden = false;
                updateValueLabels();
                $('att-ded-label').focus();
            }
            else if (a === 'delete-deduction') {
                if (confirm('Delete this default deduction? It will stop applying to every period, including past ones.')) {
                    if (state.editingDeduction === id) resetDeductionForm();
                    run(function () { return api('/deduction/delete', { id: id }); }, 'Deduction deleted');
                }
            }
            else if (a === 'delete-adjustment') {
                if (confirm('Delete this adjustment?')) run(function () { return api('/adjustment/delete', { id: id }); }, 'Adjustment deleted');
            }
            else if (a === 'undo-import') {
                if (confirm('Remove every punch this upload added? Manual edits and adjustments are kept.')) {
                    run(function () { return api('/imports/undo', { id: id }); }, 'Import undone');
                }
            }
        });

        // Hourly rate: save when the field changes
        $('attendance').addEventListener('change', function (event) {
            var el = event.target;
            if (el.getAttribute('data-action') === 'toggle-deduction') {
                var d = Object.assign({}, (state.data.deductions || {})[el.getAttribute('data-id')]);
                d.id = el.getAttribute('data-id');
                d.active = el.checked;
                delete d.updatedAt;
                return run(function () { return api('/deduction', d); }, el.checked ? 'Deduction turned on' : 'Deduction turned off');
            }
            if (el.getAttribute('data-action') !== 'rate') return;
            var enNo = el.getAttribute('data-enno');
            run(function () { return api('/employee', { enNo: enNo, rate: el.value }); }, 'Rate saved');
        });
    }

    window.Attendance = { load: load };
})();
