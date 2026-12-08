# Puzzle Play

Installable jigsaw puzzle web app (PWA) for phones and tablets. Plain HTML/JS, no build step.

- Run locally: `cd puzzle && python3 -m http.server` then open http://localhost:8000
- Install: open the hosted URL (must be HTTPS) → Android/Chrome: **Install** button; iPhone/iPad Safari: **Share → Add to Home Screen**.
- Add your own pictures in the app with **Add your picture** (saved on that device only).

## Add a built-in picture
1. Put `name.jpg` (~2048px wide) and `name-thumb.jpg` (~640px wide) in `images/`.
2. Add a line in `js/catalog.js`.
3. Add both files to `SHELL` in `sw.js` and bump `VERSION` so installed devices update.
