# Tether Arena – YouTube Chat Bridge

A small Node.js bridge for testing public YouTube live chat with YouTube.js (`youtubei.js`).

## Render settings
- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`

## Endpoints
- `GET /health` – server health
- `GET /status` – current connection status
- `GET /events` – Server-Sent Events stream for chat/status events
- `POST /connect` JSON: `{"videoUrl":"https://www.youtube.com/watch?v=VIDEO_ID"}`
- `POST /disconnect`

## Important
This uses the community `youtubei.js` client against YouTube's internal, undocumented interfaces. It is not the official YouTube Data API, is not endorsed by YouTube, and may stop working or be rate-limited/blocked without notice. Use only public live streams you are authorized to monitor. This initial bridge requires the current public live video URL; automatic discovery of the channel's active stream and game-specific player queue integration are later steps.

Do not put passwords, browser cookies, OAuth tokens, or API secrets in this repository.
