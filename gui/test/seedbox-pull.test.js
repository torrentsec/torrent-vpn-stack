'use strict';

// Tests for scripts/seedbox-pull.sh. rclone is replaced by a small script that
// serves files from a local folder, so no Docker, network or rclone is needed.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { REPO_ROOT, bsdStat, tempDir } = require('./helpers');

const SCRIPT = path.join(REPO_ROOT, 'scripts/seedbox-pull.sh');
// The script only ever runs in a Linux container.
const options = { skip: process.platform === 'win32' };
const DAY = 86400;
const HOUR = 3600;
const now = () => Math.floor(Date.now() / 1000);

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
    case "$from" in *stuck*) [ ! -e "$FAKE/unstick" ] && { printf x > "$last"; exec sleep 60; } ;; esac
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
output=""; form=""; cookie=""; argv="$*"
while [ $# -gt 1 ]; do
  case "$1" in
    -O) output="$2"; shift ;;
    -T) shift ;;
    --header) case "$2" in Cookie:*) cookie="$2" ;; esac; shift ;;
    --post-data) form="$2"; shift ;;
    --post-file) form="$(cat "$2")"; shift ;;
  esac
  shift
done
printf '%s\\n' "$argv" >> "$FAKE/wget-argv"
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
    /** Ledger lines as path, size and mtime; the time of copying varies. */
    ledger: () => fs.readFileSync(at('state/ledger.tsv'), 'utf8').replace(/^(.*\t\d+\t\d+)\t\d+$/gm, '$1'),
    /** Pretend everything was copied this many hours ago. */
    age(hours = 72) {
      const file = at('state/ledger.tsv');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^(.*\t\d+\t\d+)\t\d+/gm, `$1\t${now() - hours * HOUR}`));
    },
    /** Pull everything with cleanup off, then let the grace period pass. */
    pullAndAge(env = {}, hours = 72) {
      this.sh('run_cycle', { ...env, SEEDBOX_TORRENT_CLEANUP: '' });
      this.age(hours);
    },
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

test('seedbox: a path listed twice is kept once, at its newest time', options, (t) => {
  const s = setUp(t);
  fs.writeFileSync(s.at('in'), '5\t10\ta.mkv\n5\t20\ta.mkv\n5\t15\ta.mkv\n5\t10\tb.mkv\n5\t10\tb.mkv\n');
  assert.equal(s.sh('usable_files < "$FAKE/in"'), '5\t20\ta.mkv\n5\t10\tb.mkv\n');
});

test('seedbox: a file still changing on the seedbox is not pulled yet', options, (t) => {
  const s = setUp(t);
  // qBittorrent shows a downloading file at full size with a moving mtime.
  s.remote('movies/film.mkv', 'abc', { mtime: now() });
  s.remote('movies/settled.mkv', 'abc', { mtime: now() - 3600 });
  s.remote('movies/wrong clock.mkv', 'abc', { mtime: now() + 30 * DAY });
  const out = s.sh('run_cycle');
  assert.match(out, /1 file\(s\) changed on the seedbox less than 300 seconds ago/);
  assert.deepEqual(fs.readdirSync(s.at('data/movies')).sort(), ['settled.mkv', 'wrong clock.mkv']);
  assert.equal(s.status().result, 'ok', 'waiting is not a problem');

  s.remote('movies/film.mkv', 'abc', { mtime: now() - 400 });
  s.sh('run_cycle; run_cycle');
  assert.equal(s.pulled('movies/film.mkv'), 'abc');
  assert.equal(s.ledger().trim().split('\n').length, 3, 'no duplicate ledger lines');

  // The wait can be turned off, and nonsense counts as the default.
  for (const [value, seconds] of [['', '300'], ['0', '0'], ['60', '60'], ['abc', '300'], ['-1', '300']]) {
    assert.equal(s.sh('min_age_seconds', { SEEDBOX_PULL_MIN_AGE_SECONDS: value }), seconds);
  }
  s.remote('movies/fresh.mkv', 'abc', { mtime: now() + 60 }); // its clock is ahead
  s.sh('run_cycle', { SEEDBOX_PULL_MIN_AGE_SECONDS: '0' });
  assert.equal(s.pulled('movies/fresh.mkv'), 'abc');
});

test('seedbox: a torrent folder waits for a file that is still changing', options, (t) => {
  const s = setUp(t);
  s.remote('tv/Show/e1.mkv', 'one', { mtime: now() - 3600 });
  s.remote('tv/Show/e2.mkv', 'two', { mtime: now() });
  s.sh('run_cycle; run_cycle');
  assert.ok(!s.has('data/tv/Show'));
  assert.equal(s.status().files_held, '1');
  s.remote('tv/Show/e2.mkv', 'two', { mtime: now() - 400 });
  s.sh('run_cycle');
  assert.deepEqual(fs.readdirSync(s.at('data/tv/Show')), ['e1.mkv', 'e2.mkv']);
});

test('seedbox: only one copy loop can use a state folder', options, (t) => {
  if (spawnSync('sh', ['-c', 'command -v flock']).status !== 0) { t.skip('no flock here'); return; }
  const s = setUp(t);
  const second = '(exec 9>&-; if take_lock; then echo free; else echo taken; fi)';
  assert.equal(s.sh(`take_lock; ${second}`), 'taken\n');
  assert.equal(s.sh(second), 'free\n', 'released when the first one ended');
  // The real loop stops before it copies or cleans anything.
  s.remote('tv/a.mkv', 'aaa');
  const out = s.sh('take_lock; (exec 9>&-; unset SEEDBOX_PULL_LIB; sh "$SCRIPT"; echo "exit $?")');
  assert.match(out, /Another seedbox-pull is already using/);
  assert.match(out, /exit 1/);
  assert.equal(s.calls(), '');
  // Without locks on the drive, or a folder to put one in, copying goes on.
  assert.match(s.sh('flock() { echo "flock: No locks available" >&2; return 1; }; take_lock && echo on'), /no file locks[^]*on\n$/);
  assert.equal(s.sh('LOCK="$FAKE/none/lock"; take_lock && echo on'), 'on\n');
});

