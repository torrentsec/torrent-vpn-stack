'use strict';

// Tests for scripts/staging-cleanup.sh, the Sonarr/Radarr custom script that
// deletes the staging copy once an import has landed in the library.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { buildEnvValues } = require('../src/core/env');
const { REPO_ROOT, bsdStat, tempDir } = require('./helpers');

const SCRIPT = path.join(REPO_ROOT, 'scripts/staging-cleanup.sh');
const options = { skip: process.platform === 'win32' };
const linuxOnly = { skip: process.platform !== 'linux' };

function setUp(t) {
  const root = tempDir(t);
  const at = (...parts) => path.join(root, ...parts);
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(at(file)), { recursive: true });
    fs.writeFileSync(at(file), content);
    return at(file);
  };
  const run = (env) => {
    const result = spawnSync('sh', [SCRIPT], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        STAGING_CLEANUP_ROOTS: at('data/torrents'),
        STAGING_CLEANUP_LOG: at('cleanup.log'),
        STAGING_CLEANUP_REGISTRY: at('data/torrents/.import-confirmed'),
        ...env,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  return { at, write, run, has: (...parts) => fs.existsSync(at(...parts)) };
}

test('staging cleanup: imported movie staging copy and folder are deleted', options, (t) => {
  const s = setUp(t);
  const source = s.write('data/torrents/movies/Film.Release/Film.Release.mkv', 'film-bytes');
  s.write('data/torrents/movies/Film.Release/Film.Release.nfo', 'nfo');
  s.write('data/torrents/movies/Film.Release/Screens/screen1.jpg', 'jpg');
  const library = s.write('media/movies/Film (2026)/Film (2026).mkv', 'film-bytes');
  const out = s.run({
    radarr_eventtype: 'Download',
    radarr_moviefile_sourcepath: source,
    radarr_moviefile_path: library,
  });
  assert.match(out, /deleted staging copy/);
  assert.ok(!s.has('data/torrents/movies/Film.Release'));
  assert.ok(s.has('media/movies/Film (2026)/Film (2026).mkv'));
  assert.ok(s.has('data/torrents/movies'), 'category folder stays');
});

test('staging cleanup: episode goes, folder with other episodes stays', options, (t) => {
  const s = setUp(t);
  const source = s.write('data/torrents/tv/Show.S01/Show.S01E01.mkv', 'ep1');
  s.write('data/torrents/tv/Show.S01/Show.S01E02.mkv', 'ep2');
  const library = s.write('media/tv/Show/Season 1/Show - S01E01.mkv', 'ep1');
  s.run({
    sonarr_eventtype: 'Download',
    sonarr_episodefile_sourcepath: source,
    sonarr_episodefile_path: library,
  });
  assert.ok(!s.has('data/torrents/tv/Show.S01/Show.S01E01.mkv'));
  assert.ok(s.has('data/torrents/tv/Show.S01/Show.S01E02.mkv'));
});

test('staging cleanup: anything unverified is kept', options, (t) => {
  const s = setUp(t);
  const source = s.write('data/torrents/movies/Film.Release/Film.Release.mkv', 'film-bytes');
  const library = s.write('media/movies/Film (2026)/Film (2026).mkv', 'short');
  // Size mismatch: the library copy is not the file that was staged.
  assert.match(s.run({ radarr_moviefile_sourcepath: source, radarr_moviefile_path: library }), /sizes differ/);
  assert.ok(s.has('data/torrents/movies/Film.Release/Film.Release.mkv'));
  // Missing library file.
  assert.match(s.run({ radarr_moviefile_sourcepath: source, radarr_moviefile_path: s.at('media/nope.mkv') }), /not found/);
  assert.ok(s.has('data/torrents/movies/Film.Release/Film.Release.mkv'));
  // Source outside the staging roots is never touched.
  const outside = s.write('elsewhere/Film.mkv', 'film-bytes');
  const sameSize = s.write('media/movies/Film (2026)/Film2.mkv', 'film-bytes');
  assert.match(s.run({ radarr_moviefile_sourcepath: outside, radarr_moviefile_path: sameSize }), /outside/);
  assert.ok(s.has('elsewhere/Film.mkv'));
  // Test button and empty environment are harmless.
  assert.match(s.run({ radarr_eventtype: 'Test' }), /test ok/);
  assert.match(s.run({}), /no source or library path/);
});

test('staging cleanup: loose file in a category folder, subtitles keep the folder', options, (t) => {
  const s = setUp(t);
  const loose = s.write('data/torrents/movies/Loose.Film.mp4', 'loose');
  s.write('data/torrents/movies/other.nfo', 'not ours to clear');
  const library = s.write('media/movies/Loose/Loose.mp4', 'loose');
  s.run({ radarr_moviefile_sourcepath: loose, radarr_moviefile_path: library });
  assert.ok(!s.has('data/torrents/movies/Loose.Film.mp4'));
  assert.ok(s.has('data/torrents/movies/other.nfo'), 'category folder is not cleared');

  const source = s.write('data/torrents/movies/Sub.Release/Sub.Release.mkv', 'subfilm');
  s.write('data/torrents/movies/Sub.Release/Sub.Release.ko.srt', 'subs');
  const subLibrary = s.write('media/movies/Sub/Sub.mkv', 'subfilm');
  const out = s.run({ radarr_moviefile_sourcepath: source, radarr_moviefile_path: subLibrary });
  assert.match(out, /unrecognised files remain/);
  assert.ok(!s.has('data/torrents/movies/Sub.Release/Sub.Release.mkv'));
  assert.ok(s.has('data/torrents/movies/Sub.Release/Sub.Release.ko.srt'));
});

test('staging cleanup: only STAGING_CLEANUP=on, or nothing, lets it delete', options, (t) => {
  const s = setUp(t);
  const source = s.write('data/torrents/movies/Film/Film.mkv', 'film');
  const library = s.write('media/movies/Film.mkv', 'film');
  const env = { radarr_moviefile_sourcepath: source, radarr_moviefile_path: library };
  for (const value of ['off', 'OFF', 'false', '0', 'no']) {
    assert.match(s.run({ ...env, STAGING_CLEANUP: value }), /off: STAGING_CLEANUP/);
    assert.ok(fs.existsSync(source), value);
  }
  s.run({ ...env, STAGING_CLEANUP: 'on' });
  assert.ok(!fs.existsSync(source));
  assert.match(fs.readFileSync(s.at('cleanup.log'), 'utf8'), /deleted staging copy/);
});

test('staging cleanup: links are never followed, and the only copy is never deleted', options, (t) => {
  const s = setUp(t);
  const kept = (source, library, why, env = {}) => {
    assert.match(s.run({ radarr_moviefile_sourcepath: source, radarr_moviefile_path: library, ...env }), why);
    assert.ok(fs.existsSync(source), source);
    assert.ok(fs.existsSync(library), library);
  };
  const source = s.write('data/torrents/movies/Film/Film.mkv', 'film');
  const library = s.write('media/movies/Film.mkv', 'film');

  // A linked folder in staging leads elsewhere.
  s.write('elsewhere/Film.mkv', 'film');
  fs.symlinkSync(s.at('elsewhere'), s.at('data/torrents/movies/Linked'));
  kept(s.at('data/torrents/movies/Linked/Film.mkv'), library, /symbolic link in the staging path/);
  fs.symlinkSync(library, s.at('data/torrents/movies/Film/link.mkv'));
  kept(s.at('data/torrents/movies/Film/link.mkv'), library, /symbolic link in the staging path/);

  // The library leads back into staging.
  fs.symlinkSync(source, s.at('media/movies/link.mkv'));
  kept(source, s.at('media/movies/link.mkv'), /library file is a symbolic link/);
  fs.symlinkSync(s.at('data/torrents/movies'), s.at('media/alias'));
  kept(source, s.at('media/alias/Film/Film.mkv'), /hardlinked/);
  kept(source, s.write('data/torrents/movies/library/Film.mkv', 'film'), /library file is in the staging folder/);

  // Hardlinks free nothing.
  const linked = s.write('data/torrents/movies/Hard/Hard.mkv', 'hard');
  fs.linkSync(linked, s.at('media/movies/Hard.mkv'));
  kept(linked, s.at('media/movies/Hard.mkv'), /hardlinked/);

  // Paths that climb, and roots that would match everything.
  kept(`${s.at('data/torrents')}/movies/../movies/Film/Film.mkv`, library, /unsafe path/);
  kept(source, `${s.at('media')}/./movies/Film.mkv`, /unsafe path/);
  for (const roots of ['/', ':', '//:']) kept(source, library, /outside/, { STAGING_CLEANUP_ROOTS: roots });
});

test('staging cleanup: works with the stat of macOS and BSD', linuxOnly, (t) => {
  const s = setUp(t);
  const env = { PATH: `${bsdStat(s.at('bin'))}${path.delimiter}${process.env.PATH}` };
  const run = (source, library) => s.run({ ...env, radarr_moviefile_sourcepath: source, radarr_moviefile_path: library });

  const source = s.write('data/torrents/movies/Film/Film.mkv', 'film');
  assert.match(run(source, s.write('media/movies/Other.mkv', 'other size')), /sizes differ \(staging 4, library 10\)/);
  fs.symlinkSync(s.at('data/torrents/movies'), s.at('media/alias'));
  assert.match(run(source, s.at('media/alias/Film/Film.mkv')), /hardlinked/);
  assert.ok(fs.existsSync(source));
  assert.match(run(source, s.write('media/movies/Film.mkv', 'film')), /deleted staging copy \(4 bytes/);
  assert.ok(!fs.existsSync(source));
});

test('staging cleanup: a category folder of any name is never cleared', options, (t) => {
  const s = setUp(t);
  const source = s.write('data/torrents/radarr/Loose.mkv', 'loose');
  s.write('data/torrents/radarr/Other.Release/other.nfo', 'nfo');
  s.run({ radarr_moviefile_sourcepath: source, radarr_moviefile_path: s.write('media/movies/Loose.mkv', 'loose') });
  assert.ok(!fs.existsSync(source));
  assert.ok(s.has('data/torrents/radarr/Other.Release/other.nfo'));
});

test('staging cleanup: each deletion is recorded for seedbox-pull, or not done', options, (t) => {
  const s = setUp(t);
  const registry = s.at('data/torrents/.import-confirmed');
  const library = s.write('media/movies/Film.mkv', 'film');
  const film = (name) => s.write(`data/torrents/movies/${name}/Film.mkv`, 'film');
  const run = (source, env = {}) => s.run({ radarr_moviefile_sourcepath: source, radarr_moviefile_path: library, ...env });

  run(film('One %s \\n'));
  fs.appendFileSync(registry, 'cut sho'); // a crash in the middle of a line
  run(film('Two'));
  const lines = fs.readFileSync(registry, 'utf8').split('\n');
  assert.equal(lines.length, 4);
  const [name, size, to, time] = lines[0].split('\t');
  assert.deepEqual([name, size, to], ['movies/One %s \\n/Film.mkv', '4', library]);
  assert.ok(Math.abs(time - Date.now() / 1000) < 60, time);
  assert.match(lines[2], /^movies\/Two\/Film\.mkv\t4\t/);

  for (const bad of ['Tab\there', 'Line\nbreak']) {
    const source = film(bad);
    assert.match(run(source), /tab or line break/);
    assert.ok(fs.existsSync(source));
  }
  const source = film('Three');
  assert.match(run(source, { STAGING_CLEANUP_REGISTRY: s.at('no/such/registry') }), /could not be recorded/);
  assert.ok(fs.existsSync(source));
  fs.writeFileSync(s.at('data/torrents/movies/Three/Film.mkv'), 'other size');
  run(source);
  assert.equal(fs.readFileSync(registry, 'utf8').split('\n').length, 4, 'nothing is recorded for a file that is kept');
});

test('staging cleanup: a log that cannot be written does not fail the import', options, (t) => {
  const s = setUp(t);
  assert.match(s.run({ radarr_eventtype: 'Test', STAGING_CLEANUP_LOG: s.at('no/such/folder.log') }), /test ok/);
});

test('staging cleanup: all three containers use the same registry', () => {
  for (const app of ['sonarr', 'radarr', 'seedbox-pull']) {
    const yaml = fs.readFileSync(path.join(REPO_ROOT, `services/${app}.yaml`), 'utf8');
    assert.match(yaml, /STAGING_CLEANUP_REGISTRY: \$\{STAGING_CLEANUP_REGISTRY:-\/data\/torrents\/\.import-confirmed\}/);
  }
  assert.equal(buildEnvValues({}, {}).STAGING_CLEANUP_REGISTRY, '/data/torrents/.import-confirmed');
});

test('staging cleanup: Sonarr and Radarr get the script, read only, and its switch', () => {
  for (const app of ['sonarr', 'radarr']) {
    const yaml = fs.readFileSync(path.join(REPO_ROOT, `services/${app}.yaml`), 'utf8');
    assert.match(yaml, /- \.\/scripts\/staging-cleanup\.sh:\/scripts\/staging-cleanup\.sh:ro/);
    assert.match(yaml, /STAGING_CLEANUP: \$\{STAGING_CLEANUP:-on\}/);
  }
  // The apps start it directly, so it must be executable.
  if (process.platform !== 'win32') assert.ok(fs.statSync(SCRIPT).mode & 0o100);
  assert.equal(buildEnvValues({}, {}).STAGING_CLEANUP, 'on');
  assert.equal(buildEnvValues({}, { STAGING_CLEANUP: 'off' }).STAGING_CLEANUP, 'off');
});

test('staging cleanup: an hr-seed folder is never touched', options, (t) => {
  const s = setUp(t);
  const library = s.write('media/movies/Film/Film.mkv', 'film-bytes');
  for (const folder of ['hr-seed', 'movies/HR-Seed/Film']) {
    const source = s.write(`data/torrents/${folder}/Film.mkv`, 'film-bytes');
    assert.match(s.run({ radarr_moviefile_sourcepath: source, radarr_moviefile_path: library }), /kept: in a folder named hr-seed/);
    assert.ok(fs.existsSync(source));
  }
});
