// ── State ────────────────────────────────────────────────────
const S = {
  claudeKey:    localStorage.getItem('claudeKey')    || '',
  googleClient: localStorage.getItem('googleClient') || '',
  googleToken:  null,
  tokenExpiry:  0,
  tokenClient:  null,
  recognition:  null,
  recording:    false,
  interimText:  '',
  finalText:    '',
  pendingAction: null,   // { type, data }
};

// ── DOM ──────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

const screens = {
  setup:      $('screen-setup'),
  main:       $('screen-main'),
  processing: $('screen-processing'),
  preview:    $('screen-preview'),
  success:    $('screen-success'),
};

// ── Navigation ───────────────────────────────────────────────
function show(name) {
  Object.values(screens).forEach(s => s.classList.remove('active'));
  screens[name].classList.add('active');
}

// ── Init ─────────────────────────────────────────────────────
function init() {
  $('origin-display').textContent = location.origin;

  if (!S.claudeKey || !S.googleClient) {
    show('setup');
  } else {
    show('main');
    waitForGsi();
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  bindEvents();
}

// ── Setup ────────────────────────────────────────────────────
function bindEvents() {
  // Eye toggle
  $('btn-eye').addEventListener('click', () => {
    const inp = $('inp-claude');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });

  // Save setup
  $('btn-setup-save').addEventListener('click', saveSetup);

  // Settings button → back to setup
  $('btn-settings').addEventListener('click', () => show('setup'));

  // Google connect
  $('btn-google').addEventListener('click', requestGoogleToken);

  // Mic
  $('btn-mic').addEventListener('click', toggleRecording);

  // Text input
  $('btn-send').addEventListener('click', submitText);
  $('txt-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitText(); }
  });
  $('txt-input').addEventListener('input', autoResize);

  // Preview
  $('btn-back').addEventListener('click', () => show('main'));
  $('btn-cancel').addEventListener('click', () => show('main'));
  $('btn-confirm').addEventListener('click', confirmAction);

  // Success → new
  $('btn-new').addEventListener('click', () => {
    resetMic();
    show('main');
  });

  // Pre-fill saved values
  if (S.claudeKey)    $('inp-claude').value   = S.claudeKey;
  if (S.googleClient) $('inp-gclient').value  = S.googleClient;
}

function saveSetup() {
  const key    = $('inp-claude').value.trim();
  const client = $('inp-gclient').value.trim();
  const err    = $('setup-error');

  if (!key || !key.startsWith('sk-ant')) {
    err.textContent = 'Voer een geldige Claude API sleutel in (begint met sk-ant).';
    err.hidden = false;
    return;
  }
  if (!client || !client.includes('.apps.googleusercontent.com')) {
    err.textContent = 'Voer een geldige Google Client ID in.';
    err.hidden = false;
    return;
  }

  err.hidden = true;
  S.claudeKey    = key;
  S.googleClient = client;
  localStorage.setItem('claudeKey',    key);
  localStorage.setItem('googleClient', client);

  show('main');
  waitForGsi();
}

// ── Google Identity Services ─────────────────────────────────
function waitForGsi() {
  if (window._gsiReady) {
    initGoogleAuth();
  } else {
    window._gsiCb = initGoogleAuth;
  }
}

function initGoogleAuth() {
  if (!window.google?.accounts?.oauth2) return;
  S.tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: S.googleClient,
    scope: [
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/calendar.events',
    ].join(' '),
    callback: onGoogleToken,
  });
  updateGoogleBar();
}

function onGoogleToken(resp) {
  if (resp.error) {
    toast('Google verbinding mislukt: ' + resp.error, true);
    return;
  }
  S.googleToken  = resp.access_token;
  S.tokenExpiry  = Date.now() + (resp.expires_in - 60) * 1000;
  updateGoogleBar();
  toast('Google verbonden ✓');
}

function requestGoogleToken() {
  if (!S.tokenClient) {
    toast('Google API niet geladen, herlaad de pagina.', true);
    return;
  }
  S.tokenClient.requestAccessToken({ prompt: '' });
}

function ensureGoogleToken() {
  if (S.googleToken && Date.now() < S.tokenExpiry) return Promise.resolve();
  return new Promise(resolve => {
    S.tokenClient.callback = resp => { onGoogleToken(resp); resolve(); };
    S.tokenClient.requestAccessToken({ prompt: '' });
  });
}

function isGoogleConnected() {
  return !!S.googleToken && Date.now() < S.tokenExpiry;
}

function updateGoogleBar() {
  const connected = isGoogleConnected();
  $('g-dot').classList.toggle('connected', connected);
  $('g-label').textContent = connected ? 'Google verbonden' : 'Google niet verbonden';
  $('btn-google').textContent = connected ? 'Vernieuwen' : 'Verbinden';
}

