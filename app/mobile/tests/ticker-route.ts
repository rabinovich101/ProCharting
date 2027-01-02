import type { Page, WebSocketRoute } from '@playwright/test';

/**
 * Hold the watchlist's Binance ticker socket, so a crypto row shows its mocked poll price and no
 * spec depends on the exchange. Every spec that opens the app installs this.
 *
 * @returns The subscribed sockets, oldest first; a socket the app closed is removed.
 */
export async function routeTickers(page: Page): Promise<WebSocketRoute[]> {
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/^wss:\/\/stream\.binance\.com/, (socket) => {
    socket.onMessage((message) => {
      if (String(message).includes('@ticker')) sockets.push(socket);
    });
    socket.onClose(() => {
      const index = sockets.indexOf(socket);
      if (index >= 0) sockets.splice(index, 1);
    });
  });
  return sockets;
}
