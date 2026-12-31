'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../..');

// In services/, and used by the app in seedbox mode instead of qBittorrent/Gluetun.
const SEEDBOX_SERVICE = 'seedbox-pull.yaml';

// Memory limits of everything COMPOSE_PROFILES=all starts, as the README says.
const ALL_PROFILE_MEMORY_GB = 21.5;

function tempDir(t) {
  // .native matters on Windows: it expands 8.3 short names (RUNNER~1) the way
  // the async fs.realpath used by the app does; plain realpathSync does not.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'stack-setup-test-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Put a stat that takes only the options of macOS and BSD in a folder, which
 * must come first in PATH. It asks the real one, so that has to be GNU or BusyBox.
 */
function bsdStat(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'stat'), `#!/bin/sh
[ "$1" = -f ] || { echo 'stat: illegal option' >&2; exit 1; }
format="$(printf %s "$2" | sed 's/%z/%s/g; s/%N/%n/g')"
shift 2
PATH="\${PATH#*:}"
exec stat -c "$format" "$@"
`, { mode: 0o755 });
  return dir;
}

const sampleKey =() => crypto.randomBytes(32).toString('base64');

/** Just enough of a page for ui.js and vpn.js to build elements in. */
function fakeDocument() {
  class Element {
    constructor(tag) { Object.assign(this, { tag, attributes: {}, dataset: {}, children: [] }); }
    set className(value) { this.attributes.class = value; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    addEventListener() {}
    append(...nodes) { this.children.push(...nodes); }
    get textContent() { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); }
    all(tag) { return this.children.flatMap((c) => (typeof c === 'string' ? [] : [...(c.tag === tag ? [c] : []), ...c.all(tag)])); }
  }
  const createElement = (tag) => new Element(tag);
  return { createElement, createElementNS: (_ns, tag) => createElement(tag), getElementById: () => null };
}

module.exports = { ALL_PROFILE_MEMORY_GB, bsdStat, fakeDocument, REPO_ROOT, SEEDBOX_SERVICE, sampleKey, tempDir };
