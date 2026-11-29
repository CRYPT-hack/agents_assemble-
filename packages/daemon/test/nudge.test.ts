import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { Workspace } from '@assemble/core';

import { Nudger } from '../dist/index.js';

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'assemble-nudge-'));
  const git = (args: string[]): void => void execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Assemble Test']);
  writeFileSync(join(dir, 'README.md'), '# fixture\n');
  git(['add', '.']);
  git(['commit', '-m', 'initial']);
  return dir;
}

/** A runtime stand-in: records what would have been typed at whom. */
class FakeRuntime {
  readonly typed: Array<{ handle: string; data: string }> = [];
  readonly live = new Set<string>();

  isRunning(handle: string): boolean {
    return this.live.has(handle);
  }

  write(handle: string, data: string): void {
    if (!this.live.has(handle)) throw new Error(`${handle} is not running`);
    this.typed.push({ handle, data });
  }

  typedAt(handle: string): string {
    return this.typed
      .filter((entry) => entry.handle === handle)
      .map((entry) => entry.data)
      .join('');
  }
}

describe('waking an agent that has been spoken to', () => {
  let repo: string;
  let workspace: Workspace;
  let runtime: FakeRuntime;
  let nudger: Nudger;

  beforeEach(async () => {
    repo = makeRepo();
    workspace = await Workspace.open({ cwd: repo });

    await workspace.crew.enlist({ agentId: 'claude', handle: 'boss', role: 'manager', mission: 'run it' });
    await workspace.crew.enlist({ agentId: 'codex', handle: 'hands', role: 'builder', mission: 'build it' });
    await workspace.crew.enlist({ agentId: 'shell', handle: 'plain', role: 'builder', mission: 'no bus' });

    runtime = new FakeRuntime();
    for (const handle of ['boss', 'hands', 'plain']) runtime.live.add(handle);

    // No quiet window and no timer: the test drives the clock by calling tick.
    nudger = new Nudger(workspace, runtime as never, { quietMs: 0 });
  });

  afterEach(() => {
    nudger.stop();
    workspace.close();
    rmSync(repo, { recursive: true, force: true });
  });

  it('wakes the member a message was addressed to', () => {
    workspace.bus.send({ from: 'boss', to: ['hands'], subject: 'start with the parser' });
    nudger.tick();

    assert.match(runtime.typedAt('hands'), /check_inbox/);
    assert.match(runtime.typedAt('hands'), /from boss/);
  });

  it('leaves everyone else alone', () => {
    workspace.bus.send({ from: 'boss', to: ['hands'], subject: 'start with the parser' });
    nudger.tick();

    assert.equal(runtime.typedAt('boss'), '');
    assert.equal(runtime.typedAt('plain'), '');
  });

  it('does not wake the room for a broadcast', () => {
    workspace.bus.send({ from: 'boss', subject: 'standup in five' });
    nudger.tick();

    assert.equal(runtime.typed.length, 0, 'a broadcast wakes nobody');
  });

  it('never types at a member whose stdin is a command line', () => {
    // A plain shell reads commands, not prompts. Writing a message body into
    // it would run the message. Its mail waits for the operator instead.
    workspace.bus.send({ from: 'boss', to: ['plain'], subject: 'rm -rf /', body: 'do not run this' });
    nudger.tick();

    assert.equal(runtime.typedAt('plain'), '', 'nothing was typed at the shell');
    assert.equal(workspace.bus.unreadCount('plain') > 0, true, 'and the mail is still waiting');
  });

  it('hands the message itself to a promptable agent that cannot fetch it', async () => {
    await workspace.crew.enlist({
      agentId: 'aider',
      handle: 'nobus',
      role: 'builder',
      mission: 'no bus, but takes a prompt',
    });
    runtime.live.add('nobus');

    workspace.bus.send({ from: 'boss', to: ['nobus'], subject: 'look at the logs', body: 'in /tmp/run.log' });
    nudger.tick();

    const typed = runtime.typedAt('nobus');
    assert.match(typed, /boss says: look at the logs/);
    assert.match(typed, /in \/tmp\/run\.log/);
    assert.ok(!typed.includes('check_inbox'), 'it has no way to call that');
  });

  it('relays on one line, so a terminal is never left mid-command', async () => {
    await workspace.crew.enlist({ agentId: 'aider', handle: 'oneline', role: 'builder', mission: 'x' });
    runtime.live.add('oneline');

    workspace.bus.send({
      from: 'boss',
      to: ['oneline'],
      subject: 'three things',
      body: ['first', 'second', 'third'].join(String.fromCharCode(10)),
    });
    nudger.tick();

    const typed = runtime.typedAt('oneline');
    const lines = typed.split(String.fromCharCode(10)).filter((line) => line.trim() !== '');
    // One line per message, whatever shape the message was: a body that
    // arrived as three paragraphs must not become three submitted lines.
    for (const line of lines) {
      assert.match(line, /^\[assemble\] /, `a continuation line leaked through: ${JSON.stringify(line)}`);
    }
    assert.match(typed, /three things first second third/);
  });

  it('wakes a member a task was put in the name of', () => {
    workspace.board.create({ title: 'port the parser', createdBy: 'boss', assignee: 'hands' });
    nudger.tick();

    assert.match(runtime.typedAt('hands'), /task assigned to you: port the parser/);
  });

  it('does not wake a member that claimed its own task', () => {
    const task = workspace.board.create({ title: 'write the tests', createdBy: 'boss' });
    workspace.board.claim(task.id, 'hands');
    nudger.tick();

    assert.equal(runtime.typedAt('hands'), '', 'it already knows: it did it');
  });

  it('says nothing to a member that is not running', () => {
    runtime.live.delete('hands');
    workspace.bus.send({ from: 'boss', to: ['hands'], subject: 'anyone there' });
    nudger.tick();

    assert.equal(runtime.typed.length, 0);
  });

  it('folds a burst into one knock rather than typing over and over', () => {
    const quiet = new Nudger(workspace, runtime as never, { quietMs: 60_000 });

    for (let i = 0; i < 5; i += 1) {
      workspace.bus.send({ from: 'boss', to: ['hands'], subject: `thought ${i}` });
    }
    quiet.tick();
    quiet.tick();

    const knocks = runtime.typed.filter((entry) => entry.handle === 'hands');
    assert.equal(knocks.length, 1, 'one knock for the burst');

    // The knock reports everything unread, not just this burst -- the point of
    // fetching is to come back with all of it.
    const said = Number(/(\d+) messages/.exec(knocks[0]?.data ?? '')?.[1] ?? 0);
    assert.ok(said >= 5, `expected at least the 5 just sent, got ${said}`);
    quiet.stop();
  });

  it('holds its tongue during the quiet window, then says everything at once', () => {
    const quiet = new Nudger(workspace, runtime as never, { quietMs: 60_000 });

    workspace.bus.send({ from: 'boss', to: ['hands'], subject: 'first' });
    quiet.tick();
    assert.equal(runtime.typed.length, 1);

    workspace.bus.send({ from: 'boss', to: ['hands'], subject: 'second' });
    quiet.tick();
    assert.equal(runtime.typed.length, 1, 'still inside the quiet window');
    quiet.stop();
  });
});
