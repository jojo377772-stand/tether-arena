import express from 'express';
import cors from 'cors';
import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';

const app = express();
app.use(cors());
app.use(express.json({ limit: '32kb' }));

const PORT = process.env.PORT || 10000;
const JWT = process.env.STREAMELEMENTS_JWT;
let socket = null;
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

app.get('/', (_req, res) => {
  res.type('html').send(`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tether Arena Bridge</title><body style="font:16px Arial;max-width:650px;margin:40px auto;padding:0 16px;background:#111827;color:#fff"><h2>Tether Arena – YouTube Bridge</h2><p id="status">Checking server…</p><pre id="out" style="white-space:pre-wrap;background:#1f2937;padding:12px;border-radius:8px"></pre><script>fetch('/status').then(r=>r.json()).then(x=>{document.querySelector('#status').textContent=x.connected?'Connected to '+(x.videoId||'StreamElements'):x.message;document.querySelector('#out').textContent=JSON.stringify(x,null,2)}).catch(()=>document.querySelector('#status').textContent='Server error');</script></body></html>`);
});

app.get('/health', (_req, res) => res.json({ ok: true, service: 'tether-arena-bridge' }));
app.get('/status', (_req, res) => res.json(state));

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
  console.log(`Tether Arena bridge listening on ${PORT}; StreamElements websocket mode`);
});
