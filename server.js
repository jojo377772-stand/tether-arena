import express from 'express';
import cors from 'cors';
import { LiveChat } from 'youtube-chat-next';

const app = express();
app.use(cors());
app.use(express.json({ limit: '32kb' }));

const PORT = process.env.PORT || 10000;
const POLL_INTERVAL_MS = Math.max(30000, Number(process.env.CHAT_POLL_INTERVAL_MS) || 30000);
let livechat = null;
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
  const current = livechat;
  livechat = null;
  if (current) {
    try { current.stop(message); } catch (error) { console.warn('[LiveChat stop]', error?.message || error); }
  }
  state = { connected: false, videoId: null, message, connectedAt: null };
}

app.get('/', (_req, res) => {
  res.type('html').send(`<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tether Arena Bridge</title><body style="font:16px Arial;max-width:650px;margin:40px auto;padding:0 16px;background:#111827;color:#fff"><h2>Tether Arena – YouTube Bridge</h2><p id="status">Checking server…</p><pre id="out" style="white-space:pre-wrap;background:#1f2937;padding:12px;border-radius:8px"></pre><script>fetch('/status').then(r=>r.json()).then(x=>{document.querySelector('#status').textContent=x.connected?'Connected to '+x.videoId:x.message;document.querySelector('#out').textContent=JSON.stringify(x,null,2)}).catch(()=>document.querySelector('#status').textContent='Server error');</script></body></html>`);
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

  stopCurrent('Replacing previous connection');
  setState({ connected: false, videoId, message: 'Connecting to YouTube live chat…', connectedAt: null });

  const chat = new LiveChat({ liveId: videoId }, POLL_INTERVAL_MS, 'live');
  livechat = chat;
  let settled = false;

  chat.on('start', (liveId) => {
    if (livechat !== chat) return;
    settled = true;
    setState({ connected: true, videoId: liveId || videoId, message: 'Live chat connected', connectedAt: new Date().toISOString() });
  });

  chat.on('chat', (item) => {
    if (livechat !== chat) return;
    const author = item?.author?.name || 'Viewer';
    const text = Array.isArray(item?.message)
      ? item.message.map(part => ('text' in part ? part.text : (part.emojiText || ''))).join('')
      : String(item?.message || '');
    const timestamp = item?.timestamp instanceof Date ? item.timestamp.getTime() : Date.now();
    if (item?.superchat) {
      const hasSticker = Boolean(item.superchat.sticker);
      publish(hasSticker && !text.trim()
        ? { type: 'supersticker', author, amount: item.superchat.amount || '', timestamp }
        : { type: 'superchat', author, text, amount: item.superchat.amount || '', timestamp });
    } else {
      publish({ type: 'message', author, text, timestamp });
    }
  });

  chat.on('error', (error) => {
    if (livechat !== chat) return;
    settled = true;
    const message = error?.message || 'Unknown YouTube chat error';
    const rateLimited = error?.name === 'RateLimitError' || /429|rate.?limit/i.test(message);
    setState({
      connected: false,
      videoId,
      message: rateLimited
        ? 'YouTube rate-limited this server (429). Reader stopped; wait before trying again or use a different IP.'
        : `YouTube chat error: ${message}`,
      connectedAt: null
    });
    console.error('[LiveChat error]', error?.stack || error);
    try { chat.stop('Stopped after chat error'); } catch {}
    if (livechat === chat) livechat = null;
  });

  chat.on('end', (reason) => {
    if (livechat !== chat) return;
    setState({ connected: false, videoId, message: reason ? `Live chat ended: ${reason}` : 'The live stream has ended', connectedAt: null });
    livechat = null;
  });

  try {
    const started = await chat.start();
    if (started === false) {
      if (livechat === chat) livechat = null;
      try { chat.stop('Startup failed'); } catch {}
      if (!settled) setState({ connected: false, videoId, message: 'Could not start chat reader. Check Render logs for the underlying YouTube error.', connectedAt: null });
      return res.status(502).json({ error: state.message, videoId });
    }
    return res.json({ ok: true, message: 'Chat reader started', videoId, pollIntervalMs: POLL_INTERVAL_MS });
  } catch (error) {
    if (livechat === chat) livechat = null;
    try { chat.stop('Connection failed'); } catch {}
    const message = error?.message || 'Could not connect';
    setState({ connected: false, videoId, message, connectedAt: null });
    console.error('[Connect error]', error?.stack || error);
    return res.status(502).json({ error: message, videoId });
  }
});

app.post('/disconnect', (_req, res) => {
  stopCurrent();
  publish({ type: 'status', ...state });
  res.json({ ok: true, ...state });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Tether Arena bridge listening on ${PORT}; chat poll interval ${POLL_INTERVAL_MS}ms`);
});
