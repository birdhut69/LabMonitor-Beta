coturn (TURN server) - quick guide for lab testing
------------------------------------------------

This folder contains a small example config to run coturn for WebRTC relay in NATed lab networks.

1) Install (Ubuntu/Debian):

   sudo apt update
   sudo apt install coturn

2) Copy the example config and edit values:

   sudo cp deploy/coturn/turnserver.conf.example /etc/turnserver.conf
   # Edit /etc/turnserver.conf: set `static-auth-secret` and `external-ip`/`relay-ip` if needed.

3) Quick test credentials (static user):

   # You can add a simple static user to /etc/turnserver.conf for quick testing:
   # user=testuser:testpass

   # OR (recommended for production) use long-term credentials with `use-auth-secret`:
   # Generate a strong secret and set `static-auth-secret` in the config.

4) Open firewall ports (example):

   # STUN/TURN ports
   sudo ufw allow 3478/tcp
   sudo ufw allow 3478/udp
   sudo ufw allow 5349/tcp   # TLS

   # Relay UDP range used by coturn (match min-port/max-port)
   sudo ufw allow 10000:20000/udp

5) Start coturn as a service:

   sudo systemctl enable coturn
   sudo systemctl start coturn

6) Update `backend/.env` with TURN credentials (example):

   TURN_URL=turn:your.turn.domain:3478
   TURN_USERNAME=testuser
   TURN_PASSWORD=testpass

Notes:
- For production use `use-auth-secret` + time-limited credentials or integrate with your user DB.
- Ensure `external-ip` and relay ports are correct and open on the lab firewall/router.
