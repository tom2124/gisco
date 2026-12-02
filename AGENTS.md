# Gisco Project Notes

## Project Overview
**Gisco** (Git-ops inspired Docker & Compose Manager) is a self-hosted web UI for managing Docker containers, Docker Compose stacks, images, networks, volumes, and templates. It consists of a Rust backend (Axum) and a React/TypeScript frontend (Vite).

## This file
This file (AGENTS.md) is to be used to keep track of project notes. It should be updated when significant changes are made.

## Architecture
- **Backend**: Rust (Axum web framework, Tokio async runtime)
- **Frontend**: React 19 + TypeScript + Vite
- **Docker Integration**: bollard crate (official Docker API client)
- **Compose Execution**: Spawns `docker compose` CLI subprocesses
- **Real-time**: WebSocket for terminal, logs, stats streaming

## Project Structure
```
gisco/
├── Cargo.toml                 # Workspace root (backend only)
├── README.md                  # Quickstart (GHCR compose files), config, security notes
├── .github/workflows/release.yml  # CI: tests + multi-arch GHCR publish on v* tags
├── Dockerfile                 # Multi-stage build (frontend + backend)
├── LICENSE                    # MIT
├── templates/                 # User-supplied stack templates (<name>.yml; only .gitkeep is tracked)
├── backend/
│   ├── Cargo.toml
│   └── src/
│       ├── main.rs            # Entry point, server setup
│       ├── config.rs          # Environment-based configuration
│       ├── docker/            # Docker API wrapper (bollard)
│       │   ├── client.rs      # DockerService - main API
│       │   ├── exec.rs        # Terminal exec handling
│       │   ├── stats.rs       # Container metrics calculation
│       │   └── mod.rs
│       ├── compose/           # Stack management
│       │   ├── manager.rs     # Stack CRUD, file I/O, ownership
│       │   ├── runner.rs      # docker compose CLI execution
│       │   └── mod.rs
│       ├── network_graph/     # Network topology visualization
│       │   ├── builder.rs     # Graph construction from Docker API
│       │   └── mod.rs
│       ├── routes/            # HTTP/WebSocket endpoints
│       │   ├── containers.rs
│       │   ├── images.rs
│       │   ├── networks.rs
│       │   ├── stacks.rs
│       │   ├── templates.rs
│       │   ├── volumes.rs
│       │   ├── system.rs
│       │   ├── ws_logs.rs
│       │   ├── ws_stats.rs
│       │   ├── ws_terminal.rs
│       │   └── mod.rs
│       └── templates/         # Template file management
│           ├── manager.rs
│           └── mod.rs
└── frontend/
    ├── package.json
    ├── vite.config.ts
    ├── index.html               # Favicon: public/logo.svg (Phoenician giml tile)
    ├── public/logo.svg          # Giml logo + favicon (vector path, not a font glyph)
    ├── scripts/gen-version.cjs  # Bakes git describe into src/generated/version.ts
    ├── src/
    │   ├── main.tsx
    │   ├── App.tsx              # Tab routing (hash routes), global refresh, terminal/logs modals
    │   ├── api/client.ts        # Fetch-based API client
    │   ├── types/index.ts       # TypeScript interfaces
    │   ├── generated/version.ts # Gitignored build version (APP_VERSION)
    │   ├── utils/
    │   │   ├── composeEnv.ts    # ${VAR} extraction, .env builder, interpolation, auto-vars
    │   │   ├── traefik.ts       # Pure Traefik label parser (routers/hosts/TLS)
    │   │   ├── sort.ts          # Shared state/name/size sorting + SortMode
    │   │   ├── stackColors.ts   # Deterministic per-stack colors
    │   ├── components/
    │   │   ├── CodeEditor.tsx           # CodeMirror 6 editor
    │   │   ├── NetworkContainerDetail.tsx # Supplement-only container detail
    │   │   ├── ContainerHostPorts.tsx    # Host port mappings
    │   │   ├── ContainerTraefik.tsx      # Traefik routing
    │   │   ├── ContainerTable.tsx        # Grouped/sorted container table + uptime column
    │   │   ├── Copyable.tsx              # Click-to-copy wrapper
    │   │   ├── SortSelect.tsx            # Sort mode dropdown
    │   │   ├── DeleteButton.tsx         # Standard two-step delete button
    │   │   ├── ComposeStackModal.tsx     # Shared stack create / template deploy dialog
    │   │   ├── Header.tsx               # Page header
    │   │   ├── NetworkDeleteButton.tsx   # DeleteButton wired to removeNetwork
    │   │   ├── NetworkList.tsx           # Network rows w/ expand, sort, delete
    │   │   └── Sidebar.tsx              # Nav + daemon status pill
    │   └── pages/
    │       ├── Dashboard.tsx      # Metric cards + scrollable managed-stacks list
    │       ├── Stacks.tsx         # Dense stack list + sort + create modal
    │       ├── StackDetail.tsx    # Tabs: compose | env | containers | logs
    │       ├── Templates.tsx      # Dense template list + deploy/edit/create modals
    │       ├── Containers.tsx     # Search + sort + grouped ContainerTable
    │       ├── Images.tsx         # Size-sorted table + pull modal
    │       ├── Networks.tsx       # Single-card network list + sort + create modal
    │       ├── Volumes.tsx        # Size-sorted table (sizes from system/df)
    │       ├── Settings.tsx       # Daemon/storage info + About
    │       ├── TerminalView.tsx   # xterm.js modal (Iosevka), dockable
    │       └── LogsView.tsx       # Log viewer modal
    └── dist/                    # Production build output (gitignored)
```

