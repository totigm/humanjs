import { WebSocket } from 'ws';
import type { ClientMessage, ServerMessage } from '../protocol';

type MessageOf<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

/** A dashboard without the page: the same connection the real one opens, driven by a test. */
export class DashboardClient {
  readonly #socket: WebSocket;
  readonly #received: ServerMessage[] = [];
  readonly #waiting = new Set<() => void>();

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.on('message', (data) => {
      this.#received.push(JSON.parse(data.toString()) as ServerMessage);
      for (const check of [...this.#waiting]) check();
    });
  }

  /** Connect the way the dashboard does, from the link the CLI opens. */
  static async open(link: string): Promise<DashboardClient> {
    const { origin, host, hash } = new URL(link);
    const socket = new WebSocket(`ws://${host}/?token=${hash.slice(1)}`, { origin });
    const client = new DashboardClient(socket);
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    return client;
  }

  /** Send a command, or anything else, to see what the server makes of it. */
  send(message: ClientMessage | { readonly type: string } | string): void {
    this.#socket.send(typeof message === 'string' ? message : JSON.stringify(message));
  }

  /** The next message of this type that passes `matches`, skipping what came before it. */
  next<T extends ServerMessage['type']>(
    type: T,
    matches: (message: MessageOf<T>) => boolean = () => true,
  ): Promise<MessageOf<T>> {
    return new Promise((resolve) => {
      const check = (): void => {
        const index = this.#received.findIndex(
          (message) => message.type === type && matches(message as MessageOf<T>),
        );
        if (index === -1) return;
        const [found] = this.#received.splice(0, index + 1).slice(-1);
        this.#waiting.delete(check);
        resolve(found as MessageOf<T>);
      };
      this.#waiting.add(check);
      check();
    });
  }

  close(): void {
    this.#socket.close();
  }
}
