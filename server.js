require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3001;
const GRACE_MS = Number(process.env.GRACE_SECONDS || 30) * 1000;
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DATA_FILE = path.join(__dirname, 'data.json');

// ---- Persistence: sessions live in a JSON file, so a restart never loses a timer ----
let sessions = {};
try { sessions = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { /* first run */ }
const save = () => fs.writeFileSync(DATA_FILE, JSON.stringify(sessions));

// ---- Twilio (optional: dry-run if keys are missing) ----
const twilioReady = process.env.TWILIO_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_NUMBER;
const client = twilioReady ? require('twilio')(process.env.TWILIO_SID, process.env.TWILIO_AUTH_TOKEN) : null;
if (!twilioReady) console.log('Twilio keys not set: running in DRY-RUN mode (SMS printed to console).');

async function sendAlert(s) {
  const mapLink = s.lat != null ? `https://www.google.com/maps?q=${s.lat},${s.lon}` : 'unavailable';
  const who = s.name ? s.name : 'Your contact';
  const body =
    `SAFE RETURN ALERT: ${who} did not check in on time.\n` +
    `Last known location: ${mapLink}\n` +
    `Live tracking: ${BASE_URL}/track/${s.trackId}`;
  if (!client) { console.log(`[DRY RUN] SMS to ${s.phoneNumber}:\n${body}\n`); return true; }
  try {
    const m = await client.messages.create({ body, from: process.env.TWILIO_NUMBER, to: s.phoneNumber });
    console.log('SMS sent', m.sid);
    return true;
  } catch (e) {
    console.error('SMS failed:', e.message);
    return false;
  }
}

// ---- Deadline checker: fires overdue alerts (grace period included) ----
let checking = false;
setInterval(async () => {
  if (checking) return;
  checking = true;
  try {
    const now = Date.now();
    for (const s of Object.values(sessions)) {
      if (s.status === 'active' && now >= s.deadline + GRACE_MS) {
        s.status = 'alerting'; // prevents double sends
        save();
        const ok = await sendAlert(s);
        s.status = ok ? 'alerted' : 'failed';
        save();
      }
    }
  } finally { checking = false; }
}, 2000);

// ---- Helpers ----
function normalizePhone(raw) {
  const digits = String(raw || '').replace(/[^\d+]/g, '');
  if (/^\d{10}$/.test(digits)) return '+91' + digits; // default to India for bare 10-digit numbers
  return /^\+\d{10,15}$/.test(digits) ? digits : null;
}
const validCoord = (v, lim) => typeof v === 'number' && Math.abs(v) <= lim;
const privateView = (s) => ({
  sessionId: s.id, trackId: s.trackId, status: s.status, deadline: s.deadline,
  graceMs: GRACE_MS, serverNow: Date.now(),
});

// ---- App ----
const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/start', (req, res) => {
  const { phoneNumber, seconds, lat, lon, name } = req.body;
  const phone = normalizePhone(phoneNumber);
  const secs = Number(seconds);
  if (!phone) return res.status(400).json({ error: 'Enter a valid phone number, e.g. +919876543210' });
  if (!(secs >= 5 && secs <= 24 * 3600)) return res.status(400).json({ error: 'Timer must be between 5 seconds and 24 hours' });

  const id = crypto.randomUUID();
  sessions[id] = {
    id, trackId: crypto.randomBytes(6).toString('hex'),
    phoneNumber: phone, name: String(name || '').slice(0, 40),
    lat: validCoord(lat, 90) ? lat : null, lon: validCoord(lon, 180) ? lon : null,
    locationUpdatedAt: Date.now(), startedAt: Date.now(),
    deadline: Date.now() + secs * 1000, status: 'active',
  };
  save();
  res.json(privateView(sessions[id]));
});

app.get('/api/session/:id', (req, res) => {
  const s = sessions[req.params.id];
  if (!s) return res.status(404).json({ error: 'Session not found' });
  res.json(privateView(s));
});

app.post('/api/location', (req, res) => {
  const s = sessions[req.body.sessionId];
  if (!s) return res.status(404).json({ error: 'No active session' });
  const { lat, lon } = req.body;
  if (s.status === 'active' && validCoord(lat, 90) && validCoord(lon, 180)) {
    s.lat = lat; s.lon = lon; s.locationUpdatedAt = Date.now();
    save();
  }
  res.json(privateView(s));
});

app.post('/api/safe', (req, res) => {
  const s = sessions[req.body.sessionId];
  if (!s) return res.status(404).json({ error: 'Session not found' });
  if (['active', 'alerted', 'failed'].includes(s.status)) { s.status = 'safe'; save(); }
  res.json(privateView(s));
});

app.post('/api/extend', (req, res) => {
  const s = sessions[req.body.sessionId];
  if (!s) return res.status(404).json({ error: 'Session not found' });
  const secs = Number(req.body.seconds);
  if (s.status !== 'active') return res.status(409).json({ error: 'Timer is no longer active' });
  if (!(secs > 0 && secs <= 3600)) return res.status(400).json({ error: 'Invalid extension' });
  s.deadline = Math.max(s.deadline, Date.now()) + secs * 1000; // extending also resets the grace window
  save();
  res.json(privateView(s));
});

// Public tracking data for the contact: never exposes phone numbers or the private session id.
app.get('/api/track/:trackId', (req, res) => {
  const s = Object.values(sessions).find((x) => x.trackId === req.params.trackId);
  if (!s) return res.status(404).json({ error: 'Tracking link not found' });
  res.json({
    name: s.name, status: s.status, lat: s.lat, lon: s.lon,
    locationUpdatedAt: s.locationUpdatedAt, deadline: s.deadline, serverNow: Date.now(),
  });
});

app.get('/track/:trackId', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'track.html')));

app.listen(PORT, () => console.log(`Safe Return running on http://localhost:${PORT}`));
