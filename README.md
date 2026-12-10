# Islanders Recap

A one-page recap of the latest finished New York Islanders game: score, goals and assists, goaltender stats, anything noteworthy (fights, majors, ejections, hat tricks, shutouts), and the condensed game or 5-minute recap, from the Islanders broadcast when one exists.

- `scripts/build.mjs` reads the NHL's public feed and writes `recap.json`.
- `index.html` shows `recap.json`.
- `.github/workflows/update.yml` runs the script every 30 minutes and publishes both files to GitHub Pages.

Data and video from NHL.com. Not affiliated with the NHL or the New York Islanders.
