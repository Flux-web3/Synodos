/**
 * The database a test or load run may destroy, from the environment only. There is no default on purpose: with
 * one, a plain `pnpm test` would drop databases on whatever PostgreSQL happens to run on localhost:5432.
 *
 * @param {string} variable name of the environment variable
 * @param {string} suffix what the database name must end with, e.g. `_test`
 * @returns {string}
 */
export function explicitDatabase(variable, suffix) {
  const url = process.env[variable];
  if (!url)
    throw new Error(
      `${variable} is not set. This run resets or drops the database it names, so it must be named explicitly (README, "Quality gates").`,
    );
  const name = new URL(url).pathname.slice(1);
  if (!name.endsWith(suffix))
    throw new Error(`${variable}: database "${name}" does not end in "${suffix}"; refusing`);
  return url;
}
