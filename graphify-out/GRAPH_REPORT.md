# Graph Report - uos-desktop-app  (2026-12-03)

## Corpus Check
- Corpus is ~28,196 words - fits in a single context window. You may not need a graph.

## Summary
- 601 nodes · 1007 edges · 42 communities (30 shown, 12 thin omitted)
- Extraction: 94% EXTRACTED · 6% INFERRED · 0% AMBIGUOUS · INFERRED: 59 edges (avg confidence: 0.87)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- Chat Renderer & Voice UI
- Background Review & Core Tests
- AI Coordinator & Tool Routing
- Electron Main Process & IPC
- Browser Jobs Bridge
- Utopia Root Package Config
- Platform Architecture & Docs
- Local Context Store
- In-App Updater & Downloads
- Task Journal & Effects
- Update Handoff & Installer Launch
- Release Packaging & NSIS Build
- Chrome Extension Manifest
- Managed Client & Gateway
- Cloudflare Device Service Worker
- Adaptive Visual Renderers
- Landing Page Interactions
- Install Reset & Service Build
- Local Electron Dev Watcher
- Device Access & Service Tests
- Dashboard Shell & Menu
- Library 3D Glass Icon Set
- Brand Identity & Meadow Visuals
- UI Badge SVGs & Paper Grain
- Browser Control Polling
- Desktop App Package Metadata
- Device Service Package Config
- Device Access Test Fixture
- DeviceAccess Registration Class
- Answer Presentation & Recovery
- Chrome Extension Tab Control
- Media Gallery & Poster Cache
- D1 Devices & Quotas Schema
- Updates UI Component
- Background Review & Context Concepts
- Extension Popup Status

## God Nodes (most connected - your core abstractions)
1. `ContextStore` - 24 edges
2. `runCoordinator()` - 18 edges
3. `answerChat()` - 16 edges
4. `TaskJournal` - 14 edges
5. `BrowserJobs` - 13 edges
6. `runDesktopAgent()` - 11 edges
7. `Updater` - 11 edges
8. `uiNode()` - 10 edges
9. `submitRequest()` - 10 edges
10. `renderWorkspace()` - 10 edges

## Surprising Connections (you probably didn't know these)
- `Utopia Device Service Worker Documentation` --semantically_similar_to--> `Cloudflare Device Service (utopia-device-service-staging)`  [INFERRED] [semantically similar]
  device-service/README.md → AGENTS.md
- `Utopia Public Landing Page (landing/index.html)` --implements--> `Cloudflare Landing Worker (utopia-landing)`  [INFERRED]
  utopia/src/landing/index.html → AGENTS.md
- `Utopia / UOS Repository Overview` --cites--> `Account-Free Device Access (0.10)`  [EXTRACTED]
  README.md → utopia/DEVICE-ACCESS.md
- `Food Library Icon (3D Frosted Glass Burger and Beverage Cup with Straw)` --semantically_similar_to--> `Utopia Library 3D Frosted Glassmorphic Icon Set (Blue-Green Translucent Glass on Cream)`  [INFERRED] [semantically similar]
  utopia/src/app/assets/library/food.png → utopia/src/app/assets/library/city.png
- `fixture()` --calls--> `ContextStore`  [EXTRACTED]
  utopia/tests/windows-foundation.test.cjs → utopia/src/app/context-store.cjs

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Desktop AI Request & Quota Enforcement Flow** — agents_desktop_app, utopia_device_access_account_free, agents_cloudflare_device_service, utopia_device_access_quotas, agents_d1_database, agents_nvidia_nemotron, agents_exa_search, agents_elevenlabs_voice [EXTRACTED 1.00]
- **Chrome Companion Tab Control & Document Action Flow** — utopia_src_app_chrome_extension_popup_ui, utopia_readme_chrome_bridge, utopia_desktop_control_browser_control, utopia_setup_read_me_google_docs [EXTRACTED 1.00]
- **Windows Installer Packaging, Update & Public Distribution Flow** — readme_release_pipeline, utopia_installer_readme_nsis_wizard, utopia_installer_readme_code_signing, utopia_updates_updater, agents_landing_worker, utopia_src_landing_index_page [EXTRACTED 1.00]

## Communities (42 total, 12 thin omitted)

### Community 0 - "Chat Renderer & Voice UI"
Cohesion: 0.08
Nodes (47): appendAnswer(), appendInline(), cleanSources(), clearPcmCapture(), createVoiceRecorder(), fadePreviousResults(), fileSize(), friendlyError() (+39 more)

