# Muse integration

Stack Setup can expose a small localhost API so a personal agent (Muse)
can answer "is my stack OK?" and run one-tap actions from chat, without
opening the app. It is **off by default**.

## Turn it on

Set a token (16+ characters, keep it secret) in the environment Stack
Setup starts with, then restart the app:

```sh
STACK_SETUP_MUSE_TOKEN=<long-random-token>   # required, enables the API
STACK_SETUP_MUSE_PORT=47831                  # optional, this is the default
```

The API binds **127.0.0.1 only**. Every request needs
`Authorization: Bearer <token>`. Do not port-forward it; reach it over
your LAN/VPN/SSH tunnel if the agent runs on another machine.

## Endpoints

| Method | Path | What |
|---|---|---|
| GET | `/muse/v1/status` | Verdict, headline, per-service state, download counts, action list |
| GET | `/muse/v1/health-feed` | Compact summary for a health dashboard collector (`ok`, `needsAttention`, services up/total) |
| POST | `/muse/v1/actions/start-all` | Start everything |
| POST | `/muse/v1/actions/stop-all` | Stop everything |
| POST | `/muse/v1/actions/restart-all` | Restart everything |

Responses never contain settings, passwords, file paths or download
titles — only verdicts, service states and counts.

## One-tap chat actions

The status response lists `actions` with a ready-made chat `prompt`
("Check my media stack status", "Restart my media stack", …), so an
agent can render them as tappable options and call the matching endpoint
only after the user picks one. Mutating actions are flagged
`mutates: true`; confirm before calling them.

## Health dashboard feed

Poll `/muse/v1/health-feed` from your health collector and merge it with
host metrics: `ok: false` plus `needsAttention` names is the whole
alert. Poll no faster than every minute; each call runs a status check.

## Media gateway (app-level requests)

The GUI API above answers "is the stack OK?". For "get me this film" the
agent talks to the **media gateway**: a small headless container
(`media-gateway/`, profile `media-gateway`, 127.0.0.1:8770) that holds the
Radarr/Sonarr/Prowlarr/Bazarr keys itself and exposes a narrow, sanitised
API. It runs whether or not the GUI is open, and the GUI can still restart
Docker when the gateway is down. App keys are full admin, so the limits are
enforced in gateway code, not in agent prompts:

- **No delete endpoint, no generic proxy, no upstream JSON passthrough.**
  Deletions stay in the app UIs.
- **Per-person tokens, hashes only** in `config/media-gateway/tokens.json`:
  `{"daniel": {"hash": "<sha256>", "role": "admin"}, "guest": {"hash":
  "<sha256>", "role": "requester"}}`. Requesters can search, request, and
  see only their own requests; queue/indexers/now-playing/subtitles are
  admin-only (403 otherwise).
- Requests are idempotent (checked by TMDB/TVDB id before writing, never
  blindly retried), disk-guarded, rate-limited, cached, and audited to
  `config/media-gateway/data/requests.jsonl`. One app down returns a
  partial result with `degraded: [...]`, not a failure.
- qBittorrent is deliberately not exposed: Radarr/Sonarr queues already
  report download progress. Plex now-playing/refresh need `PLEX_TOKEN`.

| Method | Path | Role |
|---|---|---|
| GET | `/v1/health` | any |
| GET | `/v1/search?type=movie\|tv&q=` | any |
| POST | `/v1/requests` `{type, id, seasons?}` | any |
| GET | `/v1/requests` | any (own only unless admin) |
| GET | `/v1/queue`, `/v1/library/search?q=`, `/v1/now-playing` | admin |
| GET | `/v1/subtitles/missing`, POST `/v1/subtitles/search` | admin |
| GET | `/v1/indexers`, POST `/v1/library/refresh` | admin |

Reach it from another machine over SSH/VPN only; never port-forward it.
Hardware stays separate: SMART in the health collector, UPS shutdown local
to the box, Wake-on-LAN from the router, AMT as break-glass for the owner
only — none of it exposed to the agent.
