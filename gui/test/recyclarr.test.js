'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const install = require('../src/core/install');
const { migrateStarterConfig, usesIncludeTemplates } = require('../src/core/recyclarr');
const { recyclarrConfig, wireApps } = require('../src/core/wiring');
const { REPO_ROOT, sampleKey, tempDir } = require('./helpers');

const [SONARR_KEY, RADARR_KEY] = ['a'.repeat(32), 'b'.repeat(32)];
const oldSection = (app, name, port, key) => `${app}:
  ${name}:
    base_url: http://${app}:${port}
    api_key: ${key}
    include:
      - template: ${app}-remux-web-1080p
`;
const OLD_SONARR = oldSection('sonarr', 'tv', 8989, SONARR_KEY);
const OLD_RADARR = oldSection('radarr', 'movies', 7878, RADARR_KEY);
const OLD = `# Recyclarr starter config\n#\n\n${OLD_SONARR}\n${OLD_RADARR}`;

// The shape of a Recyclarr 9 config; not the real profiles.
const TEMPLATE = `# New starter config

sonarr:
  tv:
    base_url: http://sonarr:8989
    api_key: PUT-YOUR-SONARR-API-KEY-HERE

    quality_definition:
      type: series
    quality_profiles:
      - trash_id: sonarr-profile # Name
        reset_unmatched_scores:
          enabled: true

radarr:
  movies:
    base_url: http://radarr:7878
    api_key: PUT-YOUR-RADARR-API-KEY-HERE

    quality_definition:
      type: movie
    custom_format_groups:
      add:
        - trash_id: radarr-group
`;
const FILLED = TEMPLATE.replace('PUT-YOUR-SONARR-API-KEY-HERE', SONARR_KEY).replace('PUT-YOUR-RADARR-API-KEY-HERE', RADARR_KEY);

test('the shipped template works with Recyclarr 9 and with the wiring', () => {
  const text = fs.readFileSync(path.join(REPO_ROOT, 'config-templates/recyclarr.yml'), 'utf8');
  assert.equal(usesIncludeTemplates(text), false, 'Recyclarr 9 has no include templates');
  assert.match(text, /OVERWRITES/);
  for (const part of ['quality_definition:', 'quality_profiles:', 'custom_format_groups:']) assert.equal(text.split(part).length, 3, part);
  const filled = recyclarrConfig(text, { sonarrKey: SONARR_KEY, radarrKey: RADARR_KEY });
  assert.equal(filled.placeholdersLeft, false);
  assert.equal(migrateStarterConfig(OLD, text), filled.text);
});

test('an old starter config becomes the new one with its own names, addresses and keys', () => {
  assert.equal(migrateStarterConfig(OLD, TEMPLATE), FILLED);
  assert.equal(migrateStarterConfig(OLD.replaceAll('\n', '\r\n'), TEMPLATE), FILLED);
  assert.equal(migrateStarterConfig(FILLED, TEMPLATE), null, 'once');
  const own = OLD.replace('  tv:', '  shows:').replace('http://sonarr:8989', '"http://nas:8989/sonarr" # mine').replace(RADARR_KEY, '!env_var RADARR_KEY');
  assert.equal(migrateStarterConfig(own, TEMPLATE), FILLED
    .replace('  tv:', '  shows:').replace('http://sonarr:8989', '"http://nas:8989/sonarr"').replace(RADARR_KEY, '!env_var RADARR_KEY'));
});

test('a section that was deleted stays deleted', () => {
  const sonarr = migrateStarterConfig(OLD_SONARR, TEMPLATE);
  assert.match(sonarr, new RegExp(`api_key: ${SONARR_KEY}`));
  assert.doesNotMatch(sonarr, /radarr/);
  const radarr = migrateStarterConfig(OLD_RADARR, TEMPLATE);
  assert.match(radarr, new RegExp(`api_key: ${RADARR_KEY}`));
  assert.doesNotMatch(radarr, /sonarr/);
});

test('any other config is left alone', () => {
  for (const text of [
    '', '# nothing\n', TEMPLATE,
    `${OLD}    delete_old_custom_formats: true\n`,
    `${OLD}      - template: radarr-custom\n`,
    OLD.replace('sonarr-remux-web-1080p', 'sonarr-web-2160p'),
    OLD.replace('sonarr:\n', 'sonarr:\n  second:\n    base_url: http://x\n'),
  ]) assert.equal(migrateStarterConfig(text, TEMPLATE), null, text);
  assert.equal(migrateStarterConfig(OLD, OLD), null, 'a template that has the same problem is no use');
  assert.equal(usesIncludeTemplates(OLD), true);
  assert.equal(usesIncludeTemplates('#   - template: x\n'), false);
  assert.equal(usesIncludeTemplates(null), false);
});

async function setup(t) {
  const homedir = tempDir(t);
  const installDir = path.join(homedir, 'stack-setup');
  await install.writeInstall({ installDir, templateDir: REPO_ROOT, homedir, choices: { wireguardPrivateKey: sampleKey(), services: ['sonarr'] } });
  const templateDir = path.join(homedir, 'template');
  for (const file of install.TEMPLATE_FILES) {
    fs.mkdirSync(path.dirname(path.join(templateDir, file)), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, file), path.join(templateDir, file));
  }
  fs.mkdirSync(path.join(templateDir, 'config-templates'));
  fs.writeFileSync(path.join(templateDir, 'config-templates/recyclarr.yml'), TEMPLATE);
  return {
    installDir,
    file: path.join(installDir, 'config/recyclarr/recyclarr.yml'),
    refresh: () => install.refreshStackFiles({ installDir, templateDir, homedir }),
  };
}

test('a refresh updates an old starter config once, with a private backup', async (t) => {
  const s = await setup(t);
  fs.writeFileSync(s.file, OLD);
  const { lines } = await s.refresh();
  assert.equal(lines.length, 1);
  assert.match(lines[0], /Updated the Recyclarr config/);
  assert.ok(!lines[0].includes(SONARR_KEY));
  assert.equal(fs.readFileSync(s.file, 'utf8'), FILLED);
  const [folder] = fs.readdirSync(path.join(s.installDir, 'backups'));
  const backup = path.join(s.installDir, 'backups', folder, 'recyclarr.yml');
  assert.equal(fs.readFileSync(backup, 'utf8'), OLD);
  if (process.platform !== 'win32') assert.equal(fs.statSync(backup).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(s.file)), ['recyclarr.yml']);
  assert.deepEqual((await s.refresh()).lines, []);
});

test('a refresh leaves a changed config alone, and the wiring says what to do', async (t) => {
  const s = await setup(t);
  const own = `${OLD}    delete_old_custom_formats: true\n`;
  fs.writeFileSync(s.file, own);
  assert.deepEqual((await s.refresh()).lines, []);
  assert.equal(fs.readFileSync(s.file, 'utf8'), own);
  assert.ok(!fs.existsSync(path.join(s.installDir, 'backups')));
  const wire = async () => (await wireApps({ services: ['recyclarr'], configDir: path.join(s.installDir, 'config') }))
    .filter((r) => r.action === 'Quality profile settings').map((r) => r.status);
  assert.deepEqual(await wire(), ['manual']);
  fs.writeFileSync(s.file, FILLED);
  assert.deepEqual(await wire(), []);
});
