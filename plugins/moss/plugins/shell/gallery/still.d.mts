export function stillIn(root: Document | ShadowRoot): void;
export function holdStill(page: { frames(): { evaluate(code: string): Promise<unknown> }[] }): Promise<void>;
