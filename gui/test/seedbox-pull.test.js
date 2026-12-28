'use strict';

// Tests for scripts/seedbox-pull.sh. rclone is replaced by a small script that
// serves files from a local folder, so no Docker, network or rclone is needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { REPO_ROOT, tempDir } = require('./helpers');

const SCRIPT = path.join(REPO_ROOT, 'scripts/seedbox-pull.sh');
// The script only ever runs in a Linux container.
const options = { skip: process.platform === 'win32' };
const DAY = 86400;

const FAKE_RCLONE = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE/calls"
command="$1"
for last in "$@"; do before="$source"; source="$last"; done
case "$command" in
  obscure) printf 'obscured-%s' "$2" ;;
  lsf) cat "$FAKE/listing"; exit "\${FAKE_LSF_EXIT:-0}" ;;
  copyto)
    case "$before" in
      seedboxhttp:*)
        if [ -n "\${FAKE_HTTP_EXIT:-}" ]; then printf x > "$last"; exit 1; fi
        from="$FAKE/remote/\${before#seedboxhttp:}" ;;
      *) from="\${before#seedbox:}"; from="$FAKE/remote/\${from#*done/}" ;;
    esac
    case "$from" in *broken*) printf x > "$last"; exit 1 ;; esac
    if [ -n "\${FAKE_SLEEP:-}" ]; then
      printf 'start %s %s\n' "$before" "$(date +%s)" >> "$FAKE/timing"
      sleep "$FAKE_SLEEP"
      printf 'end %s %s\n' "$before" "$(date +%s)" >> "$FAKE/timing"
    fi
    cp "$from" "$last" ;;
  deletefile) rm "$FAKE/remote/\${last#seedbox:done/}" ;;
esac
`;

// Stands in for the seedbox's qBittorrent: answers from files and notes calls.
const FAKE_WGET = `#!/bin/sh
output=""; form=""; cookie=""
while [ $# -gt 1 ]; do
  case "$1" in
    -O) output="$2"; shift ;;
    -T) shift ;;
    --header) case "$2" in Cookie:*) cookie="$2" ;; esac; shift ;;
    --post-data) form="$2"; shift ;;
  esac
  shift
done
printf '%s %s\\n' "\${1#https://seedbox.example.com/qbt}" "$form" >> "$FAKE/api"
[ "$output" = - ] || exec > "$output"
case "$1" in
  */auth/login)
    [ -z "\${FAKE_LOGIN_FAILS:-}" ] || { printf 'Fails.'; exit 0; }
    printf '  HTTP/1.1 200 OK\\r\\n  Set-Cookie: SID=session-cookie; HttpOnly; path=/\\r\\n' >&2
    printf 'Ok.'; exit 0 ;;
esac
[ "$cookie" = 'Cookie: SID=session-cookie' ] || exit 1
case "$1" in
  */torrents/info) cat "$FAKE/torrents.json" ;;
  */torrents/files*) cat "$FAKE/files-\${1#*hash=}.json" ;;
  */torrents/delete) exit "\${FAKE_DELETE_EXIT:-0}" ;;
  *) exit 1 ;;