test('seedbox: cleanup picks only old files that were pulled as they are now', options, (t) => {
  const s = setUp(t);
  const time = 100 * DAY;
  const pulled = 90 * DAY;
  fs.writeFileSync(s.at('ledger'), [
    `old.mkv\t5\t${DAY}\t${pulled}\tabc`, `recent.mkv\t5\t${99 * DAY}\t${pulled}`, `changed.mkv\t5\t${DAY}\t${pulled}`,
    `just-pulled.mkv\t5\t${DAY}\t${time - 60}`, `undated.mkv\t5\t${DAY}`,
    `again.mkv\t5\t${DAY}\t${pulled}`, `again.mkv\t6\t${2 * DAY}\t${pulled}`, '', // the copy here is the second one
  ].join('\n'));
  fs.writeFileSync(s.at('in'), [
    `5\t${DAY}\told.mkv`, `5\t${99 * DAY}\trecent.mkv`, `6\t${DAY}\tchanged.mkv`, `5\t${DAY}\tunpulled.mkv`,
    `5\t${DAY}\tjust-pulled.mkv`, `5\t${DAY}\tundated.mkv`, `5\t${DAY}\tagain.mkv`, '',
  ].join('\n'));
  assert.equal(s.sh(`cleanup_files "$FAKE/ledger" "$FAKE/in" 30 ${time} ${2 * DAY}`), `old.mkv\t5\t${DAY}\t${pulled}\tabc\n`);
  assert.equal(s.sh(`cleanup_files "$FAKE/ledger" "$FAKE/in" 0 ${time} ${2 * DAY}`), '');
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
  assert.equal(rest.last_success, lastRun);
  delete rest.last_success;
  assert.deepEqual(rest, { interval: '300', result: 'ok', files_pulled: '1', total_pulled: '1', files_retrying: '0', files_held: '0', parallel: '2', http_streams: '4', http_rate_bps: '', last_error: '' });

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
  assert.doesNotMatch(s.calls(), /deletefile/, 'nothing is deleted right after it was copied');
  s.age(47);
  s.sh('run_cycle', { SEEDBOX_REMOTE_CLEANUP_DAYS: '30' });
  assert.doesNotMatch(s.calls(), /deletefile/, 'the grace period is 48 hours');
  s.age(49);
  fs.renameSync(s.at('data/movies/old.mkv'), s.at('aside'));
  assert.match(s.sh('run_cycle', { SEEDBOX_REMOTE_CLEANUP_DAYS: '30' }), /Kept on the seedbox: movies\/old\.mkv\. The copy .* missing/);
  assert.doesNotMatch(s.calls(), /deletefile/, 'the local copy must be there');
  fs.renameSync(s.at('aside'), s.at('data/movies/old.mkv'));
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
  assert.equal(script.match(/run_copy --no-update-modtime --no-update-dir-modtime --local-no-set-modtime/g).length, 2);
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
  for (const name of ['c', 'd', 'e', 'f', 'g']) s.remote(`tv/${name}.mkv`, name.repeat(3));
  fs.writeFileSync(s.at('state/adaptive.tsv'), 'https\t8\t1000\n');
  const failing = { ...http, FAKE_HTTP_EXIT: '1', FAKE_SLEEP: '0.3', SEEDBOX_HTTP_STREAMS: '99', SEEDBOX_PULL_PARALLEL: '4' };
  const out2 = s.sh('run_cycle', failing);
  assert.equal(s.pulled('tv/b.mkv'), 'bbb');
  assert.equal(s.pulled('tv/c.mkv'), 'ccc');
  assert.match(out2, /falling back to SFTP/);
  assert.match(s.calls(), /--multi-thread-streams 1 .*seedboxhttp:tv\/[b-g]\.mkv/, 'small files use one stream even with a high ceiling');
  // The four copies already running may each try once; the rest must not.
  const tries = () => s.calls().match(/seedboxhttp:tv\/[b-z]/g).length;
  assert.ok(tries() <= 4, `HTTPS was tried ${tries()} times`);
  assert.equal(s.ledger().trim().split('\n').length, 7);
  let sessions = 0;
  let most = 0;
  for (const line of fs.readFileSync(s.at('timing'), 'utf8').trim().split('\n')) {
    sessions += line.startsWith('start') ? 1 : -1;
    most = Math.max(most, sessions);
  }
  assert.equal(most, 2, 'never more than two SFTP sessions, even when four copies fall back');
  assert.match(fs.readFileSync(s.at('state/adaptive.tsv'), 'utf8'), /^https\t4\t/, 'the failure halves the streams, once');
  assert.equal(s.status().result, 'ok', 'fallback success is not reported as an error');

  // A second failing cycle in a row pauses HTTPS, so a wrong password is not
  // sent again and again.
  s.remote('tv/h.mkv', 'hhh');
  assert.match(s.sh('run_cycle', failing), /failed in 2 cycles in a row/);
  const before = tries();
  s.remote('tv/i.mkv', 'iii');
  s.sh('run_cycle', failing);
  assert.equal(tries(), before);
  assert.equal(s.pulled('tv/i.mkv'), 'iii');
  fs.writeFileSync(s.at('state/http-pause'), `2\t${now() - 1}\n`);
  s.remote('tv/j.mkv', 'jjj');
  s.sh('run_cycle', http);
  assert.ok(tries() > before, 'tried again after the pause');
  assert.ok(!s.has('state/http-pause'), 'success ends the pause');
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
  SEEDBOX_TORRENT_CLEANUP: 'on',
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
  s.pullAndAge(QBT);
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
  assert.doesNotMatch(fs.readFileSync(s.at('wget-argv'), 'utf8'), /p&ss|p%26ss/, 'the process list never shows the password');
  assert.deepEqual(fs.readdirSync(s.at('state')).sort(), ['heartbeat', 'held.tsv', 'known_hosts', 'ledger.tsv', 'retries.tsv', 'status'], 'nothing is left behind');
});

