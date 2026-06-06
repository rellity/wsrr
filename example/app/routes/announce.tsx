import type { ActionFunctionArgs } from 'react-router';
import { publish } from '@rellity/ws-rr/server';
import type { ServerMessage } from '~/protocol';

/**
 * A resource route (no UI). POST here and it pushes a `chat` message to every
 * WebSocket client in the room via `publish()` — the same in-memory registry the
 * upgrade handler fills. This is how a normal React Router `action`/`loader` (a
 * form submit, a webhook, a cron) reaches your live sockets.
 */
export async function action({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const room = String(form.get('room') ?? 'lobby');
  const text = String(form.get('text') ?? '');

  const message: ServerMessage = { type: 'chat', from: 'server', text };
  const delivered = publish(`chat:${room}`, message);

  return Response.json({ delivered });
}
