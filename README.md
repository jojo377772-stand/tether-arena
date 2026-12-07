# Tether Arena – YouTube Chat Bridge (1.2)

Node.js bridge for public YouTube Live chat using `youtube-chat-next` (unofficial). No Google Cloud project, API key, or OAuth is required.

## Render settings
- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/health`

Replace the existing `server.js`, `package.json`, and `README.md` in the root of the GitHub repository. Keep the existing Render service and its URL.

## Endpoints
- `GET /health`
- `GET /status`
- `GET /events` (SSE)
- `POST /connect` with JSON `{"videoUrl":"https://www.youtube.com/watch?v=VIDEO_ID"}`
- `POST /disconnect`

## Rate limits
The bridge uses a 30-second minimum polling interval to reduce requests. A YouTube 429 response stops the reader instead of repeatedly retrying and increasing the block. Wait before reconnecting; if the Render outbound IP remains blocked, a code change cannot remove that IP restriction and the service may need to run from another network/IP.

You can set `CHAT_POLL_INTERVAL_MS` in Render environment variables to a value greater than 30000. Values below 30000 are raised to 30000.

This package uses unofficial YouTube web interfaces. It can break or be rate-limited without notice. Do not commit passwords, cookies, OAuth tokens, or private keys.
