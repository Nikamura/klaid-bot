/** The environment for downloaders, which handle untrusted input and have no use for the bot's token. */
export function childEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("KLAID_")));
}
