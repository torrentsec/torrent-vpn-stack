'use strict';

// Recyclarr 9 no longer has the include templates that the starter config from
// before 1.4.1 consists of, so it cannot sync with that file.

const VALUE = '((?:![a-z_]+ )?(?:"[^"\\n]*"|\'[^\'\\n]*\'|[^\\s"\']\\S*))';
const section = (app) => `(?:${app}:\\n +([\\w-]+):\\n +base_url: *${VALUE}\\n +api_key: *${VALUE}\\n +include:\\n *- *template: *${app}-remux-web-1080p\\n)?`;
// Exactly what was shipped, apart from names, addresses, keys and a deleted section.
const STARTER = new RegExp(`^${section('sonarr')}${section('radarr')}$`);

/** The lines that mean something: no comments, blank lines or trailing spaces. */
const bare = (text) => text.replace(/^\uFEFF/, '').split(/\r?\n/)
  .map((line) => line.replace(/(?:^|[ \t]+)#.*$/, '').trimEnd())
  .filter(Boolean).map((line) => `${line}\n`).join('');

/** Whether a config still asks for an include template. */
const usesIncludeTemplates = (text) => /^ *- *\{? *template:/m.test(bare(text ?? ''));

/**
 * The new starter config with the names, addresses and keys of an old one, or
 * null if the old one is anything other than the starter config, or the new one
 * is not usable. A section that was deleted stays deleted.
 */
function migrateStarterConfig(text, template) {
  const match = STARTER.exec(bare(text));
  if (!match || !match[0] || usesIncludeTemplates(template)) return null;
  const old = {};
  if (match[1]) old.sonarr = { name: match[1], base_url: match[2], api_key: match[3] };
  if (match[4]) old.radarr = { name: match[4], base_url: match[5], api_key: match[6] };

  const out = [];
  const filled = [];
  let app = null;
  let todo = null; // what is still to be filled in for this app
  for (const line of template.split(/\r?\n/)) {
    const top = /^([a-z_]+):/.exec(line)?.[1];
    if (top) {
      app = top;
      todo = old[app] ? { ...old[app] } : null;
      if (todo) filled.push(todo);
    }
    const dropped = (app === 'sonarr' || app === 'radarr') && !old[app];
    if (dropped && (top || /^\s+\S/.test(line))) continue;
    const [, indent, key] = /^( +)([\w-]+):/.exec(line) ?? [];
    if (todo?.name && key) {
      out.push(`${indent}${todo.name}:`);
      delete todo.name;
    } else if (todo && (key === 'base_url' || key === 'api_key') && todo[key]) {
      out.push(`${indent}${key}: ${todo[key]}`);
      delete todo[key];
    } else out.push(line);
  }
  const complete = filled.length === Object.keys(old).length && filled.every((rest) => !Object.keys(rest).length);
  return complete ? out.join('\n') : null;
}

module.exports = { migrateStarterConfig, usesIncludeTemplates };