## Key Features
Stack/container/image/network/volume/template management with live topology, plus terminal, logs, and stats streaming. See README for the user-facing tour.

## Configuration (Environment Variables)
See README (config table) — `GISCO_PORT`, `GISCO_STACK_DIR`, `GISCO_TEMPLATE_DIR`, `GISCO_DEFAULT_UID/GID`, `GISCO_STATIC_DIR`, `DOCKER_HOST`.

## API Endpoints

### System
- `GET /api/system/status` - Docker connection status + system info
- `GET /api/system/ping` - Docker daemon ping

### Stacks
- `GET /api/stacks` - List all stacks with status
- `POST /api/stacks` - Create new stack
- `GET /api/stacks/:name` - Get stack details (compose, env, containers)
- `PUT /api/stacks/:name` - Update stack
- `DELETE /api/stacks/:name` - Delete stack (runs `compose down` first, then removes the volumes only it uses); `?volumes=false` keeps the volumes. Response lists `volumes_removed`
- `POST /api/stacks/:name/action` - Run compose action (up/down/restart/pull/stop/start)
- `GET /api/ws/stacks/:name/action-stream?action=...` - WebSocket for real-time action output

### Containers
- `GET /api/containers?all=true` - List containers
- `GET /api/containers/:id` - Inspect container
- `POST /api/containers/:id/:action` - Container action (start/stop/restart/pause/unpause)
- `DELETE /api/containers/:id?force=false` - Remove container
- `GET /api/containers/:id/metrics` - Single metrics snapshot
- `GET /api/ws/containers/:id/terminal?cmd=&interactive=&user=` - Interactive terminal WebSocket
- `GET /api/ws/containers/:id/logs?tail=150&timestamps=true` - Log streaming WebSocket
- `GET /api/ws/containers/:id/stats` - Metrics streaming WebSocket

### Images
- `GET /api/images` - List images
- `GET /api/images/:id` - Inspect image
- `POST /api/images/pull` - Pull image `{image, tag?}`
- `DELETE /api/images/:id?force=false` - Remove image

### Networks
- `GET /api/networks` - List networks
- `GET /api/networks/topology` - Network graph
- `GET /api/networks/:id` - Inspect network
- `POST /api/networks` - Create network `{name, driver?}`
- `DELETE /api/networks/:id` - Remove network

### Volumes
- `GET /api/volumes` - List volumes
- `DELETE /api/volumes/:name?force=false` - Remove volume

