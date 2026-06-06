import { useEffect, useRef, useState } from 'react';
import { wsRRClient, type WsRRClient } from '@rellity/ws-rr/client';
import type { ServerMessage, ClientMessage } from '~/protocol';

const ROOM = 'lobby';

export function meta() {
  return [{ title: 'ws-rr — anonymous chat' }];
}

export default function Home() {
  const [you, setYou] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [feed, setFeed] = useState<{ kind: 'system' | 'chat'; text: string }[]>([]);
  const [draft, setDraft] = useState('');
  const socketRef = useRef<WsRRClient<ServerMessage, ClientMessage> | null>(null);

  function note(kind: 'system' | 'chat', text: string) {
    setFeed((prev) => [...prev, { kind, text }]);
  }

  useEffect(() => {
    const socket = wsRRClient<ServerMessage, ClientMessage>(`/ws/chat/${ROOM}`);
    socketRef.current = socket;

    // Each handler's `data` is narrowed to the matching variant — no casts.
    socket.on('welcome', (data) => {
      setYou(data.you);
      setMembers([...data.members, data.you]);
      note('system', `you joined as ${data.you}`);
    });
    socket.on('joined', (data) => {
      setMembers((prev) => [...prev, data.name]);
      note('system', `${data.name} joined`);
    });
    socket.on('left', (data) => {
      setMembers((prev) => prev.filter((m) => m !== data.name));
      note('system', `${data.name} left`);
    });
    socket.on('chat', (data) => note('chat', `${data.from}: ${data.text}`));

    return () => socket.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function send(event: React.FormEvent) {
    event.preventDefault();
    const text = draft.trim();
    const socket = socketRef.current;
    if (!text || !socket) return;
    socket.send({ type: 'say', text }); // type-checked against ClientMessage
    note('chat', `${you}: ${text}`); // optimistic — server doesn't echo to sender
    setDraft('');
  }

  return (
    <main>
      <h1>anonymous chat — #{ROOM}</h1>
      <p style={{ color: '#555' }}>
        in the room: {members.join(', ') || '(just you, waiting…)'}
      </p>

      <ul style={{ listStyle: 'none', padding: 0, minHeight: '8rem' }}>
        {feed.map((line, i) => (
          <li key={i} style={line.kind === 'system' ? { color: '#999', fontStyle: 'italic' } : undefined}>
            {line.text}
          </li>
        ))}
      </ul>

      <form onSubmit={send}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="say something…"
          autoComplete="off"
        />
        <button type="submit">send</button>
      </form>

      <p style={{ color: '#aaa', fontSize: '0.85rem' }}>
        Open this page in two tabs to see join notifications and live chat.
      </p>
    </main>
  );
}