### Community 1 - "Background Review & Core Tests"
Cohesion: 0.05
Nodes (29): BackgroundReview, crypto, presentationResult, env, input, assert, fixture(), test (+21 more)

### Community 2 - "AI Coordinator & Tool Routing"
Cohesion: 0.11
Nodes (37): collect(), DIRECT_READ_TOOLS, knownAccessReply(), mergeEvidence(), recoveredDirectoryView(), requestedEffects(), ROLES, runCoordinator() (+29 more)

### Community 3 - "Electron Main Process & IPC"
Cohesion: 0.07
Nodes (31): safeWebURL(), {app,BrowserWindow,ipcMain,shell,dialog,safeStorage,systemPreferences,Notification,Tray,Menu,nativeImage,clipboard,session}, appCatalog, browserJobs, connection, createWindow(), crypto, decodeDocx() (+23 more)

### Community 4 - "Browser Jobs Bridge"
Cohesion: 0.07
Nodes (18): BrowserJobs, crypto, crypto, http, startBridge(), assert, test, assert (+10 more)

### Community 5 - "Utopia Root Package Config"
Cohesion: 0.07
Nodes (24): electron, jsdom, devDependencies, electron@^45.3.2, jsdom@^31.0.1, name, private, scripts (+16 more)

### Community 6 - "Platform Architecture & Docs"
Cohesion: 0.09
Nodes (30): Cloudflare Device Service (utopia-device-service-staging), Cloudflare D1 Database (utopia-staging), Utopia Electron Desktop App, ElevenLabs Voice Service, Exa Web Search, Cloudflare Landing Worker (utopia-landing), NVIDIA Nemotron API, Utopia / UOS Platform (+22 more)

### Community 7 - "Local Context Store"
Cohesion: 0.14
Nodes (9): BLOCKED, bounded(), ContextStore, crypto, excluded(), fs, inside(), path (+1 more)

### Community 8 - "In-App Updater & Downloads"
Cohesion: 0.12
Nodes (15): crypto, fs, newer(), path, Updater, versionParts(), assert, bytes (+7 more)

### Community 9 - "Task Journal & Effects"
Cohesion: 0.12
Nodes (10): crypto, EFFECTS, fingerprint(), fs, path, TaskJournal, env, fixture() (+2 more)

### Community 10 - "Update Handoff & Installer Launch"
Cohesion: 0.14
Nodes (10): fs, launchSetup(), path, {spawn}, assert, {EventEmitter}, fs, os (+2 more)

### Community 11 - "Release Packaging & NSIS Build"
Cohesion: 0.20
Nodes (9): assets, installer, release, root, exe, hash, nsis, sourceHash() (+1 more)

### Community 12 - "Chrome Extension Manifest"
Cohesion: 0.13
Nodes (14): action, default_popup, default_title, background, service_worker, description, host_permissions, manifest_version (+6 more)

### Community 13 - "Managed Client & Gateway"
Cohesion: 0.21
Nodes (8): createManagedClient(), ROUTES, cleanText(), fromMistralResponse(), toMistralRequest(), desktopGateway(), body, env

### Community 14 - "Cloudflare Device Service Worker"
Cohesion: 0.32
Nodes (12): fromMistralResponse(), text(), toMistralRequest(), boundedBody(), digest(), enc, fetch(), handle() (+4 more)

### Community 15 - "Adaptive Visual Renderers"
Cohesion: 0.33
Nodes (13): adaptiveShell(), renderChart(), draw(), renderDataTable(), renderDiagram(), select(), renderIconChoices(), renderProcess() (+5 more)

### Community 16 - "Landing Page Interactions"
Cohesion: 0.18
Nodes (12): clearAutoplay(), detailAnimations, finePointer, pauseAutoplay(), playControl, preview, reducedMotion, revealTargets (+4 more)

### Community 17 - "Install Reset & Service Build"
Cohesion: 0.18
Nodes (8): fs, path, resetForInstallation(), assert, fs, os, path, {test}

### Community 18 - "Local Electron Dev Watcher"
Cohesion: 0.21
Nodes (11): appRoot, electron, isRendererFile(), [major, minor, patch], rendererScripts, require, restartElectron(), root (+3 more)

### Community 20 - "Dashboard Shell & Menu"
Cohesion: 0.40
Nodes (6): agree(), call(), openSpace(), refresh(), render(), run()

