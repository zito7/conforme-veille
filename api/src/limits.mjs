// 📏 plan limits, shared by the API and its tests
export const PLANS = {
  free: { catalog: 50, sitePages: 10, words: 20000, certify: false },
  pme: { catalog: 20000, sitePages: 200, words: 500000, certify: true },
  pro: { catalog: 100000, sitePages: 1000, words: 2000000, certify: true },
};
export const CHUNK = 50;        // products per request
export const CHUNK_CHARS = 30000; // text per request: keeps CPU under the free plan's 10 ms
export const BATCH = 6;         // pages per request (keeps sub-requests under 50)
