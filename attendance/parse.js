// Parses a time-clock "GLog" export, e.g.
//
//   No      Mchn  EnNo        Name        DateTime
//   000001  1     000000001   kumar       2025/11/04  08:47
//
// Columns may be separated by tabs or spaces, names may contain spaces, and
// extra columns after the date/time (some devices add in/out or verify mode)
// are ignored. Times are local wall-clock times with no time zone; they are
// kept as "YYYY-MM-DDTHH:MM" strings so no time-zone conversion ever happens.

const LINE_RE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s+(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})\s+(\d{1,2}):(\d{2})(?::\d{2})?(?:\s+.*)?\s*$/;

const pad = (n) => String(n).padStart(2, '0');

function isValidDate(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// Firebase keys cannot contain . # $ [ ] /
function punchKey(enNo, ts) {
    return `${enNo}_${ts.replace(/[-:]/g, '').replace('T', '_')}`;
}

function parseGlog(text) {
    const lines = String(text || '').split(/\r?\n/);
    const byKey = new Map();
    const skipped = [];
    let duplicates = 0;
    let dataLines = 0;

    lines.forEach((raw, index) => {
        const line = raw.replace(/\u0000/g, '');
        if (!line.trim()) return;
        if (/^\s*No\b/i.test(line)) return; // header row

        const m = line.match(LINE_RE);
        if (!m) {
            skipped.push({ line: index + 1, text: line.trim().slice(0, 120) });
            return;
        }
        const [, , , enNoRaw, nameRaw, y, mo, d, h, mi] = m;
        const year = +y, month = +mo, day = +d, hour = +h, minute = +mi;
        if (!isValidDate(year, month, day) || hour > 23 || minute > 59) {
            skipped.push({ line: index + 1, text: line.trim().slice(0, 120) });
            return;
        }
        dataLines++;

        const enNo = String(parseInt(enNoRaw, 10));
        const name = nameRaw.trim().slice(0, 60);
        const ts = `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`;
        const key = punchKey(enNo, ts);

        if (byKey.has(key)) {
            duplicates++; // same person, same minute: one punch
            return;
        }
        byKey.set(key, { key, enNo, name, ts });
    });

    const punches = [...byKey.values()].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
    const employees = {};
    punches.forEach((p) => {
        if (!employees[p.enNo]) employees[p.enNo] = { enNo: p.enNo, name: p.name, punches: 0 };
        employees[p.enNo].punches++;
    });

    return {
        punches,
        employees: Object.values(employees),
        dataLines,
        duplicates,
        skipped,
        from: punches.length ? punches[0].ts : null,
        to: punches.length ? punches[punches.length - 1].ts : null,
    };
}

module.exports = { parseGlog, punchKey };
