const posixWord = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

/** One word of a printed command, always quoted: for PowerShell on Windows, for a POSIX shell elsewhere. */
export function quotedWord(value: string, platform = process.platform): string {
  return platform === 'win32' ? "'" + value.replaceAll("'", "''") + "'" : posixWord(value);
}

/** `"value"` in a printed command. A POSIX shell expands `$`, backticks, `!` and backslashes inside double quotes, so there such a value is single-quoted. */
export function quotedArgument(value: string, platform = process.platform): string {
  return platform !== 'win32' && /[$`"\\!]/.test(value) ? posixWord(value) : `"${value}"`;
}
