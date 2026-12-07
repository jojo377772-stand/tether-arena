import express from 'express';
import cors from 'cors';
import { LiveChat } from 'youtube-chat-next';

const app = express();
app.use(cors());
app.use(express.json({ limit: '32kb' }));

const PORT = process.env.PORT || 10000;
let livechat = null;
let state = { connected: false, videoId: null, message: 'Not connected', connectedAt: null };
const clients = new Set();

function publish(data) {
  const packet = `data: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try { res.write(packet); } catch { clients.delete(res); }
  }
}

function extractVideoId(input) {
  const value = String(input || '').trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(value)) return value;
  try {
    const u = new URL(value);
    if (u.hostname.endsWith('youtu.be')) return u.pathname.slice(1).split('/')[0];
    if (u.hostname.includes('youtube.com')) {
      if (u.searchParams.get('v')) return u.searchParams.get('v');
      const parts = u.pathname.split('/').filter(Boolean);
      if (['live', 'shorts', 'embed'].includes(parts[0])) return parts[1];
    }
  } catch {}
  return null;
}

function stopCurrent() {
  if (livechat) {
    try { livechat.stop('Disconnected by server'); } catch {}
    livechat = null;
  }
  state = { connected: false, videoId: null, message: 'Disconnected', connectedAt: null };
}

app.get('/', (_req, res) => {
  res.type('html').send(`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tether Arena Bridge</title><body style="font:16px Arial;max-width:650px;margin:40px auto;padding:0 16px;background:#111827;color:#fff"><h2>Tether Arena – YouTube Bridge</h2><p id="status">Checking server…</p><p>Chat bridge backend. Connect a public live video using POST /connect.</p><pre id="out" style="white-space:pre-wrap;background:#1f2937;padding:12px;border-radius:8px"></pre><script>fetch('/status').then(r=>r.json()).then(x=>{document.querySelector('#status').textContent=x.connected?'Connected to '+x.videoId:x.message;document.querySelector('#out').textContent=JSON.stringify(x,null,2)}).catch(()=>document.querySelector('#status').textContent='Server error');</script></body></html>`);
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

  stopCurrent();
  state = { connected: false, videoId, message: 'Connecting to YouTube live chat…', connectedAt: null };
  publish({ type: 'status', ...state });

  try {
    // youtube-chat-next uses the public watch page and Live Chat endpoint;
    // no Google Cloud project, API key, or OAuth is required.
    const chat = new LiveChat({ liveId: videoId }, 10000, 'live');
    livechat = chat;

    chat.on('start', (liveId) => {
      state = { connected: true, videoId: liveId || videoId, message: 'Live chat connected', connectedAt: new Date().toISOString() };
      publish({ type: 'status', ...state });
    });

    chat.on('chat', (item) => {
      const author = item?.author?.name || 'Viewer';
      const text = Array.isArray(item?.message)
        ? item.message.map(m => ('text' in m ? m.text : (m.emojiText || ''))).join('')
        : String(item?.message || '');
      const timestamp = item?.timestamp instanceof Date ? item.timestamp.getTime() : Date.now();

      if (item?.superchat) {
        const hasSticker = Boolean(item.superchat.sticker);
        const event = hasSticker && !text.trim()
          ? { type: 'supersticker', author, amount: item.superchat.amount || '', timestamp }
          : { type: 'superchat', author, text, amount: item.superchat.amount || '', timestamp };
        publish(event);
      } else {
        publish({ type: 'message', author, text, timestamp });
      }
    });

    chat.on('error', (error) => {
      state = { connected: false, videoId, message: `YouTube chat error: ${error?.message || 'unknown error'}`, connectedAt: null };
      publish({ type: 'status', ...state });
      console.error('[LiveChat error]', error?.stack || error);
    });

    chat.on('end', (reason) => {
      state = { connected: false, videoId, message: reason ? `Live chat ended: ${reason}` : 'The live stream has ended', connectedAt: null };
      publish({ type: 'status', ...state });
    });

    const started = await chat.start();
    if (started === false) {
      state = { connected: false, videoId, message: 'Could not start chat reader; check Render logs', connectedAt: null };
      publish({ type: 'status', ...state });
      return res.status(502).json({ error: state.message, videoId });
    }
    res.json({ ok: true, message: 'Chat reader started', videoId });
  } catch (error) {
    if (livechat) { try { livechat.stop('Connection failed'); } catch {} }
    livechat = null;
    state = { connected: false, videoId, message: error?.message || 'Could not connect', connectedAt: null };
    publish({ type: 'status', ...state });
    console.error('[Connect error]', error?.stack || error);
    res.status(502).json({ error: state.message });
  }
});

app.post('/disconnect', (_req, res) => {
  stopCurrent();
  publish({ type: 'status', ...state });
  res.json({ ok: true, ...state });
});

app.listen(PORT, '0.0.0.0', () => console.log(`Tether Arena bridge listening on ${PORT}`));
