// Admin API for the Attendance tab. Every route requires an admin session.
const express = require('express');
const crypto = require('crypto');
const { parseGlog } = require('./parse');
const { DEFAULT_SETTINGS, normalizeSettings } = require('../public/js/attendance-calc');

const MAX_UPLOAD = '10mb';

const isEnNo = (v) => typeof v === 'string' && /^\d{1,12}$/.test(v);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z'));
const isTime = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const isId = (v) => typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v);
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function fail(res, status, message) {
    return res.status(status).json({ error: message });
}

module.exports = function attendanceRoutes(app, firebase, requireAdmin) {
    const json = express.json({ limit: MAX_UPLOAD });
    const router = express.Router();
    router.use(requireAdmin, json);
    router.use((req, res, next) => {
        res.setHeader('Cache-Control', 'no-store');
        next();
    });

    function handle(fn) {
        return async (req, res) => {
            try {
                await fn(req, res);
            } catch (error) {
                console.error('Attendance API error:', error);
                fail(res, 500, 'Request failed: ' + (error && error.message ? error.message : 'unknown error'));
            }
        };
    }

    // Everything the dashboard needs
    router.get('/data', handle(async (req, res) => {
        const data = await firebase.getAttendance();
        res.json({
            punches: data.punches || {},
            employees: data.employees || {},
            overrides: data.overrides || {},
            adjustments: data.adjustments || {},
            deductions: data.deductions || {},
            imports: data.imports || {},
            settings: normalizeSettings(data.settings || DEFAULT_SETTINGS),
        });
    }));

    function parseUpload(req, res) {
        const raw = req.body && req.body.text;
        if (typeof raw !== 'string' || !raw.trim()) {
            fail(res, 400, 'The file is empty.');
            return null;
        }
        const parsed = parseGlog(raw);
        if (!parsed.punches.length) {
            fail(res, 400, "No punches were found. Is this a time-clock log (No / Mchn / EnNo / Name / DateTime)?");
            return null;
        }
        return parsed;
    }

    function previewSummary(parsed, existing) {
        const newPunches = parsed.punches.filter((p) => !existing.has(p.key)).length;
        return {
            totalPunches: parsed.punches.length,
            newPunches,
            alreadyUploaded: parsed.punches.length - newPunches,
            duplicatesInFile: parsed.duplicates,
            employees: parsed.employees,
            from: parsed.from,
            to: parsed.to,
            skippedLines: parsed.skipped.length,
            skippedExamples: parsed.skipped.slice(0, 5),
        };
    }

    // Parse a file and report what an import would do, without saving anything
    router.post('/preview', handle(async (req, res) => {
        const parsed = parseUpload(req, res);
        if (!parsed) return;
        const existing = await firebase.getAttendancePunchKeys();
        res.json(previewSummary(parsed, existing));
    }));

    router.post('/import', handle(async (req, res) => {
        const parsed = parseUpload(req, res);
        if (!parsed) return;
        const result = await firebase.importAttendance(parsed, text(req.body.fileName, 120));
        res.json(result);
    }));

    router.post('/imports/undo', handle(async (req, res) => {
        if (!isId(req.body.id)) return fail(res, 400, 'Invalid import id.');
        res.json(await firebase.undoAttendanceImport(req.body.id));
    }));

    // Manual changes to one employee-day
    router.post('/override', handle(async (req, res) => {
        const { enNo, date } = req.body;
        if (!isEnNo(enNo) || !isDate(date)) return fail(res, 400, 'Invalid employee or date.');
        const value = {};
        const inT = req.body.in || '';
        const outT = req.body.out || '';
        if ((inT && !isTime(inT)) || (outT && !isTime(outT))) return fail(res, 400, 'Times must be HH:MM.');
        if ((inT && !outT) || (!inT && outT)) return fail(res, 400, 'Enter both an in and an out time, or neither.');
        if (inT) { value.in = inT; value.out = outT; }
        if (req.body.breakMinutes !== '' && req.body.breakMinutes !== null && req.body.breakMinutes !== undefined) {
            const b = Number(req.body.breakMinutes);
            if (!Number.isFinite(b) || b < 0 || b > 1440) return fail(res, 400, 'Break must be between 0 and 1440 minutes.');
            value.breakMinutes = Math.round(b);
        }
        if (req.body.excluded) value.excluded = true;
        const note = text(req.body.note, 300);
        if (note) value.note = note;
        if (!Object.keys(value).length) {
            await firebase.deleteAttendanceOverride(`${enNo}_${date}`);
        } else {
            value.updatedAt = Date.now();
            await firebase.setAttendanceOverride(`${enNo}_${date}`, value);
        }
        res.json({ ok: true });
    }));

    router.post('/override/delete', handle(async (req, res) => {
        const { enNo, date } = req.body;
        if (!isEnNo(enNo) || !isDate(date)) return fail(res, 400, 'Invalid employee or date.');
        await firebase.deleteAttendanceOverride(`${enNo}_${date}`);
        res.json({ ok: true });
    }));

    // Hour or dollar adjustments (breaks, bonuses, contributions, deductions...)
    router.post('/adjustment', handle(async (req, res) => {
        const { enNo, date, kind } = req.body;
        const value = Number(req.body.value);
        if (!isEnNo(enNo) || !isDate(date)) return fail(res, 400, 'Invalid employee or date.');
        if (kind !== 'hours' && kind !== 'amount') return fail(res, 400, 'Type must be hours or amount.');
        if (!Number.isFinite(value) || value === 0 || Math.abs(value) > 100000) return fail(res, 400, 'Enter a non-zero value.');
        const id = await firebase.addAttendanceAdjustment({
            enNo, date, kind, value: Math.round(value * 100) / 100, note: text(req.body.note, 300),
        });
        res.json({ id });
    }));

    router.post('/adjustment/delete', handle(async (req, res) => {
        if (!isId(req.body.id)) return fail(res, 400, 'Invalid adjustment id.');
        await firebase.deleteAttendanceAdjustment(req.body.id);
        res.json({ ok: true });
    }));

    // Default (standing) deductions, applied automatically to every worked day/week/period
    router.post('/deduction', handle(async (req, res) => {
        const { kind, per } = req.body;
        const enNo = req.body.enNo ? String(req.body.enNo) : '';
        const value = Number(req.body.value);
        const label = text(req.body.label, 60);
        if (enNo && !isEnNo(enNo)) return fail(res, 400, 'Invalid employee.');
        if (kind !== 'hours' && kind !== 'amount') return fail(res, 400, 'Type must be hours or amount.');
        if (per !== 'day' && per !== 'week' && per !== 'period') return fail(res, 400, 'Choose per day, per week or per period.');
        if (!Number.isFinite(value) || value <= 0 || value > (kind === 'hours' ? 168 : 100000)) {
            return fail(res, 400, 'Enter the amount to deduct as a positive number.');
        }
        if (!label) return fail(res, 400, 'Give the deduction a name.');
        if (req.body.id !== undefined && !isId(req.body.id)) return fail(res, 400, 'Invalid deduction id.');
        const id = req.body.id || crypto.randomUUID();
        await firebase.setAttendanceDeduction(id, {
            label, enNo, kind, per, value: Math.round(value * 100) / 100, active: req.body.active !== false,
        });
        res.json({ id });
    }));

    router.post('/deduction/delete', handle(async (req, res) => {
        if (!isId(req.body.id)) return fail(res, 400, 'Invalid deduction id.');
        await firebase.deleteAttendanceDeduction(req.body.id);
        res.json({ ok: true });
    }));

    router.post('/employee', handle(async (req, res) => {
        const { enNo } = req.body;
        if (!isEnNo(enNo)) return fail(res, 400, 'Invalid employee.');
        const value = {};
        if (req.body.displayName !== undefined) value.displayName = text(req.body.displayName, 60) || null;
        if (req.body.rate !== undefined) {
            if (req.body.rate === '' || req.body.rate === null) {
                value.rate = null;
            } else {
                const rate = Number(req.body.rate);
                if (!Number.isFinite(rate) || rate < 0 || rate > 10000) return fail(res, 400, 'Invalid hourly rate.');
                value.rate = Math.round(rate * 100) / 100;
            }
        }
        await firebase.updateAttendanceEmployee(enNo, value);
        res.json({ ok: true });
    }));

    router.post('/settings', handle(async (req, res) => {
        const s = normalizeSettings(req.body || {});
        s.duplicateMinutes = Math.min(s.duplicateMinutes, 120);
        s.autoBreakMinutes = Math.min(s.autoBreakMinutes, 240);
        s.autoBreakAfterHours = Math.min(s.autoBreakAfterHours, 24);
        s.roundingMinutes = Math.min(s.roundingMinutes, 60);
        s.overtimeWeeklyHours = Math.min(s.overtimeWeeklyHours, 168);
        s.overtimeMultiplier = Math.min(s.overtimeMultiplier, 5);
        await firebase.setAttendanceSettings(s);
        res.json(s);
    }));

    app.use('/api/attendance', router);
};