### Templates
- `GET /api/templates` - List templates
- `GET /api/templates/:id` - Get template content
- `POST /api/templates/:id` - Save template `{content}`
- `DELETE /api/templates/:id` - Delete template
- `POST /api/templates/:id/instantiate` - Create stack from template `{stack_name, env_content?, custom_uid?, custom_gid?}`

## Data Models

Naming is inconsistent by design (matches each source API):
- Docker daemon objects (`ContainerSummary`, `DockerNetwork`, `DockerVolume`, `ImageSummary`) use **PascalCase** (`Id`, `Names`, `State`, …)
- Gisco topology objects (`NetworkNode`, `ContainerNode`, `HostPortNode`, `NetworkLink`, `ContainerInterface`, `StackContainerInfo`) use **lowercase/snake_case** (`id`, `network_id`, `host_port`, …)
- `StackSummary`/`StackDetails` use **snake_case** (`compose_file`, `running_services`, …) plus `external: boolean` and `description?: string`
- `StackContainerInfo.created` is a `number`; `ContainerNode` has no `created` field, but carries `hostname?`, `domainname?`, `labels?`
- `TemplateSummary` carries `description?`; `DockerVolume` carries `UsageData?` (`{Size, RefCount}`, backfilled from `system/df`)

## Frontend Architecture

Compact desktop density throughout: 3/4/6px radii (pills only for badges/status dots), 220px sidebar, 8/12px table cells, 16px card padding. Form controls render dark via `color-scheme: dark`. Dense lists use zebra `.list-row`/`.list-row-alt` rows.

### Shared components
- `DeleteButton.tsx` - Standard two-step delete (white icon → red armed, second click confirms; disarms on blur/3s; `stopPropagation`s). Props: `title`, `confirmTitle?`, `onConfirm`, `disabled?`, `size?`, plus `label?`/`variant?` for a labelled button whose text becomes "Confirm" while armed. Every resource delete uses it except stacks — never `confirm()`
- `StackDeleteMenu.tsx` - Trash control for stacks that opens a menu with "Delete and remove volumes" and "Delete, keep volumes" (`onDelete(keepVolumes)`). Menu is a fixed-position portal so the stack list card's `overflow: hidden` cannot clip it; it flips above the button when it would run past the bottom of the viewport, and closes on outside click, Escape, scroll and resize
- `NetworkDeleteButton.tsx` - `DeleteButton` wired to `api.removeNetwork(id)` + `onDeleted` refresh. Renders nothing for system networks (`bridge`/`host`/`none`)
- `ContainerTable.tsx` - `ContainerSummary | StackContainerInfo` table. Stack-grouped headers (alpha, standalone last, externals badged) with deterministic hash→hue colors + row-edge markers; `sortMode` prop (default state-then-name); Uptime column; opt-in Networks column; generic expandable detail rows via `detailRenderer` prop
- `NetworkContainerDetail.tsx` + `ContainerHostPorts` / `ContainerTraefik` - Supplement-only expanded view
- `NetworkList.tsx` - Networks table with expandable rows
- `CodeEditor.tsx` - CodeMirror 6 (yaml / env via properties). Pastel-on-dark theme. Fixed `height` or `'auto'` grow (capped by `maxHeight`, default 75vh)
- `ComposeStackModal.tsx` - Shared stack-create / template-deploy dialog
- `Header.tsx` - Page title/subtitle + refresh button + action slot
- `Sidebar.tsx` - Tab nav + daemon status pill
- `ModuleMenu.tsx` - Dropdown for module operations (lucide icons + custom SVG icons)

### Pages
Routing is hash-based (`#/stacks`, `#/stacks/<name>`, …). Unknown hashes fall back to dashboard.

## Key Implementation Details

### StacksManager (backend/src/compose/manager.rs)
- Scans `{stack_dir}/*/` for compose files
- Correlates with Docker containers via `com.docker.compose.project` label
- `# desc:` top-level comments: `extract_description` (first match, shown in list/detail), `strip_description` (removed on template instantiate)
- Stack names validated (`^[a-z0-9][a-z0-9_-]*$`) on creation
- External stacks: projects on the daemon with no stack dir listed with `external: true`
- Preserves file permissions/ownership on updates
- Handles `.env` file alongside compose file
- Descriptions moved to `x-desc` extension field (wins over `# desc:` comment); `strip_description` removes both

