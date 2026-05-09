# DroneListen

Synchronized multi-device microphone capture for acoustic surveillance.
A Next.js app that runs locally on a Mac and turns any nearby phones, tablets, and laptops into a temporary microphone array. After a recording, the host runs an adaptive frequency search on each device's audio and reports the band where harmonic (drone-like) content is strongest.

> **Heuristic, not a verified classifier.** The "find the drone's motor" routine is a signal-processing tell (peak-to-average power + spectral flatness over a recursively narrowed band). It is *not* a trained drone-vs-noise model. Treat the score as a hint.

## Requirements

- macOS (the cert script uses `ipconfig getifaddr`)
- Node 20+ and npm
- A LAN where the Mac and the joining devices can see each other (typical home Wi-Fi)

## First-time setup

```bash
npm install
npm run cert      # generate self-signed TLS cert with SAN for your LAN IP
```

The cert script writes `certs/cert.pem` and `certs/key.pem` and adds the Mac's primary LAN IP to the certificate's SAN list. Re-run `npm run cert` if your IP changes (e.g. you switched networks).

## Running

```bash
npm run dev       # development (auto-reload via tsx watch)
# or:
npm run build && npm start
```

When the server starts it prints both URLs:

```
DroneListen ready
  local:    https://localhost:3000
  network:  https://192.168.1.42:3000
```

Open the **network** URL on every device that should join the session.

### Trusting the self-signed cert

Because devices are connecting over HTTPS to a self-signed certificate, browsers will complain. Microphone access (`getUserMedia`) requires HTTPS, so this step is non-negotiable.

- **macOS Chrome / Safari (host):** when the warning page appears, click "Advanced" → "Proceed to 192.168.1.42 (unsafe)".
- **iOS Safari / Chrome:** open the URL, tap "Show Details" → "visit this website" → "Visit Website". You may be prompted for your passcode. After the first acceptance, mic permission can be granted as usual.
- **Android Chrome:** tap "Advanced" → "Proceed to 192.168.1.42 (unsafe)".
- **iOS, permanent trust (optional):** AirDrop or email `certs/cert.pem` to the device, install the profile under Settings → General → VPN & Device Management → Profiles, then enable full trust under Settings → General → About → Certificate Trust Settings. Required only if you don't want to re-accept on every boot of the dev server.

## How it works (user flow)

1. Host runs `npm run dev` on the Mac.
2. Each device opens the LAN URL.
3. The app probes the server: if no admin is currently connected, the device routes to `/admin`; otherwise it routes to `/listen`. The first device wins admin.
4. Each device taps "Enable Microphone" once and grants permission.
5. Admin sees every connected device with a live mic level meter and (during recording) a mini-spectrogram. The admin can rename devices inline.
6. Admin clicks **Start Recording**. The server broadcasts a `start` with a target wall-clock timestamp ~500 ms in the future; each device begins capturing at its local clock's matching moment. **Sync is approximate.**
7. Each device streams 100 ms PCM frames (Int16, 48 kHz mono) back to the host as binary WebSocket messages with a sequence number and capture timestamp.
8. Admin clicks **Stop**. The host writes one WAV file per device into `recordings/session_YYYYMMDD_HHMMSS/` and runs the adaptive frequency search on each.
9. Per-device bands and scores appear on the dashboard. Each device row gets a **Download WAV** button; the session as a whole gets **Download Session JSON**.

## Roles

- **Admin** — `/admin`. One per session. Controls Start/Stop, sees every device.
- **Listener** — `/listen`. Any number. Just shows mic level and recording status.

If the admin disconnects, the server holds the admin slot for a 30 s grace period (so a tab refresh keeps you in charge). After grace expires, the oldest connected listener is promoted and silently bumped to `/admin`. The admin token lives in `localStorage` on the admin device.

## Mesh mode — direction of arrival

With **3+ phones** placed around the listening area, DroneListen can estimate where the sound source is on a 2-D map.

### Setup

