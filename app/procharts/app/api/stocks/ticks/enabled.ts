/**
 * Off unless the deployment opts in. The feed behind `/api/stocks/ticks` is an undocumented Yahoo
 * socket and we have no verified right to redistribute it, so it must stay off until the owner has
 * confirmed those rights or the source is replaced by a licensed one.
 */
export const areStockTicksEnabled = (): boolean => process.env.STOCK_TICKS_ENABLED === '1';