test('seedbox: cleanup limits can be changed', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  s.torrents([torrent('a', { ratio: 2, seeding_time: 4 * DAY })]);
  s.pullAndAge(QBT);
  s.sh('run_cycle', { ...QBT, SEEDBOX_CLEANUP_RATIO: '3', SEEDBOX_CLEANUP_SEED_DAYS: '5' });
  assert.deepEqual(s.deleted(), []);
  s.sh('run_cycle', { ...QBT, SEEDBOX_CLEANUP_RATIO: '3', SEEDBOX_CLEANUP_SEED_DAYS: '4' });
  assert.deepEqual(s.deleted(), [hash('a')]);
});

test('seedbox: a file that changed after it was copied keeps its torrent', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  s.torrents([torrent('a', { ratio: 0 })]);
  s.pullAndAge(QBT);
  s.torrents([torrent('a')]);
  s.remote('tv/a.mkv', 'changed again', { size: 5 }); // still growing, so the new copy fails
  s.sh('run_cycle', QBT);
  assert.deepEqual(s.deleted(), []);
});

test('seedbox: no torrent cleanup without a sign-in or a complete listing', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  s.torrents([torrent('a')]);
  s.pullAndAge(QBT);
  for (const key of ['SEEDBOX_QBT_URL', 'SEEDBOX_QBT_USERNAME', 'SEEDBOX_QBT_PASSWORD']) {
    assert.match(s.sh('run_cycle', { ...QBT, [key]: '' }), /Torrent cleanup cannot run: it needs the seedbox qBittorrent sign-in/);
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

test('seedbox: saved sign-in alone never deletes a torrent', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  s.torrents([torrent('a')]);
  s.pullAndAge(QBT);
  for (const value of ['', 'off', 'no', 'ON please']) s.sh('run_cycle', { ...QBT, SEEDBOX_TORRENT_CLEANUP: value });
  assert.equal(s.api(), '', 'qBittorrent is not even contacted');
  s.sh('run_cycle', QBT);
  assert.deepEqual(s.deleted(), [hash('a')]);
});

test('seedbox: a torrent stays for the grace period after it was copied', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  s.torrents([torrent('a')]);
  assert.match(s.sh('run_cycle', QBT), /Kept on the seedbox: Torrent a\. It was copied home less than 48 hours ago/);
  s.age(5);
  for (const hours of ['', '0', 'abc', '6']) s.sh('run_cycle', { ...QBT, SEEDBOX_CLEANUP_GRACE_HOURS: hours });
  assert.deepEqual(s.deleted(), [], 'unusable values mean the default');
  s.sh('run_cycle', { ...QBT, SEEDBOX_CLEANUP_GRACE_HOURS: '4' });
  assert.deepEqual(s.deleted(), [hash('a')]);
});

test('seedbox: an older ledger still works, and its grace period starts now', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  fs.mkdirSync(s.at('data/tv'));
  fs.writeFileSync(s.at('data/tv/a.mkv'), 'abc');
  fs.writeFileSync(s.at('state/ledger.tsv'), 'tv/a.mkv\t3\t1000\n');
  s.torrents([torrent('a')]);
  s.sh('run_cycle', QBT);
  assert.doesNotMatch(s.calls(), /copyto/, 'not pulled again');
  assert.deepEqual(s.deleted(), []);
  const [, , , at] = fs.readFileSync(s.at('state/ledger.tsv'), 'utf8').trim().split('\t');
  assert.ok(Math.abs(at - now()) < 60, at);
  s.sh('run_cycle', QBT);
  assert.equal(fs.readFileSync(s.at('state/ledger.tsv'), 'utf8').trim().split('\t')[3], at, 'stamped once');
});

test('seedbox: a torrent stays unless every file is listed as pulled and intact here', options, (t) => {
  const s = setUp(t);
  for (const name of ['a', 'b', 'c', 'd']) s.remote(`tv/${name}.mkv`, 'abc');
  s.torrents(['a', 'b', 'c', 'd'].map((letter) => torrent(letter)));
  s.pullAndAge(QBT);
  fs.rmSync(s.at('data/tv/a.mkv'));
  fs.writeFileSync(s.at('data/tv/b.mkv'), 'shorter or longer');
  fs.writeFileSync(s.at('listing'), fs.readFileSync(s.at('listing'), 'utf8').replace(/^.*tv\/c\.mkv\n/m, ''));
  const out = s.sh('run_cycle', QBT);
  assert.deepEqual(s.deleted(), [hash('d')], out);
  assert.match(out, /Torrent a\. The copy of tv\/a\.mkv here is missing or has another size/);
  assert.match(out, /Torrent c\. Not every file/);
});

