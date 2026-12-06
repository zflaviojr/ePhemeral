# Changelog

All notable changes to **ePhemeral** are documented in this file, based on repository history.

## [Recent Updates]
- **Avatar & Optimistic UI** (`95c8e71`, `0226cf5`, `1349568`):
  - Fixed message avatar alignment and centering to match sidebar behavior.
  - Implemented optimistic UI for instant message rendering, reducing perceived lag.
  - Added message avatars in chat and increased user disconnection grace period to 2 minutes.
- **Mobile Stability & Geolocation** (`ae31a85`, `34032f2`, `5f4cb13`):
  - Fixed `EditProfile` mobile scrolling/layout and added connection grace period for users.
  - Fixed iOS viewport scroll jumping, adjusted chat input width/centering, and stabilized UI on mobile keyboards.
  - Refactored geolocation with cascade fallback (accuracy, cache, IP) and added Haversine spatial radius filtering.
- **UI Polish & Image Compression** (`f1cec99`, `0966a8a`, `684348a`, `3e0b86a`):
  - Repositioned "Create Room" modal close button to top-right (`Discovery.tsx`).
  - Added client-side canvas image compression (banners 800px, avatars 300px) in `EditProfile.tsx` to fix mobile `QuotaExceededError` on save.
  - Restored premium `ChatRoom` design with minimal mobile keyboard viewport recalibration on blur.
- **Design System Harmonization** (`336baa2`, `d94b815`, `c2a37d6`, `ee0c189`):
  - Harmonized `Settings.tsx` and `EditProfile.tsx` colors, button labels, and typography with `Discovery.tsx`.
  - Standardized `EditProfile` header (white background, rounded corners, matched width) and made camera icons always visible.
- **Layout & Mobile Responsiveness** (`563e10a`, `a4a648e`, `7ffacfb`):
  - Implemented `100dvh` full-screen mobile responsiveness, full-width chat footer, and height-limited sidebar.
  - Locked viewport scaling in `index.html`.
- **Real-Time Sync & State Fixes** (`11ce510`, `9bd8bf8`):
  - Synced `activeRoom` state on `update-rooms` socket events to refresh participant lists and redirect on room deletion.
  - Fixed explicit TypeScript types for room search.

## [v1.1] - Smart Scroll & Cleanup (`fe39117`)
- Added smart scroll behavior in `ChatRoom.tsx`.
- Implemented backend participant cleanup (`server.cjs` mapping `socket.id` to `userId`) and automatic pruning of empty temporary rooms.

## [v1.0] - Initial Release (`c003d8c`)
- Real-time messaging with Express + Socket.io (`server.cjs`) and React + Zustand frontend.
- Premium glassmorphic UI, room discovery, and smart scroll.
