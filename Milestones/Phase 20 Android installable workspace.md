# Phase 20 — Android installable workspace

## Delivered

The Jarvis web workspace now includes an Android-installable progressive web app (PWA) manifest, original home-screen icons and a service worker for the built app shell. The existing Malayalam language choice requests `ml-IN` from the browser's speech recognition engine. Recognition and spoken replies depend on browser and device support.

The app needs a live Jarvis API for chat and tools. The offline shell can open after installation, but it cannot answer messages offline. Browser speech recognition may also require a connection.

## Install on Android

1. Open the deployed HTTPS Jarvis web address in Chrome on Android.
2. Use Chrome's menu and choose **Install app** or **Add to Home screen** when available.
3. Open Jarvis, choose Malayalam, and tap the microphone. Allow microphone access when prompted.

This is an installable web app. No APK was produced. The current localhost address refers to the phone when opened on the phone and does not reach the PC.

## Firebase and ownership

Use a Google Cloud/Firebase project you own or have permission to use. Firebase Hosting can serve the built frontend. Firebase Hosting can route API requests to a Cloud Run service. The current Express API and its existing Postgres database can be retained as a starting point.

A cloud deployment still needs work. The current app stores some data on the local filesystem, which must move to durable storage for cloud hosting. Telegram polling and reminder delivery need a suitable background execution design. Desktop browser and terminal features depend on the machine running them. They do not automatically move onto an Android phone or a cloud host.

Cloud Run background CPU and minimum instances can incur charges. Firebase App Hosting requires Blaze billing. No cloud project was created or deployed in this phase.

Official references

- https://firebase.google.com/docs/hosting/cloud-run
- https://firebase.google.com/docs/app-hosting/costs
- https://docs.cloud.google.com/run/docs/configuring/billing-settings
- https://docs.cloud.google.com/run/docs/overview/what-is-cloud-run

## Verification

The web typecheck, five web tests, production build, service worker syntax, manifest and icon presence checks passed. Installation and Malayalam recognition on a physical Android phone remain unverified.
