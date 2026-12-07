// A lookup provider's reply that means SamvadX's own prepaid balance with it has run out (seen
// live: ProfileX HTTP 500 "Insufficient Balance", 16–24 Nov 2026). The company is told the
// server is down instead (SERVER_DOWN_MESSAGE in app-error.ts); the real reply goes to the log.
export const PROVIDER_BALANCE_LOW =
  /insufficient\s*(wallet\s*)?(balance|fund|credit)|low\s*(wallet\s*)?balance|balance\s*(is\s*)?(low|insufficient|exhausted)|recharge\s*(your\s*)?(wallet|account)/i;