// ── Speech Recognition ───────────────────────────────────────
function toggleRecording() {
  if (S.recording) {
    stopRecording();
  } else {
    startRecording();
  }
}

function startRecording() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    toast('Spraakherkenning wordt niet ondersteund in deze browser.', true);
    return;
  }

  if (!isGoogleConnected()) {
    toast('Verbind eerst met Google voordat je opneemt.', true);
    requestGoogleToken();
    return;
  }

  S.recognition = new SpeechRec();
  S.recognition.lang = 'nl-NL';
  S.recognition.continuous = false;
  S.recognition.interimResults = true;
  S.recognition.maxAlternatives = 1;

  S.interimText = '';
  S.finalText   = '';

  S.recognition.onstart = () => {
    S.recording = true;
    $('btn-mic').classList.add('recording');
    $('mic-rings').classList.add('recording');
    $('mic-label').textContent = 'Aan het luisteren…';
    $('transcript-card').hidden = false;
    $('transcript-interim').textContent = '';
    $('transcript-final').textContent   = '';
  };

  S.recognition.onresult = e => {
    let interim = '', final = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) final += t;
      else interim += t;
    }
    S.interimText = interim;
    if (final) S.finalText += final;

    $('transcript-interim').textContent = S.interimText;
    $('transcript-final').textContent   = S.finalText;
  };

  S.recognition.onerror = e => {
    stopRecording();
    if (e.error !== 'aborted') toast('Fout bij spraakherkenning: ' + e.error, true);
  };

  S.recognition.onend = () => {
    stopRecording();
    const text = (S.finalText || S.interimText).trim();
    if (text.length > 2) processTranscript(text);
    else toast('Niets gehoord. Probeer opnieuw.');
  };

  S.recognition.start();
}

function stopRecording() {
  S.recording = false;
  $('btn-mic').classList.remove('recording');
  $('mic-rings').classList.remove('recording');
  $('mic-label').textContent = 'Tik om in te spreken';
  if (S.recognition) {
    try { S.recognition.stop(); } catch(_) {}
  }
}

function submitText() {
  const inp  = $('txt-input');
  const text = inp.value.trim();
  if (!text) return;
  if (!isGoogleConnected()) {
    toast('Verbind eerst met Google.', true);
    requestGoogleToken();
    return;
  }
  inp.value = '';
  autoResize();
  processTranscript(text);
}

function autoResize() {
  const el = $('txt-input');
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}

function resetMic() {
  S.finalText   = '';
  S.interimText = '';
  $('transcript-card').hidden = true;
  $('transcript-interim').textContent = '';
  $('transcript-final').textContent   = '';
}

