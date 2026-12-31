'use strict';

// Keeps .github/images/compose.yaml, the list Dependabot updates, and the files
// that really use those images the same. Without an option it only compares.
//   node scripts/image-pins.js --write   copy digests from the list into the files
//   node scripts/image-pins.js --list    make the list again from the files

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const LIST = '.github/images/compose.yaml';
// The port-sync add-on is an image too, but not on an "image:" line.
const MOD_FILES = Object.freeze(['services/qbittorrent.yaml', 'gui/src/core/providers.js', '.env.example']);
const PINNED = /([a-z0-9][a-z0-9./-]*\/[a-z0-9./-]+|[a-z0-9-]+):([\w.-]+)@(sha256:[0-9a-f]{64})/g;

const read = (file, root) => fs.readFileSync(path.join(root, file), 'utf8');

/** Every file with a pinned image in it, apart from the list. */
function pinnedFiles(root = ROOT) {
  return [...new Set([...fs.readdirSync(path.join(root, 'services')).filter((f) => f.endsWith('.yaml')).map((f) => `services/${f}`), ...MOD_FILES])];
}

/** All pins in a text, as { image, tag, digest }. */
const pinsIn = (text) => [...text.matchAll(PINNED)].map(([, image, tag, digest]) => ({ image, tag, digest }));

function listText(root = ROOT) {
  const pins = new Map(pinnedFiles(root).flatMap((f) => pinsIn(read(f, root))).map((p) => [p.image, p]));
  const lines = [...pins.values()].sort((a, b) => a.image.localeCompare(b.image, 'en'))
    .flatMap(({ image, tag, digest }) => [`  ${image.split('/').pop()}:`, `    image: ${image}:${tag}@${digest}`]);
  return ['# Not run by anything. A list of the images in services/, for Dependabot; see', '# .github/dependabot.yml and gui/scripts/image-pins.js.', 'services:', ...lines, ''].join('\n');
}

/** Files whose pins differ from the list, with the text they should have. */
function outdated(root = ROOT) {
  const wanted = new Map(pinsIn(read(LIST, root)).map((p) => [p.image, p]));
  return pinnedFiles(root).flatMap((file) => {
    const text = read(file, root);
    const next = text.replace(PINNED, (all, image) => {
      const pin = wanted.get(image);
      return pin ? `${image}:${pin.tag}@${pin.digest}` : all;
    });
    return next === text ? [] : [{ file, next }];
  });
}

if (require.main === module) {
  if (process.argv[2] === '--list') {
    fs.mkdirSync(path.dirname(path.join(ROOT, LIST)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, LIST), listText());
  } else {
    const work = outdated();
    for (const { file, next } of work) {
      console.log(file);
      if (process.argv[2] === '--write') fs.writeFileSync(path.join(ROOT, file), next);
    }
    if (work.length && process.argv[2] !== '--write') process.exitCode = 1;
  }
}

module.exports = { LIST, listText, outdated, pinnedFiles, pinsIn };
