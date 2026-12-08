/* OpenCanon v1 — ES module face of the ONE shared read client.
 *   import { read, product } from 'https://opencanon.dawnstudio.app/v1/canon.mjs';
 * No second copy of the logic: this file loads ./canon.js (the same file the classic
 * <script> uses) and re-exports what it puts on globalThis.OpenCanon.
 */
import './canon.js';
const C = globalThis.OpenCanon;
if (!C || typeof C.read !== 'function') throw new Error('OpenCanon: canon.js did not load');
export const version = C.version;
export const SOURCES = C.SOURCES;
export const parseJournal = C.parseJournal;
export const parseRegistry = C.parseRegistry;
export const parseLedger = C.parseLedger;
export const parseInbox = C.parseInbox;
export const inboxEntry = C.inboxEntry;
export const ledgerIndex = C.ledgerIndex;
export const parseJournalCards = C.parseJournalCards;
export const parseFeed = C.parseFeed;
export const inboxItems = C.inboxItems;
export const journalIndex = C.journalIndex;
export const PARSERS = C.PARSERS;
export const product = C.product;
export const read = C.read;
export default C;
