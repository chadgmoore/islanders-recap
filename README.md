# Islanders Recap

A one-page recap of the latest finished New York Islanders game: score, goals and assists, goaltender stats, anything noteworthy (fights, majors, ejections, hat tricks, shutouts), and the condensed game or 5-minute recap, from the Islanders broadcast when one exists.

- `scripts/build.mjs` reads the NHL's public feed and writes `recap.json`.
- `index.html` shows `recap.json`.
- `.github/workflows/update.yml` runs the script and publishes both files to GitHub Pages.
- `scheduler/worker.js` is a Cloudflare Worker (cron every 15 minutes) that starts the workflow only when needed: daily at 6 AM Eastern for standings, and on game days from an hour after puck drop until the game is final and its video is posted (giving up 8 hours after puck drop).

Data and video from NHL.com. Not affiliated with the NHL or the New York Islanders.