test('seedbox: a copy that is gone counts only if its import was confirmed', options, (t) => {
  const s = setUp(t);
  const letters = ['a', 'b', 'c', 'd', 'e', 'f', '1'];
  for (const letter of letters) s.remote(`tv/${letter}.mkv`, 'abc');
  s.torrents(letters.map((letter) => torrent(letter)));
  s.pullAndAge(QBT);
  for (const letter of letters) fs.rmSync(s.at(`data/tv/${letter}.mkv`));
  fs.writeFileSync(s.at('data/tv/f.mkv'), 'something else');
  const at = now() - HOUR;
  fs.writeFileSync(s.at('data/.import-confirmed'), [
    `tv/a.mkv\t3\t/data/media/a.mkv\t${at}`,
    `tv/b.mkv\t4\t/data/media/b.mkv\t${at}`, // another size
    // c is not there at all
    `tv/d.mkv\t3\t/data/media/d.mkv\t${now() - 73 * HOUR}`, // an earlier copy
    'tv/e.mkv\t3', `tv/e.mkv\t3\t\t${at}`, 'tv/e.mkv\t3\t/data/media/e.mkv\tsoon', // broken
    `tv/e.mkv\t3\t/data/media/e.mkv\t${at}\tmore`, `xtv/e.mkv\t3\t/data/media/e.mkv\t${at}`, '', '\t\t\t',
    `tv/f.mkv\t3\t/data/media/f.mkv\t${at}`, // here, but not intact
    `tv/1.mkv\t3\t/data/media/1.mkv\t${at}`,
  ].join('\n')); // the last line is complete but for its line break
  const out = s.sh('run_cycle', QBT);
  assert.deepEqual(s.deleted(), [hash('a'), hash('1')], out);
  assert.match(out, /Torrent b\. The copy of tv\/b\.mkv here is missing/);
});

test('seedbox: cleanup by age accepts a confirmed import too, after the grace period', options, (t) => {
  const s = setUp(t);
  const env = { SEEDBOX_REMOTE_CLEANUP_DAYS: '30' };
  for (const name of ['a', 'b']) s.remote(`tv/${name}.mkv`, 'abc');
  s.pullAndAge({}, 47);
  for (const name of ['a', 'b']) fs.rmSync(s.at(`data/tv/${name}.mkv`));
  fs.writeFileSync(s.at('data/.import-confirmed'), `tv/a.mkv\t3\t/data/media/a.mkv\t${now()}\n`);
  s.sh('run_cycle', env);
  assert.deepEqual(fs.readdirSync(s.at('remote/tv')), ['a.mkv', 'b.mkv']);
  s.age(49);
  s.sh('run_cycle', env);
  assert.deepEqual(fs.readdirSync(s.at('remote/tv')), ['b.mkv']);
});

test('seedbox: staging-cleanup.sh and seedbox-pull.sh understand each other', options, (t) => {
  const s = setUp(t);
  const name = 'Show "S01" \\1 é/a.mkv';
  s.remote(`tv/${name}`, 'abc');
  s.torrents([torrent('a', { files: [name] })]);
  s.pullAndAge(QBT);
  fs.mkdirSync(s.at('library'));
  fs.writeFileSync(s.at('library/a.mkv'), 'abc');
  const result = spawnSync('sh', [path.join(REPO_ROOT, 'scripts/staging-cleanup.sh')], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      STAGING_CLEANUP_ROOTS: s.at('data'),
      STAGING_CLEANUP_REGISTRY: s.at('data/.import-confirmed'),
      STAGING_CLEANUP_LOG: s.at('cleanup.log'),
      sonarr_episodefile_sourcepath: s.at('data/tv', name),
      sonarr_episodefile_path: s.at('library/a.mkv'),
    },
  });
  assert.match(result.stdout, /deleted staging copy/);
  assert.ok(!s.has('data/tv', name));
  const out = s.sh('run_cycle', QBT);
  assert.deepEqual(s.deleted(), [hash('a')], out);
});

test('seedbox: with hash checks on, a confirmed import is checked in the library', options, (t) => {
  const s = setUp(t);
  const env = { ...QBT, SEEDBOX_VERIFY_HASH: 'on', SEEDBOX_LIBRARY_ROOT: s.at('library') };
  const letters = ['a', 'b', 'c'];
  for (const letter of letters) s.remote(`tv/${letter}.mkv`, 'abc');
  s.torrents(letters.map((letter) => torrent(letter)));
  s.pullAndAge(env);
  for (const letter of letters) fs.rmSync(s.at(`data/tv/${letter}.mkv`));
  fs.writeFileSync(s.at('data/.import-confirmed'), letters.map((letter) => `tv/${letter}.mkv\t3\t/data/media/tv/${letter}.mkv\t${now()}\n`).join(''));
  fs.mkdirSync(s.at('library/tv'), { recursive: true });
  fs.writeFileSync(s.at('library/tv/a.mkv'), 'abc');
  fs.writeFileSync(s.at('library/tv/b.mkv'), 'abX');
  const out = s.sh('run_cycle', env);
  assert.deepEqual(s.deleted(), [hash('a')], out);
  assert.match(out, /Torrent b\. The copy of tv\/b\.mkv here has changed/);
  assert.match(out, /Torrent c\. tv\/c\.mkv was imported, but the library file is no longer there/);
});

test('seedbox: old registry entries go once their file has left the seedbox', options, (t) => {
  const s = setUp(t);
  const registry = s.at('data/.import-confirmed');
  s.remote('tv/there.mkv', 'abc');
  const line = (name, days) => `tv/${name}.mkv\t3\t/data/media/${name}.mkv\t${now() - days * DAY}\n`;
  // Built once: the clock may tick over while the script runs.
  const [recent, old, there] = [line('new', 89), line('old', 91), line('there', 91)];
  const before = `${recent}broken\n${old}${there}`;
  fs.writeFileSync(registry, before);
  s.sh('run_cycle', { FAKE_LSF_EXIT: '1' });
  assert.equal(fs.readFileSync(registry, 'utf8'), before, 'not after an incomplete listing');
  s.sh('run_cycle');
  assert.equal(fs.readFileSync(registry, 'utf8'), recent + there);
  assert.ok(!s.has('data/.import-confirmed.tmp'));
});

