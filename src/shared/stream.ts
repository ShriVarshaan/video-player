// Phone ↔ PC streaming: the JSON the phone page and the streaming server exchange,
// and what Settings shows.

export type StreamDevice = { id: number; name: string; pairedAt: number; lastSeenAt: number | null }
