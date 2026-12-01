/**
 * @param {string} prefix
 * @param {unknown} error
 */
export function errorDetails(prefix, error) {
  return `${prefix}: ${errorMessage(error, null) || String(error)}`;
}

/** @param {unknown} error */
export function errorMessage(error, fallback) {
  return (typeof error === "string" ? error : /** @type {any} */ (error)?.message) || fallback;
}

/** @param {string} guidance @param {unknown} error */
export function noticeErrorDetails(guidance, error) {
  return `${guidance}\n${errorDetails("Error", error)}`;
}
