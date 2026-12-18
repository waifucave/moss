export interface Shard { index: number; count: number }
export function parseShard(raw: string | undefined): Shard;
export function ownsPosition(shard: Shard, position: number): boolean;
