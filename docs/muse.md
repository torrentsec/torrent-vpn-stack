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