### ComposeRunner (backend/src/compose/runner.rs)
- Spawns `docker compose -f <file> <action>` in stack directory
- `run_compose_project` runs `docker compose -p <project> <action>` for external stacks
- `project_action_allowed`: only down/restart/stop/start work without a compose file
- Streams stdout/stderr to WebSocket via mpsc channel
- Supports: up -d --remove-orphans, down, restart, pull, stop, start, up -d --build --remove-orphans

### DockerService (backend/src/docker/client.rs)
- Thin wrapper around bollard::Docker
- Handles unix://, tcp://, http:// socket connections
- `list_volumes` backfills `UsageData` from `GET /system/df`
- Bind mount resolution: maps container paths to host paths via mount table

### Error mapping (backend/src/routes/error.rs)
- `docker_error` passes daemon's own non-5xx codes through (404, 304, 409) instead of generic 500s

### NetworkGraphBuilder (backend/src/network_graph/builder.rs)
- Builds topology from `docker network ls` + `docker container ls --all`
- Hostname/domainname/aliases from concurrent per-container inspects
- Interfaces sorted ascending by IP (numeric octets)

### Terminal Handling (backend/src/docker/exec.rs)
- Creates Docker exec with TTY, optional `user` (empty = container default)
- No explicit shell → probe `command -v bash`, fall back to `sh`
- Supports JSON control messages: `{type: "resize", cols, rows}` and `{type: "input", data}`
- `run_command`: one-shot exec that runs to completion, captures stdout/stderr + exit code

### Module Framework (backend/src/modules.rs)
- A module recognises a kind of application by container metadata and offers operations
- Detection is metadata-only (no exec during detection)
- `Module` trait: `id`, `label`, `icon`, `needs_env`, `detect`, `actions`, `priority`, `parent_id`, `inherits_actions`
- **Submodules**: inherit parent actions (with override), replace parent when matched, selected by priority
- `detect_with`: checks base modules first; only evaluates submodules whose parent matched
- `resolve_actions`: merges parent actions with submodule overrides/additions
- Environment fetched only when a module asks (`needs_env()`)
- Action endpoint re-checks container matches module (400 if not)
- `IgnitionModule` registered as first module: detects via `IGNITION_INSTALL_LOCATION` env var
- Ignition submodules: `ignition-edge` (IGNITION_EDITION=edge), `ignition-maker` (maker), `ignition-cloud` (cloud)
- Submodules only check their unique condition; only evaluated when parent matches
- First action: `reset-password` → `"$IGNITION_INSTALL_LOCATION/gwcmd.sh" -p && "$IGNITION_INSTALL_LOCATION/gwcmd.sh" -r`
- Icons: custom SVGs in `frontend/public/` (ignition-standard, ignition-edge, ignition-maker, ignition-cloud), wired in `ModuleMenu.tsx`

### Theming System (Windows XP added)
- New `xp` theme: Luna blue glossy gradients, beveled chrome, Tahoma, light surfaces; registered in ThemeProvider, index.html, ThemePicker.

### Theming System
Visual style is defined in **one file**: `frontend/src/theme/tokens.css`. Nothing else writes down a colour, spacing step, radius or shadow. A theme is a data change, not a rewrite.

- Two layers: Primitive (colour ramps) and Semantic (everything a theme may change)
- `:root` is the default theme; dark override lists only 70 divergent tokens
- Adding a theme: append `[data-theme='<name>']` block, register in 3 places
- `npm test` runs `npm run theme:tokens` which fails on guard violations
- CodeMirror/xterm need literal colours via `resolve.ts` / `terminal.ts`; CodeMirror emits real CSS so `var()` works
- `normalizeColor` rewrites `rgb(56 189 248 / 0.3)` → `rgba(56, 189, 248, 0.3)` for xterm

### Known Issues / Warts
- Error handling is `alert()`-based in most places (stack save uses inline toast)
- `.table-container` uses `overflow: visible` (was `auto`) to prevent dropdown clipping

