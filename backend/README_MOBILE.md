Accessing the LabMonitor dashboard from a phone (local LAN or remote)
===============================================================

Quick steps to open the dashboard on a phone when developing locally.

1) Ensure backend listens on all interfaces

By default `backend/config/index.js` sets `host` to `0.0.0.0` in development. Start the backend like:

```bash
# from backend/ folder
HOST=0.0.0.0 PORT=4000 npm start
```

2) Relax CORS for development / LAN access

The backend CORS middleware will allow wildcard origin if `ALLOWED_ORIGINS` includes `*` or the default config contains `*`.
If you need to force it for local testing, set:

```bash
export ALLOWED_ORIGINS='*'
```

3) Find your machine LAN IP

macOS:
```bash
ipconfig getifaddr en0    # Wi‑Fi
# or
ifconfig | grep 'inet ' | grep -v 127.0.0.1
```

4) Open on phone (same Wi‑Fi)

Point your phone browser to:

```
http://<YOUR_LAN_IP>:4000
```

5) Remote testing via ngrok (temporary)

Use the included helper script `backend/scripts/ngrok.sh` to run ngrok:

```bash
cd backend
./scripts/ngrok.sh 4000
# visit the https:// URL printed by ngrok on your phone
```

Alternatively, you can use `localtunnel` without installing ngrok (uses npx):

```bash
# from backend folder
npx localtunnel --port 4000
# or via npm script
npm run dev:tunnel
```

Notes
- For production, use a proper reverse proxy (nginx) with TLS and restrict allowed origins.
- If your frontend runs on a separate dev server (Vite), you can also serve the production build from the backend and use HTTPS via nginx or ngrok.

If you want, I can: (a) add an npm script to run ngrok, (b) add an example nginx config, or (c) patch the frontend to be a PWA for Add-to-Home-Screen.
