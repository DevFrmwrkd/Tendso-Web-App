'use strict';

const { realpathSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const path = require('node:path');

const contains = (root, target) => {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
};

function installedModuleRoot(context) {
  const requireFrom = createRequire(path.join(context, 'package.json'));
  const manifest = realpathSync(requireFrom.resolve('react/package.json'));
  let result;
  // pnpm can nest another node_modules inside its store. Metro must see the
  // outer installed root so sibling/transitive dependencies are indexed too.
  for (let directory = path.dirname(manifest); ; directory = path.dirname(directory)) {
    if (path.basename(directory).toLowerCase() === 'node_modules') result = directory;
    if (path.dirname(directory) === directory) break;
  }
  if (!result) throw new Error('React must resolve inside an installed node_modules directory for Metro.');
  return result;
}

function dependencyWatchRoots(appRoot, { projectRoot = appRoot, watchFolders = [] } = {}) {
  const physical = directory => {
    try { return realpathSync(directory); }
    catch (error) { if (error.code === 'ENOENT') return path.resolve(directory); throw error; }
  };
  const covered = [projectRoot, ...watchFolders].map(physical);
  const additions = [];
  // Resolve each React from its own context: the web and native workspaces use
  // different React installations. This only exposes files, never aliases them.
  for (const context of [path.resolve(appRoot, '../..'), path.resolve(appRoot)]) {
    const root = installedModuleRoot(context);
    if (covered.some(directory => contains(directory, root))) continue;
    additions.push(root);
    covered.push(root);
  }
  return additions.length ? [...watchFolders, ...additions] : watchFolders;
}

function sourceRootCacheVersion(appRoot, existingVersion) {
  const identity = createHash('sha256').update(realpathSync(appRoot)).digest('hex');
  return `${existingVersion ?? ''}:tendso-source-root:${identity}`;
}

module.exports = { dependencyWatchRoots, sourceRootCacheVersion };
