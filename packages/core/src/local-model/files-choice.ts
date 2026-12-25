/** What the person chose for the model's files in Settings; none: they are fetched by themselves (`files.ts`). */
export const MODEL_FILES_CHOICES = ["paused", "removed"] as const;
export type ModelFilesChoice = (typeof MODEL_FILES_CHOICES)[number];
