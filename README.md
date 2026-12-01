# Safe Journey

Set a timer before a journey. If you don't tap **I'M SAFE** in time (plus a 30-second "Are you okay?" grace window), your emergency contact gets an SMS with your last location and a live tracking link.

## Run it
```bash
npm install
cp .env.example .env      # add your Twilio keys (optional: without them SMS is printed to the console)
npm start                 # http://localhost:3001
```

## Demo on your phone
Geolocation needs HTTPS (localhost is exempt). Run `ngrok http 3001`, open the ngrok URL on your phone, and set `BASE_URL` in `.env` to that URL so the SMS tracking link works.

## Twilio trial checklist
- Verify the contact's number in the Twilio console (trial accounts only text verified numbers).
- Use the **10 sec demo** chip to show the SMS firing live.

## How it works
- `server.js`: Express API. Timers are stored as deadlines in `data.json`; a 2-second checker sends overdue alerts, so restarts and free-tier sleeps don't lose timers (the instance must be awake at the deadline: use ngrok/laptop for demos).
- `public/index.html`: the traveller's screen (countdown, I'M SAFE, extend 10 min, live location via `watchPosition`).
- `public/track.html`: the contact's live page at `/track/<id>` (never exposes phone numbers).
