'use strict';
const test=require('node:test'); const assert=require('node:assert/strict');
const fs=require('node:fs'); const path=require('node:path');
const install=require('../src/core/install');
const {REPO_ROOT,sampleKey,tempDir}=require('./helpers');
const {PORT_SYNC_MOD,UNPINNED_PORT_SYNC_MOD}=require('../src/core/providers');
async function setup(t){const homedir=tempDir(t);const installDir=path.join(homedir,'stack-setup');
 await install.writeInstall({installDir,templateDir:REPO_ROOT,homedir,choices:{wireguardPrivateKey:sampleKey(),services:['sonarr']}});
 return {homedir,installDir};}
test('stale script refreshed, personal untouched, backup, idempotent',async(t)=>{
 const s=await setup(t);
 fs.writeFileSync(path.join(s.installDir,'scripts/seedbox-pull.sh'),'old\n');
 fs.writeFileSync(path.join(s.installDir,'compose.override.yaml'),'mine\n');
 fs.mkdirSync(path.join(s.installDir,'config/sonarr'),{recursive:true});
 fs.writeFileSync(path.join(s.installDir,'config/sonarr/x'),'keep');
 const env=fs.readFileSync(path.join(s.installDir,'.env'),'utf8');
 const r=await install.refreshStackFiles({installDir:s.installDir,templateDir:REPO_ROOT,homedir:s.homedir});
 assert.deepEqual(r.updated,['scripts/seedbox-pull.sh']);
 assert.match(fs.readFileSync(path.join(s.installDir,'scripts/seedbox-pull.sh'),'utf8'),/HEADERS/);
 assert.equal(fs.readFileSync(path.join(r.backupPath,'scripts/seedbox-pull.sh'),'utf8'),'old\n');
 assert.equal(fs.readFileSync(path.join(s.installDir,'compose.override.yaml'),'utf8'),'mine\n');
 assert.equal(fs.readFileSync(path.join(s.installDir,'config/sonarr/x'),'utf8'),'keep');
 assert.equal(fs.readFileSync(path.join(s.installDir,'.env'),'utf8'),env);
 assert.deepEqual((await install.refreshStackFiles({installDir:s.installDir,templateDir:REPO_ROOT,homedir:s.homedir})).updated,[]);
});
test('missing restored',async(t)=>{const s=await setup(t);fs.rmSync(path.join(s.installDir,'compose.yaml'));
 const r=await install.refreshStackFiles({installDir:s.installDir,templateDir:REPO_ROOT,homedir:s.homedir});
 assert.ok(r.restored.includes('compose.yaml'));});
test('accumulation audit lists sizes, clean keeps newest backup, never config/env/media',async(t)=>{
 const s=await setup(t);
 for(const n of ['stack-files-20260101','stack-files-20260202']){fs.mkdirSync(path.join(s.installDir,'backups',n),{recursive:true});fs.writeFileSync(path.join(s.installDir,'backups',n,'x'),'12345');}
 fs.writeFileSync(path.join(s.installDir,'old.log'),'log');
 const dl=path.join(s.homedir,'Downloads');fs.mkdirSync(dl);
 fs.writeFileSync(path.join(dl,'Stack-Setup-1.0.0-x64.exe'),'installer');
 fs.mkdirSync(path.join(dl,'Old Stack Setup installers'));fs.writeFileSync(path.join(dl,'Old Stack Setup installers','y'),'q');
 fs.mkdirSync(path.join(s.installDir,'data/media'),{recursive:true});fs.writeFileSync(path.join(s.installDir,'data/media/movie.mkv'),'media');
 const audit=await install.auditAccumulation({installDir:s.installDir,installerFolders:[dl],homedir:s.homedir});
 assert.ok(audit.items.length>=4); assert.ok(audit.removableBytes>0);
 assert.ok(audit.items.find(i=>i.keep).path.endsWith('20260202'));
 const r=await install.cleanAccumulation({installDir:s.installDir,installerFolders:[dl],homedir:s.homedir});
 assert.ok(r.freedBytes>0);
 assert.ok(fs.existsSync(path.join(s.installDir,'backups/stack-files-20260202/x')));
 assert.ok(!fs.existsSync(path.join(s.installDir,'backups/stack-files-20260101')));
 assert.ok(fs.existsSync(path.join(s.installDir,'data/media/movie.mkv')));
 assert.ok(fs.existsSync(path.join(s.installDir,'.env')));
});

test('an older .env gets the key Recyclarr 9 needs, once, and nothing else changes', async (t) => {
  const s = await setup(t);
  const file = path.join(s.installDir, '.env');
  const older = fs.readFileSync(file, 'utf8').replace(/\n# [^\n]*\nRECYCLARR_API_KEY=.*\n/, '');
  assert.doesNotMatch(older, /RECYCLARR/);
  fs.writeFileSync(file, older);
  const refresh = () => install.refreshStackFiles({ installDir: s.installDir, templateDir: REPO_ROOT, homedir: s.homedir });
  assert.match((await refresh()).lines.join(' '), /key that Recyclarr needs/);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.startsWith(older.trimEnd()));
  assert.match(text, /^RECYCLARR_API_KEY=[A-Za-z0-9]{32}$/m);
  assert.deepEqual((await refresh()).lines, []);
  assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('an add-on without a digest in .env is pinned, also when no file is old', async (t) => {
  const s = await setup(t);
  const file = path.join(s.installDir, '.env');
  const before = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, before.replace(`PORT_SYNC_MOD=${PORT_SYNC_MOD}`, `PORT_SYNC_MOD=${UNPINNED_PORT_SYNC_MOD}`));
  const refresh = () => install.refreshStackFiles({ installDir: s.installDir, templateDir: REPO_ROOT, homedir: s.homedir });
  assert.match((await refresh()).lines.join(' '), /Updated \.env/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual((await refresh()).lines, []);
});