// ── Claude API ───────────────────────────────────────────────
async function processTranscript(text) {
  $('processing-sub').textContent = 'Claude analyseert je bericht…';
  show('processing');

  const now = new Date().toLocaleString('nl-NL', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });

  const systemPrompt = `Je zet gesproken Nederlandse instructies om naar Google acties.
Retourneer UITSLUITEND een geldig JSON object. Geen uitleg, geen markdown, alleen JSON.

Mogelijke acties:

E-mail concept:
{"action":"email","to":"emailadres of naam","subject":"onderwerp","body":"volledige emailtekst"}

Agenda-afspraak:
{"action":"calendar","title":"naam afspraak","date":"YYYY-MM-DD","time":"HH:MM","duration_minutes":60,"description":"","location":""}

Regels:
- Huidige datum/tijd: ${now}
- Zet relatieve datums (morgen, volgende week, dinsdag) om naar absolute datums (YYYY-MM-DD)
- Schrijf e-mailteksten professioneel en volledig in het Nederlands
- Als het onduidelijk is welke actie, kies dan email
- Als er geen ontvanger wordt vermeld, laat 'to' dan leeg`;

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': S.claudeKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'claude-haiku-4-5-20251001',
        max_tokens: 1024,
        system: systemPrompt,
        messages: [{ role: 'user', content: text }],
      }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Claude API fout: ${res.status}`);
    }

    const data = await res.json();
    const raw  = data.content[0].text.trim();

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      const match = raw.match(/\{[\s\S]*\}/);
      if (match) parsed = JSON.parse(match[0]);
      else throw new Error('Claude stuurde geen geldig JSON terug.');
    }

    S.pendingAction = parsed;
    showPreview(parsed);

  } catch (err) {
    show('main');
    toast(err.message, true);
  }
}

// ── Preview ──────────────────────────────────────────────────
function showPreview(action) {
  const body    = $('preview-body');
  const heading = $('preview-heading');
  body.innerHTML = '';

  if (action.action === 'email') {
    heading.textContent = 'E-mail concept';
    body.appendChild(field('Aan', 'prev-to', action.to || '', 'email'));
    body.appendChild(field('Onderwerp', 'prev-subject', action.subject || ''));
    body.appendChild(field('Bericht', 'prev-body', action.body || '', 'textarea'));
  } else if (action.action === 'calendar') {
    heading.textContent = 'Agenda-afspraak';
    body.appendChild(field('Titel', 'prev-title', action.title || ''));
    body.appendChild(field('Datum', 'prev-date', action.date || '', 'date'));
    body.appendChild(field('Tijd', 'prev-time', action.time || '', 'time'));
    body.appendChild(field('Duur (minuten)', 'prev-duration', String(action.duration_minutes || 60), 'number'));
    body.appendChild(field('Locatie', 'prev-location', action.location || ''));
    body.appendChild(field('Beschrijving', 'prev-description', action.description || '', 'textarea'));
  } else {
    show('main');
    toast('Onbekende actie: ' + action.action, true);
    return;
  }

  show('preview');
}

function field(labelText, id, value, type = 'text') {
  const wrap  = document.createElement('div');
  wrap.className = 'preview-field';

  const lbl = document.createElement('label');
  lbl.htmlFor     = id;
  lbl.textContent = labelText;

  let input;
  if (type === 'textarea') {
    input = document.createElement('textarea');
    input.rows = 6;
  } else {
    input = document.createElement('input');
    input.type = type;
  }
  input.id    = id;
  input.value = value;
  input.className = '';
  input.style.cssText = `
    width:100%; background:var(--bg2); border:1.5px solid var(--border);
    border-radius:12px; padding:13px 16px; color:var(--text);
    font-size:0.97rem; outline:none; font-family:inherit;
    -webkit-appearance:none; resize:vertical;
  `;
  input.addEventListener('focus', () => input.style.borderColor = 'var(--accent)');
  input.addEventListener('blur',  () => input.style.borderColor = 'var(--border)');

  wrap.appendChild(lbl);
  wrap.appendChild(input);
  return wrap;
}

// ── Confirm Action ───────────────────────────────────────────
async function confirmAction() {
  const action = S.pendingAction;
  $('btn-confirm').disabled = true;
  $('btn-confirm').textContent = 'Bezig…';

  try {
    await ensureGoogleToken();

    if (action.action === 'email') {
      const to      = $('prev-to').value.trim();
      const subject = $('prev-subject').value.trim();
      const body    = $('prev-body').value.trim();
      await createGmailDraft(to, subject, body);
      showSuccess('Concept opgeslagen!', 'Je e-mail staat klaar in Gmail Concepten.');

    } else if (action.action === 'calendar') {
      const title    = $('prev-title').value.trim();
      const date     = $('prev-date').value;
      const time     = $('prev-time').value;
      const duration = parseInt($('prev-duration').value) || 60;
      const location = $('prev-location').value.trim();
      const desc     = $('prev-description').value.trim();
      await createCalendarEvent(title, date, time, duration, location, desc);
      showSuccess('Afspraak aangemaakt!', `"${title}" staat in je agenda.`);
    }

  } catch (err) {
    $('btn-confirm').disabled = false;
    $('btn-confirm').textContent = 'Bevestigen';
    toast(err.message, true);
  }
}

// ── Gmail API ────────────────────────────────────────────────
async function createGmailDraft(to, subject, body) {
  const mime = [
    to      ? `To: ${to}`       : '',
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    body,
  ].filter(l => l !== undefined).join('\r\n');

  const encoded = toBase64Url(mime);

  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/drafts', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${S.googleToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message: { raw: encoded } }),
  });

  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error('Gmail fout: ' + (e.error?.message || res.status));
  }
}

// ── Calendar API ─────────────────────────────────────────────
async function createCalendarEvent(title, date, time, duration, location, description) {
  const tz    = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const start = `${date}T${time || '09:00'}:00`;
  const end   = addMinutes(start, duration);

  const res = await fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${S.googleToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      summary:     title,
      location:    location || undefined,
      description: description || undefined,
      start: { dateTime: start, timeZone: tz },
      end:   { dateTime: end,   timeZone: tz },
    }),
  });

  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error('Agenda fout: ' + (e.error?.message || res.status));
  }
}

// ── Success ──────────────────────────────────────────────────
function showSuccess(title, sub) {
  $('success-title').textContent = title;
  $('success-sub').textContent   = sub;
  show('success');
  resetMic();
}

// ── Helpers ──────────────────────────────────────────────────
function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  bytes.forEach(b => bin += String.fromCharCode(b));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function addMinutes(datetimeStr, minutes) {
  const d = new Date(datetimeStr);
  d.setMinutes(d.getMinutes() + minutes);
  return d.toISOString().slice(0, 19);
}

let toastTimer;
function toast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.className   = 'toast show' + (isError ? ' error' : '');
  el.hidden      = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => { el.hidden = true; }, 300);
  }, 3500);
}

// ── Start ────────────────────────────────────────────────────
init();
