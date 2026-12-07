# Tether Arena – YouTube Chat Bridge (1.1)

Node.js bridge for public YouTube Live chat using `youtube-chat-next` (unofficial; no Google Cloud project, API key, or OAuth required).

## Render settings (keep current service)
- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`

Keep the existing Render service and its public URL. Deploy this archive to the same connected Git repository/service, replacing the three project files. No HTML URL change is needed.

## Endpoints
- `GET /health`
- `GET /status`
- `GET /events` (SSE)
- `POST /connect` JSON: `{"videoUrl":"https://www.youtube.com/watch?v=VIDEO_ID"}`
- `POST /disconnect`

## Important limitations
This package reads YouTube's public watch page and unofficial InnerTube live-chat endpoint. It needs no Google Cloud setup, but it is not an official YouTube API, can break if YouTube changes its website, and cloud/datacenter IPs may still be rate-limited or blocked. This deployment is a test; if Render's outbound IP is blocked, switching libraries alone may not resolve it. The chat reader is configured for Live Chat (not Top Chat) and a conservative 10-second poll floor.

Do not add passwords, browser cookies, OAuth tokens, or private keys to the repository.
