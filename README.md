# Clockie m1 + Tab Focus Extender

A Manifest V3 Chrome extension and companion browser-based ZIP packager.

## Features

- **Minute-digit SVG toolbar icon:** Displays the tens digit (`0`–`5`) of the current minute as a crisp, recolourable vector icon with a live minute-and-digit hover tooltip.
- **Popup & options customization:** Live SVG preview, real-time colour picker, editable `#RRGGBB` / `#RGB` hex input, and Red/Blue/Green presets.
- **Open link in new tab and go:** Optional right-click link context menu item that opens clicked links immediately focused in an adjacent tab within the same window.
- **Align Gemini enter keys:** Optional toggle for `https://gemini.google.com/*` that makes plain `Enter` insert a newline and `Ctrl+Enter` (`Cmd+Enter` on macOS) send, matching Google AI Studio.
- **Versioned local deployment:** Companion downloader page packages `clockie-m1_v<version>.zip` (including `LICENSE`) and exports a versioned Bash deployment script (`scripts/deploy-clockie-m1.sh`).

## Installing Locally

1. Download `clockie-m1_v<version>.zip` from the downloader page.
2. Either unzip the archive manually or run the versioned deployment script:
   ```bash
   chmod +x deploy-clockie-m1_v1.000.sh
   ./deploy-clockie-m1_v1.000.sh
   ```
3. Open `chrome://extensions`, enable **Developer mode**, and click **Load unpacked** (or **Reload** on an existing install) pointing to the unpacked `clockie-m1` directory.

## Development & Tests

```bash
npm run dev      # Start the downloader SPA on port 3000
npm run lint     # TypeScript type-check (tsc --noEmit)
npm run build    # Production Vite build
node --test tests/*.test.mjs && npx tsx --test tests/downloader.test.ts
```

## License

Copyright (C) 2026 David Ma

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License** as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version (`GPL-3.0-or-later`).

See the [`LICENSE`](LICENSE) file for the full license text.
