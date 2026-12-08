#!/usr/bin/env node
// Build Next directly. Windows cross-drive dependencies use an exact committed projection.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

const owned = new Map();
const git = (repo, args, options = {}) => execFileSync('git', ['--no-replace-objects', '-C', repo, ...args], { encoding: 'utf8', windowsHide: true, ...options });
const below = (root, candidate) => { const value = relative(root, candidate); return value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value); };
export const crossDrive = (project, dependency, platform = process.platform) => platform === 'win32' && win32.parse(project).root.toLowerCase() !== win32.parse(dependency).root.toLowerCase();
const MAX_BATCH_BYTES = 8 * 1024 * 1024;
const MAX_BLOB_BYTES = 512 * 1024 * 1024;

function hashFile(filename) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const descriptor = openSync(filename, 'r');
  try {
    let length;
    while ((length = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, length));
    return hash.digest('hex');
  } finally { closeSync(descriptor); }
}

function materializeBlobs(repo, projection, records, limits) {
  const { batchBytes = MAX_BATCH_BYTES, maxBlobBytes = MAX_BLOB_BYTES } = limits;
  if (!Number.isSafeInteger(batchBytes) || batchBytes < 128 || batchBytes > MAX_BATCH_BYTES || !Number.isSafeInteger(maxBlobBytes) || maxBlobBytes < 1 || maxBlobBytes > MAX_BLOB_BYTES) throw Error('Invalid bounded projection limits.');
  const metadata = git(repo, ['cat-file', '--batch-check'], { input: records.map(record => record.id).join('\n') + '\n', maxBuffer: 8 * 1024 * 1024 }).trimEnd().split('\n');
  if (metadata.length !== records.length) throw Error('Incomplete committed blob-size inventory.');
  for (const [index, record] of records.entries()) {
    const [id, type, sizeText] = metadata[index].split(' ');
    const size = Number(sizeText);
    if (id !== record.id || type !== 'blob' || !Number.isSafeInteger(size) || size < 0) throw Error('Invalid committed blob-size inventory.');
    if (size > maxBlobBytes) throw Error(`Tracked blob ${record.path} is ${size} bytes, above the reviewed ${maxBlobBytes}-byte local projection limit.`);
    record.size = size;
    record.wireBytes = Buffer.byteLength(`${id} blob ${size}\n`) + size + 1;
  }
  projection.materialization = { batchLimitBytes: batchBytes, blobLimitBytes: maxBlobBytes, batches: 0, streamedBlobs: 0, maxBufferedBytes: 0 };
  const recordFile = (record, filename) => {
    if (statSync(filename).size !== record.size) throw Error('Truncated committed blob projection.');
    projection.files.push({ path: record.path, sha256: hashFile(filename) });
  };
  const buffered = batch => {
    if (!batch.length) return;
    const blobs = git(repo, ['cat-file', '--batch'], { input: batch.map(record => record.id).join('\n') + '\n', encoding: null, maxBuffer: batchBytes });
    if (blobs.length > batchBytes) throw Error('Committed blob batch exceeded its bounded buffer.');
    projection.materialization.batches += 1;
    projection.materialization.maxBufferedBytes = Math.max(projection.materialization.maxBufferedBytes, blobs.length);
    let offset = 0;
    for (const record of batch) {
      const end = blobs.indexOf(10, offset);
      const [id, type, lengthText] = blobs.subarray(offset, end).toString('utf8').split(' ');
      const length = Number(lengthText);
      if (end < offset || id !== record.id || type !== 'blob' || length !== record.size) throw Error('Invalid committed blob projection.');
      const bytes = blobs.subarray(end + 1, end + 1 + length);
      if (bytes.length !== length || blobs[end + 1 + length] !== 10) throw Error('Truncated committed blob projection.');
      const filename = resolve(projection.root, record.path);
      mkdirSync(dirname(filename), { recursive: true });
      writeFileSync(filename, bytes, { flag: 'wx' });
      recordFile(record, filename);
      offset = end + 1 + length + 1;
    }
    if (offset !== blobs.length) throw Error('Unexpected trailing committed blob data.');
  };
  let batch = [];
  let size = 0;
  for (const record of records) {
    if (record.wireBytes > batchBytes) {
      buffered(batch); batch = []; size = 0;
      const filename = resolve(projection.root, record.path);
      mkdirSync(dirname(filename), { recursive: true });
      const descriptor = openSync(filename, 'wx');
      let result;
      try {
        result = spawnSync('git', ['--no-replace-objects', '-C', repo, 'cat-file', 'blob', record.id], { stdio: ['ignore', descriptor, 'pipe'], encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true });
      } finally { closeSync(descriptor); }
      if (result.error || result.signal || result.status !== 0) throw Error(`Could not stream committed blob ${record.path}.`);
      projection.materialization.streamedBlobs += 1;
      recordFile(record, filename);
    } else {
      if (size + record.wireBytes > batchBytes) { buffered(batch); batch = []; size = 0; }
      batch.push(record); size += record.wireBytes;
    }
  }
  buffered(batch);
}

