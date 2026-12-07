const express = require('express');
require('dotenv').config()
const crypto = require('crypto');
const compression = require('compression');
const favicon = require('serve-favicon');
const firebase = require('./firebase/firebase');
const business = require('./data/business');
const services = require('./data/services');
const projects = require('./data/projects');
const PORT = process.env.PORT || 8080;

var app = express();
app.disable('x-powered-by');
// Behind a proxy/load balancer (Heroku, Render, nginx...) so req.protocol reflects https.
app.set('trust proxy', true);
app.set('view engine', 'ejs');

app.use(compression());
// Default 100kb JSON limit everywhere except the attendance API, which accepts
// larger time-clock files (and parses them only after checking the admin session).
const defaultJson = express.json();
app.use(function (req, res, next) {
    if (req.path.startsWith('/api/attendance/')) return next();
    defaultJson(req, res, next);
});
app.use(favicon(__dirname + '/public/images/favicon.ico', { maxAge: '30d' }));

// Static files. Images are renamed whenever they change, so they can be cached longer.
app.use(express.static('public', {
    setHeaders: function (res, filePath) {
        if (/\.(webp|jpe?g|png|svg|ico|woff2?|ttf|eot)$/i.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=2592000'); // 30 days
        } else {
            res.setHeader('Cache-Control', 'public, max-age=86400'); // 1 day
        }
    }
}));

// Browser build of ExcelJS, used by the admin dashboard's Excel export (loaded only on demand).
const EXCELJS_PATH = require.resolve('exceljs/dist/exceljs.min.js');
app.get('/vendor/exceljs.min.js', function (req, res) {
    res.setHeader('Cache-Control', 'public, max-age=2592000');
    res.sendFile(EXCELJS_PATH);
});

// Values available to every template.
app.use(function (req, res, next) {
    const siteUrl = (process.env.SITE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
    res.locals.siteUrl = siteUrl;
    res.locals.path = req.path;
    res.locals.business = business;
    res.locals.services = services;
    res.locals.businessSchema = business.schema(siteUrl);
    next();
});

app.listen(PORT)
console.log("App started on " + PORT)

// Log stray promise rejections instead of letting them crash the whole server.
process.on('unhandledRejection', function (reason) {
    console.error('Unhandled promise rejection:', reason);
});


// *** Admin session handling ***
// A random token is issued as an HttpOnly cookie after a successful Firebase sign-in,
// and is required by every admin/data endpoint below.
const ADMIN_COOKIE = 'ps_admin';
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000; // 8 hours
const adminSessions = new Map(); // token -> expiry timestamp

function getCookie(req, name) {
    const header = req.headers.cookie || '';
    for (const part of header.split(';')) {
        const [key, ...rest] = part.trim().split('=');
        if (key === name) return decodeURIComponent(rest.join('='));
    }
    return null;
}

function requireAdmin(req, res, next) {
    const token = getCookie(req, ADMIN_COOKIE);
    const expiry = token && adminSessions.get(token);
    if (expiry && expiry > Date.now()) return next();
    if (token) adminSessions.delete(token);
    res.status(401).json({ error: 'Unauthorized' });
}

function noindex(req, res, next) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
}


// *** SEO routes ***
app.get('/robots.txt', function (req, res) {
    res.type('text/plain').send([
        'User-agent: *',
        'Disallow: /auth',
        'Disallow: /firebase/',
        'Disallow: /api/',
        '',
        `Sitemap: ${res.locals.siteUrl}/sitemap.xml`,
        ''
    ].join('\n'));
});

