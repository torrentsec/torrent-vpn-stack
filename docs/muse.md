# Muse integration

Stack Setup can expose a small localhost API so a personal agent (Muse)
can answer "is my stack OK?" and run one-tap actions from chat, without
opening the app. It is **off by default**.

## Turn it on

Set a token (32 or more letters, digits or symbols without spaces; keep it secret) in the environment Stack
Setup starts with, then restart the app:

```sh
STACK_SETUP_MUSE_TOKEN=<long-random-token>   # required, enables the API
STACK_SETUP_MUSE_PORT=47831                  # optional, 1024-65535, this is the default
```

`openssl rand -hex 32` makes a good token. **Tokens of 16 to 31 characters worked
before and no longer do.** With a token or port it cannot use, the API stays off
and the app's log says why.

The API binds **127.0.0.1 only**. Every request needs
`Authorization: Bearer <token>`. Do not port-forward it; reach it over
an SSH tunnel if the agent runs on another machine. The address asked for must be
`127.0.0.1` or `localhost` with the same port, so tunnel to the same port number;
anything else gets 403. Ten wrong tokens in a minute stop all answers (429) for the
rest of it.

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
  `{"alex": {"hash": "<sha256>", "role": "admin"}, "guest": {"hash":
  "<sha256>", "role": "requester"}}`. Requesters can search, request, and
  see only their own requests; queue/indexers/now-playing/subtitles are
  admin-only (403 otherwise). An entry with another role, or a hash that is not
  64 hex characters, is left out and named in the container's log.
- **Daily limits.** A requester may add 10 titles in 24 hours
  (`MEDIA_GATEWAY_REQUESTER_DAILY_LIMIT`); admins have no limit unless
  `MEDIA_GATEWAY_ADMIN_DAILY_LIMIT` sets one. A restart does not reset it.
- **Disk space.** Films and TV are both refused (507) if the disk of their library
  folder would drop below `MEDIA_GATEWAY_MIN_FREE_GB` (20), or if its free space
  cannot be read. `MEDIA_GATEWAY_RESERVE_GB` (10) is set aside for six hours for
  each film or season just requested, so several at once cannot fill it. It is an
  estimate: a large release can take more.
- **One quality profile, by exact name.** See [below](#quality-profile).
- **Approval, if you want it.** With `MEDIA_GATEWAY_REQUIRE_APPROVAL=on`, what a
  requester asks for waits until an admin approves it.
- Requests are idempotent (checked by TMDB/TVDB id before writing, never
  blindly retried), rate-limited, cached, and audited to
  `config/media-gateway/data/requests.jsonl`, which moves to `requests.jsonl.1`
  at 1 MB. One app down returns a
  partial result with `degraded: [...]`, not a failure.
- qBittorrent is deliberately not exposed: Radarr/Sonarr queues already
  report download progress. Plex now-playing/refresh need `PLEX_TOKEN` in
  `.env`.

| Method | Path | Role |
|---|---|---|
| GET | `/v1/health` | any (requesters only see `{ok}`; admins see each app) |
| GET | `/v1/search?type=movie\|tv&q=` | any |
| POST | `/v1/requests` `{type, id, seasons?}` | any |
| GET | `/v1/requests` | any (own only unless admin) |
| GET | `/v1/approvals`, POST `/v1/approvals` `{key, approve}` | admin |
| GET | `/v1/queue`, `/v1/library/search?q=`, `/v1/now-playing` | admin |
| GET | `/v1/subtitles/missing`, POST `/v1/subtitles/search` | admin |
| GET | `/v1/indexers`, POST `/v1/library/refresh` | admin |

### Quality profile

Films and series are added with the profile named in `RADARR_PROFILE` and
`SONARR_PROFILE`. Both are `Ultra-HD` unless you change them in `.env`.

**Check this before the first request.** Adding a title starts a search at once,
and on a private tracker a wrong grab cannot simply be cancelled.

1. In Radarr and in Sonarr, open **Settings → Profiles** and note the name of the
   profile you want.
2. Put it in `.env` exactly as it is there, capitals and spaces included:
   `RADARR_PROFILE='Remux + WEB 1080p'`. The two apps can have different ones.
3. Run `docker compose up -d --remove-orphans`.

If the app has no profile with exactly that name, or two, the request is refused
(502) before anything is added, and it does not count towards the daily limit. The
container's log lists the names the app does have. Another profile is never picked
instead.

If the wrong release was grabbed anyway, follow
[these steps](seedbox.md#if-the-wrong-release-was-grabbed). **Do not remove it from
the download client.**

### Running it safely

- It is published on 127.0.0.1 whatever `BIND_ADDRESS` is, and speaks plain HTTP.
  Reach it from another machine over an SSH tunnel; never port-forward it.
- It runs as `PUID`:`PGID`, not root. **If you used it before,** its data folder
  may belong to root. Run
  `sudo chown -R "$(id -u):$(id -g)" config/media-gateway` once.
- The settings folders of Radarr, Sonarr, Prowlarr and Bazarr are mounted
  read-only, whole. Only the file with the API key is read, but the container
  could read the rest. Mounting single files would be narrower, but Docker makes
  a folder in place of a file that does not exist yet, which stops that app from
  starting.
- Its image is Node 26, a supported long-term version, pinned by digest like every
  other image. The container cannot change its own files, only
  `config/media-gateway/data`.
- `GET /healthz` answers `{"ok": true}` without a token, for the container's
  healthcheck. It says nothing about your apps.

Hardware stays separate: SMART in the health collector, UPS shutdown local
to the box, Wake-on-LAN from the router, AMT as break-glass for the owner
only — none of it exposed to the agent.
