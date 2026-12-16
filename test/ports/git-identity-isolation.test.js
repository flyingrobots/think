import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { ensureGitRepo } from '../../src/git.js';
import { createHermeticThinkEnv, repoRoot } from '../fixtures/runtime.js';
import { createTempDir } from '../fixtures/tmp.js';

/**
 * Think owns no Git identity, and these tests exist to keep it that way.
 *
 * Commits in a mind are made by git-warp, not by Think — no `commit`,
 * `commit-tree`, `write-tree`, `hash-object` or `update-ref` appears anywhere in
 * `src/`. Supplying an author was never Think's job, and both mechanisms tried
 * for it did damage. Writing `user.name` and `user.email` into the target
 * repository rewrote the committer identity of whatever directory Think was
 * handed, so a `THINK_REPO_DIR` aimed at a source checkout left every later
 * commit made by hand in it misattributed. Injecting `-c` overrides persisted
 * nothing, but still relabelled a person's own memory as an address that is not
 * theirs.
 *
 * Nothing reads the author back, so the identity was never load-bearing. A mind
 * commits as whoever Git says the operator is.
 *
 * The regression these pin is any return of imposed identity: a stored `user.*`
 * in a repository Think touched, or a mind commit whose author is not the
 * ambient one.
 */

const HOST_NAME = 'Host Developer';
const HOST_EMAIL = 'host@example.com';
const OPERATOR_NAME = 'Real Operator';
const OPERATOR_EMAIL = 'operator@example.com';
const OPERATOR = `${OPERATOR_NAME} <${OPERATOR_EMAIL}>`;
const CLI = path.join(repoRoot, 'bin', 'think.js');

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function readLocalConfig(dir, key) {
  const result = spawnSync('git', ['-C', dir, 'config', '--local', '--get', key], {
    encoding: 'utf8',
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

/** A repository that already belongs to somebody, with its own identity set. */
async function createHostRepo() {
  const dir = await createTempDir('think-host-repo-');
  git(dir, ['init', '-q']);
  git(dir, ['config', '--local', 'user.name', HOST_NAME]);
  git(dir, ['config', '--local', 'user.email', HOST_EMAIL]);
  return dir;
}

test('ensureGitRepo leaves an existing repository\'s identity untouched', async () => {
  const hostRepo = await createHostRepo();

  await ensureGitRepo(hostRepo);

  assert.equal(
    readLocalConfig(hostRepo, 'user.name'),
    HOST_NAME,
    'Think overwrote the host repository\'s user.name.'
  );
  assert.equal(
    readLocalConfig(hostRepo, 'user.email'),
    HOST_EMAIL,
    'Think overwrote the host repository\'s user.email; commits made by hand in '
    + 'that checkout would be attributed to an address no forge can verify.'
  );
});

test('ensureGitRepo writes no identity into a repository it creates either', async () => {
  const parent = await createTempDir('think-fresh-mind-');
  const mindDir = path.join(parent, 'mind');

  await ensureGitRepo(mindDir);

  assert.equal(
    readLocalConfig(mindDir, 'user.email'),
    null,
    'Identity is per-invocation state and does not belong in stored config.'
  );
  assert.equal(
    readLocalConfig(mindDir, 'user.name'),
    null,
    'Persisting either half of the identity reintroduces the leak.'
  );
});

/**
 * Give the operator an identity the ordinary way — a global git config — and
 * run a real capture against a mind of their own. Think must neither replace
 * that identity nor need to know it exists.
 */
async function captureWithOperatorIdentity() {
  const homeDir = await createTempDir('think-agent-ident-');
  const mindDir = path.join(homeDir, 'mind');
  const globalConfig = path.join(homeDir, 'gitconfig');

  writeFileSync(globalConfig, `[user]\n\tname = ${OPERATOR_NAME}\n\temail = ${OPERATOR_EMAIL}\n`);

  const captured = spawnSync(process.execPath, [CLI, 'identity check'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      ...createHermeticThinkEnv({
        homeDir,
        upstreamUrl: '',
        extraEnv: { THINK_REPO_DIR: mindDir },
      }),
      GIT_CONFIG_GLOBAL: globalConfig,
      GIT_CONFIG_SYSTEM: '/dev/null',
    },
  });

  return { mindDir, captured };
}

test('a real capture commits as the operator, not as anything Think chose', async () => {
  const { mindDir, captured } = await captureWithOperatorIdentity();

  assert.equal(
    captured.status,
    0,
    `Capture failed: ${captured.stderr || captured.stdout}`
  );

  const lines = git(mindDir, ['log', '--all', '--format=%an <%ae>|%cn <%ce>'])
    .split('\n')
    .filter(Boolean);

  assert.ok(lines.length > 0, 'Expected the capture to have written commits.');
  for (const line of lines) {
    assert.equal(
      line,
      `${OPERATOR}|${OPERATOR}`,
      'A mind records its operator\'s own thinking, so its commits carry the '
      + 'operator\'s identity. An imposed author has returned if this fails.'
    );
  }

  assert.equal(
    readLocalConfig(mindDir, 'user.email'),
    null,
    'Think must not have written an identity into the mind to achieve that.'
  );
});
