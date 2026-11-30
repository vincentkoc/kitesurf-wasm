import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { prepareUpstreamSource } from '../scripts/upstream-source.mjs';

function fixture(t) {
  const repository = mkdtempSync(join(tmpdir(), 'kitesurf-source-'));
  const cache = join(repository, 'cache');
  t.after(() => rmSync(repository, { recursive: true, force: true }));
  const git = (args, cwd = repository) => execFileSync('git', ['-C', cwd, ...args],
    { encoding: 'utf8' }).trim();
  git(['init', '-q']);
  git(['config', 'user.email', 'fixture@example.invalid']);
  git(['config', 'user.name', 'Fixture']);
  writeFileSync(join(repository, 'source.txt'), 'first\n');
  git(['add', 'source.txt']);
  git(['-c', 'commit.gpgsign=false', 'commit', '-qm', 'first']);
  const lock = { repository, commit: git(['rev-parse', 'HEAD']) };
  return { repository, cache, git, lock };
}

test('an explicit checkout must have the exact revision and a clean index and worktree', (t) => {
  const { repository, git, lock } = fixture(t);
  const source = join(repository, 'source.txt');
  prepareUpstreamSource(repository, lock);
  assert.throws(() => prepareUpstreamSource(repository, { ...lock, commit: '0'.repeat(40) }),
    /exact pinned/);
  writeFileSync(source, 'operator edit\n');
  assert.throws(() => prepareUpstreamSource(repository, lock), /operator changes/);
  git(['add', 'source.txt']);
  writeFileSync(source, 'first\n');
  assert.throws(() => prepareUpstreamSource(repository, lock), /operator changes/);
  assert.equal(git(['show', ':source.txt']), 'operator edit');
  assert.equal(readFileSync(source, 'utf8'), 'first\n');
});

test('a managed cache fetches an advanced pin and preserves prior work on refusal', (t) => {
  const { repository, cache, git, lock } = fixture(t);
  const managed = { managed: true };
  prepareUpstreamSource(cache, lock, managed);
  const old = git(['rev-parse', 'HEAD'], cache);
  writeFileSync(join(repository, 'source.txt'), 'second\n');
  git(['-c', 'commit.gpgsign=false', 'commit', '-qam', 'second']);
  const next = { ...lock, commit: git(['rev-parse', 'HEAD']) };
  writeFileSync(join(cache, 'source.txt'), 'operator edit\n');
  assert.throws(() => prepareUpstreamSource(cache, next, managed), /operator changes/);
  assert.equal(git(['rev-parse', 'HEAD'], cache), old);
  assert.equal(readFileSync(join(cache, 'source.txt'), 'utf8'), 'operator edit\n');
  git(['restore', 'source.txt'], cache);
  prepareUpstreamSource(cache, next, managed);
  assert.equal(git(['rev-parse', 'HEAD'], cache), next.commit);
  assert.equal(readFileSync(join(cache, 'source.txt'), 'utf8'), 'second\n');
});

test('a managed cache migrates exactly its recorded patch once, including added files', (t) => {
  const { cache, git, lock } = fixture(t);
  const managed = { managed: true };
  prepareUpstreamSource(cache, lock, managed);
  const added = join(cache, 'added.txt');
  const source = join(cache, 'source.txt');
  writeFileSync(source, 'patched\n');
  writeFileSync(added, 'package file\n');
  git(['add', 'source.txt', 'added.txt'], cache);
  const tree = git(['write-tree'], cache);
  git(['reset', '-q', 'HEAD'], cache);
  git(['add', '-N', 'added.txt'], cache);
  const receipt = git(['rev-parse', '--path-format=absolute', '--git-path',
    'kitesurf-package-patch.json'], cache);
  writeFileSync(receipt, JSON.stringify({ commit: lock.commit, tree }));
  assert.throws(() => prepareUpstreamSource(cache, lock), /operator changes/);
  writeFileSync(source, 'operator edit\n');
  assert.throws(() => prepareUpstreamSource(cache, lock, managed), /operator changes/);
  git(['add', 'source.txt'], cache);
  writeFileSync(source, 'patched\n');
  assert.throws(() => prepareUpstreamSource(cache, lock, managed), /operator changes/);
  assert.equal(git(['show', ':source.txt'], cache), 'operator edit');
  assert.ok(existsSync(receipt));
  git(['reset', '-q', 'HEAD', '--', 'source.txt'], cache);
  prepareUpstreamSource(cache, lock, managed);
  prepareUpstreamSource(cache, lock, managed);
  assert.equal(existsSync(receipt), false);
  assert.equal(existsSync(added), false);
  assert.equal(readFileSync(source, 'utf8'), 'first\n');
  assert.equal(git(['status', '--porcelain'], cache), '');
});