test('seedbox: a file on the seedbox can never become the registry', options, (t) => {
  const s = setUp(t);
  for (const name of ['.import-confirmed', '.Import-Confirmed', '.import-confirmed.tmp', '.import-confirmed.lock/x']) s.remote(name, 'fake');
  s.remote('tv/.import-confirmed', 'harmless');
  s.sh('run_cycle');
  assert.deepEqual(fs.readdirSync(s.at('data')), ['tv']);
});

test('seedbox: with hash checks on, a copy that changed keeps its torrent', options, (t) => {
  const s = setUp(t);
  const env = { ...QBT, SEEDBOX_VERIFY_HASH: 'on' };
  for (const name of ['a', 'b']) s.remote(`tv/${name}.mkv`, 'abc');
  s.torrents([torrent('a'), torrent('b'), torrent('c')]);
  s.pullAndAge(env);
  assert.match(s.ledger(), /\t[0-9a-f]{64}$/m);
  s.sh('run_cycle', { ...QBT, SEEDBOX_TORRENT_CLEANUP: '' });
  s.remote('tv/c.mkv', 'abc'); // pulled without a hash
  s.sh('run_cycle', { ...QBT, SEEDBOX_TORRENT_CLEANUP: '' });
  s.age();
  fs.writeFileSync(s.at('data/tv/a.mkv'), 'abX'); // same size
  const out = s.sh('run_cycle', env);
  assert.deepEqual(s.deleted(), [hash('b')], out);
  assert.match(out, /Torrent a\. The copy of tv\/a\.mkv here has changed/);
  assert.match(out, /Torrent c\. tv\/c\.mkv was copied before SEEDBOX_VERIFY_HASH was on/);
  assert.match(s.sh('run_cycle', env), /Torrent a\. The copy of tv\/a\.mkv here has changed/, 'remembered');
});

test('seedbox: http addresses are refused', options, (t) => {
  const s = setUp(t);
  s.remote('tv/a.mkv', 'abc');
  s.torrents([torrent('a')]);
  const http = { SEEDBOX_HTTP_BASE: 'http://seedbox.example.com/me/downloads', SEEDBOX_HTTP_USER: 'me', SEEDBOX_HTTP_PASSWORD: 'secret' };
  assert.match(s.sh('run_cycle', { ...QBT, ...http, SEEDBOX_TORRENT_CLEANUP: '' }), /SEEDBOX_HTTP_BASE must start with https/);
  assert.doesNotMatch(s.calls(), /seedboxhttp:/);
  s.age();
  s.sh('run_cycle', { ...QBT, SEEDBOX_QBT_URL: 'http://seedbox.example.com/qbt' });
  assert.match(s.status().last_error, /SEEDBOX_QBT_URL must start with https/);
  assert.equal(s.api(), '');
});

test('seedbox: a file that keeps failing waits longer each time', options, (t) => {
  const s = setUp(t);
  const tries = () => (s.calls().match(/copyto .*broken/g) || []).length;
  s.remote('tv/broken.mkv', 'aaa');
  s.remote('tv/good.mkv', 'good');
  s.sh('run_cycle');
  s.sh('run_cycle');
  assert.equal(tries(), 2, 'the first failure is tried again at once');
  s.sh('run_cycle');
  assert.equal(tries(), 2, 'then it waits');
  assert.equal(s.status().result, 'error', 'and is not forgotten');
  assert.match(s.status().last_error, /1 file\(s\) failed several times/);
  assert.equal(s.status().files_retrying, '1');
  s.remote('tv/broken.mkv', 'changed');
  s.sh('run_cycle');
  assert.equal(tries(), 3, 'a changed file starts afresh');

  fs.writeFileSync(s.at('one'), 'x\t1\t1\n');
  const delay = (failures, longest) => {
    fs.writeFileSync(s.at('retries'), failures ? `x\t1\t1\t${failures}\t0\n` : '');
    return s.sh(`next_retries "$FAKE/retries" "$FAKE/one" "$FAKE/one" 1000 ${longest}`).trim().split('\t')[4] - 1000;
  };
  assert.deepEqual([0, 1, 2, 3, 30].map((n) => delay(n, 21600)), [0, 600, 1200, 2400, 21600]);
  assert.equal(delay(30, 1800), 1800);
  fs.writeFileSync(s.at('none'), '');
  assert.equal(s.sh('next_retries "$FAKE/retries" "$FAKE/none" "$FAKE/none" 1000 21600'), '', 'forgotten once it is not wanted');
});

