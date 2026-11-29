import type { Agent, Attachment, Lease, Member, Message, Task } from './types';

/**
 * The workspace token, baked into this page when the daemon served it.
 *
 * Anything that can act on the workspace needs it, which is what stops another
 * site in the browser from driving your agents.
 */
const TOKEN: string = (window as { __ASSEMBLE_TOKEN__?: string }).__ASSEMBLE_TOKEN__ ?? '';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-assemble-token': TOKEN,
      ...(init?.headers ?? {}),
    },
  });

  const text = await response.text();
  const payload = text ? JSON.parse(text) : {};

  if (!response.ok) {
    const message = payload?.error?.message ?? `Request failed with ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}

export const token = (): string => TOKEN;

/**
 * Where to point an <img> at an uploaded file.
 *
 * The token rides in the query string because an image request carries no
 * headers of ours; the daemon accepts it there for exactly this reason.
 */
export const rawUrl = (id: string): string =>
  `/api/attachments/${encodeURIComponent(id)}/raw?token=${encodeURIComponent(TOKEN)}`;

/** Base64 without blowing the call stack on a multi-megabyte screenshot. */
function base64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

export const api = {
  members: () => request<{ members: Member[] }>('/api/members'),
  agents: () => request<{ agents: Agent[] }>('/api/agents'),
  messages: (limit = 100) => request<{ messages: Message[] }>(`/api/messages?limit=${limit}`),
  tasks: () => request<{ tasks: Task[]; counts: Record<string, number> }>('/api/tasks'),
  leases: () => request<{ leases: Lease[] }>('/api/leases'),

  /** Start a whole crew on one idea: roles, briefings and the first handover. */
  kickoff: (body: { idea: string; crew: Array<{ agentId: string; role: string }> }) =>
    request<{ members: Member[]; manager?: Member }>('/api/kickoff', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  enlist: (body: { agentId: string; mission: string; start: boolean }) =>
    request<{ member: Member; started: boolean }>('/api/members', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  start: (handle: string) =>
    request<{ member: Member }>(`/api/members/${encodeURIComponent(handle)}/start`, { method: 'POST' }),

  stop: (handle: string) =>
    request<{ member: Member }>(`/api/members/${encodeURIComponent(handle)}/stop`, { method: 'POST' }),

  discharge: (handle: string) =>
    request<{ ok: boolean }>(`/api/members/${encodeURIComponent(handle)}?force=true`, {
      method: 'DELETE',
    }),

  diff: (handle: string) =>
    request<{ branch: string; status: { dirty: string[]; ahead: number; behind: number }; changed: string[] }>(
      `/api/members/${encodeURIComponent(handle)}/diff`,
    ),

  attachments: () =>
    request<{ pending: Attachment[]; accepts: string[]; maxBytes: number }>('/api/attachments'),

  /**
   * Hand a file to the workspace.
   *
   * Read as base64 here rather than posted as a form, because the API speaks
   * JSON everywhere else and one screenshot is small enough that it does not
   * matter. The upload sits pending until a message carries it.
   */
  upload: async (file: File): Promise<Attachment> => {
    const data = await file.arrayBuffer();
    const result = await request<{ attachment: Attachment }>('/api/attachments', {
      method: 'POST',
      body: JSON.stringify({
        name: file.name,
        mediaType: file.type || 'application/octet-stream',
        data: base64(data),
      }),
    });
    return result.attachment;
  },

  discardAttachment: (id: string) =>
    request<{ ok: boolean }>(`/api/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  send: (body: { from?: string; to?: string[]; subject: string; body: string; attachments?: string[] }) =>
    request<{ message: Message }>('/api/messages', { method: 'POST', body: JSON.stringify(body) }),

  createTask: (body: { title: string; body?: string; assignee?: string }) =>
    request<{ task: Task }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ ...body, createdBy: 'workspace' }),
    }),

  moveTask: (id: string, status: string) =>
    request<{ task: Task }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ actor: 'workspace', status }),
    }),
};
