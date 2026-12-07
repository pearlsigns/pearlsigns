const { initializeApp } = require("firebase/app");
const { getAuth, signInWithEmailAndPassword } = require("firebase/auth");
const { getDatabase, ref, set, update,remove, onValue, get } = require("firebase/database");
const { sendEmail } = require("./sendEmail")
const { v4: uuidv4 } = require('uuid'); // Import UUID at the top
// Firebase configuration object

const firebaseConfig = {
  apiKey: process.env.apiKey,
  authDomain: process.env.authDomain,
  databaseURL: process.env.databaseURL,
  projectId: process.env.projectId,
  storageBucket: process.env.storageBucket,
  messagingSenderId: process.env.messagingSenderId,
  appId: process.env.appId,
  measurementId: process.env.measurementId
};

const app = initializeApp(firebaseConfig);
const database = getDatabase(app);
const authentication = getAuth(app);

// Function to sign in a user
const signInUser = async (email, password) => {
  try {
    console.log('started');
    const uc = await signInWithEmailAndPassword(authentication, email, password);
    return uc.user.uid;
  } catch (error) {
    console.error('Auth error:', error.message);
  }
};

// Function to update visits in the database
const updateVisits = () => {
  let currentVisits = 0
  try {
    const visitsRef = ref(database, 'visits');
    onValue(visitsRef, (snapshot) => {
      currentVisits = snapshot.val();
    });
    set(visitsRef, currentVisits + 1)
  } catch (error) {
    console.error('Database error:', error.message);
    throw error;
  }
};

const requestQuoteOld = (name, phone, service, message) => {
  try {
    const now = new Date().toString();
    const quotesRef = ref(database, 'requests/' + now);
    var entry = { "name": name, "phone": phone, "service": service, "message": message };
    set(quotesRef, entry)
  } catch (error) {
    console.error('Database error:', error.message);
    throw error;
  }
};

// Escape user input before putting it into the HTML email
const escapeHtml = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

// ✅ UPDATED requestQuote function
const requestQuote = async (rawName, rawPhone, rawService, rawMessage) => {
  try {
    const date = new Date().toString();
    const quotesRef = ref(database, 'requests/' + uuidv4());
    const entry = { name: rawName || '', phone: rawPhone || '', service: rawService || '', message: rawMessage || '', date };

    // Save to Firebase
    await set(quotesRef, entry);

    const name = escapeHtml(entry.name);
    const phone = escapeHtml(entry.phone);
    const service = escapeHtml(entry.service);
    const message = escapeHtml(entry.message).replace(/\n/g, '<br>');
    const now = escapeHtml(date);

    // Send email notification
    const emailBody = `
<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; 
            background: #f7f9fc; padding: 20px; border-radius: 10px;
            border: 1px solid #e1e5ee;">

  <h2 style="text-align: center; background: #4a90e2; color: white; 
             padding: 12px 0; border-radius: 8px;">
    New Quote Request
  </h2>

  <table style="width: 100%; border-collapse: collapse; margin-top: 20px; 
                 background: white; border-radius: 8px; overflow: hidden;">
    <tr style="background: #eef3fb;">
      <td style="padding: 10px; font-weight: bold; border-bottom: 1px solid #ddd;">Name</td>
      <td style="padding: 10px; border-bottom: 1px solid #ddd;">${name}</td>
    </tr>
    <tr>
      <td style="padding: 10px; font-weight: bold; background: #eef3fb; border-bottom: 1px solid #ddd;">Phone</td>
      <td style="padding: 10px; border-bottom: 1px solid #ddd;">${phone}</td>
    </tr>
    <tr style="background: #eef3fb;">
      <td style="padding: 10px; font-weight: bold; border-bottom: 1px solid #ddd;">Service</td>
      <td style="padding: 10px; border-bottom: 1px solid #ddd;">${service}</td>
    </tr>
    <tr>
      <td style="padding: 10px; font-weight: bold; background: #eef3fb; border-bottom: 1px solid #ddd;">Message</td>
      <td style="padding: 10px; border-bottom: 1px solid #ddd;">${message}</td>
    </tr>
  </table>

  <p style="text-align: center; margin-top: 20px; color: #555; font-size: 13px;">
    <em>Received at ${now}</em>
  </p>
</div>
    `;

    // change recipient as needed
    await sendEmail(
      `New Quote Request from ${entry.name.replace(/[\r\n]+/g, ' ')}`,
      emailBody
    );

  } catch (error) {
    console.error('Database or Email error:', error.message);
    throw error;
  }
};
const fetchData = async () => {
  if (authentication.currentUser != null) {
    const quotesRef = ref(database, 'requests');
    const snapshot = await get(quotesRef)
    return snapshot.val();
  } else return '';
}
// === Realtime Database Career Management Functions ===

const deleteInquiry = async (id) => {
  try {
    const reqRef = ref(database, `requests/${id}`);
    const snapshot = await get(reqRef)
    await remove(reqRef);
  } catch (error) {
    console.error('Error removing inquiry:', error.message);
    throw error;
  }
};
const getCareers = async () => {
  try {
    const careersRef = ref(database, 'careers');
    const snapshot = await get(careersRef);
    if (!snapshot.exists()) return [];

    const data = snapshot.val();
    // Convert Firebase's object-of-objects structure into a clean array containing IDs
    return Object.keys(data).map(key => ({
      id: key,
      ...data[key]
    })).sort((a, b) => b.createdAt - a.createdAt); // Sorts newest first
  } catch (error) {
    console.error('Error reading careers node:', error.message);
    throw error;
  }
};

