export const MAX_CACHE_ENTRIES = 200;
export const MAX_ENTRY_CHARS = 64_000;

export interface NestedResult {
  toolName: string;
  input: Record<string, unknown>;
  text: string;
  details: Record<string, unknown>;
  isError: boolean;
  truncatedChars: number;
}

export interface NestedToolResultEvent {
  toolCallId: string;
  parentToolCallId?: string;
  toolName: string;
  input: Record<string, unknown>;
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
  isError: boolean;
}

function clipText(value: string, limit: number): { text: string; truncated: number } {
  if (value.length <= limit) return { text: value, truncated: 0 };
  return { text: value.slice(0, limit), truncated: value.length - limit };
}

function pickDetails(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  if (typeof source.diff === "string") picked.diff = clipText(source.diff, MAX_ENTRY_CHARS).text;
  if (typeof source.patch === "string") picked.patch = clipText(source.patch, MAX_ENTRY_CHARS).text;
  if (typeof source.fullOutputPath === "string") picked.fullOutputPath = source.fullOutputPath;
  if (source.metrics && typeof source.metrics === "object" && !Array.isArray(source.metrics)) {
    picked.metrics = source.metrics;
  }
  if (source.truncation && typeof source.truncation === "object" && !Array.isArray(source.truncation)) {
    picked.truncation = source.truncation;
  }
  if (source.matchLimitReached) picked.matchLimitReached = source.matchLimitReached;
  if (source.resultLimitReached) picked.resultLimitReached = source.resultLimitReached;
  if (source.entryLimitReached) picked.entryLimitReached = source.entryLimitReached;
  if (source.snapshotId) picked.snapshotId = source.snapshotId;
  return picked;
}

export class NestedResultCache {
  private readonly entries = new Map<string, NestedResult>();
  private readonly maxEntries: number;
  private readonly maxChars: number;

  constructor(maxEntries = MAX_CACHE_ENTRIES, maxChars = MAX_ENTRY_CHARS) {
    this.maxEntries = maxEntries;
    this.maxChars = maxChars;
  }

  record(event: NestedToolResultEvent): void {
    if (!event.parentToolCallId || !event.toolCallId) return;
    const rawText = event.content.map(part => (part.type === "text" && typeof part.text === "string" ? part.text : "")).join("\n");
    const { text, truncated } = clipText(rawText, this.maxChars);
    let truncatedChars = truncated;
    let input: Record<string, unknown> =
      event.input && typeof event.input === "object" && !Array.isArray(event.input) ? event.input : {};
    if (typeof input.content === "string" && input.content.length > this.maxChars) {
      const clipped = clipText(input.content, this.maxChars);
      input = { ...input, content: clipped.text };
      truncatedChars += clipped.truncated;
    }
    this.entries.delete(event.toolCallId);
    this.entries.set(event.toolCallId, {
      toolName: event.toolName,
      input,
      text,
      details: pickDetails(event.details),
      isError: event.isError,
      truncatedChars,
    });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get(callId: string): NestedResult | undefined {
    return callId ? this.entries.get(callId) : undefined;
  }
}