## Recent Changes

### Editor dock caret fix
- `DockableEditorModal` registers its render function in `useLayoutEffect` instead of `useEffect`. Passive registration left the dock one commit behind, so React restored each controlled input from stale props on every keystroke and moved the caret to the end. A layout effect keeps the stored tree current within the same commit.

### Editor and stack detail hotkeys
- Ctrl/Cmd+U and Ctrl/Cmd+D mirror the Up and Down buttons (tooltips say so), with Ctrl/Cmd+Shift+U/D accepted as the fallback for browsers that reserve the unshifted pair; `preventDefault` suppresses view-source/bookmark
- Active from the compose and env editors too (CodeMirror binds neither combination); ignored while an action is streaming, in plain input/textarea/select targets (the terminal's hidden textarea keeps Ctrl+U as kill-line), and for `up` on external projects, which have no compose file
- Ctrl/Cmd+S saves from the stack detail editors and from the new/edit template editors (guarded against a save already in flight); the Save buttons' tooltips say so

### Dock overlap fix
- Minimized terminal docks are ~70px and editor docks ~86px, but the stride was 56px; updated strides to 76px (terminals) and 92px (editors)
- `--terminal-dock-height` moved from `.app-container` to `document.documentElement` so editor docks (siblings of App) actually inherit it instead of defaulting to 0

### Button sizing
- Square action buttons (`.btn-icon`) reduced from 52px to 40px
- Module buttons use `.btn-icon-lg` (40px, 2px padding) keeping 36px icons, tighter fit in table rows
- Both variants explicitly square via width/height + border-box

### Module buttons / Module menu
- Module buttons moved to far-left column (68px) with 36px icons
- `ModuleMenu.tsx` maps custom SVG icons for ignition variants; dropdown opens leftward with module-name header

### Container table
- Metrics cell fixed at 230px, actions cell 260px, expand column 66px
- `table-layout: fixed` to prevent row height twitching from metrics updates
- Traefik-only column (renamed from Networks); network details via expand row
- StackDetail gains a Volumes tab listing stack-tagged volumes (reuses Volumes table styling)
- Container column shows name + service (below); image/id moved to tooltip
- Traefik detection: backend `/api/traefik` detects a Traefik container and fetches its routers; frontend resolves defaultRule-generated routes (falls back to label parsing)
- Networks page and expanded container details now also use Traefik API routes
- Improved matching for containers without explicit traefik labels (token-overlap fallback)
- Traefik API cached (backend 5s, frontend 10s) + prefetched on app load; tables retry fetch after 3s to pick up newly started containers

### Template descriptions
- Underscore-prefixed params (`${_VAR}`) are baked into the compose file at instantiation and removed from `.env`
- `x-stack-desc` is still promoted to `x-desc` on instantiation (stack description)
- `x-desc` with no underscore params and no `x-stack-desc` is treated as a template blurb and stripped
- Fixed stray body lines when stripping quoted multi-line extension fields

### Template YAML formatting
- Template instantiation emits flow style (`[...]`/`{...}`) for collections whose flow form is ≤ 50 chars; larger stay block
- Strings containing flow-special characters (e.g. `${VAR}`) are quoted to keep output valid YAML

### Stack deletion
- `compose down` before deletion is best-effort; a failed down (e.g. never-up stack) no longer blocks deletion
- Deletion also removes the stack's volumes: those its compose file declares (`external: true` excluded) plus those labelled with the stack's project. Names are resolved by `docker compose config --format json`, so `name:` overrides and `${VAR}` interpolation match the real volumes
- A volume is kept when another project labels it, when another stack's compose file declares it (that stack may be down), or when any container mounts it. The delete response lists what was removed in `volumes_removed`
- Stack list and `StackDetail` both open this menu from one trash button; the detail page navigates back to the list after either choice (`onRefresh` + `onBack`)

### Pull action
- `pull` now runs `down`, `pull`, then `up -d --remove-orphans` to avoid duplicate hash-prefixed containers

### Up (build) button
- `StackDetails.has_build` (backend parses compose YAML) gates the "Up (build)" button; hidden when no service defines `build`
