import type { Page } from '@playwright/test';

/** One open ticker connection of the app. */
export interface TickerSocket {
  /** The streams of each SUBSCRIBE message, in the order sent; Binance takes 250 a message. */
  subscriptions: string[][];
  send: (message: string) => void;
}

/**
 * Hold the watchlist's Binance ticker socket, so a crypto row shows its mocked poll price and no
 * spec depends on the exchange. Every spec that opens the app installs this.
 *
 * @returns The subscribed sockets, oldest first; a socket the app closed is removed.
 */
export async function routeTickers(page: Page): Promise<TickerSocket[]> {
  const sockets: TickerSocket[] = [];
  await page.routeWebSocket(/^wss:\/\/stream\.binance\.com/, (route) => {
    const socket: TickerSocket = { subscriptions: [], send: (message) => route.send(message) };
    route.onMessage((message) => {
      const { method, params } = JSON.parse(String(message)) as {
        method: string;
        params: string[];
      };
      if (method !== 'SUBSCRIBE') return;
      if (socket.subscriptions.length === 0) sockets.push(socket);
      socket.subscriptions.push(params);
    });
    route.onClose(() => {
      const index = sockets.indexOf(socket);
      if (index >= 0) sockets.splice(index, 1);
    });
  });
  return sockets;
}