app.get('/sitemap.xml', function (req, res) {
    const paths = ['/', '/about', '/services', '/projects', '/contact']
        .concat(services.map(s => '/services/' + s.slug));
    const urls = paths.map(p => `  <url><loc>${res.locals.siteUrl}${p}</loc></url>`).join('\n');
    res.type('application/xml').send(
        `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
    );
});

// Old / duplicate URLs -> canonical URLs
app.get(['/index', '/index.html'], (req, res) => res.redirect(301, '/'));
app.get('/project', (req, res) => res.redirect(301, '/projects'));


// *** GET Routes - display pages ***
app.get('/', function (req, res) {
    res.render('pages/index');
});

app.get('/about', function (req, res) {
    res.render('pages/about');
});

app.get('/services', function (req, res) {
    res.render('pages/services');
});

app.get('/services/:slug', function (req, res, next) {
    const service = services.find(s => s.slug === req.params.slug);
    if (!service) return next();
    const related = service.projects.map(slug => projects.find(p => p.slug === slug)).filter(Boolean);
    res.render('pages/service', { service, related });
});

app.get('/contact', function (req, res) {
    res.render('pages/contact');
});

app.get('/projects', function (req, res) {
    res.render('pages/project', { projects });
});

app.get('/careers', async function (req, res) {
    try {
        const jobsList = await firebase.getCareers();
        res.render('pages/careers', { jobs: jobsList });
    } catch (error) {
        console.error("Error loading careers, showing fallback state:", error);
        res.render('pages/careers', { jobs: [] });
    }
});
app.get('/api/careers/list', async function (req, res) {
    try {
        const jobsList = await firebase.getCareers();
        res.json({ jobs: jobsList });
    } catch (error) {
        console.error("Error loading careers, showing fallback state:", error);
        res.status(500).json({ error: "Failed to fetch job posts" });
    }
});

app.post('/api/careers/create', requireAdmin, async function (req, res) {
    try {
        const { title, description, status } = req.body;
        await firebase.createCareer(title, description, status);
        res.json({ message: "Job posted successfully!" });
    } catch (error) {
        console.error("Route error creating career:", error);
        res.status(500).json({ error: "Failed to create job post: " + error });
    }
});

// Route to update a job post
app.post('/api/careers/update', requireAdmin, async function (req, res) {
    try {
        const { id, title, description, status } = req.body;
        await firebase.updateCareer(id, title, description, status);
        res.json({ message: "Job updated successfully!" });
    } catch (error) {
        console.error("Route error updating career:", error);
        res.status(500).json({ error: "Failed to update job post: " + error });
    }
});

// Route to delete a job post
app.post('/api/careers/delete', requireAdmin, async function (req, res) {
    try {
        const { id } = req.body;
        await firebase.deleteCareer(id);
        res.json({ message: "Job deleted successfully!" });
    } catch (error) {
        console.error("Route error deleting career:", error);
        res.status(500).json({ error: "Failed to delete job post: " + error });
    }
});
app.post('/api/careers/deleteAll', requireAdmin, async function (req, res) {
    try {
        await firebase.deleteAllCareers();
        res.json({ message: "All jobs deleted successfully!" });
    } catch (error) {
        console.error("Route error deleting career:", error);
        res.status(500).json({ error: "Failed to delete job posts" });
    }
});


app.get('/auth', noindex, function (req, res) {
    res.render('pages/auth');
});

app.post('/firebase/auth', async function (req, res) {
    const uid = await firebase.signInUser(req.body.uname, req.body.pword);
    if (!uid) {
        return res.status(401).json({ user: null });
    }
    const token = crypto.randomBytes(32).toString('hex');
    adminSessions.set(token, Date.now() + ADMIN_SESSION_MS);
    const cookie = [
        `${ADMIN_COOKIE}=${token}`,
        'Path=/',
        'HttpOnly',
        'SameSite=Strict',
        `Max-Age=${ADMIN_SESSION_MS / 1000}`
    ];
    if (req.secure) cookie.push('Secure');
    res.setHeader('Set-Cookie', cookie.join('; '));
    res.json({ "user": uid });
});

app.post('/firebase/quote', async function (req, res) {
    try {
        await firebase.requestQuote(req.body.name, req.body.phone, req.body.service, req.body.message);
        res.json({ "message": "ok" });
    } catch (error) {
        console.error("Route error saving quote request:", error);
        res.status(500).json({ error: "Failed to send request" });
    }
});

app.post('/firebase/requests', requireAdmin, async function (req, res) {
    try {
        res.json(await firebase.fetchData());
    } catch (error) {
        console.error("Route error loading inquiries:", error);
        res.status(500).json({ error: "Failed to load inquiries: " + error.message });
    }
});
app.post('/firebase/requests/delete', requireAdmin, async function (req, res) {
    try {
        const { id } = req.body;
        await firebase.deleteInquiry(id);
        res.json({ message: "Request deleted successfully!" });
    } catch (error) {
        console.error("Route error deleting Inquiry:", error);
        res.status(500).json({ error: "Failed to delete Inquiry: " + error });
    }
});

app.get('/firebase/data', noindex, function (req, res) {
    res.render('./pages/data');
});

// Attendance (time clock) admin API
require('./attendance/routes')(app, firebase, requireAdmin);

// 404 for anything else
app.use(function (req, res) {
    res.status(404).render('pages/404');
});