1. Open the admin page on the host Mac and connect every phone as a **listener**.
2. Place the phones around the area you want to monitor. **More spread is better** — you want big baselines between them. Avoid putting them all in a row; a triangle (or wider polygon) is ideal.
3. On the admin page, drag each pin on the **Mesh layout** canvas to where that phone actually is. Use the *scale* slider to set the visible area in meters (default 5 m, max 30 m). Pin positions are saved in the admin's browser, so reloads keep the layout.
4. Press **Start Recording**, capture for at least 2-3 seconds while the source is audible to all phones, then press **Stop**.

### Result

After Stop, the server runs the per-device frequency analysis **and**:

1. Cross-correlates each pair of WAV files with GCC-PHAT to recover the time-difference-of-arrival between every pair.
2. Solves for the source `(x, y)` by minimizing the residual against all pair TDOAs.
3. Pushes a `doa` message to the admin.

The map overlays a colored arrow from the layout center to the source dot, color-coded by confidence (red < 0.3, amber 0.3–0.6, green > 0.6). Beside it, a readout summarizes the bearing in compass terms ("ENE · 67°"), distance from the center, and the TDOA residual in milliseconds.

### Why your result might be off

- **Indoor reverb** broadens the correlation peaks. Outdoors typically gives much better results.
- **Source is too quiet on some phones.** If a device can't hear the drone, its TDOA pair is dropped (we cull anything with peak/baseline < 1.5).
- **Wrong pin positions.** A 1 m position error in a single phone shifts the result by roughly the same amount in the same direction. Measure carefully.
- **Source near the line through all phones.** Coplanar mics have a left/right ambiguity; spread them out so this doesn't happen.
- **Sub-2-second recordings.** The window for cross-correlation is ~3 s by default; shorter captures use whatever's available, which gives noisier peaks.

### Limits to be aware of

- We assume a stationary source within the analysis window. A moving drone will smear the result.
- Speed of sound is fixed at 343 m/s (dry air, ~20 °C). Big temperature/humidity excursions will skew distance.
- This is **2-D** localization. Elevation is not estimated.

## Adaptive frequency tuning

For each device's WAV, post-capture:

1. Search range starts at 100–8000 Hz.
2. Apply a Butterworth bandpass at the midpoint with bandwidth = half the range.
3. Compute Welch power spectrum on the filtered signal; restrict to the passband.
4. PAPR (peak / mean power, in dB) and spectral flatness (geometric mean / arithmetic mean) inside the band.
5. Score = clamp(`(paprDb − 5) / 25`, 0, 1) × (1 − flatness).
6. Recurse into whichever half scores higher; stop at depth 6 or band < 100 Hz.
7. Track the best band visited.

The dashboard reports `centerHz`, `bandwidthHz`, `paprDb`, `flatness`, and a 0..1 score, color-coded red < 0.3, amber 0.3–0.6, green > 0.6.

## Repo layout

```
server.ts                Custom HTTPS + WebSocket Next.js host
server/                  Session, recorder, ws hub, analysis, live-spectrum
lib/                     Shared protocol, audio capture, store, hooks
app/                     App Router pages and API routes
components/              UI: device card, level meter, spectrogram, badge
public/audio/            AudioWorklet processor (loaded as a static asset)
scripts/gen-cert.sh      Self-signed TLS generator with LAN IP SAN
recordings/              Per-session WAV output (gitignored at runtime)
```

## Caveats

- Time sync is best-effort wall-clock alignment, not NTP-grade. Expect tens of milliseconds of drift per device, more on iOS Safari that throttles background timers.
- Mic AGC, echo cancellation, and noise suppression are explicitly disabled to preserve the spectrum shape, which costs you some headroom in noisy rooms.
- AudioWorklet is required. Browsers without it see an "unsupported" message rather than a `MediaRecorder` fallback (audio container framing would defeat the synced-PCM design).
- Recordings are kept entirely in memory until Stop, then flushed to disk. Long sessions on many devices will use a lot of RAM; the design assumes seconds-to-a-few-minutes captures.
