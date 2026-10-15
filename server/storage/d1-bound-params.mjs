/** Cloudflare D1 / SQLite bound-parameter ceiling per prepared statement. */
export const D1_MAX_BOUND_PARAMS = 100;

export function d1MultiRowChunkSize(paramsPerRow) {
  if (!Number.isInteger(paramsPerRow) || paramsPerRow < 1) throw new Error("D1_MULTI_ROW_CHUNK_INVALID");
  return Math.max(1, Math.floor(D1_MAX_BOUND_PARAMS / paramsPerRow));
}

export function assertD1BoundParamCount(count, { context = "statement" } = {}) {
  if (!Number.isInteger(count) || count < 0 || count > D1_MAX_BOUND_PARAMS) {
    const error = new Error(`D1_ERROR: too many SQL variables at offset ${count} (${context})`);
    error.code = "D1_BOUND_PARAM_LIMIT";
    throw error;
  }
}
