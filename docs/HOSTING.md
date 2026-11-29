# Publishing the app on app.controlefab.org (Cloudflare Tunnel)

The app keeps running on your PC, and your data stays there. Cloudflare gives it an HTTPS address on your domain.
Menu names on Cloudflare's site may differ slightly from the ones below.

## Before you start

- In **Administration**, give every active account a long password (at least 12 characters is advisable).
  Passwords set earlier with 6 or 7 characters still work, so change them.
- Disable the accounts nobody uses.

## 1. Add the domain to Cloudflare

1. Create an account on cloudflare.com and choose **Add a domain** (the free plan).
2. Cloudflare lists your current DNS records. **Check that your e-mail records (MX, TXT) are all there**, or e-mail on
   this domain can stop working.
3. At **Spaceship** (where controlefab.org was bought): open the domain list, choose **controlefab.org**, and in
   **Nameservers** select **Custom nameservers**. Replace the existing ones with the two Cloudflare shows, then save.
   If **DNSSEC** is switched on for the domain, switch it off first.
4. Wait until Cloudflare marks the domain **Active** (from a few minutes to a day).

## 2. Protect the address first (Cloudflare Access)

Do this before the tunnel, so that the app is never open to everybody.

1. Open **Zero Trust › Access › Applications › Add an application › Self-hosted**.
2. Application address: `app.controlefab.org`.
3. Policy **Allow**, rule **Emails**: list the e-mail addresses of the people who may use the app.
4. Login method: **One-time PIN** (a code sent by e-mail).

## 3. Create the tunnel

1. Open **Zero Trust › Networks › Tunnels › Create a tunnel › Cloudflared**, and name it `controle-production`.
2. Choose **Windows**. Cloudflare shows how to install the connector and one command containing a secret token.
   Run it yourself in PowerShell **as administrator** on this PC. Never share the token.
   The connector installs as a Windows service and starts with the PC.
3. Add a **public hostname**: `app.controlefab.org`, type **HTTP**, URL `localhost:5173`.

## 4. Check

- From a phone on mobile data (Wi-Fi off), open `https://app.controlefab.org`.
- Cloudflare asks for your e-mail and a code, then the app asks for your login.
- The footer shows **en direct**; open Rapports and a photo.

## Keeping it available

- Windows **Settings › System › Power**: never sleep when plugged in.
- After a restart, check that the app answers: `pm2 list` should show `annotator` online; otherwise `pm2 resurrect`.
- Copy `Sauvegardes\auto` regularly to an external disk or a cloud drive.

## Stopping it

Delete the public hostname (or stop the `Cloudflared` Windows service). The app is local again.

## What the app does for internet use (v2.11.0)

- Session cookie sent over HTTPS only for visitors coming through the tunnel.
- Password guessing: 8 failures pause that visitor 5 minutes; 50 failures pause that account.
- The first administrator can only be created on the server PC itself, never through the tunnel.
- Visitors who are not signed in get no information about the database and cannot send large requests.
- New passwords need at least 8 characters.
- Do **not** forward port 5173 on your router: that would expose the app without encryption.