test('seedbox: a torrent folder appears only when all of it is here', options, (t) => {
  const s = setUp(t);
  s.remote('tv/Show/e1.mkv', 'one');
  s.remote('tv/Show/Subs/e1.srt', 'sub');
  s.remote('tv/Show/e2-broken.mkv', 'two');
  s.remote('tv/single.mkv', 'single');
  s.remote('movies/Film/film.mkv', 'film');
  s.sh('run_cycle');
  assert.ok(!s.has('data/tv/Show'), 'nothing to import yet');
  assert.ok(s.has('data/tv/single.mkv') && s.has('data/movies/Film/film.mkv'), 'other downloads do not wait');
  assert.doesNotMatch(s.ledger(), /Show/);
  assert.equal(s.status().files_held, '2');

  const copies = () => (s.calls().match(/copyto/g) || []).length;
  const before = copies();
  s.remote('tv/Show/e2-broken.mkv', 'two again');
  fs.mkdirSync(s.at('remote/fixed'));
  fs.writeFileSync(s.at('bin/rclone'), FAKE_RCLONE.replace('*broken*', '*never*'), { mode: 0o755 });
  s.sh('run_cycle');
  assert.equal(copies(), before + 1, 'held files are not pulled again');
  assert.deepEqual(fs.readdirSync(s.at('data/tv/Show')).sort(), ['Subs', 'e1.mkv', 'e2-broken.mkv']);
  assert.equal(s.ledger().match(/^tv\/Show\//gm).length, 3);
  assert.deepEqual(fs.readdirSync(s.at('data/tv')).sort(), ['Show', 'single.mkv'], 'the hidden folder is gone');
  assert.equal(s.status().files_held, '0');

  // Later additions join a folder that is already there.
  for (const n of [3, 4]) s.remote(`tv/Show/e${n}.mkv`, 'more');
  s.sh('run_cycle');
  assert.deepEqual(fs.readdirSync(s.at('data/tv/Show')).sort(), ['Subs', 'e1.mkv', 'e2-broken.mkv', 'e3.mkv', 'e4.mkv']);
});

test('seedbox: holding back survives a crash, lost files and a partial listing', options, (t) => {
  const s = setUp(t);
  s.remote('tv/Show/e1.mkv', 'one');
  s.remote('tv/Show/e2.mkv', 'two');
  s.sh('run_cycle', { FAKE_LSF_EXIT: '1' });
  assert.ok(!s.has('data/tv/Show'), 'after a partial listing more may be missing');
  fs.rmSync(s.at('data/tv/.seedbox-pull.hold/Show/e1.mkv'));
  s.sh('run_cycle');
  assert.ok(!s.has('data/tv/Show'), 'a lost file is not skipped over');
  s.sh('run_cycle');
  assert.deepEqual(fs.readdirSync(s.at('data/tv/Show')).sort(), ['e1.mkv', 'e2.mkv']);

  // Stopped between the rename and the ledger.
  fs.writeFileSync(s.at('state/held.tsv'), fs.readFileSync(s.at('state/ledger.tsv')));
  fs.writeFileSync(s.at('state/ledger.tsv'), '');
  const calls = s.calls().match(/copyto/g).length;
  s.sh('run_cycle');
  assert.equal(s.ledger().trim().split('\n').length, 2);
  assert.equal(s.calls().match(/copyto/g).length, calls);

  const off = setUp(t);
  off.remote('tv/Show/e1.mkv', 'one');
  off.remote('tv/Show/e2-broken.mkv', 'two');
  off.sh('run_cycle', { SEEDBOX_HOLD_PARTIAL: 'off' });
  assert.deepEqual(fs.readdirSync(off.at('data/tv/Show')), ['e1.mkv']);
});

test('seedbox: a copy that is stuck is ended, and the others go on', { ...options, skip: options.skip || process.platform !== 'linux' }, (t) => {
  const s = setUp(t);
  s.remote('tv/stuck.mkv', 'aaa');
  s.remote('tv/good.mkv', 'good');
  const started = Date.now();
  s.sh('run_cycle', { SEEDBOX_STALL_SECONDS: '2' });
  assert.ok(Date.now() - started < 20000);
  assert.deepEqual(fs.readdirSync(s.at('data/tv')), ['good.mkv']);
  assert.match(s.status().last_error, /Could not pull tv\/stuck\.mkv/);
  assert.match(s.sh('printf %s "$RCLONE_TIMEOUT"'), /^\d+m$/);
});

test('seedbox: the healthcheck needs a recent sign of life', options, (t) => {
  const s = setUp(t);
  s.sh('beat 60');
  const until = Number(fs.readFileSync(s.at('state/heartbeat'), 'utf8'));
  assert.ok(until > now() + 50 && until < now() + 70);
  const yaml = fs.readFileSync(path.join(REPO_ROOT, 'services/seedbox-pull.yaml'), 'utf8');
  const check = /test: \[CMD-SHELL, "(.*)"\]/.exec(yaml)[1].replace(/\\"/g, '"').replace(/\$\$/g, '$')
    .replace(/grep -q seedbox-pull \/proc\/1\/cmdline && /, '').replaceAll('/state', s.at('state'));
  const healthy = () => spawnSync('sh', ['-c', check]).status === 0;
  assert.ok(healthy(), check);
  fs.writeFileSync(s.at('state/heartbeat'), `${now() - 5}\n`);
  assert.ok(!healthy());
  fs.rmSync(s.at('state/heartbeat'));
  assert.ok(!healthy());
});

test('seedbox: local copies are cleared only when asked, old, and really in the library', options, (t) => {
  const s = setUp(t);
  for (const name of ['tv/Show/in.mkv', 'tv/differs.mkv', 'tv/absent.mkv', 'tv/linked.mkv']) s.remote(name, `${name} content`);
  const library = s.at('library');
  fs.mkdirSync(path.join(library, 'tv/Show'), { recursive: true });
  const env = { ...QBT, SEEDBOX_LIBRARY_ROOT: library, SEEDBOX_TORRENT_CLEANUP: '' };
  s.pullAndAge(env);
  fs.writeFileSync(path.join(library, 'tv/Show/S01E01.mkv'), 'tv/Show/in.mkv content');
  fs.writeFileSync(path.join(library, 'tv/same size.mkv'), 'tv/differs.mkv CONTENT');
  fs.linkSync(s.at('data/tv/linked.mkv'), path.join(library, 'tv/linked.mkv'));
  const here = () => fs.readdirSync(s.at('data/tv')).sort();
  const all = ['Show', 'absent.mkv', 'differs.mkv', 'linked.mkv'];
  for (const days of ['', '0', 'abc', '4']) s.sh('run_cycle', { ...env, SEEDBOX_STAGING_CLEANUP_DAYS: days });
  assert.deepEqual(here(), all);
  fs.rmSync(s.at('state/staging-next'));
  const out = s.sh('run_cycle', { ...env, SEEDBOX_STAGING_CLEANUP_DAYS: '1' });
  assert.deepEqual(here(), all.slice(1), out);

  // It still counts as copied home, so its torrent can go, and it stays away.
  s.torrents([torrent('a', { files: ['Show/in.mkv'] }), torrent('b', { files: ['differs.mkv', 'gone.mkv'] })]);
  s.sh('run_cycle', { ...env, SEEDBOX_TORRENT_CLEANUP: 'on' });
  assert.deepEqual(s.deleted(), [hash('a')]);
  assert.deepEqual(here(), all.slice(1));
});

test('seedbox: local copies are cleared with the stat of macOS and BSD', { skip: process.platform !== 'linux' }, (t) => {
  const s = setUp(t);
  bsdStat(s.at('bin'));
  s.remote('tv/in.mkv', 'in the library');
  const env = { SEEDBOX_LIBRARY_ROOT: s.at('library') };
  s.pullAndAge(env);
  fs.mkdirSync(s.at('library'));
  fs.writeFileSync(s.at('library/S01 E01.mkv'), 'in the library');
  s.sh('run_cycle', { ...env, SEEDBOX_STAGING_CLEANUP_DAYS: '1' });
  assert.ok(!fs.existsSync(s.at('data/tv/in.mkv')));
});

test('seedbox: symbolic links, clashing and unsafe names are refused', options, (t) => {
  const s = setUp(t);
  fs.mkdirSync(s.at('elsewhere'));
  fs.symlinkSync(s.at('elsewhere'), s.at('data/tv'));
  s.remote('tv/a.mkv', 'abc');
  s.remote('movies/good.mkv', 'good');
  s.sh('run_cycle');
  assert.deepEqual(fs.readdirSync(s.at('elsewhere')), []);
  assert.match(s.status().last_error, /symbolic link/);
  assert.equal(s.pulled('movies/good.mkv'), 'good');

  fs.writeFileSync(s.at('in'), ['5\t10\t./a.mkv', '5\t10\ttv//a.mkv', '5\t10\ttv/.seedbox-pull.hold/x/a.mkv', '5\t10\tb\u0001.mkv', '5\t10\tok.mkv', ''].join('\n'));
  assert.equal(s.sh('usable_files < "$FAKE/in"'), '5\t10\tok.mkv\n');

  // This drive minds capitals, so pretend: the entry exists, but not as asked.
  const taken = (code) => s.sh(`${code} if name_taken "$FAKE/data/movies/good.mkv"; then echo taken; else echo free; fi`).trim();
  assert.equal(taken(''), 'free');
  assert.equal(taken('find() { printf "%s\\n" "$FAKE/data/movies/Good.mkv"; };'), 'taken');

  const note = (name) => s.sh(`windows_note '${name}'`);
  for (const bad of ['tv/a:b.mkv', 'tv/what?.mkv', 'tv/dir./a.mkv', 'tv/CON', 'nul.txt', 'tv/a ', 'com1.mkv', 'a\\b']) assert.match(note(bad), /Windows/, bad);
  for (const good of ['tv/a.b.mkv', 'console.mkv', 'tv/Amélie.mkv', 'tv/com10.mkv']) assert.equal(note(good), '', good);
});

test('seedbox: names can be left out of the log', options, (t) => {
  const s = setUp(t);
  s.remote('tv/Secret Show.mkv', 'abc');
  s.remote('tv/Secret broken.mkv', 'abc');
  const out = s.sh('run_cycle', { SEEDBOX_LOG_NAMES: 'off' });
  assert.match(out, /Pulled \(name hidden\)/);
  assert.doesNotMatch(out + fs.readFileSync(s.at('state/status'), 'utf8'), /Secret/);
});

// ── Torrents kept for a private tracker ───────────────────────────────

const AGE = { ...QBT, SEEDBOX_TORRENT_CLEANUP: '', SEEDBOX_REMOTE_CLEANUP_DAYS: '30' };
const FAKE_DELETE = FAKE_RCLONE.replace('seedbox:done/', 'seedbox:/home/me/done/');

test('seedbox: an hr-seed folder is never pulled or deleted', options, (t) => {
  const s = setUp(t);
  fs.writeFileSync(s.at('in'), ['hr-seed/a.mkv', 'tv/HR-Seed/Show/a.mkv', 'tv/hr-seed', 'tv/hr-seeds/a.mkv', 'tv/my hr-seed.mkv'].map((name) => `5\t10\t${name}\n`).join(''));
  assert.equal(s.sh('usable_files < "$FAKE/in"'), '5\t10\ttv/hr-seeds/a.mkv\n5\t10\ttv/my hr-seed.mkv\n');

  // In the ledger and here, as if pulled by an older version, and long seeded.
  s.remote('hr-seed/a.mkv', 'abc');
  s.remote('tv/b.mkv', 'abc');
  for (const name of ['hr-seed/a.mkv', 'tv/b.mkv']) {
    fs.mkdirSync(path.dirname(s.at('data', name)), { recursive: true });
    fs.writeFileSync(s.at('data', name), 'abc');
  }
  fs.writeFileSync(s.at('state/ledger.tsv'), ['hr-seed/a.mkv', 'tv/b.mkv'].map((name) => `${name}\t3\t1000\t${now() - 90 * DAY}\n`).join(''));
  fs.mkdirSync(s.at('library'));
  fs.writeFileSync(s.at('library/same.mkv'), 'abc');
  s.sh('run_cycle', { SEEDBOX_REMOTE_CLEANUP_DAYS: '30' });
  assert.ok(s.has('remote/hr-seed/a.mkv'));
  assert.ok(!s.has('remote/tv/b.mkv'), 'others still go');
  s.torrents([torrent('a', { category: '', save_path: '/home/me/done/hr-seed' })]);
  s.sh('run_cycle', QBT);
  assert.deepEqual(s.deleted(), []);
  s.sh('run_cycle', { SEEDBOX_STAGING_CLEANUP_DAYS: '1', SEEDBOX_LIBRARY_ROOT: s.at('library') });
  assert.ok(s.has('data/hr-seed/a.mkv'));
  assert.ok(!s.has('data/tv/b.mkv'));
  assert.doesNotMatch(s.calls(), /copyto|deletefile .*hr-seed/);

  const calls = s.calls();
  s.sh('run_cycle', { SEEDBOX_REMOTE_DIR: '/home/me/HR-seed/' });
  assert.match(s.status().last_error, /SEEDBOX_REMOTE_DIR is inside a folder named hr-seed/);
  assert.equal(s.calls(), calls, 'the seedbox is not even listed');
});

test('seedbox: a torrent marked hr-seed is never deleted, nor one that shares its files', options, (t) => {
  const s = setUp(t);
  for (const letter of ['a', 'b', 'c', 'd', 'e', 'f']) s.remote(`tv/${letter}.mkv`, 'abc');
  s.torrents([
    torrent('a', { category: 'HR-Seed' }),
    torrent('b', { tags: 'radarr, hr-seed' }),
    torrent('c', { category: 'hr-seed/films', state: 'uploading', ratio: 0, save_path: '/elsewhere' }),
    torrent('d', { category: 'hr-seeds', tags: 'not hr-seed' }),
    torrent('e'),
    torrent('f', { files: ['f.mkv', 'c.mkv'] }), // cross-seeded with c
  ]);
  s.pullAndAge(QBT);
  const out = s.sh('run_cycle', QBT);
  assert.deepEqual(s.deleted(), [hash('d'), hash('e')], out);
  for (const letter of ['a', 'b']) assert.match(out, new RegExp(`Kept on the seedbox: Torrent ${letter}\\. It is marked hr-seed`));
  assert.match(out, /Torrent f\. Not every file .* or a torrent marked hr-seed has the same file/);
  assert.deepEqual(fs.readdirSync(s.at('state')).sort(), ['heartbeat', 'held.tsv', 'known_hosts', 'ledger.tsv', 'retries.tsv', 'status'], 'nothing is left behind');
});

test('seedbox: cleanup by age spares torrents marked hr-seed, or deletes nothing', options, (t) => {
  const s = setUp(t);
  fs.writeFileSync(s.at('bin/rclone'), FAKE_DELETE, { mode: 0o755 });
  for (const name of ['a.mkv', 'b.mkv', 'Show/e1.mkv']) s.remote(`tv/${name}`, 'abc');
  const all = ['Show', 'a.mkv', 'b.mkv'];
  const there = () => fs.readdirSync(s.at('remote/tv')).sort();
  const marked = [torrent('a', { tags: 'hr-seed', state: 'uploading' }), torrent('c', { category: 'hr-seed', save_path: '/mnt/disk/tv', files: ['Show/e1.mkv'] }), torrent('b')];
  s.torrents(marked);
  s.pullAndAge(AGE);

  // Whenever qBittorrent cannot say what is marked, everything stays.
  const refuses = (env, error) => {
    s.sh('run_cycle', { ...AGE, ...env });
    assert.match(s.status().last_error, error);
    assert.deepEqual(there(), all);
  };
  refuses({ FAKE_LOGIN_FAILS: '1' }, /did not accept the sign-in/);
  refuses({ SEEDBOX_QBT_URL: 'http://seedbox.example.com/qbt' }, /must start with https/);
  s.torrents([...marked, torrent('0', { category: undefined })]);
  refuses({}, /readable list of torrents/);
  s.torrents([...marked, torrent('1', { category: 'hr-seed', files: undefined })]);
  refuses({}, /files of a torrent marked hr-seed could not be read/);

  s.torrents(marked);
  s.sh('run_cycle', AGE);
  assert.deepEqual(there(), ['Show', 'a.mkv']);
  assert.ok(s.has('remote/tv/Show/e1.mkv'));
  assert.deepEqual(s.deleted(), []);
});

test('seedbox: files are matched to hr-seed torrents whichever folder each side starts from', options, (t) => {
  const s = setUp(t);
  fs.writeFileSync(s.at('names'), 'Show/e1.mkv\nfilm.mkv\n');
  fs.writeFileSync(s.at('in'), ['tv/Show/e1.mkv', 'e1.mkv', 'movies/film.mkv', 'tv/e1.mkv', 'movies/my film.mkv', 'Show/e1.mkv.nfo'].map((name) => `5\t10\t${name}\n`).join(''));
  assert.equal(s.sh('unprotected_files "$FAKE/names" "$FAKE/in"'), '5\t10\ttv/e1.mkv\n5\t10\tmovies/my film.mkv\n5\t10\tShow/e1.mkv.nfo\n');
  fs.writeFileSync(s.at('names'), '');
  assert.equal(s.sh('unprotected_files "$FAKE/names" "$FAKE/in"').trim().split('\n').length, 6);
});
