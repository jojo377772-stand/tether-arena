import express from 'express';
import cors from 'cors';
import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';

const app = express();
app.use(cors());
app.use(express.json({ limit: '32kb' }));

const PORT = process.env.PORT || 10000;
const JWT = process.env.STREAMELEMENTS_JWT;
const DONOFA_API_KEY = process.env.DONOFA_API_KEY;
let socket = null;
let donofaSocket = null;
let donofaReconnectTimer = null;
let donofaReconnectDelay = 5000;
const seenDonations = new Set();
let state = { connected: false, videoId: null, message: 'Not connected', connectedAt: null };
const clients = new Set();

function publish(data) {
  const packet = `data: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try { res.write(packet); } catch { clients.delete(res); }
  }
}

function setState(next) {
  state = next;
  publish({ type: 'status', ...state });
}

function extractVideoId(input) {
  const value = String(input || '').trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(value)) return value;
  try {
    const u = new URL(value);
    if (u.hostname === 'youtu.be' || u.hostname.endsWith('.youtu.be')) return u.pathname.slice(1).split('/')[0] || null;
    if (u.hostname === 'youtube.com' || u.hostname.endsWith('.youtube.com')) {
      if (u.searchParams.get('v')) return u.searchParams.get('v');
      const parts = u.pathname.split('/').filter(Boolean);
      if (['live', 'shorts', 'embed'].includes(parts[0])) return parts[1] || null;
    }
  } catch {}
  return null;
}

function stopCurrent(message = 'Disconnected') {
  const current = socket;
  socket = null;
  if (current) {
    try { current.close(1000, 'Client disconnected'); } catch {}
  }
  state = { connected: false, videoId: null, message, connectedAt: null };
}


// Donofa real-time donations via its documented Laravel Reverb/Pusher feed.
// Keep the API key on the server; it is used only as the private user-channel name.
function connectDonofa() {
  if (!DONOFA_API_KEY) {
    console.log('Donofa bridge disabled: DONOFA_API_KEY is not configured.');
    return;
  }
  if (donofaSocket && [WebSocket.CONNECTING, WebSocket.OPEN].includes(donofaSocket.readyState)) return;

  const ws = new WebSocket('wss://ws.donofa.com/app/AF5Ed2JK?protocol=7&client=js&version=8.5.0');
  donofaSocket = ws;
  let handshakeTimer = setTimeout(() => {
    if (donofaSocket === ws && ws.readyState === WebSocket.OPEN) {
      console.error('Donofa WebSocket handshake timed out; reconnecting.');
      try { ws.close(); } catch {}
    }
  }, 15000);

  ws.on('open', () => {
    console.log('Donofa WebSocket transport opened; waiting for Pusher handshake.');
  });

  ws.on('message', (raw) => {
    let packet;
    try { packet = JSON.parse(raw.toString()); } catch { return; }

    if (packet.event === 'pusher:connection_established') {
      clearTimeout(handshakeTimer);
      ws.send(JSON.stringify({
        event: 'pusher:subscribe',
        data: { channel: `user.${DONOFA_API_KEY}` }
      }));
      donofaReconnectDelay = 5000;
      console.log('Donofa user-channel subscription requested.');
      return;
    }

    if (packet.event === 'pusher:ping') {
      try { ws.send(JSON.stringify({ event: 'pusher:pong', data: {} })); } catch {}
      return;
    }

    if (packet.event === 'pusher:error') {
      console.error('Donofa Pusher protocol error:', packet.data || 'unknown error');
      try { ws.close(); } catch {}
      return;
    }

    if (packet.event !== 'donate.created') return;

    let donation = packet.data;
    if (typeof donation === 'string') {
      try { donation = JSON.parse(donation); } catch { return; }
    }
    if (!donation || String(donation.status || '').toLowerCase() !== 'paid') return;

    const id = donation.id == null ? null : String(donation.id);
    if (id && seenDonations.has(id)) return;
    if (id) {
      seenDonations.add(id);
      if (seenDonations.size > 2000) seenDonations.delete(seenDonations.values().next().value);
    }

    // Preserve the original amount and currency. The streamer makes the decision manually.
    publish({
      type: 'donation',
      source: 'donofa',
      donationId: id,
      author: String(donation.name || 'Anonymous'),
      amount: donation.amount ?? null,
      currency: String(donation.currency || donation.type || ''),
      text: String(donation.message || ''),
      timestamp: donation.created_at || new Date().toISOString()
    });
    console.log(`Donofa paid donation received (id: ${id || 'unknown'}).`);
  });

  ws.on('error', (error) => {
    console.error('Donofa WebSocket error:', error?.message || 'unknown error');
  });

  ws.on('close', () => {
    clearTimeout(handshakeTimer);
    if (donofaSocket !== ws) return;
    donofaSocket = null;
    console.log(`Donofa WebSocket closed; reconnecting in ${donofaReconnectDelay / 1000}s.`);
    clearTimeout(donofaReconnectTimer);
    donofaReconnectTimer = setTimeout(connectDonofa, donofaReconnectDelay);
    donofaReconnectDelay = Math.min(donofaReconnectDelay * 2, 60000);
  });
}

app.get('/', (_req, res) => {
  res.type('html').send(`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tether Arena Bridge</title><body style="font:16px Arial;max-width:650px;margin:40px auto;padding:0 16px;background:#111827;color:#fff"><h2>Tether Arena – YouTube Bridge</h2><p id="status">Checking server…</p><pre id="out" style="white-space:pre-wrap;background:#1f2937;padding:12px;border-radius:8px"></pre><script>fetch('/status').then(r=>r.json()).then(x=>{document.querySelector('#status').textContent=x.connected?'Connected to '+(x.videoId||'StreamElements'):x.message;document.querySelector('#out').textContent=JSON.stringify(x,null,2)}).catch(()=>document.querySelector('#status').textContent='Server error');</script></body></html>`);
});

app.get('/health', (_req, res) => res.json({ ok: true, service: 'tether-arena-bridge' }));
app.get('/status', (_req, res) => res.json({ ...state, donofa: { configured: Boolean(DONOFA_API_KEY), connected: Boolean(donofaSocket && donofaSocket.readyState === WebSocket.OPEN) } }));

app.get('/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`data: ${JSON.stringify({ type: 'status', ...state })}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

app.post('/connect', async (req, res) => {
  const videoId = extractVideoId(req.body?.videoUrl || req.body?.videoId);
  if (!videoId) return res.status(400).json({ error: 'Send a valid public YouTube live video URL or 11-character video ID.' });
  if (!JWT) return res.status(500).json({ error: 'STREAMELEMENTS_JWT is not configured on the server.' });

  stopCurrent('Replacing previous connection');
  setState({ connected: false, videoId, message: 'Connecting to StreamElements…', connectedAt: null });

  const ws = new WebSocket('wss://astro.streamelements.com/');
  socket = ws;
  const nonce = randomUUID();
  let settled = false;
  let timer;

  const fail = (message) => {
    if (socket !== ws) return;
    settled = true;
    clearTimeout(timer);
    setState({ connected: false, videoId, message, connectedAt: null });
    try { ws.close(); } catch {}
    if (socket === ws) socket = null;
  };

  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('StreamElements connection timed out.')), 15000);
  });

  const ready = new Promise((resolve, reject) => {
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }

      if (msg.type === 'welcome') {
        ws.send(JSON.stringify({
          type: 'subscribe',
          nonce,
          data: { topic: 'channel.chat', token: JWT, token_type: 'jwt' }
        }));
        return;
      }

      if (msg.type === 'response' && msg.nonce === nonce) {
        if (msg.error) {
          reject(new Error(msg.data?.message || msg.error));
        } else {
          settled = true;
          clearTimeout(timer);
          setState({ connected: true, videoId, message: 'StreamElements chat connected', connectedAt: new Date().toISOString() });
          resolve();
        }
        return;
      }

      if (msg.type === 'message' && msg.topic === 'channel.chat') {
        const data = msg.data || {};
        if (data.provider !== 'youtube' || data.event !== 'message') return;
        const author = data.author?.name || 'Viewer';
        const text = String(data.text || '');
        const timestamp = Date.parse(data.sent_at || msg.ts || '') || Date.now();
        publish({ type: 'message', author, text, timestamp });
      }
    });

    ws.on('error', (error) => reject(new Error(error?.message || 'StreamElements websocket error')));
    ws.on('close', () => {
      if (socket !== ws) return;
      if (!settled) reject(new Error('StreamElements closed the connection before subscribing.'));
      else {
        socket = null;
        setState({ connected: false, videoId, message: 'StreamElements connection closed', connectedAt: null });
      }
    });
  });

  try {
    await Promise.race([ready, timeout]);
    return res.json({ ok: true, message: 'StreamElements chat connected', videoId });
  } catch (error) {
    const message = error?.message || 'Could not connect to StreamElements';
    fail(`StreamElements error: ${message}`);
    return res.status(502).json({ error: state.message, videoId });
  } finally {
    clearTimeout(timer);
  }
});

app.post('/disconnect', (_req, res) => {
  stopCurrent();
  publish({ type: 'status', ...state });
  res.json({ ok: true, ...state });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Tether Arena bridge listening on ${PORT}; StreamElements chat + Donofa donations`);
  connectDonofa();
});
