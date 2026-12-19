export function estimateTokens(chars: number): number;
export function measureDeveloperContext(options?: { workspace?: string }): Promise<{ parts: Record<string, number>; total: number; stdinChars: number; tokens: number }>;