function workspaceDirectories(projection) {
  const manifest = JSON.parse(readFileSync(join(projection.root, 'package.json'), 'utf8'));
  const patterns = Array.isArray(manifest.workspaces) ? manifest.workspaces : manifest.workspaces?.packages ?? [];
  const matches = (pattern, directory) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('**', '\0').replaceAll('*', '[^/]*').replaceAll('\0', '.*').replaceAll('?', '[^/]')}$`).test(directory);
  const result = new Map(manifest.name ? [[manifest.name, '.']] : []);
  for (const entry of projection.files) {
    if (!entry.path.endsWith('/package.json')) continue;
    const directory = entry.path.slice(0, -'/package.json'.length);
    if (!patterns.some(pattern => !pattern.startsWith('!') && matches(pattern, directory)) || patterns.some(pattern => pattern.startsWith('!') && matches(pattern.slice(1), directory))) continue;
    const workspace = JSON.parse(readFileSync(join(projection.root, entry.path), 'utf8'));
    if (typeof workspace.name !== 'string' || result.has(workspace.name)) throw Error('Invalid or duplicate committed workspace package name.');
    result.set(workspace.name, directory);
  }
  return result;
}

function cleanHead(repo, sha) {
  if (git(repo, ['rev-parse', 'HEAD']).trim() !== sha || git(repo, ['status', '--porcelain', '--untracked-files=normal']).trim()) throw Error('Next verification requires an unchanged clean committed checkout.');
}

function nextEnvironment(environment) {
  const env = { ...environment, CI: '1', NEXT_TELEMETRY_DISABLED: '1' };
  // Preserved symlinks create duplicate Webpack/React module identities in this fallback.
  if (env.NODE_OPTIONS) env.NODE_OPTIONS = env.NODE_OPTIONS.replace(/(?:^|\s)["']?--preserve-symlinks(?:-main)?["']?(?=\s|$)/g, ' ').trim();
  return env;
}

export function verifyProjection(projection) {
  for (const marker of projection.commonWorkspace?.markers ?? []) {
    if (!lstatSync(marker.path).isFile() || hashFile(marker.path) !== marker.sha256)
      throw Error('Next common-root installation metadata changed during verification.');
  }
  for (const entry of projection.files) {
    const filename = resolve(projection.root, entry.path);
    if (!below(projection.root, filename) || !lstatSync(filename).isFile()) throw Error('Projected tracked source was replaced or escaped.');
    if (hashFile(filename) !== entry.sha256) throw Error(`Next changed tracked source ${entry.path}. Commit the required source/configuration update before pushing.`);
  }
}

const workspaceMarkers = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', '.git'];
const hasWorkspaceMarker = directory => workspaceMarkers.some(marker => {
  try { lstatSync(join(directory, marker)); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
});
const withinModules = directory => directory.split(/[\\/]/).some(part => part.toLowerCase() === 'node_modules');

function sourceSafeCacheParent(repositoryRoot, dependencyRoot) {
  let selected = dirname(dependencyRoot);
  // Check all ancestors: a package/lock/Git boundary can sit above plain folders.
  // Keeping the fresh source outside the outermost boundary also prevents Next
  // and Metro from discovering an unrelated dependency-install workspace.
  for (let directory = dependencyRoot; ; directory = dirname(directory)) {
    const parent = dirname(directory);
    if (directory === repositoryRoot || withinModules(directory) || hasWorkspaceMarker(directory)) {
      if (parent === directory) throw Error('Cannot project source outside a drive-root workspace.');
      selected = parent;
    }
    if (parent === directory) break;
  }
  return realpathSync(selected);
}

function markerLineHash(bytes) {
  // Accept physical CRLF versus committed LF only; preserve every other byte.
  const output = Buffer.allocUnsafe(bytes.length); let length = 0;
  for (let index = 0; index < bytes.length; index++) {
    if (bytes[index] === 13 && bytes[index + 1] === 10) continue;
    output[length++] = bytes[index];
  }
  return createHash('sha256').update(output.subarray(0, length)).digest('hex');
}

function nextCommonWorkspace(repo, sha, dependencyRoot) {
  const root = dirname(dependencyRoot);
  if (basename(dependencyRoot) !== 'node_modules' || below(realpathSync(repo), root) || withinModules(root))
    throw Error('Next common-root cache requires a separate physical installation workspace.');
  try {
    lstatSync(join(root, '.git'));
    throw Error('Next common-root installation must not be a separate Git checkout.');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const markers = [];
  for (const name of ['package.json', 'package-lock.json']) {
    const filename = join(root, name);
    if (!lstatSync(filename).isFile()) throw Error('Next common-root metadata must be regular files.');
    const committed = git(repo, ['show', sha + ':' + name], { encoding: null, maxBuffer: 8 * 1024 * 1024 });
    const committedLineHash = markerLineHash(committed);
    if (markerLineHash(readFileSync(filename)) !== committedLineHash) throw Error('Next common-root installation differs from committed ' + name + '.');
    markers.push({ path: filename, sha256: hashFile(filename), committedLineHash });
  }
  // A higher unrelated workspace would widen Next's automatic security root.
  for (let current = dirname(root); ; current = dirname(current)) {
    if (hasWorkspaceMarker(current)) throw Error('Next common-root cache has an unrelated ancestor workspace.');
    if (dirname(current) === current) break;
  }
  return { root, markers };
}

export function createProjection(repo, sha, moduleDirectories, limits = {}, cacheMode = 'isolated') {
  if (!moduleDirectories.length) throw Error('Missing installed dependency directory.');
  const repositoryRoot = realpathSync(repo);
  const dependencyRoot = realpathSync(moduleDirectories.at(-1).path);
  if (!['isolated', 'next-common-root'].includes(cacheMode)) throw Error('Unknown source projection cache mode.');
  const commonWorkspace = cacheMode === 'next-common-root' ? nextCommonWorkspace(repo, sha, dependencyRoot) : undefined;
  const cacheParent = commonWorkspace?.root ?? sourceSafeCacheParent(repositoryRoot, dependencyRoot);
  const cache = join(cacheParent, '.local-ci-build-cache');
  if (!existsSync(cache)) mkdirSync(cache);
  if (lstatSync(cache).isSymbolicLink() || !lstatSync(cache).isDirectory() || !below(cacheParent, realpathSync(cache))) throw Error('Dependency cache must be a regular bounded directory.');
  if (hasWorkspaceMarker(cache)) throw Error('Dependency cache must not contain workspace or Git markers.');
  const root = mkdtempSync(join(cache, `local-ci-build-${sha.slice(0, 12)}-`));
  const projection = { root, cache: realpathSync(cache), sha, files: [], links: [], ...(commonWorkspace ? { commonWorkspace } : {}) };
  owned.set(root, projection);
  try {
    const records = git(repo, ['ls-tree', '-r', '-z', '--full-tree', sha]).split('\0').filter(Boolean).map(record => {
      const [metadata, ...name] = record.split('\t');
      const [mode, type, id] = metadata.split(' ');
      const path = name.join('\t');
      if (type !== 'blob' || !['100644', '100755'].includes(mode) || path.split('/').some(part => part.toLowerCase() === '.git') || !below(root, resolve(root, path))) throw Error('Cross-drive projection requires regular tracked files inside the repository.');
      return { id, path };
    });
    materializeBlobs(repo, projection, records, limits);
    const workspaces = workspaceDirectories(projection);
    for (const modules of moduleDirectories) {
      const destination = resolve(root, modules.relative, 'node_modules');
      if (!below(root, destination) || existsSync(destination)) throw Error('Unexpected tracked dependency directory in projection.');
      mkdirSync(destination, { recursive: true });
      const link = (source, target, packageName) => {
        const actual = realpathSync(source);
        const trackedLocal = below(repositoryRoot, actual) && !withinModules(actual);
        const projected = workspaces.has(packageName) ? resolve(root, workspaces.get(packageName)) : trackedLocal ? resolve(root, relative(repositoryRoot, actual)) : actual;
        if ((workspaces.has(packageName) || trackedLocal) && !existsSync(projected)) throw Error('Workspace dependency does not bind to projected tracked source.');
        if (commonWorkspace && !below(commonWorkspace.root, projected)) throw Error('Next dependency escapes its per-installation common root.');
        if (!statSync(actual).isDirectory()) throw Error('Installed dependency entry must be a directory.');
        symlinkSync(projected, target, 'junction');
        projection.links.push(target);
      };
      for (const entry of readdirSync(modules.path)) {
        if (entry.startsWith('.')) continue;
        if (entry.startsWith('@')) {
          const scope = join(destination, entry);
          mkdirSync(scope);
          for (const name of readdirSync(join(modules.path, entry))) link(join(modules.path, entry, name), join(scope, name), `${entry}/${name}`);
        } else link(join(modules.path, entry), join(destination, entry), entry);
      }
    }
    verifyProjection(projection);
    return projection;
  } catch (error) { cleanupProjection(projection); throw error; }
}

export function cleanupProjection(projection) {
  if (owned.get(projection.root) !== projection || dirname(projection.root) !== projection.cache || !basename(projection.root).startsWith('local-ci-build-') || realpathSync(projection.root) !== projection.root || !below(projection.cache, projection.root)) throw Error('Refusing cleanup outside the fresh owned build directory.');
  const unlinkOnly = directory => {
    for (const entry of readdirSync(directory)) {
      const filename = resolve(directory, entry);
      if (!below(projection.root, filename)) throw Error('Unexpected build cleanup path.');
      const info = lstatSync(filename);
      if (info.isSymbolicLink()) unlinkSync(filename);
      else if (info.isDirectory()) unlinkOnly(filename);
    }
  };
  unlinkOnly(projection.root);
  // All dependency junctions are unlinked first. The checked target is this fresh child only.
  rmSync(projection.root, { recursive: true, force: true, maxRetries: 3 });
  owned.delete(projection.root);
}

export function buildNext(projectRelative = '.', environment = process.env) {
  const repo = realpathSync(git(process.cwd(), ['rev-parse', '--show-toplevel']).trim());
  if (isAbsolute(projectRelative)) throw Error('Use a repository-relative Next application directory.');
  const project = realpathSync(resolve(repo, projectRelative));
  if (!below(repo, project)) throw Error('Next application must remain inside the checkout.');
  const sha = git(repo, ['rev-parse', 'HEAD']).trim();
  cleanHead(repo, sha);
  const manifest = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8'));
  // Compile Next only; keep the deployment recipe pinned without invoking its nested installer.
  if (manifest.scripts?.build !== 'cd astro-site-template && npm install --omit=dev && cd .. && next build') throw Error('Review the local build profile: the committed Tendso deployment recipe changed.');
  const require = createRequire(join(project, 'package.json'));
  const nextPackage = realpathSync(require.resolve('next/package.json'));
  const cli = join(dirname(nextPackage), 'dist/bin/next');
  const env = nextEnvironment(environment);
  let projection;
  let result;
  try {
    let cwd = project;
    if (crossDrive(project, nextPackage)) {
      const modules = [];
      for (let directory = project; below(repo, directory); directory = dirname(directory)) {
        const installed = join(directory, 'node_modules');
        if (existsSync(installed)) modules.push({ path: realpathSync(installed), relative: relative(repo, directory) });
        if (directory === repo) break;
      }
      projection = createProjection(repo, sha, modules, {}, 'next-common-root');
      cwd = resolve(projection.root, relative(repo, project));
      console.log(`[local build] Exact tracked ${sha} projected onto the installed dependency drive.`);
    }
    result = spawnSync(process.execPath, [cli, 'build'], { cwd, env, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (projection) {
      verifyProjection(projection);
      const receipt = join(projection.cache, `${basename(projection.root)}.proof.json`);
      writeFileSync(receipt, JSON.stringify({ sha, project: relative(repo, project), sourceFiles: projection.files, materialization: projection.materialization, commonWorkspace: projection.commonWorkspace, sourceUnchanged: true, exitCode: result.status, signal: result.signal }, null, 2), { flag: 'wx' });
      console.log(`[local build] Source proof: ${receipt}`);
    }
    cleanHead(repo, sha);
  } finally {
    try { cleanHead(repo, sha); } finally { if (projection) cleanupProjection(projection); }
  }
  return result.signal ? 1 : result.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length > 3) throw Error('Usage: node .ci/build-next.mjs [relative-app-directory]');
    process.exitCode = buildNext(process.argv[2]);
  } catch (error) { console.error(`Local Next build could not complete: ${error.message}`); process.exitCode = 1; }
}
