import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

function restoreLegacyPatch(upstream, git) {
  const receipt = git(['rev-parse', '--path-format=absolute', '--git-path', 'kitesurf-package-patch.json']);
  if (!existsSync(receipt)) return;
  const { commit, tree } = JSON.parse(readFileSync(receipt, 'utf8'));
  if (!/^[a-f0-9]{40}$/.test(commit) || !/^[a-f0-9]{40}$/.test(tree) ||
      git(['rev-parse', 'HEAD']) !== commit) throw new Error('Managed patch receipt does not match upstream');
  // Restore only a recorded package-owned patch, never operator work or staged edits.
  for (const args of [
    ['diff', '--quiet', '--no-ext-diff', '--no-textconv', tree, '--'],
    ['diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv', commit, '--'],
  ]) {
    const result = spawnSync('git', ['-C', upstream, ...args], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error('Managed upstream contains operator changes; preserving them');
  }
  // The staged index was verified clean above; also drop intent-to-add entries for added files.
  git(['restore', '--source=' + commit, '--staged', '--worktree', '--', '.']);
  rmSync(receipt);
}

export function prepareUpstreamSource(upstream, { repository, commit }, { managed = false } = {}) {
  const git = args => execFileSync('git', ['-C', upstream, ...args], { encoding: 'utf8' }).trim();
  const requireClean = () => {
    if (git(['status', '--porcelain', '--untracked-files=no', '--ignore-submodules=none'])) {
      throw new Error('Upstream contains staged or unstaged operator changes; preserving them');
    }
  };

  if (managed) {
    if (existsSync(join(upstream, '.git'))) {
      restoreLegacyPatch(upstream, git);
      requireClean();
    } else {
      mkdirSync(dirname(upstream), { recursive: true });
      execFileSync('git', ['clone', '--filter=blob:none', '--no-checkout', repository, upstream],
        { stdio: 'inherit' });
    }
    // An existing build cache can predate the pinned revision.
    if (spawnSync('git', ['-C', upstream, 'cat-file', '-e', commit + '^{commit}']).status !== 0) {
      git(['fetch', '--no-tags', '--no-prune', 'origin', commit]);
    }
    git(['checkout', '--no-overwrite-ignore', '--detach', commit]);
  }

  if (git(['rev-parse', 'HEAD']) !== commit) {
    throw new Error('Build requires the exact pinned upstream revision');
  }
  requireClean();
}
