# Presupuesto (budget.dirgo.cloud)

Personal budget app: static HTML/CSS/JS served by GitHub Pages from `main`
at https://budget.dirgo.cloud. Firebase Auth (Google sign-in) and Firestore,
loaded from the CDN; no build step. Part of https://dirgo.cloud.

- `index.html`, `css/`, `js/`, `img/`: the app.
- `js/firebase-config.js`: the public Firebase web config (no secrets).
- `firebase/`: dev only. Firestore rules, their tests, and emulator-only
  scripts. Not used by the site.

## Run locally (Firebase Emulator Suite, demo project)

    cd firebase && firebase emulators:start      # terminal 1
    python3 -m http.server 8000 --bind 127.0.0.1 # terminal 2, repo root

Open http://127.0.0.1:8000/. On localhost the app always uses the emulators.

## Tests

    cd firebase && npm ci && npm test

Moved from the dirgocloud repo (dirgo.cloud/budget/), where its earlier
history remains.
