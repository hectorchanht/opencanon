// Rate limit for every Pages Function on this site (today: /mcp): 60 requests per minute per client IP,
// the 61st answers 429 with a JSON body + Retry-After. Logic in surfaces/ratelimit.js (tested by test.js).
import RL from '../surfaces/ratelimit.js';
export const onRequest = RL.middleware();
