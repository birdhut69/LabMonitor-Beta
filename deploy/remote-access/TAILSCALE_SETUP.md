# Tailscale Remote Access Setup for Lockstep.in

## Is Tailscale Free?

**YES — completely free** for personal/small team use:
- ✅ Up to **100 devices** (way more than you need)
- ✅ Up to **3 users** (you + 2 other admins if needed)
- ✅ **No credit card** required
- ✅ WireGuard encryption (military-grade)
- ✅ No cloud server needed — your lab PC IS the server

---

## Your Setup

```
COMPUTER LAB (College/Office Network)
├── Admin PC → runs backend (port 5001) + frontend (port 5173)
├── Student PC 1 → runs agent (connects to Admin PC on LAN)
├── Student PC 2 → runs agent
├── ... (all agents connect on LAN as before)
└── No changes needed for agents!

YOU (at home, coffee shop, phone, anywhere)
├── Install Tailscale on your device
├── Open browser → http://100.x.x.x:5173
└── Full dashboard access, secure, encrypted
```

**Key point:** Agents DON'T need Tailscale. Only:
1. The admin PC (server) needs Tailscale
2. YOUR remote device needs Tailscale

---

## Step 1: Create Tailscale Account (2 minutes)

1. Go to **https://tailscale.com**
2. Click **"Get Started"**
3. Sign in with **Google / Microsoft / GitHub** (any one)
4. Done — account created

---

## Step 2: Install Tailscale on Admin PC (the lab server)

### macOS (your current machine):
```bash
brew install --cask tailscale
```
Then open Tailscale from Applications and log in.

### Windows (if admin PC is Windows):
Download from: https://tailscale.com/download/windows
Install → Log in with same account.

### Linux (Ubuntu/Debian):
```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

After login, note your **Tailscale IP** (starts with `100.`):
```bash
tailscale ip -4
# Example output: 100.64.0.1
```

---

## Step 3: Install Tailscale on YOUR Remote Device

Install Tailscale on the device you want to access the dashboard FROM:

| Device | Install |
|--------|---------|
| **Mac** | `brew install --cask tailscale` or App Store |
| **Windows** | https://tailscale.com/download/windows |
| **iPhone** | App Store → search "Tailscale" |
| **Android** | Play Store → search "Tailscale" |
| **Linux** | `curl -fsSL https://tailscale.com/install.sh \| sh` |

**Log in with the SAME account** you used in Step 2.

---

## Step 4: Update Backend Config

On the Admin PC, update the `.env` to bind to all interfaces:

```bash
# In backend/.env, make sure HOST is set to:
HOST=0.0.0.0
```

This is already set in your config. ✅

---

## Step 5: Start Frontend on All Interfaces

When starting the frontend, bind to `0.0.0.0` so Tailscale can reach it:

```bash
cd frontend
npm run dev -- --host 0.0.0.0
```

Or for production (serving built files via backend), just start the backend.

---

## Step 6: Access from Anywhere!

From your remote device (phone, home laptop, etc.):

1. Make sure Tailscale is **connected** (toggle ON)
2. Open browser
3. Go to: **http://YOUR_TAILSCALE_IP:5173**

Example: `http://100.64.0.1:5173`

That's it. You're in. 🔒

---

## Security — Why Nobody Else Can Access It

| Attack Vector | Protection |
|---------------|------------|
| **Random hacker** | Can't reach you — ports aren't open to internet |
| **Port scanning** | Nothing to scan — Tailscale uses outbound-only connections |
| **Man-in-middle** | WireGuard encryption (same as military VPNs) |
| **Stolen URL** | Useless — only Tailscale-authenticated devices can connect |
| **Brute force login** | Can't even reach the login page without Tailscale |
| **DNS/IP leak** | Tailscale IPs (100.x.x.x) are private, not routable on internet |

### How is this "unhackable"?
- Your server has **ZERO open ports** on the public internet
- There is literally **nothing to attack** from outside
- Traffic is encrypted with **WireGuard** (peer-reviewed cryptography)
- Even if someone knows your Tailscale IP (`100.x.x.x`), they can't reach it unless they're on YOUR Tailscale network
- To join your network, they need YOUR Google/Microsoft account credentials + 2FA

---

## Optional: Lock It Down Even More

### Enable 2FA on your Tailscale account:
Go to https://login.tailscale.com/admin/settings → Enable MFA

### Restrict which devices can access the dashboard:
Go to https://login.tailscale.com/admin/acls and set:

```json
{
  "acls": [
    {
      "action": "accept",
      "src": ["autogroup:admin"],
      "dst": ["autogroup:self:*"]
    }
  ]
}
```

This means only admin-tagged devices can access anything.

### Enable HTTPS (automatic free certificates):
1. Go to https://login.tailscale.com/admin/dns
2. Enable **MagicDNS**
3. Enable **HTTPS Certificates**
4. Access via: `https://admin-pc.tailnet-name.ts.net:5173`

---

## Quick Reference

| What | Command / URL |
|------|--------------|
| Check Tailscale IP | `tailscale ip -4` |
| Check connection status | `tailscale status` |
| Dashboard (remote) | `http://TAILSCALE_IP:5173` |
| API (remote) | `http://TAILSCALE_IP:5001/api` |
| Admin console | https://login.tailscale.com/admin |
| Start backend | `cd backend && node index.js` |
| Start frontend (remote-accessible) | `cd frontend && npm run dev -- --host 0.0.0.0` |

---

## FAQ

**Q: Do student/agent PCs need Tailscale?**
A: NO. Agents connect to admin PC on the local LAN as before. Only the admin PC and your remote device need Tailscale.

**Q: Does it slow down the connection?**
A: Barely noticeable. Tailscale uses WireGuard which adds ~1ms latency. Direct peer-to-peer when possible.

**Q: What if lab PC restarts?**
A: Tailscale auto-starts on boot and reconnects. Set your backend to auto-start too (use PM2: `pm2 start ecosystem.config.js`).

**Q: Can I give access to another admin?**
A: Yes — have them create a Tailscale account, then invite them to your Tailnet at https://login.tailscale.com/admin/users

**Q: Does it work on mobile data / hotel WiFi / university WiFi?**
A: YES. Works on any internet connection, any network. That's the whole point.

**Q: Can the college/office IT dept block it?**
A: Very unlikely. Tailscale uses HTTPS (port 443) which is almost never blocked.
