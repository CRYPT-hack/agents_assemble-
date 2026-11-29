import { createReadStream } from 'node:fs';

import {
  AGENT_CATALOG,
  AssembleError,
  MAX_ATTACHMENT_BYTES,
  attachmentTypes,
  changedFiles,
  isInlineType,
  status as gitStatus,
  type MemberRole,
  type MessagePriority,
  type TaskStatus,
  type Workspace,
} from '@assemble/core';

import { Router, sendJson } from './http.js';
import { kickoff, type KickoffMember } from './kickoff.js';
import type { Runtime } from './runtime.js';
import { ptyAvailable } from './terminal.js';

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function strArray(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
}

function required(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AssembleError('invalid', `${key} is required`);
  }
  return value;
}

/**
 * The daemon's HTTP surface.
 *
 * Everything the console does — and everything a script could want to automate —
 * goes through these routes. Agents do not use them; agents use the MCP server.
 */
export function buildRouter(workspace: Workspace, runtime: Runtime): Router {
  const router = new Router();

  router.get('/api/health', async (_request, response) => {
    sendJson(response, 200, {
      ok: true,
      workspace: workspace.config.name,
      pty: await ptyAvailable(),
      running: runtime.handles(),
    });
  });

  router.get('/api/workspace', (_request, response) => {
    sendJson(response, 200, { ...workspace.snapshot(), running: runtime.handles() });
  });

  router.get('/api/agents', (_request, response) => {
    sendJson(response, 200, {
      agents: AGENT_CATALOG.map((spec) => ({
        id: spec.id,
        name: spec.name,
        command: spec.command,
        speaksMcp: spec.speaksMcp,
      })),
    });
  });

  // -- members -------------------------------------------------------------

  router.get('/api/members', (_request, response) => {
    const members = workspace.crew.list().map((member) => ({
      ...member,
      running: runtime.isRunning(member.handle),
      unread: workspace.bus.unreadCount(member.handle),
    }));
    sendJson(response, 200, { members });
  });

  /**
   * Start a whole crew on one idea.
   *
   * The console's main door: say the goal once, say who plays what, and the
   * workspace does the enlisting, the briefing and the first handover.
   */
  router.post('/api/kickoff', async (_request, response, { body }) => {
    const crew = Array.isArray(body['crew']) ? (body['crew'] as KickoffMember[]) : [];

    const result = await kickoff(workspace, runtime, {
      idea: required(body, 'idea'),
      crew: crew.map((entry) => ({
        agentId: str(entry?.agentId),
        ...(entry?.role ? { role: entry.role } : {}),
        ...(entry?.handle ? { handle: entry.handle } : {}),
      })),
      ...(body['start'] === false ? { start: false } : {}),
    });

    sendJson(response, 201, result);
  });

  router.post('/api/members', async (_request, response, { body }) => {
    const result = await workspace.crew.enlist({
      agentId: required(body, 'agentId'),
      mission: str(body['mission']),
      ...(typeof body['role'] === 'string' ? { role: body['role'] as MemberRole } : {}),
      ...(typeof body['handle'] === 'string' ? { handle: body['handle'] } : {}),
      ...(typeof body['base'] === 'string' ? { base: body['base'] } : {}),
    });

    const start = body['start'] !== false;
    if (start) await runtime.start(result.member.handle);

    sendJson(response, 201, {
      member: workspace.crew.require(result.member.handle),
      agent: result.spec.id,
      busConfig: result.busConfigPath ?? null,
      started: start,
    });
  });

  router.post('/api/members/:handle/start', async (_request, response, { params, body }) => {
    const member = await runtime.start(params['handle'] as string, {
      ...(typeof body['mission'] === 'string' ? { mission: body['mission'] } : {}),
      ...(strArray(body['args']) ? { args: strArray(body['args']) as string[] } : {}),
    });
    sendJson(response, 200, { member });
  });

  router.post('/api/members/:handle/stop', (_request, response, { params }) => {
    runtime.stop(params['handle'] as string);
    sendJson(response, 200, { member: workspace.crew.require(params['handle'] as string) });
  });

  router.post('/api/members/:handle/input', (_request, response, { params, body }) => {
    runtime.write(params['handle'] as string, required(body, 'data'));
    sendJson(response, 202, { ok: true });
  });

  router.get('/api/members/:handle/scrollback', (_request, response, { params }) => {
    sendJson(response, 200, { scrollback: runtime.scrollback(params['handle'] as string) });
  });

  router.get('/api/members/:handle/diff', async (_request, response, { params }) => {
    const member = workspace.crew.require(params['handle'] as string);
    const [state, files] = await Promise.all([
      gitStatus(member.worktree),
      changedFiles(member.worktree, workspace.config.baseBranch).catch(() => [] as string[]),
    ]);
    sendJson(response, 200, { branch: member.branch, status: state, changed: files });
  });

  router.delete('/api/members/:handle', async (_request, response, { params, query }) => {
    await workspace.crew.discharge(params['handle'] as string, {
      deleteBranch: query.get('deleteBranch') === 'true',
      force: query.get('force') === 'true',
    });
    sendJson(response, 200, { ok: true });
  });

  // -- messages ------------------------------------------------------------

  router.get('/api/messages', (_request, response, { query }) => {
    const limit = Number(query.get('limit') ?? 100);
    sendJson(response, 200, { messages: workspace.bus.recent(Number.isFinite(limit) ? limit : 100) });
  });

  router.post('/api/messages', (_request, response, { body }) => {
    const message = workspace.bus.send({
      from: str(body['from'], 'workspace'),
      subject: required(body, 'subject'),
      body: str(body['body']),
      ...(strArray(body['to']) ? { to: strArray(body['to']) as string[] } : {}),
      ...(typeof body['channel'] === 'string' ? { channel: body['channel'] } : {}),
      ...(typeof body['priority'] === 'string'
        ? { priority: body['priority'] as MessagePriority }
        : {}),
      ...(strArray(body['attachments'])
        ? { attachments: strArray(body['attachments']) as string[] }
        : {}),
    });
    sendJson(response, 201, { message });
  });

  router.get('/api/threads/:threadId', (_request, response, { params }) => {
    sendJson(response, 200, { messages: workspace.bus.thread(params['threadId'] as string) });
  });

  // -- board ---------------------------------------------------------------

  router.get('/api/tasks', (_request, response, { query }) => {
    const status = query.get('status');
    sendJson(response, 200, {
      tasks: workspace.board.list({ ...(status ? { status: status as TaskStatus } : {}) }),
      counts: workspace.board.counts(),
    });
  });

  router.post('/api/tasks', (_request, response, { body }) => {
    const task = workspace.board.create({
      title: required(body, 'title'),
      body: str(body['body']),
      createdBy: str(body['createdBy'], 'workspace'),
      ...(typeof body['assignee'] === 'string' ? { assignee: body['assignee'] } : {}),
      ...(strArray(body['dependsOn']) ? { dependsOn: strArray(body['dependsOn']) as string[] } : {}),
      ...(strArray(body['labels']) ? { labels: strArray(body['labels']) as string[] } : {}),
    });
    sendJson(response, 201, { task });
  });

  router.patch('/api/tasks/:id', (_request, response, { params, body }) => {
    const id = params['id'] as string;
    const actor = str(body['actor'], 'workspace');

    if (typeof body['assignee'] === 'string' || body['assignee'] === null) {
      const assignee = typeof body['assignee'] === 'string' ? body['assignee'] : undefined;
      sendJson(response, 200, { task: workspace.board.reassign(id, actor, assignee) });
      return;
    }

    const task = workspace.board.transition(
      id,
      actor,
      required(body, 'status') as TaskStatus,
      typeof body['note'] === 'string' ? body['note'] : undefined,
    );
    sendJson(response, 200, { task });
  });

  // -- leases and events ---------------------------------------------------

  router.get('/api/leases', (_request, response) => {
    sendJson(response, 200, { leases: workspace.leases.active() });
  });

  // -- attachments ---------------------------------------------------------

  router.get('/api/attachments', (_request, response) => {
    sendJson(response, 200, {
      pending: workspace.attachments.pending(),
      accepts: attachmentTypes(),
      maxBytes: MAX_ATTACHMENT_BYTES,
    });
  });

  /**
   * Take an upload.
   *
   * The body is JSON with base64 bytes rather than a multipart form: the whole
   * HTTP surface is JSON, one screenshot is a few hundred kilobytes, and a
   * multipart parser is more code than this endpoint deserves.
   */
  router.post('/api/attachments', (_request, response, { body }) => {
    const encoded = required(body, 'data');
    const data = Buffer.from(encoded, 'base64');

    // Buffer.from ignores anything that is not base64, so an input that
    // decodes to nothing was never base64 in the first place.
    if (data.length === 0 && encoded.trim() !== '') {
      throw new AssembleError('invalid', 'data must be base64-encoded bytes');
    }

    const attachment = workspace.attachments.save({
      name: str(body['name'], 'upload'),
      mediaType: required(body, 'mediaType'),
      data,
      uploadedBy: str(body['uploadedBy'], 'workspace'),
    });

    sendJson(response, 201, { attachment });
  });

  /**
   * Serve an uploaded file back, for the thumbnails in the console.
   *
   * These bytes arrived from outside and are served from the same origin as the
   * console, so: no sniffing, no inline rendering of anything but the image
   * types that cannot carry script, and a policy that stops the page doing
   * anything at all if one is opened directly.
   */
  router.get('/api/attachments/:id/raw', (_request, response, { params }) => {
    const attachment = workspace.attachments.require(params['id'] as string);
    const inline = isInlineType(attachment.mediaType);

    response.writeHead(200, {
      'content-type': attachment.mediaType,
      'content-length': attachment.bytes,
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; sandbox",
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${encodeURIComponent(attachment.name)}"`,
      'cache-control': 'private, max-age=600',
    });
    createReadStream(attachment.path).pipe(response);
  });

  router.delete('/api/attachments/:id', (_request, response, { params }) => {
    workspace.attachments.discard(params['id'] as string);
    sendJson(response, 200, { ok: true });
  });

  router.get('/api/events', (_request, response, { query }) => {
    const since = Number(query.get('since') ?? 0);
    sendJson(response, 200, {
      events: workspace.events.since(Number.isFinite(since) ? since : 0, 500),
      seq: workspace.events.latestSeq(),
    });
  });

  return router;
}
