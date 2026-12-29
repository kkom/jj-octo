import { formatJson } from "../../../json";

// Jj reads some other names without quotes too, and accepts quotes around any name.
const PLAIN_SYMBOL = /^[\w/]+(?:[.+-][\w/]+)*$/u;

/** The name as a revset symbol, which jj also accepts as a bookmark's name. */
export const symbolOf = (name: string): string =>
  PLAIN_SYMBOL.test(name) ? name : formatJson(name);