const createCareer = async (title, description, status) => {
  try {
    const customId = uuidv4();
    const careersRef = ref(database, 'careers/' + customId);
    // Generates a unique push ID under the 'careers' node
    await set(careersRef, {
      id: customId,
      title,
      description,
      status: status || 'open',
      createdAt: Date.now()
    });
  } catch (error) {
    console.error('Error creating career item:', error.message);
    throw error;
  }
};

const updateCareer = async (id, title, description, status) => {
  try {
    const jobRef = ref(database, "careers/" + id);
    await update(jobRef, { id, title, description, status });
  } catch (error) {
    console.error('Error updating career item:', error.message);
    throw error;
  }
};

const deleteAllCareers = async () => {
  try {
    const jobRef = ref(database, "careers");
    await remove(jobRef);
  } catch (error) {
    console.error('Error removing career item:', error.message);
    throw error;
  }
};
const deleteCareer = async (id) => {
  try {
    const jobRef = ref(database, "careers/" + id);
    await remove(jobRef);
  } catch (error) {
    console.error('Error removing career item:', error.message);
    throw error;
  }
};
// === Attendance (time clock) ===
// Stored under /attendance: punches, employees, overrides, adjustments, imports, settings.

const getAttendance = async () => {
  const snapshot = await get(ref(database, 'attendance'));
  return snapshot.exists() ? snapshot.val() : {};
};

const getAttendancePunchKeys = async () => {
  const snapshot = await get(ref(database, 'attendance/punches'));
  return new Set(snapshot.exists() ? Object.keys(snapshot.val()) : []);
};

// Writes all new punches, any new employees and the import record in one atomic update.
const importAttendance = async (parsed, fileName) => {
  const existingKeys = await getAttendancePunchKeys();
  const employeesSnap = await get(ref(database, 'attendance/employees'));
  const employees = employeesSnap.exists() ? employeesSnap.val() : {};
  const importId = uuidv4();
  const updates = {};
  let added = 0;
  let from = null;
  let to = null;

  parsed.punches.forEach((p) => {
    if (existingKeys.has(p.key)) return;
    updates[`punches/${p.key}`] = { enNo: p.enNo, name: p.name, ts: p.ts, importId };
    added++;
    if (!from || p.ts < from) from = p.ts;
    if (!to || p.ts > to) to = p.ts;
  });
  parsed.employees.forEach((e) => {
    if (!employees[e.enNo]) updates[`employees/${e.enNo}`] = { name: e.name };
  });
  updates[`imports/${importId}`] = {
    fileName: fileName || 'upload', importedAt: Date.now(),
    added, skippedExisting: parsed.punches.length - added, from, to
  };

  await update(ref(database, 'attendance'), updates);
  return { importId, added, skippedExisting: parsed.punches.length - added };
};

// Removes the punches that a given import added (punches it skipped are untouched).
const undoAttendanceImport = async (importId) => {
  const snapshot = await get(ref(database, 'attendance/punches'));
  const updates = {};
  let removed = 0;
  if (snapshot.exists()) {
    const punches = snapshot.val();
    Object.keys(punches).forEach((key) => {
      if (punches[key] && punches[key].importId === importId) {
        updates[`punches/${key}`] = null;
        removed++;
      }
    });
  }
  updates[`imports/${importId}`] = null;
  await update(ref(database, 'attendance'), updates);
  return { removed };
};

const setAttendanceOverride = async (key, value) => {
  await set(ref(database, `attendance/overrides/${key}`), value);
};

const deleteAttendanceOverride = async (key) => {
  await remove(ref(database, `attendance/overrides/${key}`));
};

const addAttendanceAdjustment = async (value) => {
  const id = uuidv4();
  await set(ref(database, `attendance/adjustments/${id}`), { ...value, createdAt: Date.now() });
  return id;
};

const deleteAttendanceAdjustment = async (id) => {
  await remove(ref(database, `attendance/adjustments/${id}`));
};

const setAttendanceDeduction = async (id, value) => {
  await set(ref(database, `attendance/deductions/${id}`), { ...value, updatedAt: Date.now() });
};

const deleteAttendanceDeduction = async (id) => {
  await remove(ref(database, `attendance/deductions/${id}`));
};

const updateAttendanceEmployee = async (enNo, value) => {
  await update(ref(database, `attendance/employees/${enNo}`), value);
};

const setAttendanceSettings = async (value) => {
  await set(ref(database, 'attendance/settings'), value);
};

// Export the functions
module.exports = {
  signInUser, updateVisits, requestQuote, fetchData, deleteInquiry, getCareers, createCareer, updateCareer, deleteCareer, deleteAllCareers,
  getAttendance, getAttendancePunchKeys, importAttendance, undoAttendanceImport, setAttendanceOverride, deleteAttendanceOverride,
  addAttendanceAdjustment, deleteAttendanceAdjustment, setAttendanceDeduction, deleteAttendanceDeduction, updateAttendanceEmployee, setAttendanceSettings
};