esac
`;

function setUp(t) {
  const root = tempDir(t);
  const at = (...parts) => path.join(root, ...parts);
  for (const dir of ['bin', 'state', 'data', 'remote']) fs.mkdirSync(at(dir));
  fs.writeFileSync(at('bin/rclone'), FAKE_RCLONE, { mode: 0o755 });
  fs.writeFileSync(at('bin/wget'), FAKE_WGET, { mode: 0o755 });
  fs.writeFileSync(at('key'), 'PRIVATE-KEY-TEXT');
  fs.writeFileSync(at('state/known_hosts'), 'seedbox.example.com ssh-ed25519 dummy\n');

  const files = new Map();
  const saveListing = () => fs.writeFileSync(at('listing'), [...files].map(([name, { size, mtime }]) => `${size}\t${mtime}\t${name}\n`).join(''));
  saveListing();
  return {
    at,
    /** Put a file on the pretend seedbox. */
    remote(name, content, { mtime = 1000, size = content.length } = {}) {
      fs.mkdirSync(path.dirname(at('remote', name)), { recursive: true });
      fs.writeFileSync(at('remote', name), content);
      files.set(name, { size, mtime });
      saveListing();
    },
    /** Source the script and run some of its functions. */
    sh(code, env = {}) {
      const result = spawnSync('sh', ['-c', `. "$SCRIPT"; configure_rclone; ${code}`], {
        encoding: 'utf8',
        env: {
          PATH: `${at('bin')}${path.delimiter}${process.env.PATH}`,
          SCRIPT,
          FAKE: root,
          SEEDBOX_PULL_LIB: '1',
          SEEDBOX_STATE_DIR: at('state'),
          SEEDBOX_DATA_ROOT: at('data'),
          SEEDBOX_KEY_PATH: at('key'),
          SEEDBOX_HOST: 'seedbox.example.com',
          SEEDBOX_USER: 'dummy',
          SEEDBOX_REMOTE_DIR: 'done',
          ...env,
        },
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    },
    status: () => Object.fromEntries(fs.readFileSync(at('state/status'), 'utf8').trim().split('\n').map((line) => {
      const i = line.indexOf('=');
      return [line.slice(0, i), line.slice(i + 1)];
    })),
    ledger: () => fs.readFileSync(at('state/ledger.tsv'), 'utf8'),
    calls: () => (fs.existsSync(at('calls')) ? fs.readFileSync(at('calls'), 'utf8') : ''),
    /** Put torrents in the pretend qBittorrent, as {hash, files, ...}. */
    torrents(list) {
      fs.writeFileSync(at('torrents.json'), JSON.stringify(list.map(({ files: names, ...torrent }) => {
        if (names) {
          fs.writeFileSync(at(`files-${torrent.hash}.json`),
            JSON.stringify(names.map((name, index) => ({ availability: 1, index, is_seed: true, name, piece_range: [0, 9], priority: 1, progress: 1, size: 3 }))));
        }
        return torrent;
      })));
    },
    api: () => (fs.existsSync(at('api')) ? fs.readFileSync(at('api'), 'utf8') : ''),
    /** Hashes qBittorrent was asked to delete, files included. */
    deleted() {
      return [...this.api().matchAll(/^\/api\/v2\/torrents\/delete hashes=(\w+)&deleteFiles=true$/gm)].map((m) => m[1]);
    },
    pulled: (name) => fs.readFileSync(at('data', name), 'utf8'),
    has: (...parts) => fs.existsSync(at(...parts)),
  };
}

test('seedbox: unfinished files and unsafe names are left out', options, (t) => {
  const s = setUp(t);
  const listing = ['5\t10\ttv/a b.mkv', '5\t10\ttv/a.mkv.part', '5\t10\ta.!qB', '5\t10\ta.partial', '5\t10\t../up.mkv', '5\t10\ttv/../../up.mkv',
    '5\t10\t/root.mkv', '5\t10\ttab\tname.mkv', 'half a line', '5\t10\tpart.mkv', '5\t10\ta..b.mkv'];
  fs.writeFileSync(s.at('in'), `${listing.join('\n')}\n`);
  assert.equal(s.sh('usable_files < "$FAKE/in"'), '5\t10\ttv/a b.mkv\n5\t10\tpart.mkv\n5\t10\ta..b.mkv\n');
});

test('seedbox: a file in the ledger is skipped until its size or time changes', options, (t) => {
  const s = setUp(t);
  fs.writeFileSync(s.at('ledger'), 'same.mkv\t5\t10\nsize.mkv\t5\t10\ntime.mkv\t5\t10\n');
  fs.writeFileSync(s.at('in'), '5\t10\tsame.mkv\n6\t10\tsize.mkv\n5\t11\ttime.mkv\n5\t10\tnew.mkv\n');
  assert.equal(s.sh('new_files "$FAKE/ledger" "$FAKE/in"'), 'size.mkv\t6\t10\ntime.mkv\t5\t11\nnew.mkv\t5\t10\n');
  fs.writeFileSync(s.at('ledger'), '');
  assert.equal(s.sh('new_files "$FAKE/ledger" "$FAKE/in"').split('\n').length, 5, 'an empty ledger skips nothing');
});

test('seedbox: cleanup picks only old files that were pulled as they are now', options, (t) => {
  const s = setUp(t);
  const now = 100 * DAY;
  fs.writeFileSync(s.at('ledger'), `old.mkv\t5\t${DAY}\nrecent.mkv\t5\t${99 * DAY}\nchanged.mkv\t5\t${DAY}\n`);
  fs.writeFileSync(s.at('in'), `5\t${DAY}\told.mkv\n5\t${99 * DAY}\trecent.mkv\n6\t${DAY}\tchanged.mkv\n5\t${DAY}\tunpulled.mkv\n`);
  assert.equal(s.sh(`cleanup_files "$FAKE/ledger" "$FAKE/in" 30 ${now}`), `old.mkv\t5\t${DAY}\n`);
  assert.equal(s.sh(`cleanup_files "$FAKE/ledger" "$FAKE/in" 0 ${now}`), '');
});

test('seedbox: files are pulled once, even after the local copy is deleted', options, (t) => {
  const s = setUp(t);
  const name = "tv/Show S01/ep 1 [x] 'q' $HOME.mkv";
  s.remote(name, 'one');
  s.remote('movies/film.mkv.!qB', 'half');
  s.sh('run_cycle');
  assert.equal(s.pulled(name), 'one');
  assert.equal(s.ledger(), `${name}\t3\t1000\n`);
  assert.ok(!s.has('data/movies'));
  assert.ok(s.has('remote', name), 'copied, not moved');
  const { last_run: lastRun, ...rest } = s.status();
  assert.match(lastRun, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.deepEqual(rest, { result: 'ok', files_pulled: '1', total_pulled: '1', parallel: '2', http_streams: '4', http_rate_bps: '', last_error: '' });

  fs.rmSync(s.at('data', name));
  s.sh('run_cycle');
  assert.ok(!s.has('data', name));

  s.remote(name, 'longer');
  s.sh('run_cycle');
  assert.equal(s.pulled(name), 'longer');
  assert.equal(s.status().total_pulled, '2');
});

test('seedbox: one failed or still-growing file does not block the rest', options, (t) => {
  const s = setUp(t);
  s.remote('tv/broken.mkv', 'aaa');
  s.remote('tv/growing.mkv', 'more than listed', { size: 4 });
  s.remote('tv/good.mkv', 'good');
  s.sh('run_cycle');
  assert.deepEqual(fs.readdirSync(s.at('data/tv')), ['good.mkv'], 'no partial files are left');
  assert.equal(s.ledger(), 'tv/good.mkv\t4\t1000\n');
  assert.equal(s.status().result, 'error');
  assert.match(s.status().last_error, /growing\.mkv/);
});

test('seedbox: remote files are deleted only when cleanup is on', options, (t) => {
  const s = setUp(t);
  s.remote('movies/old.mkv', 'old');
  s.remote('movies/broken.mkv', 'never pulled');
  for (const days of ['', '0', 'abc', '-1', '1.5']) s.sh('run_cycle', { SEEDBOX_REMOTE_CLEANUP_DAYS: days });
  assert.doesNotMatch(s.calls(), /deletefile/);
  s.sh('run_cycle', { SEEDBOX_REMOTE_CLEANUP_DAYS: '30', FAKE_LSF_EXIT: '1' });
  assert.doesNotMatch(s.calls(), /deletefile/, 'nothing is deleted after an incomplete listing');
  s.sh('run_cycle', { SEEDBOX_REMOTE_CLEANUP_DAYS: '30' });
  assert.deepEqual(fs.readdirSync(s.at('remote/movies')), ['broken.mkv']);
});

test('seedbox: nothing is contacted without known_hosts, and the key is never shown', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'a');
  for (const content of ['', '\n# seedbox.example.com:22 SSH-2.0\n']) {
    fs.writeFileSync(s.at('state/known_hosts'), content);
    const output = s.sh('run_cycle');
    assert.match(output, /ssh-keyscan -p 22 seedbox\.example\.com/);
    assert.doesNotMatch(output, /PRIVATE-KEY-TEXT/);
    assert.match(s.status().last_error, /known_hosts is missing or empty/);
  }
  assert.equal(s.calls(), '');
  assert.equal(s.sh('printf %s "$RCLONE_CONFIG_SEEDBOX_KNOWN_HOSTS_FILE"'), s.at('state/known_hosts'));
});

test('seedbox: the speed limit is passed on only when set', options, (t) => {
  const s = setUp(t);
  s.remote('a.mkv', 'a');
  s.sh('run_cycle');
  assert.doesNotMatch(s.calls(), /--bwlimit/);
  s.remote('b.mkv', 'b');
  s.sh('run_cycle', { SEEDBOX_BW_LIMIT: '08:00,512k 23:00,off' });
  assert.match(s.calls(), /--bwlimit 08:00,512k 23:00,off seedbox:done\/b\.mkv/);
});

test('seedbox: remote folder spellings', options, (t) => {
  const s = setUp(t);
  const address = (dir) => s.sh('remote_path; echo; remote_path a.mkv', { SEEDBOX_REMOTE_DIR: dir }).split('\n');
  assert.deepEqual(address('/downloads/done//'), ['seedbox:/downloads/done', 'seedbox:/downloads/done/a.mkv']);
  assert.deepEqual(address('~/done'), ['seedbox:done', 'seedbox:done/a.mkv']);
  assert.deepEqual(address('/'), ['seedbox:/', 'seedbox:/a.mkv']);
});

test('seedbox: the entry point has every optional service and no VPN', () => {
  const included = (file) => [...fs.readFileSync(path.join(REPO_ROOT, file), 'utf8').matchAll(/path: services\/([\w-]+)\.yaml/g)].map((m) => m[1]);
  const vpn = included('compose.yaml').filter((id) => !['gluetun', 'qbittorrent'].includes(id));
  assert.deepEqual(included('compose.seedbox.yaml'), ['seedbox-pull', ...vpn]);
});

test('seedbox-pull excludes .htaccess and does not set timestamps', () => {
  const script = fs.readFileSync(SCRIPT, 'utf8');
  assert.match(script, /--exclude "\.htaccess"/);
  assert.match(script, /copyto --no-update-modtime --no-update-dir-modtime --local-no-set-modtime/);
});

test('seedbox: segmented HTTPS copy is preferred, with SFTP fallback', options, (t) => {
  const s = setUp(t);
  const http = {
    SEEDBOX_HTTP_BASE: 'https://seedbox.example.com/dummy/downloads/',
    SEEDBOX_HTTP_USER: 'dummy',
    SEEDBOX_HTTP_PASSWORD: 'secret',
  };
  s.remote('tv/a.mkv', 'aaa');
  const out = s.sh('run_cycle; printf "headers=%s url=%s" "$RCLONE_CONFIG_SEEDBOXHTTP_HEADERS" "$RCLONE_CONFIG_SEEDBOXHTTP_URL"', http);
  assert.equal(s.pulled('tv/a.mkv'), 'aaa');
  assert.match(s.calls(), /copyto .*--multi-thread-streams 1 .*seedboxhttp:tv\/a\.mkv/, 'small files use one stream');
  assert.doesNotMatch(s.calls(), /copyto .*seedbox:done/);
  // http backend has no user/pass options: Basic auth header, base64 dummy:secret.
  assert.match(out, /headers=Authorization,Basic ZHVtbXk6c2VjcmV0 url=https:\/\/seedbox\.example\.com\/dummy\/downloads/);

  // HTTPS failure (wrong password, no ranges): SFTP takes over, file lands.
  s.remote('tv/b.mkv', 'bbb');
  s.remote('tv/c.mkv', 'ccc');
  const out2 = s.sh('run_cycle', { ...http, FAKE_HTTP_EXIT: '1', SEEDBOX_HTTP_STREAMS: '99' });
  assert.equal(s.pulled('tv/b.mkv'), 'bbb');
  assert.equal(s.pulled('tv/c.mkv'), 'ccc');
  assert.match(out2, /falling back to SFTP/);
  assert.match(s.calls(), /--multi-thread-streams 1 .*seedboxhttp:tv\/b\.mkv/, 'small files use one stream even with a high ceiling');
  assert.ok((s.calls().match(/seedboxhttp:/g) || []).length <= 3,
    'HTTPS failure is remembered for later cycles; parallel jobs already running may each try once');
  assert.equal(s.status().result, 'ok', 'fallback success is not reported as an error');
});

test('seedbox: partial HTTPS settings fall back to SFTP with a log line', options, (t) => {
  const s = setUp(t);
  s.remote('a.mkv', 'a');
  const out = s.sh('run_cycle', { SEEDBOX_HTTP_BASE: 'https://seedbox.example.com/dummy/downloads' });
  assert.equal(s.pulled('a.mkv'), 'a');
  assert.match(out, /HTTPS copy is off/);
  assert.doesNotMatch(s.calls(), /seedboxhttp:/);
});

test('seedbox: adaptive AIMD stream control', options, (t) => {
  const s = setUp(t);
  const next = (cur, prev, rate, result, ceiling) =>
    s.sh(`adaptive_next ${cur} ${prev} ${rate} ${result} ${ceiling}`).trim();
  assert.equal(next(4, 100, 120, 'ok', 16), '6', 'faster: +2');
  assert.equal(next(6, 100, 105, 'ok', 16), '6', 'within 10%: hold');
  assert.equal(next(6, 100, 80, 'ok', 16), '4', 'slower: -2');
  assert.equal(next(8, 100, 0, 'error', 16), '4', 'error: halve');
  assert.equal(next(2, 100, 0, 'error', 16), '2', 'floor is 2');
  assert.equal(next(15, 100, 200, 'ok', 16), '16', 'ceiling respected');
  assert.equal(next(4, 0, 500, 'ok', 16), '4', 'no previous sample: hold');
  // Fresh state starts at 4; remembered state is clamped to the ceiling.
  assert.equal(s.sh('adaptive_streams').trim(), '4');
  fs.writeFileSync(s.at('state/adaptive.tsv'), 'https\t99\t123\n');
  assert.equal(s.sh('adaptive_streams').trim(), '16');
  assert.equal(s.sh('adaptive_streams', { SEEDBOX_HTTP_STREAMS: '6' }).trim(), '6');
  // Recording a large fast sample steps up and persists.
  fs.writeFileSync(s.at('state/adaptive.tsv'), 'https\t4\t1000000\n');
  s.sh('adaptive_record 4 33554432 10 ok');
  assert.equal(fs.readFileSync(s.at('state/adaptive.tsv'), 'utf8'), 'https\t6\t3355443\n');
  // Small files are noise and never recorded.
  s.sh('adaptive_record 6 100 10 ok');
  assert.match(fs.readFileSync(s.at('state/adaptive.tsv'), 'utf8'), /^https\t6\t/);
});

test('seedbox: parallel copies, ledger integrity, caps and bandwidth split', options, (t) => {
  const s = setUp(t);
  for (const name of ['a.mkv', 'b.mkv', 'c.mkv', 'd.mkv']) s.remote(`tv/${name}`, name);
  const started = Date.now();
  s.sh('run_cycle', { FAKE_SLEEP: '2', SEEDBOX_PULL_PARALLEL: '2' });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 7000, `2-at-once beats sequential 8s (took ${elapsed}ms)`);
  const timing = fs.readFileSync(s.at('timing'), 'utf8').trim().split('\n');
  assert.equal(timing.filter((l) => l.startsWith('start')).length, 4);
  // Overlap: second start happens before first end.
  assert.ok(timing[1].startsWith('start'), timing.join(' | '));
  const ledger = s.ledger().trim().split('\n').sort();
  assert.deepEqual(ledger, ['tv/a.mkv\t5\t1000', 'tv/b.mkv\t5\t1000', 'tv/c.mkv\t5\t1000', 'tv/d.mkv\t5\t1000']);
  assert.equal(s.status().files_pulled, '4');
  assert.equal(s.status().parallel, '2');
  // Caps: parallel 99 -> 4 with HTTPS, 2 SFTP-only; invalid -> 2.
  const http = { SEEDBOX_HTTP_BASE: 'https://x/dummy/downloads', SEEDBOX_HTTP_USER: 'u', SEEDBOX_HTTP_PASSWORD: 'p' };
  assert.equal(s.sh('parallel_files', { ...http, SEEDBOX_PULL_PARALLEL: '99' }).trim(), '4');
  assert.equal(s.sh('parallel_files', { SEEDBOX_PULL_PARALLEL: '99' }).trim(), '2');
  assert.equal(s.sh('parallel_files', { SEEDBOX_PULL_PARALLEL: 'abc' }).trim(), '2');
  // Bandwidth split fairly; timetables pass through.
  assert.equal(s.sh('bw_per_job 2', { SEEDBOX_BW_LIMIT: '10M' }).trim(), String(10 * 1048576 / 2));
  assert.equal(s.sh('bw_per_job 4', { SEEDBOX_BW_LIMIT: '512k' }).trim(), String(512 * 1024 / 4));
  assert.equal(s.sh('bw_per_job 2', { SEEDBOX_BW_LIMIT: '08:00,512k 23:00,off' }).trim(), '08:00,512k 23:00,off');
  assert.equal(s.sh('bw_per_job 2').trim(), '');
});

// ── Torrent cleanup ───────────────────────────────────────────────────

const QBT = {
  SEEDBOX_REMOTE_DIR: '/home/me/done',
  SEEDBOX_QBT_URL: 'https://seedbox.example.com/qbt/',
  SEEDBOX_QBT_USERNAME: 'me',
  SEEDBOX_QBT_PASSWORD: 'p&ss w=rd%é',
};
const hash = (letter) => letter.repeat(40);
/** A torrent that may be deleted, unless `more` says otherwise. */
const torrent = (letter, more = {}) => ({
  amount_left: 0, category: 'tv', hash: hash(letter), name: `Torrent ${letter}`, progress: 1, ratio: 2,
  save_path: '/home/me/done/tv', seeding_time: 60, state: 'stoppedUP', tags: '', files: [`${letter}.mkv`], ...more,
});

test('seedbox: which torrents have seeded enough', options, (t) => {
  const s = setUp(t);
  const reason = ({ state = 'stoppedUP', progress = 1, ratio = 0, seconds = 0, limits = '1.5 3.5' }) =>
    s.sh(`cleanup_reason ${state} ${progress} ${ratio} ${seconds} ${limits}`);
  assert.match(reason({ ratio: 1.5 }), /^ratio 1\.50 reached the limit of 1\.5$/);
  assert.match(reason({ seconds: 3.5 * DAY }), /^seeding time 3\.5 days reached the limit of 3\.5$/);
  assert.equal(reason({ ratio: 1.4999, seconds: 3.5 * DAY - 1 }), '', 'below both');
  assert.equal(reason({ ratio: -1 }), '');
  for (const state of ['stoppedUP', 'pausedUP', 'stoppedDL', 'pausedDL']) assert.notEqual(reason({ state, ratio: 2 }), '', state);
  for (const state of ['uploading', 'stalledUP', 'forcedUP', 'queuedUP', 'checkingUP', 'missingFiles', 'error', 'moving', 'downloading', 'xstoppedUP']) {
    assert.equal(reason({ state, ratio: 9, seconds: 99 * DAY }), '', state);
  }
  assert.equal(reason({ progress: 0.9999, ratio: 9, seconds: 99 * DAY }), '', 'incomplete');
  assert.notEqual(reason({ seconds: 285120, limits: '9 3.3' }), '', 'rounding does not keep a torrent for ever');
});

test('seedbox: unusable cleanup limits fall back to the defaults', options, (t) => {
  const s = setUp(t);
  for (const bad of ['', '0', '0.0', '-1', 'abc', '1.2.3', '.', '1e3', '1 2']) assert.equal(s.sh(`cleanup_limit '${bad}' 1.5`), '1.5', bad);
  for (const good of ['2', '0.5', '.5', '10.25']) assert.equal(s.sh(`cleanup_limit '${good}' 1.5`), good);
});

test('seedbox: a torrent folder is matched to the ledger', options, (t) => {
  const s = setUp(t);
  const prefix = (dir, save) => s.sh(`if p="$(ledger_prefix '${save}')"; then printf 'in:%s' "$p"; else printf out; fi`, { SEEDBOX_REMOTE_DIR: dir });
  assert.equal(prefix('/home/me/done/', '/home/me/done'), 'in:');
  assert.equal(prefix('/home/me/done', '/home/me/done//'), 'in:');
  assert.equal(prefix('/home/me/done', '/home/me/done/tv/hd/'), 'in:tv/hd/');
  assert.equal(prefix('/home/me/d*', '/home/me/done/tv'), 'out', 'not a pattern');
  assert.equal(prefix('/home/me/done', '/home/me/done-too/tv'), 'out');
  assert.equal(prefix('/home/me/done', '/home/me'), 'out');
  assert.equal(prefix('~/done', '/home/me/done'), 'out');
});

test('seedbox: qBittorrent lists are read exactly or not at all', options, (t) => {
  const s = setUp(t);
  const rows = (kind, text) => {
    fs.writeFileSync(s.at('in'), text);
    return s.sh(`json_rows ${kind} < "$FAKE/in" || printf failed`);
  };
  const names = ['Show/a "b" \\ c.mkv', 'x\\', '{"name":"trick"},[', 'Amélie 🎬.mkv', '  spaced  '];
  const objects = names.map((name) => ({ index: 0, name, piece_range: [1, 2], extra: { name: 'inner' } }));
  assert.equal(rows('files', JSON.stringify(objects)), `${names.join('\n')}\n`);
  assert.equal(rows('files', JSON.stringify(objects, null, 2)), `${names.join('\n')}\n`, 'spacing does not matter');
  assert.equal(rows('files', '[{"name":"\\u0041\\u00e9\\u20AC\\ud83c\\udfac\\/b"}]'), 'Aé€🎬/b\n');
  assert.equal(rows('files', '[]'), '');
  for (const bad of ['a\tb', 'a\nb', 'a\u0001b', '']) assert.match(rows('files', JSON.stringify([{ name: bad }])), /failed$/);
  assert.match(rows('files', '[{"index":1}]'), /failed$/);
  const whole = JSON.stringify(objects);
  for (const bad of ['', 'Forbidden', '{}', '<html lang="en"></html>', whole.slice(0, -1), whole.slice(0, 30), '[{"name":"\\ud83c"}]', '[{"name":"\\u00zz"}]']) {
    assert.match(rows('files', bad), /failed$/, bad);
  }

  const info = [torrent('a'), torrent('b', { name: 'tab\there' }), torrent('c', { save_path: '' }), { ...torrent('d'), hash: 'all' }, torrent('e', { ratio: 1e-7 })];
  assert.equal(rows('torrents', JSON.stringify(info)), [
    `${hash('a')}\tstoppedUP\t1\t2\t60\t/home/me/done/tv\tTorrent a\n`,
    `${hash('e')}\tstoppedUP\t1\t1e-7\t60\t/home/me/done/tv\tTorrent e\n`,
  ].join(''));
});

test('seedbox: a torrent is deleted only when it has seeded enough and is completely home', options, (t) => {
  const s = setUp(t);
  const odd = 'Show "S01"/ep \\1 é.mkv';
  for (const name of ['tv/a.mkv', `tv/${odd}`, 'top.mkv', 'tv/c.mkv', 'tv/d.mkv', 'tv/f.mkv', 'tv/9.mkv']) s.remote(name, 'abc');
  s.torrents([
    torrent('a', { files: ['a.mkv', odd] }),
    torrent('b', { save_path: '/home/me/done/', files: ['top.mkv'], ratio: 0.1, seeding_time: 3.5 * DAY, state: 'pausedUP' }),
    torrent('c', { files: ['c.mkv', 'not-home.nfo'] }),
    torrent('d', { state: 'uploading' }),
    torrent('e', { save_path: '/home/me/elsewhere', files: ['a.mkv'] }),
    torrent('f', { ratio: 1.49 }),
    torrent('0', { files: [] }),
    torrent('1', { files: undefined }), // its list of files cannot be read
    torrent('2', { files: ['a.mk'] }), // part of a name is not a match
  ]);
  const out = s.sh('run_cycle', QBT);
  assert.deepEqual(s.deleted(), [hash('a'), hash('b')], out);
  assert.match(out, /Deleted torrent and files from the seedbox: Torrent a \(ratio 2\.00/);
  assert.match(out, /Deleted torrent and files from the seedbox: Torrent b \(seeding time 3\.5 days/);
  assert.match(out, /Kept on the seedbox: Torrent c\. Not every file/);
  assert.match(out, /Kept on the seedbox: Torrent e\. It is not saved inside/);
  assert.match(s.status().last_error, /Torrent 1/);
  assert.doesNotMatch(s.api(), new RegExp(`files\\?hash=(${hash('d')}|${hash('f')})`), 'torrents still seeding are not looked into');
  assert.match(s.api(), /^\/api\/v2\/auth\/login username=me&password=p%26ss%20w%3Drd%25%C3%A9$/m);
  assert.doesNotMatch(out + fs.readFileSync(s.at('state/status'), 'utf8'), /session-cookie|p&ss|p%26ss/);
  assert.deepEqual(fs.readdirSync(s.at('state')).sort(), ['known_hosts', 'ledger.tsv', 'status'], 'nothing is left behind');
});

test('seedbox: cleanup limits can be changed', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  s.torrents([torrent('a', { ratio: 2, seeding_time: 4 * DAY })]);
  s.sh('run_cycle', { ...QBT, SEEDBOX_CLEANUP_RATIO: '3', SEEDBOX_CLEANUP_SEED_DAYS: '5' });
  assert.deepEqual(s.deleted(), []);
  s.sh('run_cycle', { ...QBT, SEEDBOX_CLEANUP_RATIO: '3', SEEDBOX_CLEANUP_SEED_DAYS: '4' });
  assert.deepEqual(s.deleted(), [hash('a')]);
});

test('seedbox: a file that changed after it was copied keeps its torrent', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  s.torrents([torrent('a', { ratio: 0 })]);
  s.sh('run_cycle', QBT);
  s.torrents([torrent('a')]);
  s.remote('tv/a.mkv', 'changed again', { size: 5 }); // still growing, so the new copy fails
  s.sh('run_cycle', QBT);
  assert.deepEqual(s.deleted(), []);
});

test('seedbox: no torrent cleanup without a sign-in or a complete listing', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  s.torrents([torrent('a')]);
  for (const key of ['SEEDBOX_QBT_URL', 'SEEDBOX_QBT_USERNAME', 'SEEDBOX_QBT_PASSWORD']) {
    assert.match(s.sh('run_cycle', { ...QBT, [key]: '' }), /Torrent cleanup is off: it needs the seedbox qBittorrent sign-in/);
    assert.equal(s.status().result, 'ok');
  }
  s.sh('run_cycle', { ...QBT, FAKE_LSF_EXIT: '1' });
  assert.equal(s.api(), '', 'qBittorrent is not contacted');

  s.sh('run_cycle', { ...QBT, FAKE_LOGIN_FAILS: '1' });
  assert.match(s.status().last_error, /did not accept the sign-in/);
  assert.doesNotMatch(s.api(), /torrents/);

  fs.writeFileSync(s.at('torrents.json'), fs.readFileSync(s.at('torrents.json'), 'utf8').slice(0, -1));
  s.sh('run_cycle', QBT);
  assert.match(s.status().last_error, /readable list of torrents/);
  assert.deepEqual(s.deleted(), []);

  s.torrents([torrent('a')]);
  const out = s.sh('run_cycle', { ...QBT, FAKE_DELETE_EXIT: '1' });
  assert.match(s.status().last_error, /Could not delete the torrent from the seedbox: Torrent a/);
  assert.doesNotMatch(out, /Deleted torrent/);
});

test('seedbox: queue order is small first, then largest first', options, (t) => {
  const s = setUp(t);
  fs.writeFileSync(s.at('in'), [
    'tv/mid.mkv\t50000000\t300',
    'tv/small.mkv\t100\t100',
    'tv/huge.mkv\t9000000000\t200',
    'tv/tiny.mkv\t50\t50',
  ].join('\n') + '\n');
  assert.equal(s.sh('sort_queue < "$FAKE/in"'),
    'tv/tiny.mkv\t50\t50\ntv/small.mkv\t100\t100\ntv/huge.mkv\t9000000000\t200\ntv/mid.mkv\t50000000\t300\n');
});
