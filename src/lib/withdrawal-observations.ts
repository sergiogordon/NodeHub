// Display-only snapshot supplied by the user after a signed-in desktop
// inspection. These labels are not provider IDs, validators or capabilities.
// Never use this evidence to enable a method, save an address or price a quote.
export const withdrawalObservations = {
  source: "user-supplied desktop inspection",
  sourceUrl: "https://manage.unetwork.io/withdrawals/allocation",
  crypto: [
    { chainLabel: "Ethereum", assets: ["ETH", "USDT", "USDC", "SHIB"] },
    { chainLabel: "Binance Chain", assets: ["BNB", "USDT"] },
    { chainLabel: "Solana", assets: ["SOL"] },
    { chainLabel: "Ripple XRP", assets: ["XRP"] },
    { chainLabel: "Cardano", assets: ["ADA"] },
  ],
  bankCurrencies: ["USD", "EUR", "GBP"],
  paypalStatus: "Temporarily unavailable in the inspected screen",
  displayedReference: "1 UPS = 1 USD",
} as const;
