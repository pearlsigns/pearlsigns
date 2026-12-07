/* Attendance calculations, shared by the admin dashboard (browser) and tests (Node).
 *
 * Inputs (as stored in Firebase under /attendance):
 *   punches:     { key: { enNo, name, ts: "YYYY-MM-DDTHH:MM" } }
 *   overrides:   { "<enNo>_<YYYY-MM-DD>": { in, out, breakMinutes, excluded, note } }
 *   adjustments: { id: { enNo, date: "YYYY-MM-DD", kind: "hours"|"amount", value, note } }
 *   deductions:  { id: { label, enNo, kind, per: "day"|"week"|"period", value, active } } (see expandDeductions)
 *   employees:   { enNo: { name, displayName, rate } }
 *   settings:    see DEFAULT_SETTINGS
 *
 * All times are local wall-clock strings; they are converted to minutes with
 * Date.UTC purely as arithmetic, so no time-zone shifts can occur.
 */
(function (root) {
    'use strict';

    var DEFAULT_SETTINGS = {
        pairing: 'firstLast',        // 'firstLast': first punch = in, last = out. 'pairs': in/out/in/out...
        duplicateMinutes: 5,         // punches this close to the previous one are treated as accidental repeats
        autoBreakMinutes: 30,        // minimum unpaid break deducted...
        autoBreakAfterHours: 5,      // ...when the shift is at least this long (0 = always)
        windowStart: '',             // optional "HH:MM": only count time after this
        windowEnd: '',               // optional "HH:MM": only count time before this
        roundingMinutes: 0,          // round each day's paid time to the nearest N minutes (0 = off)
        overtimeWeeklyHours: 44,     // hours per week before overtime (Ontario ESA default)
        overtimeMultiplier: 1.5,
        weekStartsOn: 0              // 0 = Sunday, 1 = Monday
    };

    function pad(n) { return (n < 10 ? '0' : '') + n; }

    function toMinutes(ts) { // "YYYY-MM-DDTHH:MM" -> minutes since epoch (as if UTC)
        var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(ts);
        if (!m) return NaN;
        return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 60000;
    }

    function fromMinutes(min) {
        var d = new Date(min * 60000);
        return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) +
            'T' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
    }

    function timeToMinutes(hhmm) { // "HH:MM" -> minutes after midnight, or null
        var m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
        if (!m || +m[1] > 23 || +m[2] > 59) return null;
        return +m[1] * 60 + +m[2];
    }

    function dateOf(ts) { return ts.slice(0, 10); }
    function timeOf(ts) { return ts.slice(11, 16); }

    function dayStart(date) { return toMinutes(date + 'T00:00'); }

    function weekStartDate(date, weekStartsOn) {
        var d = new Date(dayStart(date) * 60000);
        var diff = (d.getUTCDay() - weekStartsOn + 7) % 7;
        return fromMinutes(dayStart(date) - diff * 1440).slice(0, 10);
    }

    function num(value, fallback) {
        var n = typeof value === 'number' ? value : parseFloat(value);
        return isFinite(n) ? n : fallback;
    }

    function normalizeSettings(s) {
        s = s || {};
        var out = {};
        Object.keys(DEFAULT_SETTINGS).forEach(function (k) {
            out[k] = s[k] === undefined || s[k] === null ? DEFAULT_SETTINGS[k] : s[k];
        });
        out.pairing = out.pairing === 'pairs' ? 'pairs' : 'firstLast';
        ['duplicateMinutes', 'autoBreakMinutes', 'autoBreakAfterHours', 'roundingMinutes',
            'overtimeWeeklyHours', 'overtimeMultiplier', 'weekStartsOn'].forEach(function (k) {
                out[k] = Math.max(0, num(out[k], DEFAULT_SETTINGS[k]));
            });
        out.weekStartsOn = out.weekStartsOn === 1 ? 1 : 0;
        out.windowStart = timeToMinutes(out.windowStart) === null ? '' : out.windowStart;
        out.windowEnd = timeToMinutes(out.windowEnd) === null ? '' : out.windowEnd;
        return out;
    }

    // Removes punches that are within `windowMin` minutes of the previous kept punch.
    function dedupe(sortedMinutes, windowMin) {
        var kept = [];
        sortedMinutes.forEach(function (t) {
            if (kept.length && t - kept[kept.length - 1] < windowMin) return;
            kept.push(t);
        });
        return kept;
    }

    // Clips an interval [a, b] (minutes) to the optional daily window of the day `date`.
    function clip(a, b, date, s) {
        var ws = timeToMinutes(s.windowStart), we = timeToMinutes(s.windowEnd);
        if (ws !== null) a = Math.max(a, dayStart(date) + ws);
        if (we !== null) b = Math.min(b, dayStart(date) + we);
        return b > a ? [a, b] : null;
    }

    /* Builds one record per employee per day.
     * filter: { from: "YYYY-MM-DDTHH:MM" | "", to: ..., enNo: "" | id }
     */
    function computeDays(data, filter) {
        var s = normalizeSettings(data.settings);
        filter = filter || {};
        var fromMin = filter.from ? toMinutes(filter.from) : -Infinity;
        var toMin = filter.to ? toMinutes(filter.to) : Infinity;
        var fromDate = filter.from ? filter.from.slice(0, 10) : '';
        var toDate = filter.to ? filter.to.slice(0, 10) : '';
        var overrides = data.overrides || {};
        var groups = {};

        Object.keys(data.punches || {}).forEach(function (key) {
            var p = data.punches[key];
            if (!p || !p.ts || !p.enNo) return;
            if (filter.enNo && String(p.enNo) !== String(filter.enNo)) return;
            var t = toMinutes(p.ts);
            if (!isFinite(t) || t < fromMin || t > toMin) return;
            var gk = p.enNo + '_' + dateOf(p.ts);
            (groups[gk] = groups[gk] || { enNo: String(p.enNo), name: p.name || '', date: dateOf(p.ts), times: [] }).times.push(t);
        });

        // Days that only exist as a manual entry (no punches at all)
        Object.keys(overrides).forEach(function (gk) {
            var o = overrides[gk];
            var m = /^(.+)_(\d{4}-\d{2}-\d{2})$/.exec(gk);
            if (!m || !o || groups[gk]) return;
            if (filter.enNo && m[1] !== String(filter.enNo)) return;
            if ((fromDate && m[2] < fromDate) || (toDate && m[2] > toDate)) return;
            if (!o.in || !o.out) return;
            groups[gk] = { enNo: m[1], date: m[2], times: [] };
        });

        return Object.keys(groups).map(function (gk) {
            var g = groups[gk];
            var o = overrides[gk] || null;
            var times = dedupe(g.times.sort(function (a, b) { return a - b; }), s.duplicateMinutes);
            var rec = {
                key: gk, enNo: g.enNo, punchName: g.name || '', date: g.date,
                punches: times.map(function (t) { return timeOf(fromMinutes(t)); }),
                rawPunchCount: g.times.length,
                inTime: '', outTime: '', spanMin: 0, punchedBreakMin: 0, breakMin: 0, netMin: 0,
                breakSource: 'none', status: 'ok', note: o && o.note ? String(o.note) : '', override: o
            };

            var span = 0, punchedBreak = 0, intervals = [];
            var oIn = o ? timeToMinutes(o.in) : null, oOut = o ? timeToMinutes(o.out) : null;

            if (oIn !== null && oOut !== null) {
                // Manual in/out replaces the punches for this day
                var a = dayStart(g.date) + oIn, b = dayStart(g.date) + oOut;
                if (b <= a) b += 1440; // overnight shift
                intervals = [[a, b]];
            } else if (s.pairing === 'pairs') {
                for (var i = 0; i + 1 < times.length; i += 2) intervals.push([times[i], times[i + 1]]);
                if (times.length % 2 === 1) rec.status = times.length === 1 ? 'missing' : 'odd';
            } else if (times.length >= 2) {
                intervals = [[times[0], times[times.length - 1]]];
            } else {
                rec.status = 'missing';
            }

            intervals = intervals.map(function (iv) { return clip(iv[0], iv[1], g.date, s); }).filter(Boolean);
            if (intervals.length) {
                var first = intervals[0][0], last = intervals[intervals.length - 1][1];
                var worked = intervals.reduce(function (sum, iv) { return sum + (iv[1] - iv[0]); }, 0);
                span = last - first;
                punchedBreak = span - worked;
                rec.inTime = timeOf(fromMinutes(first));
                rec.outTime = timeOf(fromMinutes(last));
            }

            var breakMin = punchedBreak;
            rec.breakSource = punchedBreak > 0 ? 'punched' : 'none';
            if (o && o.breakMinutes !== undefined && o.breakMinutes !== null && o.breakMinutes !== '') {
                breakMin = Math.max(0, num(o.breakMinutes, 0));
                rec.breakSource = 'manual';
            } else if (span > 0 && s.autoBreakMinutes > 0 && span >= s.autoBreakAfterHours * 60 && punchedBreak < s.autoBreakMinutes) {
                breakMin = s.autoBreakMinutes;
                rec.breakSource = 'auto';
            }
            breakMin = Math.min(breakMin, span);

            var net = span - breakMin;
            if (s.roundingMinutes > 0) net = Math.round(net / s.roundingMinutes) * s.roundingMinutes;

            rec.spanMin = span;
            rec.punchedBreakMin = punchedBreak;
            rec.breakMin = breakMin;
            rec.netMin = Math.max(0, net);

            if (o && (oIn !== null && oOut !== null || rec.breakSource === 'manual')) rec.status = 'edited';
            if (o && o.excluded) { rec.status = 'excluded'; rec.netMin = 0; }
            return rec;
        }).sort(function (a, b) {
            return a.date < b.date ? -1 : a.date > b.date ? 1 : (+a.enNo || 0) - (+b.enNo || 0);
        });
    }

    function adjustmentsInRange(data, filter) {
        filter = filter || {};
        var fromDate = filter.from ? filter.from.slice(0, 10) : '';
        var toDate = filter.to ? filter.to.slice(0, 10) : '';
        var list = data.adjustments || {};
        return Object.keys(list).map(function (id) {
            var a = list[id];
            return a ? Object.assign({ id: id }, a) : null;
        }).filter(function (a) {
            if (!a || !a.date || !a.enNo) return false;
            if (filter.enNo && String(a.enNo) !== String(filter.enNo)) return false;
            if (fromDate && a.date < fromDate) return false;
            if (toDate && a.date > toDate) return false;
            return true;
        }).sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    }

    /* Standing ("default") deductions, turned into adjustment entries for the shown days.
     * Stored as { id: { label, enNo ('' = everyone), kind: 'hours'|'amount',
     *                   per: 'day'|'week'|'period', value (> 0, the amount taken off), active } }
     * Only days that were actually worked count: 'day' = once per worked day, 'week' = once
     * per week with work, 'period' = once per employee for the filtered period. */
    function expandDeductions(data, days) {
        var s = normalizeSettings(data.settings);
        var defs = data.deductions || {};
        var out = [];
        Object.keys(defs).forEach(function (id) {
            var d = defs[id];
            if (!d || d.active === false) return;
            var value = num(d.value, 0);
            if (!(value > 0)) return;
            var per = d.per === 'week' || d.per === 'period' ? d.per : 'day';
            var seen = {};
            days.forEach(function (day) {
                if (day.status === 'excluded' || !(day.netMin > 0)) return;
                if (d.enNo && String(d.enNo) !== String(day.enNo)) return;
                var bucket = per === 'day' ? day.date : per === 'week' ? weekStartDate(day.date, s.weekStartsOn) : 'all';
                var k = day.enNo + '|' + bucket;
                if (seen[k]) return;
                seen[k] = true; // days are sorted by date, so this is the first worked day of the bucket
                out.push({
                    id: 'auto:' + id + ':' + k, auto: true, deductionId: id,
                    enNo: String(day.enNo), date: day.date, kind: d.kind === 'amount' ? 'amount' : 'hours',
                    value: -value, note: (d.label || 'Default deduction') + (per === 'day' ? '' : per === 'week' ? ' (weekly)' : ' (per period)')
                });
            });
        });
        return out;
    }

    /* Per-employee totals for the filtered days, with weekly overtime and pay. */
    function summarize(data, days, adjustments) {
        var s = normalizeSettings(data.settings);
        var employees = data.employees || {};
        var byEmp = {};

        function emp(enNo, fallbackName) {
            if (!byEmp[enNo]) {
                var e = employees[enNo] || {};
                var rate = num(e.rate, NaN);
                byEmp[enNo] = {
                    enNo: enNo, name: e.displayName || e.name || fallbackName || ('#' + enNo),
                    rate: isFinite(rate) ? rate : null,
                    days: 0, missingDays: 0, editedDays: 0, excludedDays: 0,
                    spanMin: 0, breakMin: 0, netMin: 0, adjMin: 0, amount: 0,
                    weeks: {}
                };
            }
            return byEmp[enNo];
        }
        function week(e, date) {
            var w = weekStartDate(date, s.weekStartsOn);
            return (e.weeks[w] = e.weeks[w] || { week: w, minutes: 0 });
        }

        days.forEach(function (d) {
            var e = emp(d.enNo, d.punchName);
            if (d.status === 'excluded') { e.excludedDays++; return; }
            if (d.status === 'missing' || d.status === 'odd') e.missingDays++;
            if (d.status === 'edited') e.editedDays++;
            if (d.netMin > 0) e.days++;
            e.spanMin += d.spanMin;
            e.breakMin += d.breakMin;
            e.netMin += d.netMin;
            week(e, d.date).minutes += d.netMin;
        });

        adjustments.forEach(function (a) {
            var e = emp(String(a.enNo));
            var v = num(a.value, 0);
            if (a.kind === 'amount') { e.amount += v; return; }
            var mins = Math.round(v * 60);
            e.adjMin += mins;
            week(e, a.date).minutes += mins;
        });

        var thresholdMin = s.overtimeWeeklyHours * 60;
        return Object.keys(byEmp).map(function (k) {
            var e = byEmp[k];
            var reg = 0, ot = 0;
            e.weekList = Object.keys(e.weeks).sort().map(function (w) {
                var m = Math.max(0, e.weeks[w].minutes);
                var r = thresholdMin > 0 ? Math.min(m, thresholdMin) : m;
                var o = m - r;
                reg += r; ot += o;
                return { week: w, minutes: m, regularMin: r, overtimeMin: o };
            });
            delete e.weeks;
            e.totalMin = e.netMin + e.adjMin;
            e.regularMin = reg;
            e.overtimeMin = ot;
            e.pay = e.rate === null ? null :
                Math.round(((reg / 60) * e.rate + (ot / 60) * e.rate * s.overtimeMultiplier + e.amount) * 100) / 100;
            return e;
        }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    }

    function formatHours(min) { // 485 -> "8:05"
        var sign = min < 0 ? '-' : '';
        min = Math.abs(Math.round(min));
        return sign + Math.floor(min / 60) + ':' + pad(min % 60);
    }

    function decimalHours(min) { return Math.round((min / 60) * 100) / 100; }

    var api = {
        DEFAULT_SETTINGS: DEFAULT_SETTINGS,
        normalizeSettings: normalizeSettings,
        computeDays: computeDays,
        adjustmentsInRange: adjustmentsInRange,
        expandDeductions: expandDeductions,
        summarize: summarize,
        formatHours: formatHours,
        decimalHours: decimalHours,
        weekStartDate: weekStartDate,
        toMinutes: toMinutes,
        fromMinutes: fromMinutes,
        timeToMinutes: timeToMinutes
    };

    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.AttendanceCalc = api;
})(this);