### Community 21 - "Library 3D Glass Icon Set"
Cohesion: 0.42
Nodes (9): City Library Icon (3D Frosted Glass Skyscrapers with Blue-Green Accents), Document Library Icon (3D Frosted Glass Page with Curled Corner and Blue-Green Lines), Food Library Icon (3D Frosted Glass Burger and Beverage Cup with Straw), Utopia Library 3D Frosted Glassmorphic Icon Set (Blue-Green Translucent Glass on Cream), Ideas Library Icon (3D Frosted Glass Brain with Blue-Green Neural Pathways), Next Steps Library Icon (3D Frosted Glass Code Tag </> Symbol), Transport Library Icon (3D Frosted Glass Mini Bus with Blue Windshield and Green Wheels), Travel Library Icon (3D Frosted Glass Commercial Airplane with Green Engines) (+1 more)

### Community 22 - "Brand Identity & Meadow Visuals"
Cohesion: 0.39
Nodes (8): Boot Screen Background (Twilight Meadow and Luminous Rings), Wildflower Meadow Landscape Motif, Desktop Meadow Wallpaper (Sunny Rolling Hills and Wildflowers), Solarpunk and Nature-Infused Computing Aesthetic, Utopia App Icon (Forest Green Squircle with Brand Mark), Utopia Visual Brand Identity (Organic Green-White Open Loop), Utopia Brand Mark (Translucent Lime-Green and White Ribbon Loop), Landing Hero Image (Retro Workstation Surrounded by Lush Foliage)

### Community 23 - "UI Badge SVGs & Paper Grain"
Cohesion: 0.25
Nodes (8): Compass Icon SVG (icon-compass.svg), Utopia 128x128 Blue Badge Icon Visual System, Cursor Icon SVG (icon-cursor.svg), Note Checklist Icon SVG (icon-note.svg), Spark Star Icon SVG (icon-spark.svg), Ticket Stub Icon SVG (icon-ticket.svg), Paper Grain Texture SVG (paper-grain.svg), Procedural SVG Fractal Noise Paper Grain Pattern

### Community 24 - "Browser Control Polling"
Cohesion: 0.61
Nodes (7): activeJob(), bridgeRequest(), browserAllowed(), createGoogleDoc(), pause(), pollBrowserTasks(), startControlPolling()

### Community 25 - "Desktop App Package Metadata"
Cohesion: 0.25
Nodes (7): author, description, license, main, name, productName, version

### Community 26 - "Device Service Package Config"
Cohesion: 0.29
Nodes (6): name, private, scripts, build, type, version

### Community 27 - "Device Access Test Fixture"
Cohesion: 0.29
Nodes (5): assert, fs, os, path, test

### Community 29 - "Answer Presentation & Recovery"
Cohesion: 0.47
Nodes (3): decode(), parse(), recoverTrips()

### Community 30 - "Chrome Extension Tab Control"
Cohesion: 0.80
Nodes (4): controlledTab(), controlledTabs(), controlTabJob(), inspectControlledPage()

### Community 31 - "Media Gallery & Poster Cache"
Cohesion: 0.67
Nodes (3): movieArtwork(), posterCache, renderGallery()

## Knowledge Gaps
- **17 isolated node(s):** `NVIDIA Nemotron API`, `ElevenLabs Voice Service`, `Desktop Build & Release Pipeline`, `Guarded Local File Tools`, `Local Device Context Index` (+12 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 280 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **12 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `ContextStore` connect `Local Context Store` to `Electron Main Process & IPC`, `Dashboard Shell & Menu`, `Browser Jobs Bridge`?**
  _High betweenness centrality (0.060) - this node is a cross-community bridge._
- **What connects `NVIDIA Nemotron API`, `ElevenLabs Voice Service`, `Desktop Build & Release Pipeline` to the rest of the system?**
  _17 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Chat Renderer & Voice UI` be split into smaller, more focused modules?**
  _Cohesion score 0.08244897959183674 - nodes in this community are weakly interconnected._
- **Why does `electron` connect `Utopia Root Package Config` to `Local Electron Dev Watcher`, `Electron Main Process & IPC`?**
  _High betweenness centrality (0.024) - this node is a cross-community bridge._
- **Should `Background Review & Core Tests` be split into smaller, more focused modules?**
  _Cohesion score 0.04875886524822695 - nodes in this community are weakly interconnected._
- **Why does `TaskJournal` connect `Task Journal & Effects` to `Electron Main Process & IPC`?**
  _High betweenness centrality (0.023) - this node is a cross-community bridge._
- **Should `AI Coordinator & Tool Routing` be split into smaller, more focused modules?**
  _Cohesion score 0.10628019323671498 - nodes in this community are weakly interconnected._